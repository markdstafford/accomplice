import { join } from 'node:path';
import { DEV_AGENT_LABEL } from '../local-service-settings.generated.js';
import type { Settings } from '../settings.js';

export const LABEL = DEV_AGENT_LABEL;
export const STDOUT_LOG = 'launch-agent.stdout.log';
export const STDERR_LOG = 'launch-agent.stderr.log';

function escapeXml(value: string): string {
  // XML 1.0 permits tab, newline, and carriage return, but not other C0 controls.
  if (
    // eslint-disable-next-line no-control-regex
    /[^\u0009\u000a\u000d\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(
      value,
    )
  ) {
    throw new Error('Launch setting cannot be represented in XML');
  }
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\r', '&#13;');
}

export function renderPlist(
  settings: Settings,
  node: string,
  entry: string,
): string {
  const string = (value: string) => `<string>${escapeXml(value)}</string>`;
  const environment = {
    ACCOMPLICE_DATA_DIR: settings.dataDirectory,
    ACCOMPLICE_PORT: String(settings.port),
    ACCOMPLICE_LOG_LEVEL: settings.logLevel,
    ACCOMPLICE_SECRET_STORE: settings.secretStore,
    ACCOMPLICE_DEV_FIXTURES: settings.devFixtures ? '1' : '0',
    ACCOMPLICE_STREAM_REPLAY_LIMIT: String(settings.replayLimit),
    ACCOMPLICE_ACTION_RECEIPT_RETENTION_MS: String(settings.receiptRetentionMs),
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(LABEL)}
  <key>ProgramArguments</key><array>${string(node)}${string(entry)}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>EnvironmentVariables</key><dict>
    ${Object.entries(environment)
      .map(([key, value]) => `<key>${key}</key>${string(value)}`)
      .join('\n    ')}
  </dict>
  <key>StandardOutPath</key>${string(join(settings.dataDirectory, STDOUT_LOG))}
  <key>StandardErrorPath</key>${string(join(settings.dataDirectory, STDERR_LOG))}
</dict></plist>
`;
}
