import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/index.js';
import { cleanDatabase, createTestServer, destroyTestServer } from '../../test-utils/test-server.js';
import { limitAuthAttempts, networkOf } from '../../lib/auth-throttle.js';

let app: FastifyInstance;
let prisma: PrismaClient;
const email = 'someone@example.com';
const password = 'a-long-password-1';

const post = (url: string, payload: object, remoteAddress = '203.0.113.7') =>
  app.inject({ method: 'POST', url: `/api/v1/auth/${url}`, payload, remoteAddress });
const login = (pw: string, ip?: string) => post('login/email', { email, password: pw }, ip);

beforeAll(async () => { ({ app, prisma } = await createTestServer()); });
afterAll(destroyTestServer);
beforeEach(async () => {
  await cleanDatabase(prisma);
  expect((await post('signup', { email, password, name: 'Someone' })).statusCode).toBe(201);
});

describe('sign-in limits', () => {
  it('stops password guessing, even with the right password, and says when to retry', async () => {
    for (let i = 0; i < 10; i++) expect((await login('wrong')).statusCode).toBe(401);
    const blocked = await login(password);
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // The owner, elsewhere, is not locked out by someone else's guesses.
    expect((await login(password, '198.51.100.9')).statusCode).toBe(200);
  }, 30_000);

  it('starts again after a correct password', async () => {
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 9; i++) expect((await login('wrong')).statusCode).toBe(401);
      expect((await login(password)).statusCode).toBe(200);
    }
  }, 30_000); // password hashing is slow on purpose


  it('limits one network that tries many accounts', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      codes.push((await post('login/email', { email: `user${i}@example.com`, password: 'x' })).statusCode);
    }
    expect(codes.slice(0, 30).every((c) => c === 401)).toBe(true);
    expect(codes[30]).toBe(429);
  });

  it('limits new accounts per network', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) {
      codes.push((await post('signup', { email: `new${i}@example.com`, password, name: 'N' })).statusCode);
    }
    expect(codes).toEqual([...Array(9).fill(201), 429]); // one was used in beforeEach
  });

  it('counts simultaneous attempts exactly and forgets a finished window', async () => {
    const limit = { name: 't', subject: 's', limit: 5, windowSeconds: 60 };
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => limitAuthAttempts([limit])));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    await prisma.authThrottle.updateMany({ data: { reset_at: new Date(Date.now() - 1000) } });
    await expect(limitAuthAttempts([limit])).resolves.toBeUndefined();
  });

  it('stores no address or email', async () => {
    await login('wrong');
    const stored = JSON.stringify(await prisma.authThrottle.findMany());
    expect(stored).not.toContain('example.com');
    expect(stored).not.toContain('203.0.113');
  });

  it('treats one IPv6 network as one visitor', () => {
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe(networkOf('2001:0db8:0001:0002::2'));
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'));
    expect(networkOf('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });
});
