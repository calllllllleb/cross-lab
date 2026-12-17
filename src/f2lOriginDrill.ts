// XuShuxi — replay-based F2L starts, legal variants, and timed drill repetitions.
import type { KPattern } from 'cubing/kpuzzle';
import type { Quaternion } from 'three';
import { apply, frames, hasCross, hasPair, invert, netHtm, slots, type Slot, type Turn } from './cube.ts';
import { summarizeRecordedSolve, type SolveSegment } from './solveAnalysis.ts';
import { mergeMoves } from './solveFeatures.ts';
import { poseDuringSolve } from './solvePose.ts';
import { deviceDuration, effectiveElapsedMs, questionStart, type MoveEntry, type Result } from './training.ts';

export type F2lDrillMode = 'technique' | 'transition';

export type F2lOriginContext = {
  recordId: string;
  solveDate: number;
  solveElapsedMs: number | null;
  slot: Slot;
  caseId: string | null;
  caseLabel: string;
  techniqueStart: KPattern;
  transitionStart: KPattern;
  leadInMoves: Turn[];
  leadInPhase: 'Cross' | 'F2L' | null;
  leadInSlot: Slot | null;
  keptSlots: Slot[];
  originalMoves: Turn[];
  replaySteps: number;
  netSteps: number;
  refHtm: number | null;
  origWaitMs: number | null;
  origOpMs: number | null;
  origTotalMs: number | null;
  origIntraPauses: number;
  startPose?: Quaternion;
  isVariant?: boolean;
  variantLabel?: string;
};

export type F2lOriginRep = {
  id: string;
  mode: F2lDrillMode;
  waitMs: number | null;
  opMs: number;
  replaySteps: number;
  netSteps: number;
  intraPauses: number;
  deltaWaitMs: number | null;
  deltaOpMs: number | null;
  deltaSteps: number;
  moves: Turn[];
  verdict: string;
};

export const longPauseThresholdMs = 350;
type F2lSegment = SolveSegment & { slot: Slot };
const pairSegments = new WeakMap<Result, F2lSegment[]>();
const contexts = new WeakMap<Result, Map<Slot, F2lOriginContext | null>>();

export function recordedF2lSegments(record: Result): readonly F2lSegment[] {
  const cached = pairSegments.get(record);
  if (cached) return cached;
  // Shared and skipped slots do not have their own replay moves.
  const pairs = summarizeRecordedSolve(record).segments.flatMap(segment => {
    const slot = slots.find(slot => segment.label === `F2L · ${slot}`);
    return slot && segment.to > segment.from ? [{ ...segment, slot }] : [];
  });
  pairSegments.set(record, pairs);
  return pairs;
}

export function slowestRecordedF2lSegment(record: Result): F2lSegment | null {
  let slowest: F2lSegment | null = null;
  for (const segment of recordedF2lSegments(record)) {
    if (segment.total !== null && Number.isFinite(segment.total) && segment.total >= 0 &&
        (!slowest || segment.total > slowest.total!)) slowest = segment;
  }
  return slowest;
}

