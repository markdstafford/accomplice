// SemVer 2.0: numeric identifiers (including numeric prerelease identifiers)
// cannot have leading zeroes. Build metadata does not affect precedence.
const numeric = '(?:0|[1-9][0-9]*)';
const pre = '(?:' + numeric + '|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const build = '[0-9A-Za-z-]+';
const versionPattern = new RegExp(
  '^' +
    numeric +
    '\\.' +
    numeric +
    '\\.' +
    numeric +
    '(?:-' +
    pre +
    '(?:\\.' +
    pre +
    ')*)?' +
    '(?:\\+' +
    build +
    '(?:\\.' +
    build +
    ')*)?$',
);

export function releaseVersion(env = process.env) {
  const version = env.ACCOMPLICE_RELEASE_VERSION ?? '0.0.0';
  if (version.trim() !== version || !versionPattern.test(version))
    throw new Error('ACCOMPLICE_RELEASE_VERSION must be a SemVer');
  if (version !== '0.0.0' && /^0\.0\.0[-+]/.test(version))
    throw new Error('A numbered release must have precedence above 0.0.0');
  return version;
}
