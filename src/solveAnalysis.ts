// XuShuxi — review solve rhythm, CFOP segments and conditional pauses.
import type { KPattern } from 'cubing/kpuzzle';
import { Quaternion } from 'three';
import { frames, netHtm, slots } from './cube.ts';
import { classifyF2L, classifyOLL, classifyPLL, lastLayerDifficulty, type SegmentCaseInfo } from './caseClassify.ts';
import { deviceDuration, elapsedLowerBound, estimatedElapsed, measuredDeviceSpan, questionStart, type MoveEntry, type Result } from './training.ts';
import { adviseF2LPause, pairLookahead, type F2LPauseAdvice } from './solvePose.ts';
import { f2lCommitIndex, interval, isHandSwitchOrRegrip, solveFeatures, transitionContext } from './solveFeatures.ts';
import { cachePersonalMoveSamples, evaluateStepExpectation, type MoveExpectation, type PersonalMoveModel } from './moveModel.ts';
import type { PersonalStageBenchmark, SegmentBenchmarkResult } from './stageBenchmark.ts';
export type { F2LPauseAdvice, SlicePair } from './solvePose.ts';
export type { SolvePhase } from './solveFeatures.ts';
export type { SegmentCaseInfo } from './caseClassify.ts';

export type SolveSegment = {
  label: string; from: number; to: number; observation: number | null; operation: number | null; total: number | null;
  estimatedObservation: boolean; estimatedOperation: boolean; sharedWith?: string;
  operationLowerBound: number | null;
  totalLowerBound: number | null;
  tps: number | null;
  tpsUpperBound: number | null;
  executionTps: number | null;
  imputedTotal: number | null;
  imputedOperation: number | null;
  imputedTps: number | null;
  expectedMs: number | null;
  excessMs: number | null;
  anomalyExcessMs: number | null;
  paceExcessMs: number | null;
  evaluatedSteps: number;
  caseInfo: SegmentCaseInfo | null;
  benchmark: SegmentBenchmarkResult | null;
};

const addTimes = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
const ratePerSecond = (moves: number, ms: number | null) => moves > 0 && ms !== null && ms > 0 ? moves * 1000 / ms : null;
// Device gaps are integer milliseconds. Put predictions on a binary grid so
// signed differences remain exactly additive across steps and segments.
const baselineTicksPerMs = 1024;
export const baselineTime = (ms: number) => Math.round(ms * baselineTicksPerMs) / baselineTicksPerMs;

function imputedDeviceOffsets(moves: readonly MoveEntry[], estimate: ReturnType<typeof estimatedElapsed>) {
  const offsets = Array<number | null>(moves.length).fill(null);
  const firstTimed = estimate?.leadMiss ?? moves.findIndex(move => move.cubeAt != null);
  const lastTimed = estimate ? moves.length - 1 - estimate.tailMiss : moves.findLastIndex(move => move.cubeAt != null);
  if (firstTimed < 0 || lastTimed <= firstTimed) return offsets;
  const startClock = moves[firstTimed].cubeAt!;
  const baseMs = estimate?.baseMs ?? deviceDuration(startClock, moves[lastTimed].cubeAt!);
  if (baseMs === null) return offsets;

  let previous = firstTimed;
  offsets[previous] = 0;
  for (let i = firstTimed + 1; i <= lastTimed; i++) {
    const clock = moves[i].cubeAt;
    if (clock == null) continue;
    const measured = deviceDuration(startClock, clock);
    const start = offsets[previous], steps = i - previous;
    if (measured !== null && measured <= baseMs) {
      offsets[i] = measured;
      // Interpolate up to three consecutive missing timestamps between anchors.
      if (steps <= 4 && start !== null && measured >= start) {
        for (let j = 1; j < steps; j++) offsets[previous + j] = start + Math.round((measured - start) * j / steps);
      }
    }
    previous = i;
  }
  if (estimate) {
    // Round cumulative shares so both sides agree on segment boundaries and
    // their endpoint additions sum to the whole-solve estimate.
    const share = (count: number) => Math.round(count * estimate.addedMs / estimate.missingSteps);
    const leadMs = share(firstTimed);
    for (let i = 0; i < firstTimed; i++) offsets[i] = share(i) - leadMs;
    for (let i = lastTimed + 1; i < moves.length; i++) offsets[i] = baseMs + share(firstTimed + i - lastTimed) - leadMs;
  }
  return offsets;
}

