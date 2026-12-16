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
export type ClaudeRejectionDiagnostic = {
  reasonCode: ReasonCode;
  stage: (typeof stages)[ReasonCode];
  handoffObserved: boolean | null;
  observedStreamStarts: number | null;
};

export function claudeRejection(
  reasonCode: ReasonCode,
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

export function projectClaudeRejection({
  reasonCode,
  stage,
  handoffObserved,
  observedStreamStarts,
}: ClaudeRejectionDiagnostic): ClaudeRejectionDiagnostic {
  return { reasonCode, stage, handoffObserved, observedStreamStarts };
}

export function validateClaudeRejection(
  value: unknown,
  handedOff: unknown,
): ClaudeRejectionDiagnostic | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const keys = [
    'reasonCode',
    'stage',
    'handoffObserved',
    'observedStreamStarts',
  ];
  if (
    Reflect.ownKeys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    return;
  const { reasonCode, stage, handoffObserved, observedStreamStarts } =
    value as Record<string, unknown>;
  if (typeof reasonCode !== 'string' || !Object.hasOwn(stages, reasonCode))
    return;
  const code = reasonCode as ReasonCode;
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
      writeSync(
        fd,
        JSON.stringify({
          event: 'claude-team-runtime-rejection',
          ...projectClaudeRejection(record),
        }) + '\n',
      );
    } catch {
      // Private log only. No fallback, retry, or exception text.
    }
  };
}
