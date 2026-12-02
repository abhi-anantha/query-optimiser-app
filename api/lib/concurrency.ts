// Extracted from api/lib/documentCostCensus.ts (Phase 22) so this same, real, live-
// tested concurrency limiter can be reused wherever this app batches multiple real DQL
// calls, instead of a raw Promise.all over every item.
//
// Real, confirmed platform constraint (live test, Phase 22): firing many `runDql` calls
// via a flat, unbounded Promise.all triggered a real, distinct failure mode —
// `ApiGatewayError: Too many parallel requests per user` — a per-user concurrent-request
// ceiling on this platform, unrelated to the DQL engine's own row-count/lookup-crash
// behavior documented elsewhere in this app. MAX_CONCURRENT_QUERIES below is a
// conservative value confirmed working live for a 93-document, ~100-batch real run —
// not derived from a documented platform limit (none was found), so treat it as an
// empirical floor, not a guaranteed ceiling, if a caller is ever pointed at a much
// larger real batch count.
export const MAX_CONCURRENT_QUERIES = 1;

export async function runWithConcurrencyLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length) as R[];
  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await task(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

/** Q20-P — a shared limiter for calls issued from many independent places at once (e.g.
 * every finding-type function's document fetches during one Asset Workspace request),
 * where a per-call-site `runWithConcurrencyLimit` cannot bound the combined total. */
export function createConcurrencyLimiter(limit: number): <R>(task: () => Promise<R>) => Promise<R> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<R>(task: () => Promise<R>): Promise<R> {
    // A finishing task hands its slot straight to the next waiter (active unchanged),
    // so a newly arriving caller can never squeeze in between and exceed the limit.
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}
