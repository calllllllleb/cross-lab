// XuShuxi — summaries keep the measured and estimated meanings used by replay.
import { frames, netHtm, slots, type Slot } from './cube.ts';
import { longPauseThresholdMs } from './f2lOriginDrill.ts';
import { analyzeSolve, type SolveSegment } from './solveAnalysis.ts';
import { elapsedLowerBound, estimatedElapsed, questionStart, type Result } from './training.ts';

export const cfopPhaseColors: Record<string, string> = {
  Cross: '#2563eb', F2L: '#15803d', OLL: '#d97706', PLL: '#7c3aed', AUF: '#64748b',
};

export function cfopRatioBuckets(analysis: { segments: readonly SolveSegment[] }) {
  const groups = new Map<string, number>();
  for (const seg of analysis.segments) {
    const key = seg.label.startsWith('F2L') ? 'F2L' : seg.label;
    const ms = seg.total ?? seg.imputedTotal ?? seg.totalLowerBound ?? 0;
    if (ms > 0) groups.set(key, (groups.get(key) ?? 0) + ms);
  }
  const sum = [...groups.values()].reduce((a, b) => a + b, 0);
  return [...groups.entries()].map(([label, ms]) => ({
    label, ms, pct: Math.max(2, Math.round((ms / sum) * 100)),
    color: cfopPhaseColors[label] ?? '#94a3b8',
  }));
}

export type TrendMetrics = {
  elapsedMs: number; htm: number; replaySteps: number; tps: number;
  pureTps: number | null; longPauseMs: number; crossToF2l1Ms: number | null;
  crossMs: number | null; f2lMs: number | null; ollMs: number | null; pllMs: number | null;
  aufMs: number | null; slowestF2lSlot: Slot | null;
};

type RecordMetrics = {
  elapsedMs: number | null; lowerBoundMs: number | null; htm: number; rawSteps: number;
  cfop: { buckets: ReturnType<typeof cfopRatioBuckets>; tps: number | null; steps: number } | null;
  trend: TrendMetrics | null;
};

export type HistorySummary = Omit<Result, 'moves' | 'poseSamples'> & { metrics: RecordMetrics };
export type HistoryEntry = HistorySummary | Result;
export type HistoryPointer = Pick<Result, 'id' | 'date'>;

const cache = new WeakMap<Result, RecordMetrics>();

export function rememberHistoryMetrics(record: Result, metrics: RecordMetrics) {
  cache.set(record, metrics);
}

export function historyMetrics(record: HistoryEntry): RecordMetrics {
  if ('metrics' in record) return record.metrics;
  const cached = cache.get(record);
  if (cached) return cached;
  const elapsedMs = record.elapsedMs ?? estimatedElapsed(record)?.ms ?? null;
  const moves = record.moves.map(entry => entry.move);
  const metrics: RecordMetrics = {
    elapsedMs, lowerBoundMs: elapsedLowerBound(record), htm: netHtm(moves), rawSteps: moves.length,
    cfop: null, trend: null,
  };
  if (record.question.mode === 'Full' && record.achieved === 'Full') {
    const analysis = analyzeSolve(record, frames(questionStart(record.question), moves), { summaryOnly: true });
    metrics.cfop = {
      buckets: cfopRatioBuckets(analysis), tps: analysis.timings.tps ?? analysis.timings.estimatedTps,
      steps: analysis.moves.length,
    };
    if (elapsedMs !== null && Number.isFinite(elapsedMs) && elapsedMs > 0 && Number.isFinite(record.date)) {
      const { steps, segments } = analysis;
      const pairs = segments.flatMap(segment => {
        const slot = slots.find(slot => segment.label === 'F2L · ' + slot);
        return slot && segment.to > segment.from ? [{ ...segment, slot }] : [];
      });
      const cross = segments.find(segment => segment.label === 'Cross');
      const sumTimes = (rows: readonly SolveSegment[]) => {
        if (!segments.length) return null;
        let ms = 0;
        for (const row of rows) {
          if (row.from === row.to) continue;
          if (row.total === null || !Number.isFinite(row.total) || row.total < 0) return null;
          ms += row.total;
        }
        return ms;
      };
      const phase = (label: string) => sumTimes(segments.filter(segment => segment.label === label));
      let longPauseMs = 0, flowingMs = 0, flowingSteps = 0;
      for (const step of steps) {
        const ms = step.interval?.ms;
        if (ms === undefined) continue;
        if (ms >= longPauseThresholdMs) longPauseMs += ms;
        else { flowingMs += ms; flowingSteps++; }
      }
      const slowest = pairs.reduce<typeof pairs[number] | null>((best, pair) =>
        pair.total !== null && Number.isFinite(pair.total) && pair.total >= 0 && (!best || pair.total > best.total!)
          ? pair : best, null);
      metrics.trend = {
        elapsedMs, htm: metrics.htm, replaySteps: steps.length, tps: metrics.htm * 1000 / elapsedMs,
        pureTps: flowingMs > 0 ? flowingSteps * 1000 / flowingMs : null, longPauseMs,
        crossToF2l1Ms: cross && cross.to > cross.from && pairs[0] ? pairs[0].observation : null,
        crossMs: phase('Cross'), f2lMs: sumTimes(pairs), ollMs: phase('OLL'), pllMs: phase('PLL'), aufMs: phase('AUF'),
        slowestF2lSlot: slowest?.slot ?? null,
      };
    }
  }
  cache.set(record, metrics);
  return metrics;
}

export function summarizeHistoryEntry(record: Result): HistorySummary {
  // Keep only identifying metadata and derived values in the list response.
  return {
    id: record.id, date: record.date, source: record.source, achieved: record.achieved, qtm: record.qtm,
    question: { ...record.question, scramble: [], facelets: undefined, suggestedScramble: undefined },
    elapsedMs: record.elapsedMs, observationMs: record.observationMs, reference: record.reference,
    metrics: historyMetrics(record),
  };
}
