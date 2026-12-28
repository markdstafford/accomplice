import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectionById,
  resolveCheck,
  type Edit,
  type Recipe,
} from '@accomplice/ai';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Adapter, Adapters } from './ai-adapters.js';
import { dailyCheckStatus } from './ai-daily-limit.js';
import type { ClaudeCompletion } from './claude-runtime.js';
import { retryExecutionExhausted, retryStopCurrent } from './ai-check-retry.js';
import {
  aiService,
  haiku,
  sonnet,
  type AiService,
} from './ai-service.test-support.js';

/**
 * Random events in a random order, on two accounts and one API key. Whatever
 * happened, once the owner has put everything right each question is answered
 * or says why not. A failure prints its seed and events. To repeat or extend:
 *
 *   SEQUENCES=2000 SEQUENCE_FROM=1 SEQUENCE_LENGTH=80 vitest run src/ai-sequences.test.ts
 *
 * Each seed also runs with a daily limit that the owner keeps changing. Those
 * have events of their own, so that the others stay what they were.
 */
const env = (name: string, otherwise: number) =>
  Number(process.env[name] ?? otherwise);
const count = env('SEQUENCES', 0);
const from = env('SEQUENCE_FROM', 1);
// Each of these fails when a mistake that it found is put back.
const seeds = count
  ? Array.from({ length: count }, (_, n) => from + n)
  : [5, 42, 51, 95, 124, 150, 445];
const daySeeds = count ? seeds : [2, 5, 7];
const longest = env('SEQUENCE_LENGTH', 70);

const hour = 3_600_000;
const day = 24 * hour;
const steps = [
  'properties',
  'outcome-evidence',
  'topic-assignment',
  'properties',
] as const satisfies Recipe[];
const questions = steps.flatMap((step) => [step + '-1', step + '-2']);
const stepOf = (question: string) => question.slice(0, -2) as Recipe;
const apiModels = ['api-model', 'other-model'];

const claudeAnswers: Record<string, ClaudeCompletion> = {
  good: { kind: 'complete', text: '{"ok":true}' },
  unreadable: { kind: 'complete', text: 'no' },
  refusal: { kind: 'refused' },
  truncated: { kind: 'truncated' },
  limit: { kind: 'quota' },
  unsent: { kind: 'pre-send' },
  lost: { kind: 'ambiguous' },
  review: { kind: 'identity-or-billing', handedOff: true },
  'unsent review': { kind: 'identity-or-billing', handedOff: false },
};
const say = (content: string, finish_reason = 'stop') =>
  Response.json({ choices: [{ finish_reason, message: { content } }] });
const fail = (status: number, code?: string) =>
  Response.json(code ? { error: { code } } : {}, { status });
const apiAnswers: Record<string, () => Response> = {
  good: () => say('{"ok":true}'),
  unreadable: () => say('no'),
  truncated: () => say('{', 'length'),
  refused: () => fail(400),
  'too long': () => fail(400, 'context_length_exceeded'),
  'no model': () => fail(404, 'model_not_found'),
  'bad key': () => fail(401),
  limit: () => fail(429),
  unavailable: () => fail(503),
};

/** Answers from the model itself. Any other reply doesn't count as a try. */
const tries = (given: readonly string[]) =>
  given.filter((kind) =>
    ['good', 'unreadable', 'refusal', 'truncated'].includes(kind),
  );
/** A refusal, or any two answers, leave only the try on the next day. */
const nextDayIsLast = (given: readonly string[]) =>
  given.includes('refusal') || tries(given).length >= 2;

/**
 * Do these answers explain why the question is not asked again? The others are
 * what other models answered to the same question.
 */
