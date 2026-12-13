import { test } from 'vitest';
import { runBrowseScale } from './browse-scale-runner.test-support.js';

test(
  'cold Browse ignores join-heavy unrelated history and reuses a component across three recoveries',
  () => runBrowseScale('join-heavy'),
  130_000,
);
