/** Closed, private diagnostics. Never attach provider text, headers or bodies. */
export const failureClasses = [
  'quota',
  'unauthorized',
  'rate-limited',
  'server-error',
  'network',
  'configuration',
  'request-rejected',
  'provider-rejected',
] as const;
export type FailureClass = (typeof failureClasses)[number];
export const invalidOutputReasons = [
  'refusal',
  'truncated',
  'empty',
  'schema-mismatch',
] as const;
export type InvalidOutputReason = (typeof invalidOutputReasons)[number];

export type FailureDiagnostics = {
  failureClass: FailureClass;
  /** Closed inference evidence independent of the coarse usage class. */
  inferenceFailure?: 'timeout' | 'input-too-long';
  httpStatus: number | null;
  providerErrorCode: string | null;
  retryAfterMs: number | null;
};

export type OutputDiagnostics = {
  invalidOutputReason: InvalidOutputReason | null;
  effectiveOutputLimit: number | null;
  reasoningOutputTokens: number | null;
};
