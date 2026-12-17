// XuShuxi — compare measured CFOP stages with personal case timings.
import { frames } from './cube.ts';
import { analyzeSolve, type SegmentCaseInfo, type SolveSegment } from './solveAnalysis.ts';
import { questionStart, type Result } from './training.ts';

const metrics = ['totalMs', 'observationMs', 'operationMs', 'htm'] as const;
type Measures = Record<typeof metrics[number], number>;
type CaseSample = { info: SegmentCaseInfo; measures: Measures };
type Bucket = { samples: number; mean: Measures; median: Measures };
export type CaseDifficultyModel = { trainSolves: number; trainSegments: number; buckets: ReadonlyMap<string, Bucket> };
type Tier = 'stage' | 'case' | 'case-grip';
type ActualTiming = Pick<SolveSegment, 'total' | 'observation' | 'operation'>;
export type CaseDifficultyPrediction = {
  expected: Measures;
  typical: Measures;
  samples: number;
  tier: Tier;
  delta: { totalMs: number | null; observationMs: number | null; operationMs: number | null } | null;
};

const cache = new WeakMap<Result, CaseSample[]>();
const priorWeight = 12;
const emptyMeasures = (): Measures => ({ totalMs: 0, observationMs: 0, operationMs: 0, htm: 0 });

function keys({ stage, id, rearSlot, noRotation }: SegmentCaseInfo): { tier: Tier; key: string }[] {
  const byCase = `${stage}|${id}`;
  const hierarchy: { tier: Tier; key: string }[] = [{ tier: 'stage', key: stage }, { tier: 'case', key: byCase }];
  if (stage === 'F2L' && rearSlot != null && noRotation != null)
    hierarchy.push({ tier: 'case-grip', key: `${byCase}|${Number(rearSlot)}|${Number(noRotation)}` });
  return hierarchy;
}

function samplesFor(result: Result) {
  const previous = cache.get(result);
  if (previous) return previous;
  const states = frames(questionStart(result.question), result.moves.map(move => move.move));
  const { segments, steps } = analyzeSolve(result, states);
  const samples: CaseSample[] = [];
  for (const { caseInfo, from, total, observation, operation, estimatedOperation } of segments) {
    if (!caseInfo || from === 0 || caseInfo.refHtm === null || caseInfo.extraHtm === null ||
        total === null || total <= 0 || observation === null || operation === null || estimatedOperation) continue;
    // Train on measured split timings. Pre-start inspection and imputed
    // segment times do not contribute to the personal reference.
    if (result.moves[steps[from - 1].endIndex].cubeAt == null || result.moves[steps[from].startIndex].cubeAt == null) continue;
    samples.push({ info: caseInfo, measures: { totalMs: total, observationMs: observation,
      operationMs: operation, htm: caseInfo.refHtm + caseInfo.extraHtm } });
  }
  cache.set(result, samples);
  return samples;
}

export function buildCaseDifficultyModel(history: readonly Result[],
    options?: { beforeDate?: number; excludeId?: string; maxSolves?: number }): CaseDifficultyModel {
  const solves = history.filter(record => record.source === 'gan' && record.achieved === 'Full' &&
    record.id !== options?.excludeId && (options?.beforeDate === undefined || record.date < options.beforeDate));
  const selected = options?.maxSolves === undefined ? solves :
    solves.sort((a, b) => b.date - a.date).slice(0, Math.max(0, options.maxSolves));
  const observations = new Map<string, Measures[]>();
  let trainSolves = 0, trainSegments = 0;
  for (const solve of selected) {
    const samples = samplesFor(solve);
    if (samples.length) trainSolves++;
    trainSegments += samples.length;
    for (const { info, measures } of samples) {
      for (const { key } of keys(info)) {
        const values = observations.get(key);
        if (values) values.push(measures);
        else observations.set(key, [measures]);
      }
    }
  }
  const buckets = new Map<string, Bucket>();
  for (const [key, rows] of observations) {
    const mean = emptyMeasures(), median = emptyMeasures();
    for (const metric of metrics) {
      const values = rows.map(row => row[metric]).sort((a, b) => a - b);
      mean[metric] = values.reduce((sum, value) => sum + value, 0) / values.length;
      median[metric] = (values[values.length >> 1] + values[(values.length - 1) >> 1]) / 2;
    }
    buckets.set(key, { mean, median, samples: rows.length });
  }
  return { trainSolves, trainSegments, buckets };
}

export function predictSegmentDifficulty(model: CaseDifficultyModel, info: SegmentCaseInfo,
    actual?: ActualTiming): CaseDifficultyPrediction | null {
  const broad = model.buckets.get(info.stage);
  if (!broad) return null;
  const expected = { ...broad.mean }, typical = { ...broad.median };
  let samples = broad.samples, tier: Tier = 'stage';
  for (const candidate of keys(info).slice(1)) {
    const bucket = model.buckets.get(candidate.key);
    if (!bucket) continue;
    samples = bucket.samples;
    tier = candidate.tier;
    const weight = samples / (samples + priorWeight);
    for (const metric of metrics) {
      expected[metric] += weight * (bucket.mean[metric] - expected[metric]);
      typical[metric] += weight * (bucket.median[metric] - typical[metric]);
    }
  }
  const difference = (value: number | null, baseline: number) => value === null ? null : value - baseline;
  const delta = actual ? { totalMs: difference(actual.total, expected.totalMs),
    observationMs: difference(actual.observation, expected.observationMs),
    operationMs: difference(actual.operation, expected.operationMs) } : null;
  return { expected, typical, samples, tier, delta };
}
