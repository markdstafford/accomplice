import {
  routes,
  validateReply,
  type ContractReply,
} from '@accomplice/contract';
import {
  checkedHealth,
  clearedValidation,
  connectionRefs,
  deleteSlackSetup,
  disconnectSlack,
  initialHealth,
  projectSource,
  readSlackSource,
  slackLiveState,
  slackAccessOpen,
  writeSlackConnection,
  writeSourceHealth,
  writeValidationTime,
  writeObservedSlackScopes,
  type SourceRecord,
} from '@accomplice/sources';
import {
  executeAction,
  lookupAction,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type SecretMetadata,
} from '@accomplice/store';
import type { SlackReconciliation } from '@accomplice/source-slack';
import { eq } from 'drizzle-orm';
import { resetSlackChecklist } from '../onboarding.js';
import { errorReply } from '../actions.js';
import {
  sourceConflict,
  type SourceWrite,
  type SourceState,
  type SourceEffect,
  type PairVersion,
} from './state.js';
import type { ActionIdentity } from '@accomplice/store';

function routeFor(effect: SourceEffect) {
  switch (effect.kind) {
    case 'client-open':
      return routes.notifySlackClientOpen;
    case 'sync':
      return routes.syncSource;
    case 'candidate':
      return routes.submitSlackTokens;
    case 'disconnect':
      return routes.disconnectSource;
    case 'forget':
      return routes.forgetSlackSetup;
    default:
      return routes.recheckSource;
  }
}

