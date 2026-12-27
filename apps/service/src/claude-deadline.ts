export const CLAUDE_ANSWER_TIMEOUT_MS = 90_000;

/** Passed as an absolute cutoff to the private child; IPC does not rebase it. */
export const claudeAnswerCutoff = (permitExpiresAt: number, now = Date.now()) =>
  Math.min(permitExpiresAt, now + CLAUDE_ANSWER_TIMEOUT_MS);
