// XuShuxi — virtual scrambles and verified full-solve snapshots share replay and timing.
import { apply, fromFacelets, goal, qtm, type Mode, type Slot, type Target, type Turn } from './cube.ts';
import type { PoseSample } from './solvePose.ts';
import type { ScrambleGuide } from './scrambleGuide.ts';
import type { KPattern } from 'cubing/kpuzzle';

export type Input = 'sim' | 'gan';
export type MoveEntry = { move: Turn; at: number; cubeAt?: number | null; recovered?: boolean };
export type Question = {
  number: number; scramble: Turn[]; mode: Mode; target: Target; observation: number;
  facelets?: string; suggestedScramble?: Turn[];
};
export type Attempt = ReturnType<typeof newAttempt>;
export type Result = {
  id: string; date: number; source: Input; question: Question; achieved: 'Cross' | Slot | 'Full';
  moves: MoveEntry[]; qtm: number; observationMs: number | null; elapsedMs: number | null;
  poseSamples?: PoseSample[];
  reference?: { cross: number | null; target: number | null; delta: number | null; condition: string; cfop?: number };
};

export function deviceDuration(first: number, last: number) {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < 0) return null;
  // GAN timestamps roll over at 32 bits. Reject an apparent backward jump.
  const ms = (last - first) >>> 0;
  return ms < 0x80000000 ? ms : null;
}

export function measuredDeviceSpan(moves: readonly MoveEntry[]) {
  const first = moves.findIndex(move => move.cubeAt != null);
  const last = moves.findLastIndex(move => move.cubeAt != null);
  // The inner device-timed span is a lower bound even when the first or last
  // turn was recovered. Never use the receipt time of a history packet.
  const ms = first >= 0 && last > first ? deviceDuration(moves[first].cubeAt!, moves[last].cubeAt!) : null;
  return ms !== null && ms > 0 ? ms : null;
}

export const elapsedLowerBound = (result: Result) => result.elapsedMs === null && result.source === 'gan'
  ? measuredDeviceSpan(result.moves) : null;

export function estimatedElapsed(result: Result) {
  if (result.elapsedMs !== null || result.source !== 'gan') return null;
  const { moves } = result;
  const firstTimed = moves.findIndex(move => move.cubeAt != null);
  const lastTimed = moves.findLastIndex(move => move.cubeAt != null);
  if (firstTimed < 0 || lastTimed <= firstTimed) return null;
  const leadMiss = firstTimed, tailMiss = moves.length - 1 - lastTimed;
  const missingSteps = leadMiss + tailMiss;
  if (missingSteps === 0 || missingSteps > 3) return null;

  const baseMs = deviceDuration(moves[firstTimed].cubeAt!, moves[lastTimed].cubeAt!);
  if (baseMs === null || baseMs <= 0) return null;
  const gaps: number[] = [];
  for (let i = firstTimed + 1; i <= lastTimed; i++) {
    const previous = moves[i - 1], next = moves[i];
    if (previous.recovered || next.recovered || previous.cubeAt == null || next.cubeAt == null) continue;
    const ms = deviceDuration(previous.cubeAt, next.cubeAt);
    if (ms !== null && ms > 0 && ms < 1500) gaps.push(ms);
  }
  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  const median = gaps.length ? (gaps[middle] + gaps[Math.floor((gaps.length - 1) / 2)]) / 2 : 115;
  const stepMs = Math.round(Math.max(80, Math.min(220, median * 1.15)));
  let addedMs = missingSteps * stepMs;

  // Receipt time can cap extrapolation when the first turn was live.
  const first = moves[0], last = moves.at(-1)!;
  const hostSpan = last.at - first.at;
  if (!first.recovered && last.at > 0 && hostSpan >= baseMs) {
    addedMs = Math.min(addedMs, Math.round(hostSpan - baseMs));
  }
  return { ms: baseMs + addedMs, baseMs, addedMs, missingSteps, leadMiss, tailMiss };
}

export const effectiveElapsedMs = (result: Result): number | null =>
  result.elapsedMs ?? estimatedElapsed(result)?.ms ?? null;
export const estimatedSeconds = (ms: number) => '≈' + (ms / 1000).toFixed(2);

// Round down so the display remains a lower bound at hundredth-second precision.
export const lowerBoundSeconds = (ms: number) => '≥' + (Math.floor(ms / 10) / 100).toFixed(2);

export const questionStart = (question: Question) => question.facelets ? fromFacelets(question.facelets) : apply(question.scramble);

export function newAttempt(question: Question, at: number) {
  return {
    question, pattern: questionStart(question), moves: [] as MoveEntry[],
    scrambleGuide: undefined as ScrambleGuide | undefined,
    scrambleTarget: undefined as { pattern: KPattern; facelets: string } | undefined,
    scrambleStart: undefined as 'target' | 'custom' | undefined,
    phase: 'ready' as 'idle' | 'scrambling' | 'capturing' | 'ready' | 'running' | 'confirming' | 'done' | 'fault',
    readyAt: at, firstAt: null as number | null, lastAt: null as number | null,
    achieved: null as Result['achieved'] | null, error: '',
  };
}

export function advance(a: Attempt, move: Turn, now: number, cubeAt?: number | null, recovered = false): Attempt {
  if (a.phase !== 'ready' && a.phase !== 'running') return a;
  const pattern = a.pattern.applyMove(move);
  const achieved = goal(pattern, a.question.mode, a.question.target) || null;
  const firstAt = a.firstAt ?? now;
  return { ...a, pattern, achieved, firstAt, lastAt: now,
    phase: achieved ? 'confirming' : 'running',
    moves: [...a.moves, { move, at: now - firstAt, cubeAt, recovered }],
  };
}
export function invalidate(a: Attempt, error: string): Attempt {
  return a.phase === 'done' ? a : { ...a, phase: 'fault', error };
}
export function makeResult(a: Attempt, source: Input, id: string, date: number): Result | null {
  if (a.phase !== 'confirming' || !a.achieved || a.firstAt === null || a.lastAt === null) return null;
  const first = a.moves[0];
  const last = a.moves.at(-1)!;
  // Use hardware elapsed time when both endpoints have it, including rollover.
  // History-only endpoints have no reliable timestamp in GAN Gen4.
  const elapsedMs = source === 'sim' ? last.at :
    first.cubeAt != null && last.cubeAt != null ? deviceDuration(first.cubeAt, last.cubeAt) :
    !first.recovered && !last.recovered ? last.at : null;
  return { id, date, source, question: a.question, achieved: a.achieved,
    moves: a.moves, qtm: qtm(a.moves.map(m => m.move)), elapsedMs,
    observationMs: first.recovered ? null : Math.max(0, a.firstAt - a.readyAt) };
}
