// XuShuxi — recent personal benchmarks for measured CFOP segments and cases.
import { baselineTime, summarizeRecordedSolve, type SolveSegment } from './solveAnalysis.ts';
import type { Result } from './training.ts';

export type SegmentBenchmarkResult = {
  expectedMs: number;
  deltaMs: number;
  basis: 'case' | 'stage';
  basisLabel: string;
  caseSamples: number;
  rawCaseMs: number | null;
  stagePriorMs: number;
};

const stages = ['Cross', 'F2L', 'OLL', 'PLL', 'AUF'] as const;
type Stage = typeof stages[number];
type BenchmarkSegment = Pick<SolveSegment, 'label' | 'total' | 'imputedTotal' | 'to' | 'from' | 'caseInfo' | 'sharedWith'>;

export type StageBenchmarkData = {
  ready: boolean;
  solveCount: number;
  caseSolveCount: number;
  stageAvg: Record<Stage, number | null>;
  scale: Record<Stage, number>;
  caseStats: Record<string, { mean: number; samples: number }>;
};
export type PersonalStageBenchmark = StageBenchmarkData & {
  evaluate: (segment: BenchmarkSegment) => SegmentBenchmarkResult | null;
};

type Sample = { stage: Stage; ms: number; caseKey: string | null };
const sampleCache = new WeakMap<Result, Sample[]>();
const benchmarkCache = new WeakMap<readonly Result[], Map<string, PersonalStageBenchmark>>();
const priorWeight = 2;

function stageFor(label: string): Stage | undefined {
  return label.startsWith('F2L · ') ? 'F2L' : stages.find(stage => stage === label);
}

function trimmedMean(values: number[]): number | null {
  const count = values.length;
  if (!count) return null;
  const trim = count >= 10 ? Math.floor(count * 0.05) : 0;
  if (trim) values.sort((a, b) => a - b);
  let total = 0;
  for (let i = trim; i < count - trim; i++) total += values[i];
  return total / (count - 2 * trim);
}

function samplesFor(record: Result): Sample[] {
  const cached = sampleCache.get(record);
  if (cached) return cached;
  const { segments } = summarizeRecordedSolve(record);
  const samples: Sample[] = [];
  for (const segment of segments) {
    const stage = stageFor(segment.label);
    const ms = segment.total ?? segment.imputedTotal;
    if (!stage || ms === null || !Number.isFinite(ms) || ms <= 0) continue;
    const info = segment.caseInfo;
    samples.push({ stage, ms, caseKey: info ? `${info.stage}|${info.id}` : null });
  }
  // Cache timings and case keys without retaining the replay frames and pose data.
  sampleCache.set(record, samples);
  return samples;
}

export function buildPersonalStageBenchmark(
  history: readonly Result[],
  options?: { excludeId?: string; beforeDate?: number; stageWindow?: number; caseWindow?: number },
): PersonalStageBenchmark {
  const { excludeId, beforeDate } = options ?? {};
  const stageWindow = Math.max(0, Math.trunc(options?.stageWindow ?? 100) || 0);
  const caseWindow = Math.max(0, Math.trunc(options?.caseWindow ?? 250) || 0);
  const key = JSON.stringify([excludeId, beforeDate?.toString(), stageWindow, caseWindow]);
  let benchmarks = benchmarkCache.get(history);
  if (!benchmarks) benchmarkCache.set(history, benchmarks = new Map());
  const cached = benchmarks.get(key);
  if (cached) return cached;

  const solves = history.filter(record => record.source === 'gan' && record.achieved === 'Full' &&
    record.id !== excludeId && (beforeDate === undefined || record.date < beforeDate)).sort((a, b) => a.date - b.date);
  const solveCount = Math.min(stageWindow, solves.length);
  const caseSolveCount = Math.min(caseWindow, solves.length);
  const stageStart = solves.length - solveCount;
  const caseStart = solves.length - caseSolveCount;
  const recent: Record<Stage, number[]> = { Cross: [], F2L: [], OLL: [], PLL: [], AUF: [] };
  const caseStages: Record<Stage, number[]> = { Cross: [], F2L: [], OLL: [], PLL: [], AUF: [] };
  const caseValues = new Map<string, number[]>();

  for (let i = Math.min(stageStart, caseStart); i < solves.length; i++) {
    for (const { stage, ms, caseKey } of samplesFor(solves[i])) {
      if (i >= stageStart) recent[stage].push(ms);
      if (i < caseStart) continue;
      caseStages[stage].push(ms);
      if (caseKey !== null) {
        const values = caseValues.get(caseKey);
        if (values) values.push(ms);
        else caseValues.set(caseKey, [ms]);
      }
    }
  }

  const stageAvg = {} as PersonalStageBenchmark['stageAvg'];
  const scale = {} as Record<Stage, number>;
  for (const stage of stages) {
    const avg = stageAvg[stage] = trimmedMean(recent[stage]);
    const caseStageAvg = trimmedMean(caseStages[stage]);
    // Calibrate the longer case window to the current pace for each stage.
    scale[stage] = avg !== null && caseStageAvg !== null ? Math.min(1.2, Math.max(0.8, avg / caseStageAvg)) : 1;
  }
  const caseStats: StageBenchmarkData['caseStats'] = Object.create(null);
  for (const [caseKey, values] of caseValues) {
    caseStats[caseKey] = { mean: trimmedMean(values)!, samples: values.length };
  }

  const benchmark = hydrateStageBenchmark({ ready: solveCount >= 10, solveCount, caseSolveCount, stageAvg, scale, caseStats });
  benchmarks.set(key, benchmark);
  return benchmark;
}

export function hydrateStageBenchmark(data: StageBenchmarkData): PersonalStageBenchmark {
  const { ready, stageAvg, scale, caseStats } = data;
  return {
    ...data,
    evaluate(segment) {
      if (!ready) return null;
      const stage = stageFor(segment.label);
      const actual = segment.sharedWith ? 0 : segment.total ?? segment.imputedTotal;
      if (!stage || actual === null || !Number.isFinite(actual) || actual < 0 || (actual === 0 && !segment.sharedWith)) return null;
      const prior = stageAvg[stage];
      if (prior === null) return null;

      const info = segment.caseInfo;
      const stats = info && caseStats[`${info.stage}|${info.id}`];
      // Use the same sub-millisecond grid for predictions and totals so the deltas add exactly.
      if (info && stats) {
        const rawCaseMs = stats.mean * scale[stage];
        const caseSamples = stats.samples;
        const expectedMs = baselineTime((caseSamples * rawCaseMs + priorWeight * prior) / (caseSamples + priorWeight));
        const basisLabel = info.id.startsWith('F2L-trapped-') ? info.label : info.id;
        return { expectedMs, deltaMs: baselineTime(actual) - expectedMs, basis: 'case', basisLabel, caseSamples, rawCaseMs, stagePriorMs: prior };
      }
      const expectedMs = baselineTime(prior);
      return { expectedMs, deltaMs: baselineTime(actual) - expectedMs, basis: 'stage', basisLabel: stage,
        caseSamples: 0, rawCaseMs: null, stagePriorMs: prior };
    },
  };
}