function proves(
  reason: string,
  given: readonly string[],
  others: readonly string[][],
) {
  if (reason === 'attempts-used-up') return tries(given).length >= 2;
  if (reason === 'unreadable' || reason === 'refusal') {
    const before = tries(given);
    if (before.pop() !== reason) return false;
    // A try on the next day keeps its place when the owner chooses another
    // model. That model gets this one answer only.
    return (
      nextDayIsLast(before) || (!before.length && others.some(nextDayIsLast))
    );
  }
  const cause = { rejected: 'refused', 'input-too-long': 'too long' }[reason];
  return given.includes(cause ?? reason);
}

/** The same numbers for the same seed. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    next,
    chance: (odds: number) => next() < odds,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
}

let folder: string;
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'accomplice-sequences-'));
  // Every sequence starts from a copy of one migrated database.
  await aiService({ path: join(folder, 'new.db') }).close();
});
afterAll(() => rmSync(folder, { recursive: true }));

type Request = {
  to: string;
  check: string;
  extra: number;
  answer(kind: string): void;
};

async function sequence(seed: number, daily = false) {
  const { chance, pick } = random(seed);
  const { next: jitter } = random(~seed);
  const events: string[] = [];
  const problems: string[] = [];
  const problem = (what: string) => {
    if (!problems.includes(what)) problems.push(what);
  };
  let copies = 0;
  let restarts = 0;
  const copy = (path: string) => {
    const next = join(folder, `${seed}-${++copies}.db`);
    copyFileSync(path, next);
    try {
      copyFileSync(path + '-wal', next + '-wal');
    } catch {
      // Everything is in the main file.
    }
    return next;
  };
  let path = copy(join(folder, 'new.db'));
  let s: AiService;
  let requests = new Set<Request>();
  /** Calls that are held before they prepare, or with a permit in hand. */
  let gates = new Set<{ what: string; open(): void }>();
  /** What the owner last asked, by question. */
  const asked = new Map<string, number>();
  /** What each model answered, by question and length. */
  const answers = new Map<string, Map<string | undefined, string[]>>();
  function answersTo(at: AiService, check: string, extra: number) {
    const model =
      check === 'probe'
        ? check
        : at.db.read(
            (r) => resolveCheck(r, stepOf(check)).selected?.revision.id,
          );
    const id = [check, extra].join(' ');
    const all = answers.get(id) ?? new Map<string | undefined, string[]>();
    answers.set(id, all);
    const given = all.get(model) ?? [];
    all.set(model, given);
    return {
      given,
      others: [...all.values()].filter((other) => other !== given),
    };
  }
  /** Every new request gets a good answer at once. */
  let calm = false;
  /** Preparing and sending take a while. */
  let slow = false;
  let models = apiModels;
  let key = '';

  /** Nothing may leave that the owner's choices do not allow now. */
  function leaving(at: AiService, to: string, check: string, extra: number) {
    const now = at.db.read((r) => ({
      on: r.get<{ on: number }>(
        sql`SELECT enabled AS "on" FROM ai_language_settings`,
      )!.on,
      selected:
        check === 'probe'
          ? undefined
          : resolveCheck(r, stepOf(check)).selected?.connection.id,
    }));
    if (!now.on) problem(`${check} went out while AI was off`);
    if (check === 'probe') return;
    if (now.selected !== to)
      problem(`${check} went to ${to}, not ${now.selected}`);
    const { account, reason } = at.connection(to);
    if (to !== key) {
      const from = at.sentFrom.at(-1);
      if (at.sentAs.at(-1) !== at.login(to) || from !== account)
        problem(`${check} went to ${from}, not ${account}`);
    }
    if (reason === 'review-required')
      problem(`${check} went out during a review`);
    const open = at.db.read((r) =>
      r.all(sql`SELECT input FROM ai_subscription_calls
        WHERE status <> 'settled' GROUP BY input HAVING count(*) > 1`),
    );
    if (open.length) problem(`${check} went out while it may be elsewhere`);
    for (const other of requests)
      if (other.check === check && other.extra === extra)
        problem(`${check} went out twice at once`);
  }
  function open(
    outside?: ReturnType<AiService['outside']>,
    answered = new Map<string, number>(),
  ) {
    requests = new Set();
    gates = new Set();
    const mine = requests;
    const held = gates;
    const gate = async (what: string, signal: AbortSignal) => {
      if (calm || !slow || chance(0.6)) return;
      await new Promise<void>((resolve) => {
        const it = {
          what,
          open() {
            held.delete(it);
            resolve();
          },
        };
        held.add(it);
        // Claude Code gives up on a session that takes longer.
        setTimeout(it.open, 20_000);
        signal.addEventListener('abort', it.open);
      });
    };
    const adapters = (real: Adapters): Adapters =>
      Object.fromEntries(
        Object.entries(real).map(([kind, adapter]) => [
          kind,
          {
            ...adapter,
            async prepare(target, request, signal) {
              const what = request.recipe ?? 'probe';
              await gate(`prepare ${what}`, signal);
              const ready = await adapter.prepare(target, request, signal);
              if ('status' in ready) return ready;
              return {
                ...ready,
                async send(permit) {
                  await gate(`send ${what}`, signal);
                  return ready.send(permit);
                },
              };
            },
          } satisfies Adapter,
        ]),
      );
    const service = aiService({
      path,
      adapters,
      random: jitter,
      ...(outside && { outside }),
    });
    const { begin } = service.dispatch;
    service.dispatch.begin = (call) => {
      const result = begin.call(service.dispatch, call);
      const { used, limit } = service.db.read((r) =>
        dailyCheckStatus(r, Date.now()),
      );
      if (result.status === 'dispatch' && used > limit)
        problem(`${used} checks went out on a day that takes ${limit}`);
      return result;
    };
    for (const [check, extra] of answered) service.answered.set(check, extra);
    // A producer asks its question again when its job used up its attempts.
    service.dispatch.runtime.retries.rebindProducer = (tx, { jobKey }) => {
      const check = jobKey.replace(/^.*:/, '');
      return service.jobs.enqueue(tx, {
        type: 'fixture.check',
        key: jobKey,
        payload: { recipe: stepOf(check), check, extra: asked.get(check) ?? 0 },
      });
    };
    const receive = <T>(
      to: string,
      check: string,
      { extra, signal }: { extra: number; signal?: AbortSignal },
      reply: (kind: string) => T,
    ) => {
      leaving(service, to, check, extra);
      const { given } = answersTo(service, check, extra);
      if (calm) {
        given.push('good');
        return reply('good');
      }
      return new Promise<T>((resolve) => {
        const request: Request = {
          to,
          check,
          extra,
          answer(kind) {
            mine.delete(request);
            given.push(kind);
            resolve(reply(kind));
          },
        };
        mine.add(request);
        signal?.addEventListener('abort', () => mine.delete(request));
      });
    };
    service.answers.claude = (to, check, call) =>
      receive(to, check, call, (kind) => claudeAnswers[kind]!);
    service.answers.api = (check, call) =>
      receive(key, check, call, (kind) => apiAnswers[kind]!());
    service.answers.models = () =>
      Response.json({ object: 'list', data: models.map((id) => ({ id })) });
    return service;
  }
  s = open();
  const settle = () => s.turn(0);
  const a = await s.signIn('a');
  const b = await s.signIn('b');
  const accounts = [a, b];
  key = await s.addKey();
  const profiles = [
    await s.profile(a, haiku!),
    await s.profile(b, haiku!),
    await s.profile(key, 'api-model'),
    await s.profile(a, sonnet!),
    await s.profile(b, sonnet!),
    await s.profile(key, 'other-model'),
  ];
  // Only this connection is repaired first. A check that nothing else uses has
  // its model from the start, as a new choice would wake other waiting checks.
  const works = pick([0, 1, 2]);
  await s.configure({
    main: profiles[0]!,
    enabled: true,
    checks: {
      'unstructured-rules': profiles[works]!,
      // Half the sequences start with every other check on one account.
      ...(chance(0.5) && {
        'outcome-evidence': profiles[1]!,
        'topic-assignment': profiles[2]!,
      }),
    },
  });
  s.jobs.start();
  await s.turn();

  const label = (id: string) => (id === key ? 'key' : id === a ? 'a' : 'b');
  const bound = (id: string) => s.connection(id).account!.split(' ')[0]!;
  const sees = (id: string, value: Parameters<AiService['shows']>[1]) => {
    if (s.db.read((r) => connectionById(r, id))) s.shows(id, value);
  };
  /** An edit the service refuses changes nothing, and that is allowed. */
  const choose = async (value: Parameters<AiService['configure']>[0]) => {
    try {
      await s.configure(value);
      return '';
    } catch {
      return ' (refused)';
    }
  };
  async function endReview(id: string) {
    const { review, version } = s.connection(id);
    if (!review?.ready) return false;
    const edit: Edit = {
      kind: 'review-hold',
      id,
      call: review.call,
      expectedVersion: version,
    };
    return (await s.edit(edit)).status === 200;
  }
  function ask(question: string, extra: number) {
    asked.set(question, extra);
    s.answered.delete(question);
    s.ask(stepOf(question), question, extra);
  }
  async function signInAgain(id: string, name: string) {
    const attempt = await s.open(id).catch(() => undefined);
    if (!attempt) return ' (refused)';
    await settle();
    await s.browse(attempt, name);
    await settle();
    if (s.connection(id).signIn?.state !== 'confirm') return '';
    const kind = chance(0.6) ? 'confirm-account' : 'cancel-sign-in';
    await s.decide(id, kind);
    return ' ' + kind;
  }
  // Each sequence sees only some answers and events, but sees those often.
  const some = (kinds: object) => {
    const picked = Object.keys(kinds).filter(() => chance(0.4));
    return picked.length && chance(0.3) ? picked : ['good', ...picked];
  };
  slow = chance(0.4);
  const few = pick([2, 3, 5, questions.length]);
  const used = Array.from({ length: few }, () => pick(questions));
  const fromAccounts = some(claudeAnswers);
  const fromKey = some(apiAnswers);
  const choices: [number, () => string | Promise<string>][] = [
    [
      22,
      () => {
        const some = Array.from({ length: pick([1, 1, 2, 4]) }, () => {
          const question = pick(used);
          const extra = pick([0, 0, 1, 2]);
          ask(question, extra);
          return `${question} as ${extra}`;
        });
        return 'ask ' + some.join(', ');
      },
    ],
    [
      30,
      () => {
        const request = pick([...requests]);
        if (!request) return '';
        const kind = pick(request.to === key ? fromKey : fromAccounts);
        request.answer(kind);
        return `${label(request.to)} answers ${request.check} as ${request.extra}: ${kind}`;
      },
    ],
    [
      15,
      () => {
        const gate = pick([...gates]);
        gate?.open();
        return gate ? gate.what : '';
      },
    ],
    [3, async () => 'off' + (await choose({ enabled: false }))],
    [6, async () => 'on' + (await choose({ enabled: true }))],
    [
      5,
      async () => {
        const id = pick([a, b, key]);
        await s.act(id, 'recheck');
        return `recheck ${label(id)}`;
      },
    ],
    [
      4,
      () => {
        const id = pick(accounts);
        const what = pick(['gone', 'signed out', 'other', 'fewer', 'back']);
        const value = s.account(what === 'other' ? 'x' : bound(id));
        sees(
          id,
          what === 'gone'
            ? { kind: 'unavailable' }
            : what === 'signed out'
              ? { kind: 'incompatible', reason: 'sign-in-required' }
              : {
                  kind: 'matching',
                  value:
                    what === 'fewer' ? { ...value, models: [haiku!] } : value,
                },
        );
        return `${label(id)} shows ${what}`;
      },
    ],
    [
      2,
      () => {
        models = pick([apiModels, ['api-model'], ['other-model']]);
        return `key lists ${models.join()}`;
      },
    ],
    [
      3,
      async () => {
        const id = pick(accounts);
        const name = chance(0.6) ? bound(id) : pick(['a', 'b', 'c']);
        return `sign in to ${label(id)} as ${name}${await signInAgain(id, name)}`;
      },
    ],
    [
      5,
      async () => {
        const id = pick(accounts);
        return (await endReview(id)) ? `end the review of ${label(id)}` : '';
      },
    ],
    [
      5,
      async () => {
        const n = pick([0, 1, 2, 3, 4, 5]);
        const step = pick(['main', ...steps]);
        const done = await choose(
          step === 'main'
            ? { main: profiles[n]! }
            : { checks: { [step]: chance(0.2) ? null : profiles[n]! } },
        );
        return `${step} uses profile ${n}${done}`;
      },
    ],
    [
      12,
      async () => {
        const ms =
          pick([1000, 1000, 15_000, 15_000, 60_000, 300_000, hour]) *
          (chance(0.1) ? 24 : 1);
        await s.turn(ms);
        return `wait ${ms / 1000} s`;
      },
    ],
    [
      2,
      async () => {
        const now = Date.now() + s.jobs.tuning.drainMs + 1;
        const outside = s.outside();
        await s.close();
        s = open({ ...outside, now }, s.answered);
        s.restart();
        restarts++;
        s.jobs.start();
        return 'restart';
      },
    ],
    [
      2,
      async () => {
        const outside = s.outside();
        const next = copy(path);
        const answered = new Map(s.answered);
        await s.close();
        path = next;
        s = open(outside, answered);
        s.restart();
        restarts++;
        s.jobs.start();
        return 'crash';
      },
    ],
  ];
  if (daily)
    choices.push([
      12,
      async () => {
        const { used } = s.db.read((r) => dailyCheckStatus(r, Date.now()));
        const dailyCheckLimit = Math.max(1, used + pick([-3, 0, 0, 1, 1, 4]));
        const done = await choose({ dailyCheckLimit });
        return `${used} used, limit ${dailyCheckLimit}${done}`;
      },
    ]);
  const tickets = choices.flatMap(([weight, run]) =>
    Array<typeof run>(weight < 10 ? weight * pick([0, 1, 1, 2]) : weight).fill(
      run,
    ),
  );

  /**
   * A question waits for the next day only after its other tries. The wait may
   * be about an earlier length, so the answers to any length will do.
   */
  function checkNextDay() {
    const waits = s.db.read((r) =>
      r.all<{ key: string }>(
        sql`SELECT r.job_key AS "key" FROM ai_check_retry r
          WHERE r.state = 'waiting' AND r.mode = 'next-day'`,
      ),
    );
    for (const { key } of waits) {
      const question = key.replace(/^.*:/, '');
      const given = [...answers]
        .filter(([id]) => id.startsWith(question + ' '))
        .flatMap(([, models]) => [...models.values()]);
      if (!given.some(nextDayIsLast))
        problem(`${question} waits a day too early`);
    }
  }

  /** What the owner can do about one connection. */
  async function repair(id: string) {
    for (const gate of [...gates]) gate.open();
    await settle();
    for (const request of [...requests])
      if (request.to === id) request.answer('good');
    if (id === key) models = apiModels;
    else {
      if (s.connection(id).signIn?.state === 'confirm')
        await s.decide(id, 'cancel-sign-in');
      sees(id, { kind: 'matching', value: s.account(bound(id)) });
    }
    await settle();
    expect((await s.act(id, 'recheck')).status).toBe(200);
    await settle();
    await endReview(id);
    await settle();
  }

  const state = () => ({
    retries: s
      .retries()
      .map(({ jobKey, state, reason, mode, phase, batch, destination }) => ({
        jobKey,
        state,
        reason,
        mode,
        phase,
        batch,
        destination,
      })),
    jobs: s.db.read((r) =>
      r.all(sql`SELECT key, state, blocked_reason AS wait, last_error AS error
        FROM jobs WHERE type = 'fixture.check' AND state <> 'done'`),
    ),
    connections: [a, b, key].map((id) => {
      const { reason, nextCheckAtMs } = s.connection(id);
      return { id: label(id), reason, nextCheckAtMs };
    }),
    sends: s.ledger().filter(({ status }) => status !== 'settled'),
  });
  const attempts = () =>
    s.db.read(
      (r) =>
        r.get<{ n: number }>(sql`SELECT count(*) AS n FROM job_attempts`)!.n,
    );

  try {
    const length = 10 + pick([...Array(longest - 9).keys()]);
    for (let n = 0; n < length && !problems.length; n++) {
      const event = await pick(tickets)();
      if (event) events.push(event);
      await settle();
      checkNextDay();
    }

    // One connection works. The others stay as they are.
    const working = [a, b, key][works]!;
    events.push(`only ${label(working)} is repaired`);
    calm = true;
    if (daily) await s.configure({ dailyCheckLimit: 1_000_000 });
    await repair(working);
    if (await choose({ enabled: true })) {
      // Another model that cannot be used keeps AI off for every check.
      events.push('AI cannot be turned on yet');
    } else {
      s.ask('unstructured-rules', 'unstructured-rules-1');
      await s.turn(600_000);
      if (!s.answered.has('unstructured-rules-1'))
        problem(`${label(working)} answered nothing while others had trouble`);
    }

    events.push('everything is repaired');
    for (const id of [a, b, key]) await repair(id);
    if (await choose({ enabled: true })) problem('AI could not be turned on');
    await s.turn(hour);
    const settled = attempts();
    await s.turn(hour);
    if (attempts() - settled > 100)
      throw new Error('The service keeps polling after everything is repaired');
    for (let n = 0; n < 4; n++) await s.turn(day);

    const stops = new Map(
      s.db.read((r) =>
        r
          .all<{ key: string; reason: string }>(
            sql`SELECT r.job_key AS "key", r.reason FROM ai_check_retry r
              LEFT JOIN jobs j ON j.id = r.job_id
              WHERE ${retryStopCurrent} OR ${retryExecutionExhausted}`,
          )
          .map(({ key, reason }) => [key.replace(/^.*:/, ''), reason]),
      ),
    );
    for (const [question, extra] of asked) {
      if (s.answered.get(question) === extra) continue;
      const reason = stops.get(question);
      const { given, others } = answersTo(s, question, extra);
      if (!reason)
        problem(
          `${question} as ${extra} was not answered, and nothing says why`,
        );
      // A job has three attempts, and each restart can use up one.
      else if (
        !(reason === 'interrupted' && restarts >= 3) &&
        !proves(reason, given, others)
      )
        problem(
          `${question} as ${extra} was stopped as ${reason} without cause`,
        );
    }
    if (state().sends.length) problem('A send is still open');
    const before = [attempts(), s.looks.length, s.probes.length];
    await s.turn(3 * hour);
    const after = [attempts(), s.looks.length, s.probes.length];
    if (String(before) !== String(after))
      problem(`An idle service went on working: ${before} to ${after}`);
    if (problems.length) throw new Error(problems.join('\n'));
  } catch (error) {
    throw new Error(
      [
        `Seed ${seed}: ${error instanceof Error ? error.message : String(error)}`,
        ...events.map((event, n) => `${n + 1}. ${event}`),
        JSON.stringify(state(), null, 1),
      ].join('\n'),
      { cause: error },
    );
  } finally {
    await s.close();
  }
}

test.each(seeds)(
  'every question is answered or explained after random events (seed %i)',
  (seed) => sequence(seed),
);

test.each(daySeeds)(
  'a daily limit that keeps changing loses no question (seed %i)',
  (seed) => sequence(seed, true),
);
