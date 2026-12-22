import { afterEach, describe, expect, it, vi } from 'vitest';
import { seal, unseal } from '../sealed-cookie.js';

describe('sealed cookies', () => {
  afterEach(() => vi.useRealTimers());

  it('returns what was sealed', () => {
    expect(unseal('a', seal('a', { x: 1 }, 60))).toEqual({ x: 1 });
  });
  it('rejects expired values', () => {
    vi.useFakeTimers();
    const value = seal('a', { x: 1 }, 60);
    vi.advanceTimersByTime(61_000);
    expect(unseal('a', value)).toBeNull();
  });
  it('rejects tampering, other cookie names and junk', () => {
    const value = seal('a', { x: 1 }, 60);
    const raw = Buffer.from(value, 'base64url');
    raw[raw.length - 1]! ^= 1;
    expect(unseal('a', raw.toString('base64url'))).toBeNull();
    expect(unseal('b', value)).toBeNull();
    expect(unseal('a', 'junk')).toBeNull();
    expect(unseal('a', undefined)).toBeNull();
  });
});
