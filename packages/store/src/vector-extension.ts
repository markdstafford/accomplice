import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';

const require = createRequire(import.meta.url);

/** Resolve the dependency from this package, never a native binary in the data directory. */
export function installedVectorExtensionPath(): string | undefined {
  let installed: string;
  try {
    installed = require.resolve('sqlite-vec');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND')
      return undefined;
    throw error;
  }
  const adapter: unknown = require(installed);
  if (
    !adapter ||
    typeof adapter !== 'object' ||
    !('getLoadablePath' in adapter) ||
    typeof adapter.getLoadablePath !== 'function'
  )
    throw new Error('Invalid sqlite-vec package');
  const path: unknown = adapter.getLoadablePath();
  if (typeof path !== 'string' || !isAbsolute(path))
    throw new Error('Invalid sqlite-vec loadable path');
  return path;
}
