/** Minimum installed Claude Code version and exact Agent SDK version. */
export const claudeRuntime = {
  minimumCode: '2.1.328',
  sdk: '0.3.346',
} as const;
export const claudeKind = 'claude-subscription';
/** The program version that each kind of connection needs, if it needs one. */
export const requiredVersions: Readonly<Record<string, string | undefined>> = {
  [claudeKind]: claudeRuntime.minimumCode,
};