export function analyzeSolve(
  result: Result, rawStates: KPattern[], options?: { moveModel?: PersonalMoveModel; summaryOnly?: boolean }, stageBenchmark?: PersonalStageBenchmark,
) {
  const rawMoves = result.moves;
  const elapsedEstimate = estimatedElapsed(result);
  const { merged, moves, states, steps: features, segments: ranges, pairs, loops, pose } = solveFeatures(result, rawStates);
  const ccwDoubles = merged.map(({ startIndex, endIndex }) => endIndex > startIndex && rawMoves[startIndex].move.endsWith("'"));
  const labels = merged.map((entry, index) => ccwDoubles[index] ? `${entry.move}'` : entry.move);
  const times = merged.map(({ endIndex }) => rawMoves[endIndex].at);
  let imputedOffsets: ReturnType<typeof imputedDeviceOffsets> | undefined;
  function imputedSpan(from: number, to: number) {
    if (result.source !== 'gan') return null;
    imputedOffsets ??= imputedDeviceOffsets(rawMoves, elapsedEstimate);
    const start = imputedOffsets[from], end = imputedOffsets[to];
    return start !== null && end !== null && end >= start ? end - start : null;
  }
  const segments: SolveSegment[] = ranges.map(({ label, from, to, sharedWith }) => {
    const count = to - from;
    const first = merged[from];
    const last = merged[to - 1];
    // Split the gap at the first raw turn so the time inside a merged move counts as execution.
    const observation = !count ? null : from === 0 ? result.observationMs :
      interval(result.source, rawMoves[merged[from - 1].endIndex], rawMoves[first.startIndex])?.ms ?? null;
    const hasOperation = count > 0 && first.startIndex !== last.endIndex;
    // Valid endpoints still measure the span when an inner turn lacks a clock.
    const span = hasOperation ? interval(result.source, rawMoves[first.startIndex], rawMoves[last.endIndex]) : null;
    const operation = hasOperation ? span?.ms ?? null : 0;
    const total = !count || from === 0 ? operation : addTimes(observation, operation);
    const totalLowerBound = total === null && result.source === 'gan'
      ? measuredDeviceSpan(rawMoves.slice(Math.max(0, first.startIndex - 1), last.endIndex + 1)) : null;
    const imputedOperation = operation === null ? imputedSpan(first.startIndex, last.endIndex) : null;
    const imputedTotal = total === null && count > 0
      ? imputedSpan(from === 0 ? first.startIndex : merged[from - 1].endIndex, last.endIndex) : null;
    let caseInfo: SegmentCaseInfo | null = null;
    if (count > 0) {
      const entry = states[from];
      if (label === 'OLL' || label === 'PLL') {
        const classified = label === 'OLL' ? classifyOLL(entry) : classifyPLL(entry);
        if (classified) {
          const { id, name, group, refHtm } = classified;
          caseInfo = { stage: label, id, label: name, group, refHtm, difficulty: lastLayerDifficulty(label, refHtm),
            extraHtm: netHtm(moves.slice(from, to)) - refHtm };
        }
      } else {
        const slot = slots.find(slot => label === 'F2L · ' + slot);
        if (slot) {
          // The entry grip is the hold before the recognition gap and any rotation.
          const entryTurn = from === 0 ? first.startIndex : merged[from - 1].endIndex;
          const classified = classifyF2L(entry, slot, pose.whiteBottomAt(pose.moveAt(entryTurn)));
          if (classified) {
            const { id, name, group, refHtm, difficulty, noRotation, rearSlot, remainingSlots } = classified;
            caseInfo = { stage: 'F2L', id, label: name, group, refHtm, difficulty, noRotation, rearSlot, remainingSlots,
              extraHtm: netHtm(moves.slice(from, to)) - refHtm };
          }
        }
      }
    }
    return {
      label, from, to, sharedWith, observation, operation, total,
      operationLowerBound: operation === null && result.source === 'gan'
        ? measuredDeviceSpan(rawMoves.slice(first.startIndex, last.endIndex + 1)) : null,
      totalLowerBound,
      tps: ratePerSecond(count, total),
      // A lower bound on duration gives an upper bound on TPS.
      tpsUpperBound: total === null ? ratePerSecond(count, totalLowerBound) : null,
      executionTps: ratePerSecond(count, operation),
      imputedTotal, imputedOperation, imputedTps: ratePerSecond(count, imputedTotal),
      estimatedObservation: count > 0 && from > 0, estimatedOperation: span?.clock === 'received',
      expectedMs: null, excessMs: null, anomalyExcessMs: null, paceExcessMs: null, evaluatedSteps: 0, caseInfo, benchmark: null,
    };
  });
  const stageBaseline = stageBenchmark?.ready ? {
    enabled: false, solveCount: stageBenchmark.solveCount, expectedMs: 0, actualMs: 0, deltaMs: 0,
  } : null;
  if (stageBenchmark && stageBaseline) {
    // Sum only comparable segments, including segments completed simultaneously at zero cost.
    for (const segment of segments) {
      const benchmark = segment.benchmark = stageBenchmark.evaluate(segment);
      if (!benchmark) continue;
      stageBaseline.enabled = true;
      stageBaseline.expectedMs += benchmark.expectedMs;
      stageBaseline.actualMs += benchmark.expectedMs + benchmark.deltaMs;
      stageBaseline.deltaMs += benchmark.deltaMs;
    }
  }
  const active = segments.filter(segment => segment.to > segment.from);
  const sum = (kind: 'observation' | 'operation') => active.length ? active.reduce<number | null>((total, stage) =>
    addTimes(total, kind === 'observation' && stage.from === 0 ? 0 : stage[kind]), 0) : null;
  const observation = sum('observation');
  const operation = sum('operation');
  const total = addTimes(observation, operation);
  const knownOperation = operation === null ? active.reduce((ms, stage) =>
    ms + (stage.estimatedOperation ? 0 : stage.operation ?? stage.operationLowerBound ?? 0), 0) : 0;
  const moveCount = features.length;
  const missingEndpoints: number[] = [];
  if (result.elapsedMs === null) {
    const first = rawMoves[0];
    const last = rawMoves.at(-1);
    if (first?.recovered && first.cubeAt == null) missingEndpoints.push(1);
    if (last?.recovered && last.cubeAt == null && missingEndpoints[0] !== moveCount) missingEndpoints.push(moveCount);
  }
  const elapsedBound = elapsedLowerBound(result);
  const measuredTimings = {
    moves: moveCount, observation, operation, total,
    estimatedObservation: active.some(segment => segment.estimatedObservation),
    estimatedOperation: active.some(segment => segment.estimatedOperation),
    elapsed: result.elapsedMs, elapsedLowerBound: elapsedBound,
    tps: ratePerSecond(moveCount, result.elapsedMs),
    tpsUpperBound: result.elapsedMs === null ? ratePerSecond(moveCount, elapsedBound) : null,
    splitTps: ratePerSecond(moveCount, total),
    splitTpsUpperBound: total === null ? ratePerSecond(moveCount, elapsedBound) : null,
    operationLowerBound: knownOperation > 0 ? knownOperation : null, missingEndpoints,
  };
  // Keep the measured timing snapshot shape when no elapsed estimate is available.
  const timings = Object.defineProperties(measuredTimings, {
    estimatedElapsed: { value: elapsedEstimate, enumerable: elapsedEstimate !== null },
    estimatedTps: { value: ratePerSecond(moveCount, elapsedEstimate?.ms ?? null), enumerable: elapsedEstimate !== null },
  }) as typeof measuredTimings & {
    readonly estimatedElapsed: ReturnType<typeof estimatedElapsed>;
    readonly estimatedTps: number | null;
  };
  const model = options?.moveModel;
  const summaryOnly = options?.summaryOnly === true;
  const isGan = result.source === 'gan';
  const canEvaluate = isGan && model?.ready === true;
  const episodeExpectations = summaryOnly && canEvaluate ? [] as (MoveExpectation | null)[] : undefined;
  let evaluated = 0;
  const deg = 180 / Math.PI;
  const steps = features.map(({ localMove, role, sliceRole, hasRotation, ...step }, i) => {
    const context = canEvaluate ? transitionContext(rawMoves, features, i) : null;
    const prediction = model && context ? evaluateStepExpectation(model, context) : null;
    // Batch attribution uses the original thresholds before display rounding.
    episodeExpectations?.push(prediction);
    let expectation: MoveExpectation | null = null;
    if (context && prediction) {
      const expectedMs = baselineTime(prediction.expectedMs);
      const meanMs = baselineTime(prediction.meanMs);
      expectation = { ...prediction, expectedMs, excessMs: context.actualMs - expectedMs,
        meanMs, meanDeltaMs: context.actualMs - meanMs,
        fastMs: baselineTime(prediction.fastMs), slowMs: baselineTime(prediction.slowMs), p90Ms: baselineTime(prediction.p90Ms) };
      evaluated++;
    }
    const prevLocal = i > 0 ? features[i - 1].localMove : null;
    const prevPose = i > 0 ? pose.moves[i - 1]?.q : undefined;
    const currPose = pose.moves[i]?.q;
    const wristShiftDeg = prevPose && currPose ? prevPose.angleTo(currPose) * deg : 0;
    const regrip = role === 'intra' && !hasRotation && (isHandSwitchOrRegrip(prevLocal, localMove) || wristShiftDeg >= 35);
    const reviewStep = { ...step, tps: ratePerSecond(1, step.interval?.ms ?? null), pause: false,
      localMove, role, sliceRole, hasRotation, regrip, wristShiftDeg, expectation };
    // Keep legacy step snapshots and serialization stable while exposing
    // the new metadata to callers that read it directly.
    if (model === undefined && !summaryOnly) Object.defineProperties(reviewStep, {
      localMove: { enumerable: false }, role: { enumerable: false }, sliceRole: { enumerable: false },
      hasRotation: { enumerable: false }, regrip: { enumerable: false }, wristShiftDeg: { enumerable: false },
      expectation: { enumerable: false },
    });
    return reviewStep;
  });
  const measured = steps.flatMap(step => step.interval ? [step.interval.ms] : []).sort((a, b) => a - b);
  const middle = Math.floor(measured.length / 2);
  const median = measured.length ? (measured[middle] + measured[Math.floor((measured.length - 1) / 2)]) / 2 : null;
  const threshold = Math.max(450, 2.5 * (median ?? 0));
  // Ready models can still have no eligible transitions for this solve.
  const enabled = evaluated > 0;
  for (const step of steps) {
    step.pause = enabled ? step.expectation?.anomalous === true : !!step.interval && step.interval.ms >= threshold;
  }
  const pauses = steps.filter(step => step.pause).sort((a, b) => enabled
    ? b.expectation!.meanDeltaMs - a.expectation!.meanDeltaMs : b.interval!.ms - a.interval!.ms);
  const measuredTotal = measured.reduce((sum, ms) => sum + ms, 0);
  const pauseShare = measuredTotal ? pauses.reduce((sum, step) => sum + step.interval!.ms, 0) / measuredTotal : null;
  const missing = Math.max(0, steps.length - 1 - measured.length);
  let totalExpectedMs = 0, totalExcessMs = 0, anomalyExcessMs = 0;
  if (enabled) {
    // Conditional means add across transitions. Attribute each gap to the
    // segment containing its destination step.
    for (const segment of active) {
      let expected = 0, excess = 0, anomaly = 0, evaluatedSteps = 0;
      for (let i = segment.from; i < segment.to; i++) {
        const { expectation, pause } = steps[i];
        if (!expectation) continue;
        evaluatedSteps++;
        expected += expectation.meanMs;
        excess += expectation.meanDeltaMs;
        if (pause) anomaly += expectation.meanDeltaMs;
      }
      if (!evaluatedSteps) continue;
      segment.evaluatedSteps = evaluatedSteps;
      segment.expectedMs = expected;
      segment.excessMs = excess;
      segment.anomalyExcessMs = anomaly;
      segment.paceExcessMs = excess - anomaly;
      totalExpectedMs += expected;
      totalExcessMs += excess;
      anomalyExcessMs += anomaly;
    }
  }
  const personalBaseline = isGan && model ? {
    enabled, trainSolves: model.trainSolves, trainSamples: model.trainSamples,
    totalExpectedMs: enabled ? totalExpectedMs : null,
    totalActualMs: enabled ? totalExpectedMs + totalExcessMs : null,
    totalExcessMs: enabled ? totalExcessMs : null,
    anomalyExcessMs, anomalyCount: enabled ? pauses.length : 0,
    paceExcessMs: enabled ? totalExcessMs - anomalyExcessMs : null,
  } : null;
  const lookahead = new Map((summaryOnly ? [] : pauses).flatMap(step => {
    const nextPair = step.phase === 'F2L' ? pairs.find(pair => pair.to >= step.number) : undefined;
    const previousPose = pose.moves[step.number - 2];
    return nextPair && previousPose
      ? [[step.number, pairLookahead(states[step.number - 1], nextPair.slot, previousPose.q)] as const] : [];
  }));
  const f2lPauseAdvice = new Map<number, F2LPauseAdvice>();
  const f2lSegments = (summaryOnly ? [] : active).flatMap(stage => {
    const slot = slots.find(slot => stage.label === 'F2L · ' + slot);
    return slot ? [{ ...stage, slot }] : [];
  });
  const describedPauses = new Set<string>();
  for (const step of summaryOnly ? [] : pauses) {
    if (step.phase !== 'F2L') continue;
    const before = step.number - 1;
    const stage = f2lSegments.find(stage => before >= stage.from && before < stage.to);
    if (!stage) continue;
    const commitIdx = f2lCommitIndex(moves, stage.from, stage.to);
    const prevLocal = before > 0 ? steps[before - 1].localMove : null;
    const isUFidget = before > stage.from && prevLocal?.[0] === 'U' && steps[before].localMove[0] === 'U';
    const kind = before <= commitIdx || isUFidget ? 'transition' : 'execution';
    // Pauses are ranked by duration or excess time. Keep one representative of each kind per pair.
    const key = stage.slot + ':' + kind;
    if (describedPauses.has(key)) continue;
    describedPauses.add(key);
    const grip = pose.whiteBottomAt(pose.moveAt(step.startIndex)) ?? (result.source === 'sim' ? new Quaternion() : undefined);
    f2lPauseAdvice.set(step.number, adviseF2LPause(states[before], stage.slot, kind, grip));
  }
  return { moves, labels, ccwDoubles, times, states, steps, segments, timings, median, threshold, pauses, pauseShare, missing, loops,
    pose, lookahead, pairs, f2lPauseAdvice, clockAlignment: pose.clockAlignment, personalBaseline, stageBaseline,
    ...(episodeExpectations && { episodeExpectations }) };
}

type SolveAnalysis = ReturnType<typeof analyzeSolve>;
type RecordedSolveSummary = Pick<SolveAnalysis, 'steps' | 'segments' | 'moves' | 'median' | 'loops' | 'pauses' | 'stageBaseline'> & {
  pose: Pick<SolveAnalysis['pose'], 'rotations'>;
};
const recordedSummaries = new WeakMap<Result, RecordedSolveSummary>();

export function summarizeRecordedSolve(record: Result): RecordedSolveSummary {
  const cached = recordedSummaries.get(record);
  if (cached) return cached;
  const states = frames(questionStart(record.question), record.moves.map(move => move.move));
  const { moves, steps, segments, loops, median, pauses, pose, stageBaseline } = analyzeSolve(record, states, { summaryOnly: true });
  cachePersonalMoveSamples(record, steps);
  // Avoid retaining replay frames, gyro samples and the callbacks that close over them.
  const summary = { moves, steps, segments, loops, median, pauses, pose: { rotations: pose.rotations }, stageBaseline };
  recordedSummaries.set(record, summary);
  return summary;
}
