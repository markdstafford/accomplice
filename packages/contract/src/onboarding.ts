import { z } from 'zod';
import { timestamp } from './sources/index.js';

export const onboardingStep = z.enum([
  'welcome',
  'choose-source',
  'connect-slack',
  'important-channels',
  'ai-setup',
  'manager',
  'vips',
  'owned-topics',
]);
export const onboardingStatus = z.enum(['pending', 'completed', 'skipped']);
const sourceKind = z.literal('slack');
export const onboarding = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        id: onboardingStep,
        status: onboardingStatus,
        applicable: z.boolean(),
      }),
    )
    .length(onboardingStep.options.length)
    .refine((steps) =>
      steps.every(({ id }, i) => id === onboardingStep.options[i]),
    ),
  selectedSource: sourceKind.nullable(),
  nextStep: onboardingStep.nullable(),
  finishedAt: timestamp.nullable(),
});
export const onboardingParams = z.strictObject({ step: onboardingStep });
export const onboardingAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('complete') }),
  z.strictObject({ action: z.literal('skip') }),
  z.strictObject({ action: z.literal('select-source'), source: sourceKind }),
  z.strictObject({ action: z.literal('finish') }),
]);

export const checklistStep = z.enum([
  'create-app',
  'install-app',
  'enter-tokens',
]);
export const slackSetupProgress = z.strictObject({
  currentStep: checklistStep,
  appCreated: z.boolean(),
  appInstalled: z.boolean(),
  revision: z.int().nonnegative(),
});
export const slackSetupAction = z.strictObject({
  revision: z.int().nonnegative(),
  action: z.enum(['visit', 'mark-done']),
  step: checklistStep,
});

export type Onboarding = z.infer<typeof onboarding>;
export type OnboardingStep = z.infer<typeof onboardingStep>;
export type OnboardingAction = z.infer<typeof onboardingAction>;
export type ChecklistStep = z.infer<typeof checklistStep>;
export type SlackSetupProgress = z.infer<typeof slackSetupProgress>;
export type SlackSetupAction = z.infer<typeof slackSetupAction>;
