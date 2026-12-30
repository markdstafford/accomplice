import { randomBytes, timingSafeEqual } from 'node:crypto';
import { LOCAL_ACCESS_ITEM, type SecretStore } from '@accomplice/store';

function decode(token: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length === 32 && bytes.toString('base64url') === token)
    return bytes;
}

export async function loadAccessSecret(
  store: SecretStore,
  create = true,
): Promise<Buffer> {
  const existing = await store.get(LOCAL_ACCESS_ITEM);
  if (existing !== undefined) {
    const secret = decode(existing);
    if (!secret) throw new Error('Invalid stored local access credential');
    return secret;
  }
  if (!create) throw new Error('Missing installed local access credential');
  const secret = randomBytes(32);
  await store.set(LOCAL_ACCESS_ITEM, secret.toString('base64url'));
  return secret;
}

export function validBearer(
  header: string | undefined,
  secret: Buffer,
): boolean {
  const match = header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  const candidate = match?.[1] && decode(match[1]);
  return !!candidate && timingSafeEqual(candidate, secret);
}
