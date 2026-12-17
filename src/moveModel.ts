// XuShuxi — learn personal timing from clean device-clock transitions.
import { extractMoveSamples, type SolvePhase } from './solveFeatures.ts';
import type { Result } from './training.ts';

export type MoveModelTier =
  | 'bigram-phase' | 'bigram' | 'move-phase' | 'move' | 'phase'
  | 'boundary-phase-rot' | 'boundary-phase' | 'boundary' | 'global';
export type MoveRole = 'intra' | 'boundary';
export type MoveExpectation = {
  role: MoveRole;
  localMove: string;
  prevLocalMove: string | null;
  hasRotation: boolean;
  expectedMs: number;
  fastMs: number;
  slowMs: number;
  p90Ms: number;
  excessMs: number;
  meanMs: number;
  meanDeltaMs: number;
  percentile: number;
  samples: number;
  tier: MoveModelTier;
  anomalous: boolean;
};

export type StepExpectationContext = Pick<MoveExpectation, 'role' | 'localMove' | 'prevLocalMove' | 'hasRotation'> & {
  phase: SolvePhase;
  actualMs: number;
};
type Quantiles = { p25: number; p50: number; p75: number; p90: number };
type Bucket = { sorted: readonly number[]; quantiles: Quantiles; mean: number };
export type PersonalMoveModel = {
  ready: boolean;
  trainSolves: number;
  trainSamples: number;
  buckets: ReadonlyMap<string, Bucket>;
};

const sampleCache = new WeakMap<Result, ReturnType<typeof extractMoveSamples>>();
const priorWeight = 8;

// Recorded reviews already extract the same phase and grip features needed for training.
export function cachePersonalMoveSamples(result: Result, steps: NonNullable<Parameters<typeof extractMoveSamples>[1]>) {
  if (!sampleCache.has(result)) sampleCache.set(result, extractMoveSamples(result, steps));
}

// Visit the broadest bucket first so each child can shrink toward its
// already-smoothed parent. Keep recognition gaps separate from execution.
function bucketKeys({ role, phase, localMove, prevLocalMove, hasRotation }: StepExpectationContext) {
  const rot = hasRotation ? 1 : 0;
  if (role === 'boundary') return [
    'boundary', `boundary-phase|${phase}`, `boundary-phase-rot|${phase}|${rot}`,
  ];
  const keys = ['global', `phase|${phase}|${rot}`, `move|${localMove}|${rot}`, `move-phase|${phase}|${localMove}|${rot}`];
  if (prevLocalMove !== null) keys.push(
    `bigram|${prevLocalMove}|${localMove}|${rot}`,
    `bigram-phase|${phase}|${prevLocalMove}|${localMove}|${rot}`,
  );
  return keys;
}

function quantile(sorted: readonly number[], p: number) {
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index), high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}

export function buildPersonalMoveModel(history: readonly Result[],
    options?: { excludeId?: string; maxSolves?: number; beforeDate?: number }): PersonalMoveModel {
  const solves = history.filter(record => record.source === 'gan' && record.achieved === 'Full' &&
    record.id !== options?.excludeId && (options?.beforeDate === undefined || record.date < options.beforeDate))
    .sort((a, b) => b.date - a.date)
    .slice(0, Math.max(0, options?.maxSolves ?? 200));
  const observations = new Map<string, number[]>();
  let trainSolves = 0, trainSamples = 0;
  for (const solve of solves) {
    let samples = sampleCache.get(solve);
    if (samples === undefined) {
      samples = extractMoveSamples(solve);
      sampleCache.set(solve, samples);
    }
    if (samples.length) trainSolves++;
    trainSamples += samples.length;
    for (const sample of samples) {
      for (const key of bucketKeys(sample)) {
        const bucket = observations.get(key);
        if (bucket) bucket.push(sample.actualMs);
        else observations.set(key, [sample.actualMs]);
      }
    }
  }
  const buckets = new Map<string, Bucket>();
  for (const [key, values] of observations) {
    const sorted = values.sort((a, b) => a - b);
    const quantiles = { p25: quantile(sorted, 0.25), p50: quantile(sorted, 0.50),
      p75: quantile(sorted, 0.75), p90: quantile(sorted, 0.90) };
    const mean = sorted.reduce((sum, ms) => sum + ms, 0) / sorted.length;
    buckets.set(key, { sorted, quantiles, mean });
  }
  return { ready: trainSolves >= 10 && trainSamples >= 300, trainSolves, trainSamples, buckets };
}

function rank(sorted: readonly number[], actualMs: number, includeEqual: boolean) {
  let low = 0, high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const value = sorted[middle];
    if (value < actualMs || (includeEqual && value === actualMs)) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function evaluateStepExpectation(model: PersonalMoveModel, ctx: StepExpectationContext): MoveExpectation | null {
  const { role, localMove, prevLocalMove, hasRotation, actualMs } = ctx;
  if (!model.ready || !Number.isFinite(actualMs) || actualMs <= 0) return null;

  let estimate: Quantiles | undefined;
  let meanMs = 0, percentile = 0, samples = 0;
  let tier: MoveModelTier = 'global';
  for (const key of bucketKeys(ctx)) {
    const bucket = model.buckets.get(key);
    if (!bucket) continue;
    const { sorted, quantiles, mean } = bucket;
    samples = sorted.length;
    const weight = estimate ? samples / (samples + priorWeight) : 1;
    meanMs += weight * (mean - meanMs);
    // Tied durations share their midrank. Smooth the empirical rank with the
    // same weight used for the four ordered quantiles.
    const observed = 50 * (rank(sorted, actualMs, false) + rank(sorted, actualMs, true)) / samples;
    percentile += weight * (observed - percentile);
    const prior = estimate ?? quantiles;
    estimate = {
      p25: prior.p25 + weight * (quantiles.p25 - prior.p25),
      p50: prior.p50 + weight * (quantiles.p50 - prior.p50),
      p75: prior.p75 + weight * (quantiles.p75 - prior.p75),
      p90: prior.p90 + weight * (quantiles.p90 - prior.p90),
    };
    tier = key.split('|', 1)[0] as MoveModelTier;
  }
  if (!estimate) return null;
  const { p25: fastMs, p50: expectedMs, p75: slowMs, p90: p90Ms } = estimate;
  const boundary = role === 'boundary';
  const anomalous = actualMs >= Math.max(boundary ? 450 : 220, expectedMs + (boundary ? 220 : 160), p90Ms);
  return { role, localMove, prevLocalMove, hasRotation, expectedMs, fastMs, slowMs, p90Ms,
    excessMs: actualMs - expectedMs, meanMs, meanDeltaMs: actualMs - meanMs, percentile, samples, tier, anomalous };
}
