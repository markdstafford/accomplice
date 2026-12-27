import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { broker } from './ai-broker.js';
import { chooseModel } from './ai-setup.test-support.js';
import { unblockCheck } from './ai-writer.js';
import { generatedReferenceFixture } from './sources/generated-references.test-support.js';
import { AiDispatchWriter, AiJobs, type CallRequest } from './ai-jobs.js';

test('final AI admission parks a claimed job if the source closes after inspection', async () => {
  const database = new ApplicationDatabase(':memory:');
  try {
    database.migrate();
    const jobs = new Jobs(database);
    vi.spyOn(jobs, 'ownsAttempt').mockReturnValue(true);
    const writer = new AiDispatchWriter(database, jobs, unblockCheck(jobs));
    const request: CallRequest = {
      id: 'test-call',
      job: {
        id: 1,
        key: 'test-job',
        attemptId: 'test-attempt',
        lastTriggerSeq: 1,
      },
      task: 'conversation-summary',
      revisionId: 'test-revision',
      inference: { kind: 'language', prompt: 'synthetic', jsonSchema: {} },
    };
    let held = false;
    const reason = 'conversation-source-held:synthetic';
    const dispatchBlock = vi.fn(() => (held ? reason : undefined));
    const response = await writer.dispatch(
      request,
      new AbortController().signal,
      {
        accessIntact: () => true,
        notSuperseded: () => true,
        inputsUnchanged: () => true,
        dispatchBlock,
      },
      async () => {
        // This models the liveness change while the broker waits for credentials.
        expect(held).toBe(false);
        held = true;
        const result = writer.begin({
          request,
          observed: {
            binding: 1,
            endpointVersion: 1,
            credentialVersion: 1,
            keyPresent: true,
          },
        });
        if (result.status !== 'blocked')
          throw new Error('Expected blocked admission');
        return result;
      },
    );
    expect(response).toEqual({ status: 'blocked', reason });
    expect(dispatchBlock).toHaveBeenCalledOnce();
  } finally {
    database.close();
  }
});

test.each([
  '[unknown](ac-ref:r99)',
  '[denied or copied from a fake grant](ac-ref:r2)',
  '[misplaced][ref]\n\n[ref]: ac-ref:r1',
  'Malformed [account](ac-ref:r01)',
  'Alias in prose: ac&#45;ref:r1',
  'Alias in code: `ac-ref:r1`',
  '[same permitted identity](TARGET)',
  'Pasted [definition][ref]\n\n[ref]: TARGET',
  'Literal TARGET',
  'Decoded destination [account](accomplice&#58;//accounts/someone)',
  'Decoded text accomplice&#58;//accounts/someone',
  'Code `TARGET`',
])(
  'rejects fabricated aliases and pasted internal URIs before repair or save',
  async (invalid) => {
    const attempts: {
      payload: unknown;
      summary: unknown;
      fts: string | undefined;
    }[] = [];
    let address: string;
    const f = generatedReferenceFixture((db, jobs) => {
      chooseModel(db);
      const dispatch = new AiDispatchWriter(db, jobs, unblockCheck(jobs));
      const ai = new AiJobs(
        db,
        jobs,
        broker(
          {
            aiInspect: async (request) => dispatch.inspect(request),
            aiBegin: async (request) => dispatch.begin(request),
          },
          { readAi: async () => null },
          async (_url, init) => {
            attempts.push({
              payload: JSON.parse(String(init?.body)),
              summary: f.read(address),
              fts: f.fts(address),
            });
            return Response.json({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      summary:
                        attempts.length === 1
                          ? invalid.replace('TARGET', f.destination)
                          : 'Repaired [chosen label](ac-ref:r1)',
                    }),
                  },
                },
              ],
            });
          },
        ),
        dispatch,
      );
      return async (job, task, prompt, schema, guards, payload) => {
        const result = await ai.generateStructured(
          job,
          task === 'conversation-summary' ? 'summary' : 'properties',
          prompt,
          schema,
          guards,
          payload,
        );
        if (result.kind !== 'result') return result;
        const route = result.provenance;
        return {
          ...result,
          provenance: {
            task,
            provider: 'openai-compatible',
            model: route.model,
            profileId: route.profileId,
            profileRevision: route.revisionNumber,
            identity: route.identity,
          },
        };
      };
    });
    try {
      address = f.address(f.post(1));
      f.jobs.start();
      await f.turn();
      expect(attempts).toHaveLength(2);
      for (const { payload, summary, fts } of attempts) {
        expect(payload).toMatchObject({
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'user',
              content: expect.stringContaining('[account](ac-ref:r1)'),
            }),
            expect.objectContaining({
              role: 'system',
              content: expect.stringContaining(
                '"required":["summary"],"additionalProperties":false',
              ),
            }),
          ]),
        });
        expect(JSON.stringify(payload)).not.toMatch(/ac-ref:r2|Legacy wording/);
        expect(summary).toMatchObject({ state: 'pending', provenance: null });
        expect(fts).toBeUndefined();
      }
      expect(
        f.db.read((db) =>
          db
            .all<{ outcome: string }>(
              sql`
      SELECT outcome FROM ai_usage WHERE task = 'conversation-summary' ORDER BY rowid
    `,
            )
            .map(({ outcome }) => outcome),
        ),
      ).toEqual(['invalid-output', 'success']);
      expect(f.read(address)).toMatchObject({
        state: 'set',
        value: 'Repaired [@someone](' + f.destination + ')',
      });
      expect(f.fts(address)).toBe('Repaired @someone');
    } finally {
      await f.stop();
    }
  },
);