export class SourceWriter {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly secrets: SecretMetadata,
    private readonly enableHistory?: (
      tx: DatabaseTransaction,
      record: SourceRecord,
    ) => void,
    private readonly liveChanged?: (
      tx: DatabaseTransaction,
      record: SourceRecord,
      kind: 'connected' | 'disconnected' | 'check',
    ) => void,
    private readonly bindingChange?: (
      tx: DatabaseTransaction,
      visibility: boolean,
      restart: boolean,
    ) => void,
    private readonly reconciliation?: SlackReconciliation,
    private readonly emoji?: (
      tx: DatabaseTransaction,
      trigger: 'connected' | 'disconnected' | 'verified' | 'recheck',
    ) => void,
  ) {}

  #version(db: ReadDatabase, record: SourceRecord): PairVersion {
    return [
      this.secrets.privateBinding(db, record.refs[0]),
      this.secrets.privateBinding(db, record.refs[1]),
    ];
  }

  #state(db: ReadDatabase, now: number): SourceState | null {
    const record = readSlackSource(db);
    if (!record) return null;
    const version = this.#version(db, record);
    const deadline = record.health.rateLimitDelay?.retryAt;
    const live = db
      .select()
      .from(slackLiveState)
      .where(eq(slackLiveState.sourceId, record.id))
      .get();
    if (
      record.status === 'connected' &&
      live?.opening != null &&
      !live.held &&
      !slackAccessOpen(db, record.id, now)
    ) {
      record.health = {
        ...record.health,
        live: { status: 'behind', reason: 'Mac woke' },
        accessCheckPending: true,
      };
    }
    const source = projectSource(
      record,
      now,
      version.every((slot) => slot === null),
    );
    const reconciliation = this.reconciliation?.status(db, record, now);
    if (reconciliation) source.health.reconciliation = reconciliation;
    return {
      source,
      version,
      readable: [
        this.secrets.readableSlot(version[0]),
        this.secrets.readableSlot(version[1]),
      ],
      ...(deadline !== undefined && deadline > now
        ? { validationRetryAt: deadline }
        : {}),
    };
  }

  liveCurrent(db: ReadDatabase, now: number): boolean {
    const source = this.#state(db, now)?.source;
    return (
      source?.status === 'connected' && source.health.live.status === 'current'
    );
  }

  state(now: number): SourceState | null {
    return this.database.readCommitted((db) => this.#state(db, now));
  }

  lookup(action: ActionIdentity) {
    return this.database.readCommitted((db) =>
      lookupAction(db, action, this.secrets.installationReceipts.active),
    );
  }

  commit({ action, now, effect }: SourceWrite): ContractReply {
    const route = routeFor(effect);
    const commit = (tx: DatabaseTransaction) =>
      this.#apply(tx, effect, now, !!action);
    if (!action) {
      if (effect.kind !== 'check') throw new Error('Missing source action');
      return this.database.transaction(commit);
    }
    if (action.route !== route.operationId)
      throw new Error('Wrong source action');
    return (
      executeAction(
        this.database,
        action,
        () => now,
        commit,
        (reply) => validateReply(route, reply),
        this.secrets.installationReceipts,
      ) ?? errorReply('idempotency_key_reused')
    );
  }

  #apply(
    tx: DatabaseTransaction,
    effect: SourceEffect,
    now: number,
    manual: boolean,
  ): ContractReply {
    const record = readSlackSource(tx.db);
    const result = () => ({
      status: 200,
      body: { source: this.#state(tx.db, now)?.source },
    });
    if (effect.kind === 'client-open') {
      this.reconciliation?.request(tx);
      return { status: 204 };
    }
    if (effect.kind === 'sync') {
      if (!record || record.id !== effect.id) return errorReply('not_found');
      if (
        record.status !== 'connected' ||
        record.health.accessIssue ||
        this.#version(tx.db, record).some(
          (slot) => !this.secrets.readableSlot(slot),
        )
      )
        return errorReply('source_state_conflict');
      const outcome = this.reconciliation?.request(tx);
      return outcome
        ? { status: 202, body: { outcome } }
        : errorReply('source_state_conflict');
    }
    if (effect.kind === 'candidate') {
      const conflict = sourceConflict(
        record && {
          ...record,
          canReplaceCredentials: record.health.accessIssue !== null,
        },
        effect.target,
      );
      if (conflict) return errorReply(conflict);
      if (!('slots' in effect)) {
        const { check } = effect;
        return {
          status: 200,
          body:
            check.outcome === 'needs-attention'
              ? { outcome: check.outcome, issue: check.issue }
              : { outcome: check.outcome, notice: check.notice },
        };
      }
      const {
        id,
        slots,
        check: { identity },
      } = effect;
      if (
        record &&
        (record.id !== id ||
          record.identity.workspaceId !== identity.workspaceId ||
          record.identity.slackUserId !== identity.slackUserId)
      )
        return errorReply('source_state_conflict');
      writeSlackConnection(tx, id, identity, now, record !== undefined);
      const activated = connectionRefs(id);
      this.secrets.bind(tx, activated[0], slots[0]);
      this.secrets.bind(tx, activated[1], slots[1]);
      writeSourceHealth(
        tx,
        id,
        record ? clearedValidation(record.health) : initialHealth(now),
        now,
        { connectionChanged: true },
      );
      this.liveChanged?.(tx, readSlackSource(tx.db)!, 'connected');
      this.enableHistory?.(tx, readSlackSource(tx.db)!);
      this.bindingChange?.(tx, true, true);
      this.emoji?.(tx, 'connected');
      return {
        status: 200,
        body: { outcome: 'connected', source: this.#state(tx.db, now)?.source },
      };
    }
    if (record?.id !== effect.id) return errorReply('not_found');
    const version = this.#version(tx.db, record);
    if (effect.kind === 'disconnect') {
      if (record.status === 'connected') {
        this.secrets.bind(tx, record.refs[0], null);
        this.secrets.bind(tx, record.refs[1], null);
        disconnectSlack(tx, record.id);
        writeSourceHealth(
          tx,
          record.id,
          {
            ...clearedValidation(record.health),
            live: { status: 'not-started' },
            connectorRateLimitDelay: null,
          },
          now,
          { connectionChanged: true },
        );
        this.liveChanged?.(tx, readSlackSource(tx.db)!, 'disconnected');
        this.bindingChange?.(tx, false, false);
        this.emoji?.(tx, 'disconnected');
      }
      return { status: 204 };
    }
    if (effect.kind === 'forget') {
      if (
        record.status !== 'disconnected' ||
        record.identityLocked ||
        version.some((slot) => slot !== null)
      )
        return errorReply('source_state_conflict');
      deleteSlackSetup(tx, record.id);
      resetSlackChecklist(tx);
      return { status: 204 };
    }
    if (
      record.status !== 'connected' ||
      version.some((slot, i) => slot !== effect.version[i])
    )
      return errorReply('source_state_conflict');
    if (effect.kind === 'check') {
      const live = tx.db
        .select({ stopped: slackLiveState.stopped })
        .from(slackLiveState)
        .where(eq(slackLiveState.sourceId, record.id))
        .get();
      if (live?.stopped) return result();
      writeSourceHealth(
        tx,
        record.id,
        checkedHealth(record.health, effect.check),
        now,
      );
      if (effect.check.outcome === 'verified') {
        writeObservedSlackScopes(
          tx,
          record,
          effect.check.identity.grantedScopes,
        );
        this.emoji?.(tx, manual ? 'recheck' : 'verified');
      }
      this.liveChanged?.(tx, readSlackSource(tx.db)!, 'check');
      if (effect.check.outcome === 'verified') {
        this.enableHistory?.(tx, readSlackSource(tx.db)!);
        if (record.health.accessIssue) this.bindingChange?.(tx, true, true);
      } else if (effect.check.outcome === 'needs-attention')
        this.bindingChange?.(tx, false, false);
      if (effect.check.outcome !== 'check-deferred')
        writeValidationTime(tx, record.id, now);
    }
    return result();
  }
}
