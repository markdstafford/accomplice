// Opt-in Node preload for the emitted Slack history fixture. It observes the
// writer thread without changing the transaction, job, or admission policy.
import { appendFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { workerData } from 'node:worker_threads';

const output = process.env.ACCOMPLICE_IMPORT_PAGE_PROFILE;
if (
  output &&
  workerData?.slackHistoryTestSpeed &&
  workerData.slackHistoryPort
) {
  if (!isAbsolute(output)) throw new Error('Expected an absolute profile path');
  const { ApplicationDatabase } = await import('@accomplice/store');
  const { SlackSession } = await import('@accomplice/source-slack');
  const transaction = ApplicationDatabase.prototype.transaction;
  const afterCommit = SlackSession.prototype.afterCommit;
  const pages = [];
  let active;

  SlackSession.prototype.afterCommit = function (tx, event) {
    if (active && event.code === 'page-committed')
      active.page = { method: event.method, rows: event.rows };
    return afterCommit.call(this, tx, event);
  };

  ApplicationDatabase.prototype.transaction = function (fn) {
    const previous = active;
    const sample = {};
    active = sample;
    const start = process.threadCpuUsage();
    try {
      const result = transaction.call(this, fn);
      if (sample.page) {
        const { user, system } = process.threadCpuUsage(start);
        pages.push({ ...sample.page, cpuMs: (user + system) / 1000 });
      }
      return result;
    } finally {
      active = previous;
    }
  };

  // Write only on graceful exit, outside the timed work. A deliberately
  // crashed worker's incomplete import is not part of the sample.
  process.once('exit', () => {
    if (pages.length)
      appendFileSync(
        output,
        JSON.stringify({ usesPermit: !!workerData.publicationGate, pages }) +
          '\n',
        { mode: 0o600 },
      );
  });
}
