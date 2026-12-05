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
export const runtimeFailureClasses = [
  ...failureClasses,
  'settlement-unconfirmed',
] as const;
export const invalidOutputReasons = [
  'refusal',
  'truncated',
  'empty',
  'schema-mismatch',
] as const;
export type InvalidOutputReason = (typeof invalidOutputReasons)[number];

export type FailureDiagnostics = {
  failureClass: FailureClass;
  httpStatus: number | null;
  providerErrorCode: string | null;
  retryAfterMs: number | null;
  /** Proof from the transport, not a provider response or an error string. */
  noSend?:
    'dns' | 'connect-refused' | 'tls-handshake' | 'cancelled-before-send';
};

export type OutputDiagnostics = {
  invalidOutputReason: InvalidOutputReason | null;
  effectiveOutputLimit: number | null;
  reasoningOutputTokens: number | null;
};