export function extractF2lOriginContext(record: Result, slot?: Slot): F2lOriginContext | null {
  const segment = slot ? recordedF2lSegments(record).find(segment => segment.slot === slot) : slowestRecordedF2lSegment(record);
  if (!segment) return null;
  let bySlot = contexts.get(record);
  if (!bySlot) contexts.set(record, bySlot = new Map());
  const cached = bySlot.get(segment.slot);
  if (cached !== undefined) return cached;

  const { segments, moves, steps } = summarizeRecordedSolve(record);
  const { from, to, caseInfo } = segment;
  const startAt = Math.max(0, from - 2);
  const states = frames(questionStart(record.question), moves.slice(0, to));
  const techniqueStart = states[from];
  if (!hasCross(techniqueStart) || hasPair(techniqueStart, segment.slot)) {
    bySlot.set(segment.slot, null);
    return null;
  }
  const leadInSlot = recordedF2lSegments(record).find(pair => pair.to === from)?.slot ?? null;
  const leadInPhase = leadInSlot ? 'F2L' : startAt < from && segments.some(s => s.label === 'Cross' && s.to === from) ? 'Cross' : null;
  const originalMoves = moves.slice(from, to);
  const lastLayerStep = steps.find(step => step.phase === 'OLL' || step.phase === 'PLL');
  const startPose = record.poseSamples?.length
    ? poseDuringSolve(record, lastLayerStep && lastLayerStep.startIndex + 1, steps).seekPoseAt(from)
    : undefined;
  const context: F2lOriginContext = {
    recordId: record.id, solveDate: record.date, solveElapsedMs: effectiveElapsedMs(record),
    slot: segment.slot, caseId: caseInfo?.id ?? null, caseLabel: caseInfo?.label ?? segment.label,
    techniqueStart, transitionStart: states[startAt], leadInMoves: moves.slice(startAt, from), leadInPhase, leadInSlot,
    keptSlots: slots.filter(slot => slot !== segment.slot && hasPair(techniqueStart, slot)),
    originalMoves, replaySteps: originalMoves.length, netSteps: netHtm(originalMoves), refHtm: caseInfo?.refHtm ?? null,
    origWaitMs: segment.observation, origOpMs: segment.operation, origTotalMs: segment.total,
    origIntraPauses: steps.slice(from + 1, to).filter(step => (step.interval?.ms ?? 0) >= longPauseThresholdMs).length,
    startPose,
  };
  bySlot.set(segment.slot, context);
  return context;
}

export function isLeadInComplete(pattern: KPattern, ctx: F2lOriginContext): boolean {
  return hasCross(pattern) && (!ctx.leadInSlot || hasPair(pattern, ctx.leadInSlot)) &&
    ctx.keptSlots.every(slot => hasPair(pattern, slot));
}

export function isOriginGoalReached(pattern: KPattern, ctx: F2lOriginContext): boolean {
  return hasCross(pattern) && hasPair(pattern, ctx.slot) && ctx.keptSlots.every(slot => hasPair(pattern, slot));
}

export function createF2lVariantContext(base: F2lOriginContext): F2lOriginContext {
  const turns = ['U', "U'", 'U2'] as const;
  // Try the full lead-in first. A shorter suffix avoids starting with a
  // transiently solved target if every U offset leaves that old frame solved.
  for (let skip = 0; skip < base.leadInMoves.length; skip++) {
    const leadInMoves = base.leadInMoves.slice(skip);
    const undoLeadIn = invert(leadInMoves);
    // U leaves Cross and kept slots fixed. Reversing the same prefix preserves
    // their positions along the lead-in and reproduces the new technique state.
    const choices = turns.map(turn => {
      const techniqueStart = base.techniqueStart.applyMove(turn);
      return { turn, techniqueStart, transitionStart: apply(undoLeadIn, techniqueStart) };
    }).filter(choice => !hasPair(choice.transitionStart, base.slot));
    if (choices.length) {
      const { turn, techniqueStart, transitionStart } = choices[Math.floor(Math.random() * choices.length)];
      return { ...base, techniqueStart, transitionStart, leadInMoves, isVariant: true, variantLabel: `顶层变式 ${turn}` };
    }
  }
  const turn = turns[Math.floor(Math.random() * turns.length)];
  const techniqueStart = base.techniqueStart.applyMove(turn);
  return { ...base, techniqueStart, transitionStart: techniqueStart, leadInMoves: [], leadInPhase: null, leadInSlot: null,
    isVariant: true, variantLabel: `顶层变式 ${turn}` };
}

type Timing = { at: number | null; cubeAt?: number | null };

