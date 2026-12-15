import { test } from 'vitest';
import { runBrowseScale } from './browse-scale-runner.test-support.js';

test(
  'cold directory, All and both exact previews pass the large historical component gate',
  () => runBrowseScale('large'),
  330_000,
);
