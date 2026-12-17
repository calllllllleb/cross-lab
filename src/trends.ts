// XuShuxi — historical full solves, using the same timing and phase rules as replay.
import { frames, netHtm } from './cube.ts';
import { analyzeSolve, type SolveSegment } from './solveAnalysis.ts';
import type { HistoryEntry } from './historySummary.ts';
import { effectiveElapsedMs, questionStart, type Input, type Result } from './training.ts';

export const trendMetrics = {
  elapsed: '还原用时', moves: '步数 (HTM)', inspection: '首步前观察',
  Cross: 'Cross 用时', F2L: 'F2L 用时', OLL: 'OLL 用时', PLL: 'PLL 用时', AUF: 'AUF 用时',
} as const;
export type TrendMetric = keyof typeof trendMetrics;
export type TrendPoint<T extends HistoryEntry = Result> = { record: T; number: number; value: number | null; ao5: number | null; ao12: number | null };
export type DailyTrendPoint<T extends HistoryEntry = Result> = {
  day: string; label: string; count: number; records: T[]; bestRecord: T;
  avg: number | null; best: number | null; ao5: number | null; ao12: number | null;
  latestAo5: number | null; latestAo12: number | null;
};
export const sessionGapMs = 30 * 60 * 1000;
export type SessionTrendPoint<T extends HistoryEntry = Result> = {
  id: string; number: number; label: string; startAt: number; endAt: number;
  count: number; records: T[]; bestRecord: T;
  avg: number | null; best: number | null; ao5: number | null; ao12: number | null;
  latestAo5: number | null; latestAo12: number | null;
};
export type SolveAverages = { ao5: number | null; ao12: number | null };

// Retain only the timing segments needed by the stage metrics.
const phaseSegments = new WeakMap<Result, SolveSegment[]>();

export function fullSolves<T extends HistoryEntry>(history: readonly T[], source: Input) {
  return history.filter(r => r.question.mode === 'Full' && r.achieved === 'Full' && r.source === source)
    .sort((a, b) => a.date - b.date);
}

function measure(record: HistoryEntry, metric: TrendMetric): number | null {
  if ('metrics' in record) {
    const { metrics } = record;
    if (metric === 'moves') return metrics.htm;
    const ms = metric === 'elapsed' ? metrics.elapsedMs : metric === 'inspection' ? record.observationMs
      : metrics.trend?.[({ Cross: 'crossMs', F2L: 'f2lMs', OLL: 'ollMs', PLL: 'pllMs', AUF: 'aufMs' } as const)[metric]];
    return ms != null && Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
  }
  if (metric === 'elapsed' || metric === 'inspection') {
    const time = metric === 'elapsed' ? effectiveElapsedMs(record) : record.observationMs;
    return time !== null && Number.isFinite(time) && time >= 0 ? time / 1000 : null;
  }
  if (metric === 'moves') return netHtm(record.moves.map(m => m.move));
  let segments = phaseSegments.get(record);
  if (!segments) {
    const moves = record.moves.map(m => m.move);
    segments = analyzeSolve(record, frames(questionStart(record.question), moves)).segments;
    phaseSegments.set(record, segments);
  }
  const relevant = segments.filter(s => s.to > s.from && (metric === 'F2L' ? s.label.startsWith('F2L') : s.label === metric));
  return relevant.length && relevant.every(s => s.total !== null)
    ? relevant.reduce((sum, stage) => sum + stage.total!, 0) / 1000 : null;
}

function recentValidValues(records: HistoryEntry[], metric: TrendMetric, index: number, size: number) {
  const values: number[] = [];
  for (let i = index; i >= 0 && values.length < size; i--) {
    const value = measure(records[i], metric);
    if (value !== null) values.push(value);
  }
  return values.reverse();
}

function trimmedAverage(values: number[], size: number) {
  if (values.length < size) return null;
  const window = values.slice(-size);
  return (window.reduce((sum, value) => sum + value, 0) - Math.min(...window) - Math.max(...window)) / (size - 2);
}

