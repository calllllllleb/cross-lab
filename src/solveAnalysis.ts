// XuShuxi — derive solve rhythm and CFOP milestones from the saved events and states.
import type { KPattern } from 'cubing/kpuzzle';
import { Quaternion } from 'three';
import { hasCross, hasF2L, hasOLL, hasPair, isSolved, slots, toFacelets, type Slot, type Turn } from './cube.ts';
import { deviceDuration, elapsedLowerBound, measuredDeviceSpan, type Input, type MoveEntry, type Result } from './training.ts';
import { adviseF2LPause, pairLookahead, poseDuringSolve, sliceMoveIndices, type F2LPauseAdvice } from './solvePose.ts';
export type { F2LPauseAdvice, SlicePair } from './solvePose.ts';

const milestones = [
  ['Cross', hasCross], ['F2L', hasF2L], ['OLL', hasOLL], ['PLL', isSolved],
] as const;
export type SolvePhase = typeof milestones[number][0] | 'AUF';
type Clock = 'device' | 'received' | 'sim';
type Interval = { ms: number; clock: Clock };

function ratePerSecond(moves: number, ms: number | null): number | null {
  return moves > 0 && ms !== null && ms > 0 ? (moves * 1000) / ms : null;
}

function interval(source: Input, previous: MoveEntry | undefined, next: MoveEntry): Interval | null {
  if (!previous) return null;
  if (source === 'gan' && previous.cubeAt != null && next.cubeAt != null) {
    const ms = deviceDuration(previous.cubeAt, next.cubeAt);
    return ms === null ? null : { ms, clock: 'device' };
  }
  if (previous.recovered || next.recovered) return null;
  const ms = next.at - previous.at;
  return Number.isFinite(ms) && ms >= 0 ? { ms, clock: source === 'gan' ? 'received' : 'sim' } : null;
}

type ReviewMove = { move: Turn; startIndex: number; endIndex: number };
type Step = ReviewMove & { number: number; phase?: SolvePhase; interval: Interval | null; tps: number | null; pause: boolean };
type Loop = { from: number; to: number };
export type SolveSegment = {
  label: string; from: number; to: number; observation: number | null; operation: number | null; total: number | null;
  estimatedObservation: boolean; estimatedOperation: boolean; sharedWith?: string;
  operationLowerBound: number | null;
  totalLowerBound: number | null;
  tps: number | null;
  tpsUpperBound: number | null;
  executionTps: number | null;
};

const addTimes = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;

function mergeMoves(moves: MoveEntry[], states: KPattern[], sliceMoves?: ReadonlySet<number>): ReviewMove[] {
  const merged: ReviewMove[] = [];
  for (let startIndex = 0; startIndex < moves.length;) {
    const { move } = moves[startIndex];
    let endIndex = startIndex;
    if (!move.endsWith('2') && move === moves[startIndex + 1]?.move &&
        !sliceMoves?.has(startIndex) && !sliceMoves?.has(startIndex + 1)) {
      const before = states[startIndex];
      const after = states[startIndex + 1];
      // Keep the intermediate frame when the first turn completes a goal.
      const reached = milestones.some(([, goal]) => goal(after) && !goal(before)) ||
        slots.some(slot => hasPair(after, slot) && !hasPair(before, slot));
      if (!reached) endIndex++;
    }
    merged.push({ move: endIndex === startIndex ? move : `${move[0]}2` as Turn, startIndex, endIndex });
    startIndex = endIndex + 1;
  }
  return merged;
}

