import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import * as cookie from 'cookie';

/**
 * Short-lived, encrypted, HttpOnly cookies.
 *
 * Holds state that must survive between two requests of the same browser (OAuth
 * handshakes, the one-time onboarding key) without keeping it in process
 * memory. On serverless hosting the second request can reach another instance.
 */

// Without SESSION_SECRET (development and tests only) the key lasts as long as the process.
const fallbackSecret = randomBytes(32).toString('hex');

function encryptionKey(): Buffer {
  const secret = process.env['SESSION_SECRET'] ?? fallbackSecret;
  return createHash('sha256').update(`sealed-cookie:${secret}`).digest();
}

export function seal(name: string, payload: Record<string, unknown>, ttlSeconds: number): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(name)); // a value sealed for one cookie can't be replayed as another
  const body = JSON.stringify({ p: payload, exp: Date.now() + ttlSeconds * 1000 });
  const encrypted = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function unseal<T>(name: string, value: string | undefined): T | null {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    const { p, exp } = JSON.parse(body) as { p: T; exp: number };
    return exp > Date.now() ? p : null;
  } catch {
    return null; // tampered, truncated, or sealed with another secret
  }
}

function serialize(name: string, value: string, maxAge: number): string {
  return cookie.serialize(name, value, {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production' && process.env['SECURE_COOKIES'] !== 'false',
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge,
  });
}

export function sealedCookie(name: string, payload: Record<string, unknown>, ttlSeconds: number): string {
  return serialize(name, seal(name, payload, ttlSeconds), ttlSeconds);
}

export function readSealedCookie<T>(name: string, cookieHeader: string | undefined): T | null {
  return unseal<T>(name, cookie.parse(cookieHeader ?? '')[name]);
}

export function clearedCookie(name: string): string {
  return serialize(name, '', 0);
}
