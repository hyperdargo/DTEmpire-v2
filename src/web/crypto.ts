import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export interface WebKeys { tokens: Buffer; state: Buffer; csrf: Buffer }

/** One secret, separate keys per purpose, so output of one can never be used as another. */
export function deriveKeys(secret: string): WebKeys {
  const derive = (purpose: string) => Buffer.from(hkdfSync('sha256', secret, 'dtempire-web-v1', purpose, 32));
  return { tokens: derive('discord-tokens'), state: derive('oauth-state'), csrf: derive('csrf') };
}

export const randomToken = (): string => randomBytes(32).toString('base64url');
export const sha256 = (value: string, encoding: 'hex' | 'base64' | 'base64url' = 'hex'): string => createHash('sha256').update(value).digest(encoding);

/** AES-256-GCM. `context` is authenticated, so a value copied to another row or purpose fails to open. */
export function seal(key: Buffer, value: unknown, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** Undefined for anything that was changed, truncated or sealed with another key. */
export function open(key: Buffer, sealed: string, context: string): unknown {
  const data = Buffer.from(sealed, 'base64url');
  if (data.length < 29) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')) as unknown;
  } catch { return undefined; }
}

/** Derived from the raw session id, which only the cookie holds: a database leak does not reveal it. */
export const csrfTokenFor = (key: Buffer, sessionId: string): string => createHmac('sha256', key).update(sessionId).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
