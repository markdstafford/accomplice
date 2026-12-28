// A service that starts one sign-in and then lives until a test kills it.
import process from 'node:process';
import { installedClaude } from '../dist/claude-runtime.js';

const [, , home, data, login] = process.argv;
await installedClaude(home, data, undefined, null).logins.signIn(
  login,
  Date.now() + 300_000,
  new AbortController().signal,
);
