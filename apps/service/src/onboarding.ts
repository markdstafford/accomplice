import {
  aiReadinessRead,
  checklistStep,
  onboardingStep,
  routes,
  validateReply,
  type ContractReply,
  type Onboarding,
  type OnboardingAction,
  type OnboardingStep,
  type SlackSetupAction,
  type SlackSetupProgress,
} from '@accomplice/contract';
import { readConfiguration, taskKind } from '@accomplice/ai';
import {
  executeAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type ReceiptScopes,
} from '@accomplice/store';
import { and, eq } from 'drizzle-orm';
import { errorReply } from './actions.js';
import {
  onboardingState,
  onboardingSteps,
  slackChecklist,
} from './schema/onboarding.js';

const installationKey = 1;
const initialChecklist: SlackSetupProgress = {
  currentStep: 'create-app',
  appCreated: false,
  appInstalled: false,
  revision: 0,
};
const ok = (body: Onboarding | SlackSetupProgress) => ({ status: 200, body });
export type SetupRequest =
  | { route: 'getOnboarding'; now: number }
  | { route: 'getSlackSetupProgress' }
  | {
      route: 'actOnboardingStep';
      now: number;
      identity: ActionIdentity;
      step: OnboardingStep;
      body: OnboardingAction;
    }
  | {
      route: 'putSlackSetupProgress';
      now: number;
      identity: ActionIdentity;
      body: SlackSetupAction;
    };

function readChecklist(db: ReadDatabase): SlackSetupProgress {
  const { currentStep, appCreated, appInstalled, revision } =
    db
      .select()
      .from(slackChecklist)
      .where(eq(slackChecklist.installationKey, installationKey))
      .get() ?? initialChecklist;
  return { currentStep, appCreated, appInstalled, revision };
}
function writeChecklist(tx: DatabaseTransaction, progress: SlackSetupProgress) {
  tx.db
    .insert(slackChecklist)
    .values({ installationKey, ...progress })
    .onConflictDoUpdate({
      target: slackChecklist.installationKey,
      set: progress,
    })
    .run();
}
export function resetSlackChecklist(tx: DatabaseTransaction) {
  writeChecklist(tx, {
    ...initialChecklist,
    revision: readChecklist(tx.db).revision + 1,
  });
}
function languageReady(db: ReadDatabase) {
  const { items } = readConfiguration(db, { kind: 'readiness' }) as {
    items: unknown[];
  };
  return items
    .map((item) => aiReadinessRead.parse(item))
    .filter(({ task }) => taskKind(task) === 'language')
    .every(({ status }) => status === 'ready');
}

export class SetupWriter {
  constructor(
    private readonly db: ApplicationDatabase,
    private readonly receipts: ReceiptScopes,
    private readonly slackReady: (db: ReadDatabase, now: number) => boolean,
    private readonly aiReady: (db: ReadDatabase) => boolean = languageReady,
  ) {}

  perform(input: SetupRequest): ContractReply {
    switch (input.route) {
      case 'getSlackSetupProgress':
        return ok(this.db.readCommitted(readChecklist));
      case 'getOnboarding': {
        const state = this.db.readCommitted((db) => {
          if (
            !db
              .select({ key: onboardingState.installationKey })
              .from(onboardingState)
              .where(eq(onboardingState.installationKey, installationKey))
              .get()
          )
            return;
          const current = this.#read(db);
          return this.#readySteps(db, current, input.now).length
            ? undefined
            : current;
        });
        return state
          ? ok(state)
          : this.db.transaction((tx) => ok(this.#reconcile(tx, input.now)));
      }
      case 'putSlackSetupProgress': {
        const result = this.#action(input, (tx) => {
          const prior = readChecklist(tx.db);
          const { revision, action, step } = input.body;
          if (action === 'mark-done' && step === 'enter-tokens')
            return errorReply('invalid_request');
          if (revision !== prior.revision) return errorReply('setup_conflict');
          const marked = action === 'mark-done';
          const progress: SlackSetupProgress = {
            revision: revision + 1,
            currentStep: marked
              ? checklistStep.options[checklistStep.options.indexOf(step) + 1]!
              : step,
            appCreated: prior.appCreated || (marked && step === 'create-app'),
            appInstalled:
              prior.appInstalled || (marked && step === 'install-app'),
          };
          writeChecklist(tx, progress);
          return ok(progress);
        });
        // Replay acknowledges the intent but does not return an obsolete draft.
        return result.status === 200
          ? ok(this.db.readCommitted(readChecklist))
          : result;
      }
      case 'actOnboardingStep':
        return this.#action(input, (tx) => this.#act(tx, input));
    }
  }