export function analyzeSolve(result: Result, rawStates: KPattern[]) {
  const rawMoves = result.moves;
  const preliminary = mergeMoves(rawMoves, rawStates);
  // A burst may arrive as B F' F' B. Keep both F' steps only when
  // the gyro confirms a slice and the ordinary F2 merge hides its boundary.
  const sliceMoves = sliceMoveIndices(result, preliminary);
  const merged = sliceMoves.size ? mergeMoves(rawMoves, rawStates, sliceMoves) : preliminary;
  const moves = merged.map(entry => entry.move);
  const ccwDoubles = merged.map(({ startIndex, endIndex }) => endIndex > startIndex && rawMoves[startIndex].move.endsWith("'"));
  const labels = merged.map((entry, index) => ccwDoubles[index] ? `${entry.move}'` : entry.move);
  const times = merged.map(({ endIndex }) => rawMoves[endIndex].at);
  const states = [rawStates[0], ...merged.map(({ endIndex }) => rawStates[endIndex + 1])];
  const steps: Step[] = merged.map((entry, index) => {
    const previous = merged[index - 1];
    const gap = interval(result.source, previous && rawMoves[previous.endIndex], rawMoves[entry.endIndex]);
    return { ...entry, number: index + 1, interval: gap, tps: ratePerSecond(1, gap?.ms ?? null), pause: false };
  });
  const measured = steps.flatMap(step => step.interval ? [step.interval.ms] : []).sort((a, b) => a - b);
  const middle = Math.floor(measured.length / 2);
  const median = measured.length ? (measured[middle] + measured[Math.floor((measured.length - 1) / 2)]) / 2 : null;
  const threshold = Math.max(450, 2.5 * (median ?? 0));
  for (const step of steps) step.pause = !!step.interval && step.interval.ms >= threshold;
  const pauses = steps.filter(step => step.pause).sort((a, b) => b.interval!.ms - a.interval!.ms);
  const measuredTotal = measured.reduce((sum, ms) => sum + ms, 0);
  const pauseShare = measuredTotal ? pauses.reduce((sum, step) => sum + step.interval!.ms, 0) / measuredTotal : null;
  const missing = Math.max(0, steps.length - 1 - measured.length);

  // The same full sticker state proves this contiguous sequence can be
  // removed. Keep disjoint segments, preferring the outer loop when nested.
  const loops: Loop[] = [];
  const positions = new Map<string, number>();
  states.forEach((state, end) => {
    const key = toFacelets(state);
    const start = positions.get(key);
    if (start === undefined) {
      positions.set(key, end);
      return;
    }
    if (loops.at(-1) && loops.at(-1)!.to > start && loops.at(-1)!.from < start) return;
    while (loops.at(-1) && loops.at(-1)!.from >= start) loops.pop();
    loops.push({ from: start, to: end });
    positions.set(key, end);
  });

  // Adjacent algorithms can cancel across a true boundary. Keep a completed
  // F2L or OLL frame even when its surrounding turns can be simplified.
  const inDetour = new Set<number>();
  for (const loop of loops) {
    for (let step = loop.from + 1; step < loop.to; step++) inDetour.add(step);
  }
  let from = 0;
  const splits = isSolved(states.at(-1)!) ? milestones.map(([phase, reached]) => {
    const to = states.findIndex((state, i) => i >= from && (phase !== 'Cross' || !inDetour.has(i)) && reached(state));
    for (const step of steps.slice(from, to)) step.phase = phase;
    const split = { from, to };
    from = to;
    return split;
  }) : [];
  function segment(label: string, from: number, to: number, sharedWith?: string): SolveSegment {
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
    return {
      label, from, to, sharedWith, observation, operation, total,
      operationLowerBound: operation === null && result.source === 'gan'
        ? measuredDeviceSpan(rawMoves.slice(first.startIndex, last.endIndex + 1)) : null,
      totalLowerBound,
      tps: ratePerSecond(count, total),
      // A lower bound on duration gives an upper bound on TPS.
      tpsUpperBound: total === null ? ratePerSecond(count, totalLowerBound) : null,
      executionTps: ratePerSecond(count, operation),
      estimatedObservation: count > 0 && from > 0, estimatedOperation: span?.clock === 'received',
    };
  }
  const segments: SolveSegment[] = [];
  const pairs: { slot: Slot; to: number }[] = [];
  if (splits.length) {
    const [cross, f2l, oll, pll] = splits;
    segments.push(segment('Cross', cross.from, cross.to));
    const crossIndices: number[] = [];
    for (let i = f2l.from; i <= f2l.to; i++) {
      if ((i === f2l.from || i === f2l.to || !inDetour.has(i)) && hasCross(states[i])) crossIndices.push(i);
    }
    const completions = slots.map(slot => {
      // Check permanence only at Cross-intact frames so adjacent-slot R/L triggers don't look like breaks.
      const lastUnsolved = crossIndices.findLastIndex(i => !hasPair(states[i], slot));
      const completed = crossIndices[lastUnsolved + 1];
      return { slot, completed };
    }).sort((a, b) => a.completed - b.completed);

    let previous = f2l.from;
    let lastPrimary: string | undefined;
    for (const { slot, completed } of completions) {
      const label = 'F2L · ' + slot;
      if (completed === f2l.from) {
        segments.push(segment(label, completed, completed));
        continue;
      }
      pairs.push({ slot, to: completed });
      segments.push(segment(label, previous, completed, completed === previous ? lastPrimary : undefined));
      if (completed > previous) {
        previous = completed;
        lastPrimary = label;
      }
    }
    // Once F2L and orientation are solved, a U-only tail ending in a solved
    // cube proves permutation was already complete up to the U alignment.
    let aufFrom = pll.to;
    while (aufFrom > pll.from && steps[aufFrom - 1].move[0] === 'U') aufFrom--;
    segments.push(segment('OLL', oll.from, oll.to),
      segment('PLL', pll.from, aufFrom, aufFrom === pll.from && oll.to > oll.from ? 'OLL' : undefined));
    if (aufFrom < pll.to) {
      segments.push(segment('AUF', aufFrom, pll.to));
      for (const step of steps.slice(aufFrom, pll.to)) step.phase = 'AUF';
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
  const missingEndpoints: number[] = [];
  if (result.elapsedMs === null) {
    const first = rawMoves[0];
    const last = rawMoves.at(-1);
    if (first?.recovered && first.cubeAt == null) missingEndpoints.push(1);
    if (last?.recovered && last.cubeAt == null && missingEndpoints[0] !== steps.length) missingEndpoints.push(steps.length);
  }
  const elapsedBound = elapsedLowerBound(result);
  const timings = {
    moves: steps.length, observation, operation, total,
    estimatedObservation: active.some(segment => segment.estimatedObservation),
    estimatedOperation: active.some(segment => segment.estimatedOperation),
    elapsed: result.elapsedMs, elapsedLowerBound: elapsedBound,
    tps: ratePerSecond(steps.length, result.elapsedMs),
    tpsUpperBound: result.elapsedMs === null ? ratePerSecond(steps.length, elapsedBound) : null,
    splitTps: ratePerSecond(steps.length, total),
    splitTpsUpperBound: total === null ? ratePerSecond(steps.length, elapsedBound) : null,
    operationLowerBound: knownOperation > 0 ? knownOperation : null, missingEndpoints,
  };
  const lastLayer = steps.find(step => step.phase === 'OLL' || step.phase === 'PLL');
  // Pose replay follows the same boundaries as the merged moves and states.
  const rawPose = poseDuringSolve(result, lastLayer && lastLayer.startIndex + 1, merged);
  const rawRotations = new Map(rawPose.rotationDetails.map(detail => [detail.step, detail]));
  const rotationDetails = merged.flatMap(({ startIndex, endIndex }, index) => {
    if (index === 0) return [];
    const first = rawRotations.get(startIndex + 1), last = rawRotations.get(endIndex + 1);
    const detail = last && last.degrees >= (first?.degrees ?? 0) ? last : first;
    return detail ? [{ ...detail, step: index + 1 }] : [];
  });
  const pose = {
    ...rawPose,
    rotationDetails,
    rotations: rotationDetails.map(({ step, degrees }) => ({ step, degrees })),
  };
  const lookahead = new Map(pauses.flatMap(step => {
    const nextPair = step.phase === 'F2L' ? pairs.find(pair => pair.to >= step.number) : undefined;
    const previousPose = pose.moves[step.number - 2];
    return nextPair && previousPose
      ? [[step.number, pairLookahead(states[step.number - 1], nextPair.slot, previousPose.q)] as const] : [];
  }));
  const f2lPauseAdvice = new Map<number, F2LPauseAdvice>();
  const f2lSegments = active.flatMap(stage => {
    const slot = slots.find(slot => stage.label === 'F2L · ' + slot);
    return slot ? [{ ...stage, slot }] : [];
  });
  const describedPauses = new Set<string>();
  for (const step of pauses) {
    if (step.phase !== 'F2L') continue;
    const before = step.number - 1;
    const stage = f2lSegments.find(stage => before >= stage.from && before < stage.to);
    if (!stage) continue;
    const kind = before === stage.from || (before === stage.from + 1 && moves[stage.from][0] === 'U')
      ? 'transition' : 'execution';
    // Pauses are longest first. Keep one representative of each kind per pair.
    const key = stage.slot + ':' + kind;
    if (describedPauses.has(key)) continue;
    describedPauses.add(key);
    const grip = pose.whiteBottomAt(rawMoves[step.startIndex].at) ?? (result.source === 'sim' ? new Quaternion() : undefined);
    f2lPauseAdvice.set(step.number, adviseF2LPause(states[before], stage.slot, kind, grip));
  }
  return { moves, labels, ccwDoubles, times, states, steps, segments, timings, median, threshold, pauses, pauseShare, missing, loops,
    pose, lookahead, pairs, f2lPauseAdvice };
}
