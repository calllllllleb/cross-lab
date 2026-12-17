// XuShuxi — cached full-solve metrics for interactive ranges and CFOP charts.
import { historyMetrics, type HistoryEntry, type TrendMetrics } from './historySummary.ts';
import type { Input, Result } from './training.ts';
import { sessionGapMs } from './trends.ts';

export type TrendSolvePoint<T extends HistoryEntry = Result> = TrendMetrics & {
  index: number;
  number: number;
  record: T;
  date: number;
};

export type TrendRangeStats = {
  count: number;
  medianMs: number;
  avgMs: number;
  p25Ms: number;
  p75Ms: number;
  p90Ms: number;
  pureTpsAvg: number | null;
  longPauseAvgMs: number;
  crossToF2l1AvgMs: number | null;
  crossAvgMs: number | null;
  f2lAvgMs: number | null;
  ollAvgMs: number | null;
  pllAvgMs: number | null;
};

export type CfopStackedPoint = {
  key: string;
  label: string;
  subtitle: string;
  count: number;
  Cross: number;
  F2L: number;
  OLL: number;
  PLL: number;
  total: number;
};

type GroupMode = 'session' | 'day';
const seriesCache = new WeakMap<readonly HistoryEntry[], Map<Input | undefined, TrendSolvePoint<HistoryEntry>[]>>();
const rangeCache = new WeakMap<readonly TrendSolvePoint<HistoryEntry>[], TrendRangeStats>();
const stackedCache = new WeakMap<readonly TrendSolvePoint<HistoryEntry>[], Map<GroupMode, CfopStackedPoint[]>>();

export function buildTrendSolveSeries<T extends HistoryEntry>(history: readonly T[], source?: Input): TrendSolvePoint<T>[] {
  let bySource = seriesCache.get(history);
  if (!bySource) seriesCache.set(history, bySource = new Map());
  // Entries in the cache belong to this exact history snapshot.
  const cached = bySource.get(source) as TrendSolvePoint<T>[] | undefined;
  if (cached) return cached;
  const points = history.flatMap(record => {
    if (source !== undefined && record.source !== source) return [];
    const metrics = historyMetrics(record).trend;
    return metrics ? [{ ...metrics, record, date: record.date }] : [];
  }).sort((a, b) => a.date - b.date).map((point, index) => ({ ...point, index, number: index + 1 }));
  bySource.set(source, points);
  return points;
}

function mean(points: readonly TrendSolvePoint<HistoryEntry>[], metric: keyof TrendSolvePoint) {
  let sum = 0, count = 0;
  for (const point of points) {
    const value = point[metric];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    sum += value;
    count++;
  }
  return count ? sum / count : null;
}

export function summarizeTrendRange(points: readonly TrendSolvePoint<HistoryEntry>[]): TrendRangeStats | null {
  if (!points.length) return null;
  const cached = rangeCache.get(points);
  if (cached) return cached;
  const times = points.map(point => point.elapsedMs).sort((a, b) => a - b);
  // Interpolate between adjacent observations, as in the session report.
  function percentile(p: number) {
    const index = (times.length - 1) * p;
    const low = Math.floor(index);
    return times[low] + (times[Math.ceil(index)] - times[low]) * (index - low);
  }
  const stats: TrendRangeStats = {
    count: points.length, medianMs: percentile(0.5), avgMs: mean(points, 'elapsedMs')!,
    p25Ms: percentile(0.25), p75Ms: percentile(0.75), p90Ms: percentile(0.9),
    pureTpsAvg: mean(points, 'pureTps'), longPauseAvgMs: mean(points, 'longPauseMs')!,
    crossToF2l1AvgMs: mean(points, 'crossToF2l1Ms'), crossAvgMs: mean(points, 'crossMs'),
    f2lAvgMs: mean(points, 'f2lMs'), ollAvgMs: mean(points, 'ollMs'), pllAvgMs: mean(points, 'pllMs'),
  };
  rangeCache.set(points, stats);
  return stats;
}

const dayFormat = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' });

export function trendGroupStarts(points: readonly TrendSolvePoint<HistoryEntry>[], mode: GroupMode): number[] {
  if (!points.length) return [];
  const starts = [0];
  let day = mode === 'day' ? dayFormat.format(points[0].date) : '';
  for (let i = 1; i < points.length; i++) {
    if (mode === 'session') {
      if (points[i].date - points[i - 1].date > sessionGapMs) starts.push(i);
    } else {
      const nextDay = dayFormat.format(points[i].date);
      if (nextDay !== day) starts.push(i);
      day = nextDay;
    }
  }
  return starts;
}

export function buildCfopStackedSeries(
  points: readonly TrendSolvePoint<HistoryEntry>[], mode: GroupMode, limit = Infinity,
): CfopStackedPoint[] {
  const maxGroups = Math.floor(limit);
  if (!(maxGroups > 0)) return [];
  let byMode = stackedCache.get(points);
  if (!byMode) stackedCache.set(points, byMode = new Map());
  let stacked = byMode.get(mode);
  if (!stacked) {
    const starts = trendGroupStarts(points, mode);
    stacked = starts.flatMap((start, i) => {
      const group = points.slice(start, starts[i + 1]);
      // Each bar uses the same solves for all four phases. Known skips add zero.
      const complete = group.filter(point => [point.crossMs, point.f2lMs, point.ollMs, point.pllMs]
        .every(ms => ms !== null && Number.isFinite(ms)));
      if (!complete.length) return [];
      const Cross = mean(complete, 'crossMs')!, F2L = mean(complete, 'f2lMs')!;
      const OLL = mean(complete, 'ollMs')!, PLL = mean(complete, 'pllMs')!;
      const date = dayFormat.format(group[0].date);
      const label = mode === 'session' ? `R${i + 1}` : date.slice(5);
      const key = mode === 'session' ? `${label}:${group[0].date}` : date;
      const subtitle = `${date} · ${complete.length}/${group.length} 把有完整 CFOP 分段`;
      return [{ key, label, subtitle, count: complete.length, Cross, F2L, OLL, PLL, total: Cross + F2L + OLL + PLL }];
    });
    byMode.set(mode, stacked);
  }
  return maxGroups < stacked.length ? stacked.slice(-maxGroups) : stacked;
}
