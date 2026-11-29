import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { renderPlist, LABEL } from './plist.js';
import { readSettings } from '../settings.js';

const settings = readSettings({
  ACCOMPLICE_DATA_DIR: '/path with & <special> characters',
});
const node = '/pinned Node/bin/node';
const entry = '/repo with spaces/dist/development.js';
const xml = renderPlist(settings, node, entry);

test('emits only the expected launchd flags, approved settings, and escaped absolute paths', () => {
  expect(xml).toContain(`<key>Label</key><string>${LABEL}</string>`);
  expect(xml).toContain(
    `<key>ProgramArguments</key><array><string>${node}</string><string>${entry}</string></array>`,
  );
  expect(xml).toContain('<key>RunAtLoad</key><true/>');
  expect(xml).toContain(
    '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
  );
  const env =
    xml.match(
      /<key>EnvironmentVariables<\/key><dict>([\s\S]*?)<\/dict>/,
    )?.[1] ?? '';
  expect(
    [...env.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]),
  ).toEqual([
    'ACCOMPLICE_DATA_DIR',
    'ACCOMPLICE_PORT',
    'ACCOMPLICE_LOG_LEVEL',
    'ACCOMPLICE_SECRET_STORE',
    'ACCOMPLICE_DEV_FIXTURES',
    'ACCOMPLICE_STREAM_REPLAY_LIMIT',
    'ACCOMPLICE_ACTION_RECEIPT_RETENTION_MS',
  ]);
  expect(env).toContain('/path with &amp; &lt;special&gt; characters');
  expect(xml).toContain(
    '<key>StandardOutPath</key><string>/path with &amp; &lt;special&gt; characters/launch-agent.stdout.log</string>',
  );
  expect(xml).toContain(
    '<key>StandardErrorPath</key><string>/path with &amp; &lt;special&gt; characters/launch-agent.stderr.log</string>',
  );
});

test.skipIf(process.platform !== 'darwin')(
  'passes the system plist lint',
  () => {
    const result = spawnSync('/usr/bin/plutil', ['-lint', '-'], {
      input: xml,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
  },
);
