import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import type {
  ChecklistStep,
  Onboarding,
  OnboardingStep,
} from '@accomplice/contract';

export const onboardingState = sqliteTable(
  'onboarding',
  {
    installationKey: integer('installation_key').primaryKey(),
    selectedSource: text('selected_source', { enum: ['slack'] }),
    finishedAt: integer('finished_at'),
  },
  (t) => [
    check('onboarding_singleton', sql`${t.installationKey} = 1`),
    check('onboarding_source', sql`${t.selectedSource} IN ('slack')`),
  ],
);

export const onboardingSteps = sqliteTable(
  'onboarding_steps',
  {
    installationKey: integer('installation_key')
      .notNull()
      .references(() => onboardingState.installationKey, {
        onDelete: 'cascade',
      }),
    step: text('step').$type<OnboardingStep>().notNull(),
    status: text('status')
      .$type<Onboarding['steps'][number]['status']>()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.installationKey, t.step] }),
    check(
      'onboarding_step_id',
      sql`${t.step} IN ('welcome','choose-source','connect-slack','important-channels','ai-setup','manager','vips','owned-topics')`,
    ),
    check(
      'onboarding_step_status',
      sql`${t.status} IN ('pending','completed','skipped')`,
    ),
  ],
);

export const slackChecklist = sqliteTable(
  'slack_setup_progress',
  {
    installationKey: integer('installation_key').primaryKey(),
    currentStep: text('current_step').$type<ChecklistStep>().notNull(),
    appCreated: integer('app_created', { mode: 'boolean' })
      .notNull()
      .default(false),
    appInstalled: integer('app_installed', { mode: 'boolean' })
      .notNull()
      .default(false),
    revision: integer('revision').notNull(),
  },
  (t) => [
    check('slack_setup_singleton', sql`${t.installationKey} = 1`),
    check(
      'slack_setup_step',
      sql`${t.currentStep} IN ('create-app','install-app','enter-tokens')`,
    ),
    check('slack_setup_created', sql`${t.appCreated} IN (0,1)`),
    check('slack_setup_installed', sql`${t.appInstalled} IN (0,1)`),
    check('slack_setup_revision', sql`${t.revision} > 0`),
  ],
);
