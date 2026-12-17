// XuShuxi — shared phase and grip features for review and model training.
import type { KPattern } from 'cubing/kpuzzle';
import { Quaternion } from 'three';
import { frames, hasCross, hasF2L, hasOLL, hasPair, isSolved, slots, type Slot, type Turn } from './cube.ts';
import { toLocalMove } from './crossErgonomics.ts';
import { deviceDuration, questionStart, type Input, type MoveEntry, type Result } from './training.ts';
import { poseDuringSolve, prepareSolvePose, sliceMoveIndices } from './solvePose.ts';
import type { MoveRole, StepExpectationContext } from './moveModel.ts';

const milestones = [
  ['Cross', hasCross], ['F2L', hasF2L], ['OLL', hasOLL], ['PLL', isSolved],
] as const;
export type SolvePhase = typeof milestones[number][0] | 'AUF';
type Clock = 'device' | 'received' | 'sim';
type Interval = { ms: number; clock: Clock };

export function interval(source: Input, previous: MoveEntry | undefined, next: MoveEntry): Interval | null {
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
type SliceRole = 'first' | 'second' | null;
type Step = ReviewMove & {
  number: number; phase?: SolvePhase; interval: Interval | null;
  role: MoveRole | null; localMove: string; sliceRole: SliceRole; hasRotation: boolean;
};
type Loop = { from: number; to: number };
export function mergeMoves(moves: readonly MoveEntry[], states: readonly KPattern[], sliceMoves?: ReadonlySet<number>): ReviewMove[] {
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

// Center twists are invisible. The remaining permutations and orientations
// identify the same visible state as facelets without building stickers.
function patternKey(state: KPattern) {
  const { EDGES, CORNERS, CENTERS } = state.patternData;
  return String.fromCharCode(...EDGES.pieces, ...EDGES.orientation, ...CORNERS.pieces, ...CORNERS.orientation, ...CENTERS.pieces);
}

type SegmentRange = { label: string; from: number; to: number; sharedWith?: string };

export function solveFeatures(result: Result, rawStates: KPattern[]) {
  const prepared = prepareSolvePose(result);
  const rawMoves = result.moves;
  const preliminary = mergeMoves(rawMoves, rawStates);
  // A burst may arrive as B F' F' B. Keep both F' steps only when
  // the gyro confirms a slice and the ordinary F2 merge hides its boundary.
  const sliceMoves = sliceMoveIndices(result, preliminary, prepared);
  const merged = sliceMoves.size ? mergeMoves(rawMoves, rawStates, sliceMoves) : preliminary;
  const moves = merged.map(entry => entry.move);
  const states = [rawStates[0], ...merged.map(({ endIndex }) => rawStates[endIndex + 1])];
  const steps: Step[] = merged.map((entry, index) => {
    const previous = merged[index - 1];
    const gap = interval(result.source, previous && rawMoves[previous.endIndex], rawMoves[entry.endIndex]);
    return { ...entry, number: index + 1, interval: gap,
      role: null, localMove: entry.move, sliceRole: null, hasRotation: false };
  });
  // The same full sticker state proves this contiguous sequence can be
  // removed. Keep disjoint segments, preferring the outer loop when nested.
  const loops: Loop[] = [];
  const positions = new Map<string, number>();
  states.forEach((state, end) => {
    const key = patternKey(state);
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
  const segments: SegmentRange[] = [];
  const segment = (label: string, from: number, to: number, sharedWith?: string) => ({ label, from, to, sharedWith });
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

  const lastLayer = steps.find(step => step.phase === 'OLL' || step.phase === 'PLL');
  // Pose replay follows the same boundaries as the merged moves and states.
  const rawPose = poseDuringSolve(result, lastLayer && lastLayer.startIndex + 1, merged, prepared);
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
  const boundaries = new Set(segments.filter(stage => stage.to > stage.from).map(stage => stage.from));
  const rotationSteps = new Set(rotationDetails.map(detail => detail.step));
  for (const { fromStep, toStep } of pose.slicePairs) {
    steps[fromStep - 1].sliceRole = 'first';
    steps[toStep - 1].sliceRole = 'second';
  }
  const grip = new Quaternion();
  steps.forEach((step, i) => {
    // The current hold can change between turns. Sample just before the first
    // raw turn of a merged move and use the previous pose across sparse samples.
    const at = pose.moveAt(step.startIndex) - 0.001;
    const previous = pose.moves[i - 1];
    const before = pose.sampleAt(at, grip) ? grip : previous && previous.at <= at && at - previous.at <= 300
      ? previous.q : undefined;
    step.localMove = toLocalMove(step.move, before);
    step.role = i > 0 && step.phase ? boundaries.has(i) ? 'boundary' : 'intra' : null;
    step.hasRotation = rotationSteps.has(step.number);
  });
  return { merged, moves, states, steps, segments, pairs, loops, pose };
}

export function isHandSwitchOrRegrip(prevLocal: string | null, currLocal: string): boolean {
  if (!prevLocal || !currLocal) return false;
  const a = prevLocal[0], b = currLocal[0];
  if ((a === 'R' && b === 'L') || (a === 'L' && b === 'R')) return true;
  if (a === 'B' || b === 'B') return true;
  if ((a === 'R' || a === 'L') && (b === 'F' || b === 'D')) return true;
  if ((a === 'F' || a === 'D') && (b === 'R' || b === 'L' || b === 'F' || b === 'D')) return a !== b;
  if ((a === 'U' || a === 'D') && (b === 'F' || b === 'R' || b === 'L') && currLocal.endsWith('2')) return true;
  return false;
}

export function f2lCommitIndex(moves: readonly string[], from: number, to: number): number {
  let idx = from;
  while (idx < to - 1 && moves[idx]?.[0] === 'U') idx++;
  return idx;
}

export function transitionContext(rawMoves: readonly MoveEntry[], steps: readonly Step[], i: number): StepExpectationContext | null {
  const step = steps[i], previous = steps[i - 1];
  if (!previous || !step.phase || !step.role || step.sliceRole === 'second' ||
      step.interval?.clock !== 'device' || step.interval.ms <= 0) return null;
  // A merged half turn can hide a recovered raw event between timed endpoints.
  for (let j = previous.startIndex; j <= step.endIndex; j++) {
    if (rawMoves[j].recovered) return null;
  }
  return { role: step.role, phase: step.phase, localMove: step.localMove, prevLocalMove: previous.localMove,
    hasRotation: step.hasRotation, actualMs: step.interval.ms };
}

export function extractMoveSamples(result: Result, steps?: readonly Step[]) {
  if (!steps) {
    const rawStates = frames(questionStart(result.question), result.moves.map(({ move }) => move));
    steps = solveFeatures(result, rawStates).steps;
  }
  const samples: StepExpectationContext[] = [];
  for (let i = 1; i < steps.length; i++) {
    const context = transitionContext(result.moves, steps, i);
    // Long interruptions can be flagged in review without setting the baseline.
    if (context && context.actualMs <= 4000) samples.push(context);
  }
  return samples;
}
