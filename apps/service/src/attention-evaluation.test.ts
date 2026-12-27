import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, onTestFinished, test } from 'vitest';
import { z } from 'zod';
import { apiAdapter, claudeAdapter, type Adapters } from './ai-adapters.js';
import { aiSetup, chooseClaude, chooseModel } from './ai-setup.test-support.js';
import { openAttentionEvaluation } from './attention-evaluation.js';
import { canonicalDirectory } from './settings.js';

const schema = z.strictObject({ ok: z.literal(true) });
const text = '{"ok":true}';

test.each(['API key', 'Claude'] as const)(
  'the lab scores a model over %s while AI is off for the service',
  async (provider) => {
    const home = mkdtempSync(join(tmpdir(), 'attention-lab-'));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const data = canonicalDirectory(home);
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const db = new ApplicationDatabase(join(data, 'accomplice.sqlite'));
    onTestFinished(() => db.close());
    db.migrate();
    let prompts = 0;
    let adapters: Adapters;
    if (provider === 'Claude') {
      const account = chooseClaude(db);
      adapters = {
        'claude-subscription': claudeAdapter({
          inspect: async () => ({ kind: 'matching', value: account }),
          async prepare(login) {
            expect(login).toBe(account.login);
            return {
              kind: 'matching',
              value: {
                account,
                async submit() {
                  prompts++;
                  return { kind: 'complete', text };
                },
                close() {},
              },
            };
          },
        }),
      };
    } else {
      chooseModel(db);
      adapters = {
        api: apiAdapter({ readAi: async () => null }, async () => {
          prompts++;
          return Response.json({
            choices: [{ finish_reason: 'stop', message: { content: text } }],
          });
        }),
      };
    }
    const setup = aiSetup(db);
    setup.configure({ enabled: false });

    const lab = await openAttentionEvaluation({
      accountHome: home,
      env: {},
      adapters,
    });
    onTestFinished(() => lab?.close());
    // Opening it only looks. The question is what sends.
    expect(prompts).toBe(0);
    const ask = () =>
      lab!.broker.run('unstructured-rules', 'Synthetic', schema, () => true);
    expect(await ask()).toEqual({ ok: true });
    expect(prompts).toBe(1);
    expect(db.read((r) => r.all(sql`SELECT id FROM ai_usage`))).toEqual([]);

    // A score belongs to the model that was there when the lab opened.
    setup.configure({ main: null });
    expect(await ask()).toBeUndefined();
    expect(prompts).toBe(1);
  },
);

test('the lab sends nothing when the account has no folder of its own', async () => {
  const home = mkdtempSync(join(tmpdir(), 'attention-lab-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const data = canonicalDirectory(home);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const db = new ApplicationDatabase(join(data, 'accomplice.sqlite'));
  onTestFinished(() => db.close());
  db.migrate();
  chooseClaude(db);
  // The composition that `attention:evaluate` uses, with no Claude to fall back to.
  const lab = await openAttentionEvaluation({ accountHome: home, env: {} });
  onTestFinished(() => lab?.close());
  const ask = lab?.broker.run('unstructured-rules', 'x', schema, () => true);
  expect(await ask).toBeUndefined();
});
