import type { LiveGapDiagnostic } from '@accomplice/source-slack';

export function gapLogLines(log: string) {
  return log
    .split('\n')
    .filter((line) => line.includes('"code":"live-gap-opened"'));
}

export function gapLogRecords(log: string) {
  return gapLogLines(log).map((line) => {
    const record = JSON.parse(line) as Record<string, unknown>;
    delete record.time;
    delete record.pid;
    delete record.hostname;
    return record;
  });
}

export const gapRecord = (diagnostic: LiveGapDiagnostic) => ({
  level: 30,
  msg: 'Slack history',
  stage: 'slack-history',
  code: 'live-gap-opened',
  ...diagnostic,
});
