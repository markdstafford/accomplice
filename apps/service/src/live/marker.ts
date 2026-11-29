import { marker } from '@accomplice/contract';
import { z } from 'zod';

const payload = z.tuple([
  z.literal(1),
  z.string().min(1).max(128),
  z.int().nonnegative(),
]);
export interface Checkpoint {
  databaseId: string;
  position: number;
}

export function encodeMarker(databaseId: string, position: number) {
  return marker.parse(
    Buffer.from(JSON.stringify([1, databaseId, position])).toString(
      'base64url',
    ),
  );
}

export function decodeMarker(value: string): Checkpoint | undefined {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) return;
    const [, databaseId, position] = payload.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
    if (encodeMarker(databaseId, position) === value)
      return { databaseId, position };
  } catch {
    // Markers are opaque to clients; no input details in errors.
  }
}
