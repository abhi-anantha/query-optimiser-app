import type { TrendByBucketRow } from "../types/overview";

const DAY = 86_400_000;

export interface DailySpend {
  day: string;
  total: number;
  spike: { baseline: number; driver: string } | null;
}

/** Compare whole UTC days with the last seven calendar days; require at least three observed days. */
export function dailySpikes(rows: TrendByBucketRow[], from: string, to: string, now = Date.now()): DailySpend[] {
  const start = Date.parse(from);
  const end = Math.min(Date.parse(to), now);
  const days = new Map<number, Map<string, number>>();
  for (const row of rows) {
    const day = Date.parse(row.day);
    if (!Number.isFinite(day) || day < start || day + DAY > end || !Number.isFinite(row.estimatedCostUsd)) continue;
    const values = days.get(day) ?? new Map<string, number>();
    values.set(row.bucketName, (values.get(row.bucketName) ?? 0) + row.estimatedCostUsd);
    days.set(day, values);
  }
  const history: { time: number; amounts: Map<string, number>; total: number }[] = [];
  return [...days].sort(([a], [b]) => a - b).map(([time, amounts]) => {
    while (history.length && history[0].time < time - 7 * DAY) history.shift();
    const total = [...amounts.values()].reduce((a, b) => a + b, 0);
    const baseline = history.reduce((sum, item) => sum + item.total, 0) / history.length;
    let spike: DailySpend["spike"] = null;
    if (history.length >= 3 && baseline > 0 && total > 2 * baseline) {
      let largest = -Infinity;
      let driver = "";
      for (const [name, cost] of amounts) {
        const before = history.reduce((sum, item) => sum + (item.amounts.get(name) ?? 0), 0) / history.length;
        if (cost - before > largest) { largest = cost - before; driver = name; }
      }
      spike = { baseline, driver };
    }
    history.push({ time, total, amounts });
    return { day: new Date(time).toISOString().slice(0, 10), total, spike };
  });
}
