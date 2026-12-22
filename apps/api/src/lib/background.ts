import { waitUntil } from '@vercel/functions';

/** True when running as a Vercel Function, where no process stays alive between requests. */
export const isServerless = (): boolean => process.env['VERCEL'] === '1';

/**
 * Lets work outlive the response that started it. A serverless instance can be
 * frozen as soon as it has responded, so the platform must know about the
 * promise. On a long-running server this changes nothing.
 */
export function runInBackground(work: Promise<unknown>): void {
  const settled = work.catch(() => {});
  if (isServerless()) waitUntil(settled);
}