  #action(
    input: Extract<SetupRequest, { identity: ActionIdentity }>,
    effect: (tx: DatabaseTransaction) => ContractReply,
  ) {
    return (
      executeAction(
        this.db,
        input.identity,
        () => input.now,
        effect,
        (reply) => validateReply(routes[input.route], reply),
        this.receipts,
        true,
      ) ?? errorReply('idempotency_key_reused')
    );
  }

  #status(
    tx: DatabaseTransaction,
    step: OnboardingStep,
    status: 'completed' | 'skipped',
  ) {
    tx.db
      .update(onboardingSteps)
      .set({ status })
      .where(
        and(
          eq(onboardingSteps.installationKey, installationKey),
          eq(onboardingSteps.step, step),
        ),
      )
      .run();
  }

  #read(db: ReadDatabase): Onboarding {
    const { selectedSource, finishedAt } = db
      .select()
      .from(onboardingState)
      .where(eq(onboardingState.installationKey, installationKey))
      .get()!;
    const statuses = new Map(
      db
        .select()
        .from(onboardingSteps)
        .where(eq(onboardingSteps.installationKey, installationKey))
        .all()
        .map(({ step, status }) => [step, status]),
    );
    const steps = onboardingStep.options.map((id) => ({
      id,
      status: statuses.get(id)!,
      applicable:
        (id !== 'connect-slack' && id !== 'important-channels') ||
        selectedSource === 'slack',
    }));
    return {
      steps,
      selectedSource,
      finishedAt,
      nextStep:
        steps.find((step) => step.applicable && step.status === 'pending')
          ?.id ?? null,
    };
  }

  #readySteps(db: ReadDatabase, current: Onboarding, now: number) {
    return current.steps.filter(
      ({ id, status, applicable }) =>
        status === 'pending' &&
        applicable &&
        ((id === 'connect-slack' && this.slackReady(db, now)) ||
          (id === 'ai-setup' && this.aiReady(db))),
    );
  }

  #reconcile(tx: DatabaseTransaction, now: number): Onboarding {
    const initialized = tx.db
      .insert(onboardingState)
      .values({ installationKey })
      .onConflictDoNothing()
      .run();
    if (initialized.changes) {
      tx.db
        .insert(onboardingSteps)
        .values(
          onboardingStep.options.map((step) => ({
            installationKey,
            step,
            status: 'pending' as const,
          })),
        )
        .run();
    }
    const current = this.#read(tx.db);
    const ready = this.#readySteps(tx.db, current, now);
    for (const { id } of ready) this.#status(tx, id, 'completed');
    return ready.length ? this.#read(tx.db) : current;
  }

  #act(
    tx: DatabaseTransaction,
    { step, body, now }: Extract<SetupRequest, { route: 'actOnboardingStep' }>,
  ): ContractReply {
    const { action } = body;
    if (
      (action === 'select-source' && step !== 'choose-source') ||
      (action === 'finish' && step !== 'owned-topics') ||
      (action === 'complete' &&
        (step === 'choose-source' || step === 'owned-topics'))
    )
      return errorReply('invalid_request');

    const current = this.#reconcile(tx, now);
    const active = current.steps.find(({ id }) => id === step)!;
    if (!active.applicable) return errorReply('setup_conflict');
    switch (action) {
      case 'skip':
        if (active.status === 'pending') this.#status(tx, step, 'skipped');
        break;
      case 'complete':
        if (active.status === 'completed') break;
        if (
          (step === 'connect-slack' && !this.slackReady(tx.db, now)) ||
          (step === 'ai-setup' && !this.aiReady(tx.db))
        )
          return errorReply('setup_conflict');
        this.#status(tx, step, 'completed');
        break;
      case 'select-source':
        tx.db
          .update(onboardingState)
          .set({ selectedSource: body.source })
          .where(eq(onboardingState.installationKey, installationKey))
          .run();
        this.#status(tx, step, 'completed');
        return ok(this.#reconcile(tx, now));
      case 'finish':
        if (
          current.steps.some(
            ({ id, applicable, status }) =>
              id !== step && applicable && status === 'pending',
          )
        )
          return errorReply('setup_conflict');
        if (active.status === 'pending') this.#status(tx, step, 'completed');
        if (current.finishedAt === null)
          tx.db
            .update(onboardingState)
            .set({ finishedAt: now })
            .where(eq(onboardingState.installationKey, installationKey))
            .run();
    }
    return ok(this.#read(tx.db));
  }
}