export function trendPoints<T extends HistoryEntry>(records: T[], metric: TrendMetric, limit: number) {
  const first = Math.max(0, records.length - Math.floor(limit));
  const visible = records.slice(first);
  if (!visible.length) return [];
  const firstValue = measure(visible[0], metric);
  // The first visible solve supplies the 12th value only if it has a measurement.
  const values = recentValidValues(records, metric, first - 1, firstValue === null ? 12 : 11);
  return visible.map((record, i): TrendPoint<T> => {
    const value = i === 0 ? firstValue : measure(record, metric);
    if (value !== null) values.push(value);
    return { record, number: first + i + 1, value,
      ao5: trimmedAverage(values, 5), ao12: trimmedAverage(values, 12) };
  });
}

function localDay(timestamp: number) {
  const date = new Date(timestamp);
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function dailyTrendPoints<T extends HistoryEntry>(records: T[], metric: TrendMetric, dayLimit: number): DailyTrendPoint<T>[] {
  const limit = Math.floor(dayLimit);
  if (!(limit > 0)) return [];
  const localDays = records.map(record => localDay(record.date));
  const days = [...new Set(localDays)].sort().slice(-limit);
  const groups = new Map<string, TrendPoint<T>[]>(days.map(day => [day, []]));
  const first = localDays.findIndex(day => groups.has(day));
  if (first < 0) return [];

  // Reuse the rolling windows with the necessary valid solves from earlier days.
  for (const point of trendPoints(records, metric, records.length - first)) {
    groups.get(localDays[point.number - 1])?.push(point);
  }

  return [...groups].map(([day, points]) => ({ day, label: day.slice(5), ...summarizeTrendGroup(points) }));
}

function summarizeTrendGroup<T extends HistoryEntry>(points: TrendPoint<T>[]) {
  const latest = points.at(-1)!;
  let bestRecord = latest.record;
  let sum = 0, valid = 0;
  let best: number | null = null, ao5: number | null = null, ao12: number | null = null;
  for (const point of points) {
    if (point.value === null) continue;
    sum += point.value;
    valid++;
    if (best === null || point.value < best) {
      best = point.value;
      bestRecord = point.record;
    }
    if (point.ao5 !== null && (ao5 === null || point.ao5 < ao5)) ao5 = point.ao5;
    if (point.ao12 !== null && (ao12 === null || point.ao12 < ao12)) ao12 = point.ao12;
  }
  return { count: points.length, records: points.map(point => point.record), bestRecord,
    avg: valid ? sum / valid : null, best, ao5, ao12, latestAo5: latest.ao5, latestAo12: latest.ao12 };
}

export function sessionTrendPoints<T extends HistoryEntry>(
  records: T[], metric: TrendMetric, sessionLimit: number, gapMs = sessionGapMs,
): SessionTrendPoint<T>[] {
  const limit = Math.floor(sessionLimit);
  if (!(limit > 0) || !records.length) return [];

  const starts = [0];
  for (let i = 1; i < records.length; i++) {
    if (records[i].date - records[i - 1].date > gapMs) starts.push(i);
  }
  const first = Math.max(0, starts.length - limit);
  return starts.slice(first).map((start, i) => {
    const number = first + i + 1;
    // A separate series for each visible session keeps prior sessions out of its rolling windows.
    const session = records.slice(start, starts[number] ?? records.length);
    const startAt = session[0].date, endAt = session.at(-1)!.date;
    return { id: `${number}:${startAt}`, number, label: `#${number}`, startAt, endAt,
      ...summarizeTrendGroup(trendPoints(session, metric, session.length)) };
  });
}

export function solveAverages(history: HistoryEntry[], target: HistoryEntry): SolveAverages {
  if (target.question.mode !== 'Full' || target.achieved !== 'Full') return { ao5: null, ao12: null };
  const records = fullSolves(history, target.source);
  let index = records.findIndex(record => record.id === target.id);
  if (index < 0) {
    // Insert after existing records with the same timestamp, preserving their order.
    index = records.findLastIndex(record => record.date <= target.date) + 1;
    records.splice(index, 0, target);
  }
  const values = recentValidValues(records, 'elapsed', index, 12);
  return { ao5: trimmedAverage(values, 5), ao12: trimmedAverage(values, 12) };
}
