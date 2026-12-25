import { execFileSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

export const installedPlist =
  'Contents/Library/LaunchAgents/com.accomplice.service.installed.plist';
export const nodeInApp = 'Contents/Resources/service/bin/node';
const target = '../app/dist/installed.js';
const bootstrap =
  "const { dirname, resolve } = require('node:path'); const { pathToFileURL } = require('node:url'); " +
  "import(pathToFileURL(resolve(dirname(process.execPath), '../app/dist/installed.js')).href)" +
  ".catch(() => { console.error('Installed service import failed.'); process.exitCode = 1; });";

// plistlib works on Linux and macOS and interprets XML entities as launchd does.
// Refuse duplicate dictionary keys rather than choosing one interpretation.
const parse = `
import json, plistlib, sys
class Unique(dict):
    def __setitem__(self, key, value):
        if key in self:
            raise ValueError('Duplicate plist key')
        super().__setitem__(key, value)
with open(sys.argv[1], 'rb') as file:
    print(json.dumps(plistlib.load(file, dict_type=Unique)))
`;

export function fixtureLaunch(app, plistPath, fixture) {
  const plist = JSON.parse(
    execFileSync('python3', ['-I', '-c', parse, plistPath], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 16384,
    }),
  );
  const expected = ['node', '--no-global-search-paths', '--eval', bootstrap];
  if (
    plist.BundleProgram !== nodeInApp ||
    JSON.stringify(plist.ProgramArguments) !== JSON.stringify(expected) ||
    plist.Program !== undefined ||
    plist.RunAtLoad !== true ||
    plist.KeepAlive?.SuccessfulExit !== false ||
    Object.keys(plist.KeepAlive).length !== 1 ||
    plist.EnvironmentVariables?.NODE_OPTIONS !== '' ||
    plist.EnvironmentVariables?.NODE_PATH !== '' ||
    Object.keys(plist.EnvironmentVariables).sort().join(',') !==
      'ACCOMPLICE_LOG_LEVEL,NODE_OPTIONS,NODE_PATH' ||
    !isAbsolute(fixture) ||
    !fixture.endsWith('.mjs')
  )
    throw new Error('Unrecognized installed launch arguments or policy');
  const args = plist.ProgramArguments.slice(1);
  // An absolute, quoted path changes only the target of resolve().
  args[2] = args[2].replace("'" + target + "'", () => JSON.stringify(fixture));
  return {
    node: join(app, plist.BundleProgram),
    argv0: plist.ProgramArguments[0],
    args,
  };
}
