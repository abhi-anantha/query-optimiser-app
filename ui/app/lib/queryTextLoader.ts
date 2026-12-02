import { useCallback, useEffect, useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import type { QueryTextByKeyItem, QueryTextByKeyResult } from "../types/queriesBilled";

// R7b-2 round 2 — the full text behind a Queries row (api/queryTextByKey), loaded when its
// Evidence entry is expanded. Requests made in the same tick are batched into one call per
// window (at most MAX_KEYS keys, the function's own limit), and each key's result is cached
// for the session; a failed key is dropped from the cache so it can be retried.

const MAX_KEYS = 25;

type Item = QueryTextByKeyItem | null;

const cache = new Map<string, Promise<Item>>();
interface Waiter {
  resolve: (item: Item) => void;
  reject: (error: Error) => void;
}
const queues = new Map<string, Map<string, Waiter[]>>();

function windowKey(from: string, to: string): string {
  return `${from}|${to}`;
}

async function flush(from: string, to: string) {
  const wk = windowKey(from, to);
  const queue = queues.get(wk);
  queues.delete(wk);
  if (!queue) return;
  const keys = [...queue.keys()];
  for (let i = 0; i < keys.length; i += MAX_KEYS) {
    const batch = keys.slice(i, i + MAX_KEYS);
    try {
      const response = await functions.call("queryTextByKey", { data: { from, to, keys: batch } });
      const result = (await response.json()) as QueryTextByKeyResult;
      const byKey = new Map((result?.items ?? []).map((item) => [item.textKey, item]));
      for (const key of batch) for (const waiter of queue.get(key) ?? []) waiter.resolve(byKey.get(key) ?? null);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      for (const key of batch) {
        cache.delete(`${wk}|${key}`);
        for (const waiter of queue.get(key) ?? []) waiter.reject(error);
      }
    }
  }
}

/** The full text and real-query candidates of one `textKey` (null: not found). */
export function loadQueryText(from: string, to: string, textKey: string): Promise<Item> {
  const wk = windowKey(from, to);
  const cacheKey = `${wk}|${textKey}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const promise = new Promise<Item>((resolve, reject) => {
    let queue = queues.get(wk);
    if (!queue) {
      queue = new Map();
      queues.set(wk, queue);
      window.setTimeout(() => void flush(from, to), 0);
    }
    const waiters = queue.get(textKey) ?? [];
    waiters.push({ resolve, reject });
    queue.set(textKey, waiters);
  });
  cache.set(cacheKey, promise);
  return promise;
}

export interface QueryTextState {
  status: "idle" | "loading" | "success" | "error";
  item: Item;
  error: Error | null;
  retry: () => void;
}

/** The full text of `textKey` while `enabled` (an expanded Evidence entry). */
export function useQueryText(from: string, to: string, textKey: string, enabled: boolean): QueryTextState {
  const [state, setState] = useState<Omit<QueryTextState, "retry">>({ status: "idle", item: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState((prev) => (prev.status === "success" ? prev : { status: "loading", item: null, error: null }));
    loadQueryText(from, to, textKey).then(
      (item) => live && setState({ status: "success", item, error: null }),
      (error: Error) => live && setState({ status: "error", item: null, error })
    );
    return () => {
      live = false;
    };
  }, [from, to, textKey, enabled, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
