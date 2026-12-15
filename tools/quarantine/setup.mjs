import { beforeEach } from 'vitest';
import { registry } from './registry.mjs';

const entries = registry(process.cwd());
beforeEach((ctx) => {
  const match = entries.find(
    (e) => e.file === ctx.task.file.name && e.name === ctx.task.fullTestName,
  );
  if (match)
    ctx.skip('Quarantined until ' + match.until + ' in #' + match.issue);
});
