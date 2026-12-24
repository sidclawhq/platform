import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { prisma } from '../db/client.js';
import { AppError } from '../errors.js';

/**
 * Attempt limits for public sign-in routes. The counters live in Postgres
 * because each serverless instance has its own memory: an in-memory limit
 * would multiply with the number of instances.
 */
export interface AuthLimit {
  /** What is limited, such as 'login-ip'. */
  name: string;
  /** Who is limited. Only a hash is stored. */
  subject: string;
  limit: number;
  windowSeconds: number;
}

const keyOf = ({ name, subject }: AuthLimit) =>
  createHash('sha256').update(`${name}\0${subject}`).digest('hex');

/** One IPv6 customer usually holds a whole /64, so limit the network. */
export function networkOf(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}

/** Counts one attempt against every limit. Throws a 429 once one is used up. */
export async function limitAuthAttempts(limits: AuthLimit[]): Promise<void> {
  if (process.env['RATE_LIMIT_ENABLED'] === 'false') return;
  for (const item of limits) {
    // One statement, so simultaneous attempts cannot share a count.
    const [row] = await prisma.$queryRaw<{ count: number; wait: number }[]>`
      INSERT INTO "AuthThrottle" AS t (key, count, reset_at)
      VALUES (${keyOf(item)}, 1, now() + ${item.windowSeconds} * interval '1 second')
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN t.reset_at <= now() THEN 1 ELSE t.count + 1 END,
        reset_at = CASE WHEN t.reset_at <= now() THEN EXCLUDED.reset_at ELSE t.reset_at END
      RETURNING count, greatest(1, ceil(extract(epoch FROM reset_at - now())))::int AS wait
    `;
    if (row!.count > item.limit) {
      throw new AppError('rate_limit_exceeded', 429, 'Too many attempts. Please try again later.', {
        retry_after_seconds: row!.wait,
      });
    }
  }
}

/** Forgets earlier attempts, once the right password was given. */
export async function clearAuthAttempts(limits: AuthLimit[]): Promise<void> {
  await prisma.authThrottle.deleteMany({ where: { key: { in: limits.map(keyOf) } } });
}
