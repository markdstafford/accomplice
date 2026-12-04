import { expect, test } from 'vitest';
import {
  onboarding,
  type OnboardingAction,
  type OnboardingStep,
} from '@accomplice/contract';
import { ApplicationDatabase, SecretMetadata } from '@accomplice/store';
import { SetupWriter, resetSlackChecklist } from './onboarding.js';
import { actionIdentity } from './actions.js';

test('ready milestones serialize with Skip and a skipped step needs explicit completion', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    let slack = false;
    let ai = false;
    const writer = new SetupWriter(
      db,
      new SecretMetadata(db).installationReceipts,
      () => slack,
      () => ai,
    );
    const status = (step: OnboardingStep) =>
      onboarding
        .parse(writer.perform({ route: 'getOnboarding', now: 1 }).body)
        .steps.find(({ id }) => id === step)?.status;
    let sequence = 0;
    const act = (step: OnboardingStep, body: OnboardingAction) =>
      writer.perform({
        route: 'actOnboardingStep',
        step,
        body,
        now: 1,
        identity: actionIdentity(
          'key-' + ++sequence,
          'actOnboardingStep',
          { step },
          body,
        ),
      });
    act('choose-source', { action: 'select-source', source: 'slack' });
    act('ai-setup', { action: 'skip' });
    ai = true;
    expect(status('ai-setup')).toBe('skipped');
    expect(status('connect-slack')).toBe('pending');
    expect(act('ai-setup', { action: 'complete' }).status).toBe(200);
    expect(status('ai-setup')).toBe('completed');
    slack = true;
    act('connect-slack', { action: 'skip' });
    expect(status('connect-slack')).toBe('completed');
    slack = false;
    ai = false;
    expect(status('connect-slack')).toBe('completed');
    expect(status('ai-setup')).toBe('completed');
  } finally {
    db.close();
  }
});

test('reset revokes revision zero even without an earlier checklist draft', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const writer = new SetupWriter(
      db,
      new SecretMetadata(db).installationReceipts,
      () => false,
    );
    db.transaction(resetSlackChecklist);
    const body = {
      revision: 0,
      action: 'visit',
      step: 'enter-tokens',
    } as const;
    expect(
      writer.perform({
        route: 'putSlackSetupProgress',
        body,
        now: 1,
        identity: actionIdentity(
          'old',
          'putSlackSetupProgress',
          undefined,
          body,
        ),
      }).status,
    ).toBe(409);
    expect(
      writer.perform({ route: 'getSlackSetupProgress' }).body,
    ).toMatchObject({
      revision: 1,
      currentStep: 'create-app',
      appInstalled: false,
    });
  } finally {
    db.close();
  }
});