function duration(first: Timing, last: Timing): number | null {
  if (first.cubeAt != null && last.cubeAt != null) {
    const ms = deviceDuration(first.cubeAt, last.cubeAt);
    if (ms !== null) return ms;
  }
  if (first.at === null || last.at === null) return null;
  const ms = last.at - first.at;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function isLeadInTurn(move: MoveEntry, boundary: Timing) {
  let sameDeviceTime = false;
  if (move.cubeAt != null && boundary.cubeAt != null) {
    const offset = deviceDuration(boundary.cubeAt, move.cubeAt);
    if (offset === null && deviceDuration(move.cubeAt, boundary.cubeAt) !== null) return true;
    if (offset !== null && offset > 0) return false;
    sameDeviceTime = offset === 0;
  }
  const hostOffset = boundary.at === null ? NaN : move.at - boundary.at;
  return Number.isFinite(hostOffset) ? hostOffset <= 0 : sameDeviceTime;
}

export function evaluateOriginRep(
  ctx: F2lOriginContext,
  mode: F2lDrillMode,
  moves: readonly { move: Turn; at: number; cubeAt?: number | null }[],
  leadInDoneAt: number | null,
  leadInDoneCubeAt: number | null,
): F2lOriginRep {
  const boundary = { at: leadInDoneAt, cubeAt: leadInDoneCubeAt };
  const hasBoundary = mode === 'transition' && (leadInDoneAt !== null || leadInDoneCubeAt !== null);
  const offset = hasBoundary && ctx.leadInMoves.length > 0 ? moves.findLastIndex(move => isLeadInTurn(move, boundary)) + 1 : 0;
  // Callers can supply the full transition or start logging at the target pair.
  const start = offset > 0 ? apply(moves.slice(0, offset).map(entry => entry.move), ctx.transitionStart) : ctx.techniqueStart;
  const execution = moves.slice(offset);
  const states = frames(start, execution.map(entry => entry.move));
  const merged = mergeMoves(execution, states);
  const replay = merged.map(entry => entry.move);
  const first = execution[0], last = execution.at(-1);
  const waitMs = hasBoundary && first ? duration(boundary, first) : null;
  const measuredOpMs = first && last ? duration(first, last) : null;
  const opMs = measuredOpMs ?? 0;
  const netSteps = netHtm(replay);
  const deltaWaitMs = waitMs !== null && ctx.origWaitMs !== null ? waitMs - ctx.origWaitMs : null;
  const deltaOpMs = measuredOpMs !== null && ctx.origOpMs !== null ? measuredOpMs - ctx.origOpMs : null;
  const deltaSteps = netSteps - ctx.netSteps;
  let intraPauses = 0;
  for (let i = 1; i < merged.length; i++) {
    const gap = duration(execution[merged[i - 1].endIndex], execution[merged[i].endIndex]);
    if (gap !== null && gap >= longPauseThresholdMs) intraPauses++;
  }
  const changes: string[] = [];
  if (deltaWaitMs) changes.push(`等待${deltaWaitMs < 0 ? '缩短' : '增加'} ${(Math.abs(deltaWaitMs) / 1000).toFixed(2)}s`);
  if (deltaOpMs) changes.push(`执行${deltaOpMs < 0 ? '缩短' : '增加'} ${(Math.abs(deltaOpMs) / 1000).toFixed(2)}s`);
  if (deltaSteps) changes.push(`化简步数${deltaSteps < 0 ? '减少' : '增加'} ${Math.abs(deltaSteps)} 步`);
  const verdict = replay.length && isOriginGoalReached(states.at(-1)!, ctx)
    ? `完成${changes.length ? `，较原局${changes.join(' · ')}` : '，可对照指标持平'}`
    : '目标槽、Cross 与保留槽尚未全部归位';
  return { id: globalThis.crypto.randomUUID(), mode, waitMs, opMs, replaySteps: replay.length, netSteps, intraPauses,
    deltaWaitMs, deltaOpMs, deltaSteps, moves: replay, verdict };
}
