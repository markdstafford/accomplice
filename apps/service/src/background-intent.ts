import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const record = z.strictObject({
  version: z.literal(1),
  intent: z.enum([
    'enabled',
    'maintenance-hold',
    'removal-pending',
    'removed',
    'setup-pending',
  ]),
});
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === 'ENOENT';
export class InvalidBackgroundIntent extends Error {}

// Keep this record in sync with the native app. The native writer renames a
// complete file over the previous record; readers do not take its control lock.
export function readBackgroundIntent(directory: string) {
  try {
    const account = lstatSync(directory);
    const uid = process.geteuid?.();
    if (
      !account.isDirectory() ||
      account.uid !== uid ||
      (account.mode & 0o077) !== 0
    )
      throw new InvalidBackgroundIntent();
    const fd = openSync(
      join(directory, 'background-service.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.uid !== uid || (file.mode & 0o077) !== 0)
        throw new InvalidBackgroundIntent();
      const bytes = Buffer.alloc(513);
      let length = 0;
      while (length < bytes.length) {
        const read = readSync(fd, bytes, length, bytes.length - length, null);
        if (!read) break;
        length += read;
      }
      if (length === bytes.length) throw new InvalidBackgroundIntent();
      const contents = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes.subarray(0, length));
      // JSON.parse otherwise accepts duplicate keys, unlike the native v1 decoder.
      if (contents.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length !== 2)
        throw new InvalidBackgroundIntent();
      return record.parse(JSON.parse(contents)).intent;
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (missing(error)) return 'enabled' as const;
    throw new InvalidBackgroundIntent();
  }
}

export function backgroundWorkAllowed(directory: string): boolean {
  return readBackgroundIntent(directory) === 'enabled';
}
