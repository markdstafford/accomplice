/** Service-private diagnostic. It names the rejecting check, not the cause or a receipt. */
import { writeSync } from 'node:fs';

const stages = {
  'session-changed': 'session',
  'invalid-init': 'init',
  'invalid-stream-model': 'stream',
  'invalid-content-block': 'stream',
  'assistant-error': 'assistant',
  'invalid-assistant-payload': 'assistant',
  'invalid-terminal-model-usage': 'result',
} as const;

type ReasonCode = keyof typeof stages;
type OtherReason = Exclude<ReasonCode, 'invalid-init'>;

export const claudeInitCheckCodes = [
  'session-id',
  'claude-code-version',
  'model',
  'api-key-source',
  'tools',
  'mcp-servers',
  'plugins',
  'skills',
  'duplicate-init',
  'unknown-init-check',
] as const;
export type ClaudeInitCheckCode = (typeof claudeInitCheckCodes)[number];

type Observation = {
  handoffObserved: boolean | null;
  observedStreamStarts: number | null;
};
export type ClaudeRejectionDiagnostic = Observation &
  (
    | { reasonCode: OtherReason; stage: (typeof stages)[OtherReason] }
    | {
        reasonCode: 'invalid-init';
        stage: 'init';
        initCheckCodes: readonly ClaudeInitCheckCode[];
      }
  );

export function claudeRejection(
  reasonCode: OtherReason,
  handoffObserved: boolean,
  observedStreamStarts: number | null,
): ClaudeRejectionDiagnostic {
  return {
    reasonCode,
    stage: stages[reasonCode],
    handoffObserved,
    observedStreamStarts,
  };
}

export function incrementObservedStreamStarts(
  count: number | null,
): number | null {
  return count === null || count === Number.MAX_SAFE_INTEGER ? null : count + 1;
}

function copyInitCheckCodes(value: unknown): ClaudeInitCheckCode[] | undefined {
  if (!Array.isArray(value)) return;
  const length = value.length;
  if (
    !Number.isInteger(length) ||
    length < 1 ||
    length > claudeInitCheckCodes.length ||
    Reflect.ownKeys(value).length !== length + 1 // Indices plus length.
  )
    return;
  const codes: ClaudeInitCheckCode[] = [];
  let previous = -1;
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i)) return;
    const item: unknown = value[i];
    const index = claudeInitCheckCodes.findIndex((code) => code === item);
    if (index <= previous) return;
    codes.push(claudeInitCheckCodes[index]!);
    previous = index;
  }
  return codes;
}

export function validateClaudeRejection(
  value: unknown,
  handedOff: unknown,
): ClaudeRejectionDiagnostic | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const fields = value as Record<string, unknown>;
  if (!Object.hasOwn(fields, 'reasonCode')) return;
  const { reasonCode } = fields;
  if (typeof reasonCode !== 'string' || !Object.hasOwn(stages, reasonCode))
    return;
  const code = reasonCode as ReasonCode;
  const keys = [
    'reasonCode',
    'stage',
    'handoffObserved',
    'observedStreamStarts',
  ];
  if (code === 'invalid-init') keys.push('initCheckCodes');
  if (
    Reflect.ownKeys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    return;
  const { stage, handoffObserved, observedStreamStarts } = fields;
  const observed = typeof handedOff === 'boolean' ? handedOff : null;
  if (
    stage !== stages[code] ||
    handoffObserved !== observed ||
    (observedStreamStarts !== null &&
      (typeof observedStreamStarts !== 'number' ||
        !Number.isSafeInteger(observedStreamStarts) ||
        observedStreamStarts < 0))
  )
    return;
  if (code === 'invalid-init') {
    const initCheckCodes = copyInitCheckCodes(fields.initCheckCodes);
    if (!initCheckCodes) return;
    return {
      reasonCode: code,
      stage: 'init',
      handoffObserved: observed,
      observedStreamStarts,
      initCheckCodes,
    };
  }
  return {
    reasonCode: code,
    stage: stages[code],
    handoffObserved: observed,
    observedStreamStarts,
  };
}

export type AppendClaudeRejection = (
  record: ClaudeRejectionDiagnostic,
) => void | Promise<void>;

export function claudeDiagnosticAppender(
  getLogFd: () => number | undefined,
): AppendClaudeRejection {
  return (record) => {
    try {
      const fd = getLogFd();
      if (fd === undefined) return;
      const { reasonCode, stage, handoffObserved, observedStreamStarts } =
        record;
      const projected = validateClaudeRejection(
        {
          reasonCode,
          stage,
          handoffObserved,
          observedStreamStarts,
          ...(reasonCode === 'invalid-init' && {
            initCheckCodes: record.initCheckCodes,
          }),
        },
        handoffObserved,
      );
      if (!projected) return;
      writeSync(
        fd,
        JSON.stringify({
          event: 'claude-team-runtime-rejection',
          ...projected,
        }) + '\n',
      );
    } catch {
      // Private log only. No fallback, retry, or exception text.
    }
  };
}
