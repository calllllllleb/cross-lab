// XuShuxi — compact, time-aligned orientation samples for physical full solves.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { axis, colorNames, faces, hasPair, locate, piecesFor, slots, vectors, type Face, type Slot, type Turn } from './cube.ts';
import type { KPattern } from 'cubing/kpuzzle';
import { deviceDuration, type MoveEntry, type Result } from './training.ts';
import { fitClockAlignment, type ClockAlignmentSummary } from './clockAlignment.ts';

export type PoseSample = [at: number, basis: number, x: number, y: number, z: number, w: number];
const unit = 10000;
const nearMs = 220;
const sampleGapMs = 300;
export const rotationThreshold = 35;
const degrees = 180 / Math.PI;
const frontAxis = new Vector3(0, 0, 1);
const topAxis = new Vector3(0, 1, 0);
const levelLow = 0.55;  // ~56° tilt: genuine x/z flip, keep raw 3D orientation
const levelHigh = 0.85; // ~32° tilt: normal white-bottom wrist motion, keep level
const sideVectors = Object.fromEntries(faces.map(f => [f, new Vector3(...vectors[f])])) as Record<Face, Vector3>;

// Keep white-bottom level when the cube has not intentionally flipped (x/z),
// blending smoothly across the transition band so flips never snap.
export function stabilizePose(q: Quaternion, snapYaw = false): Quaternion {
  const up = topAxis.clone().applyQuaternion(q);
  if (up.y <= levelLow) return q.clone();
  const level = levelPose(q, snapYaw);
  if (up.y >= levelHigh) return level;
  const t = (up.y - levelLow) / (levelHigh - levelLow);
  return q.clone().slerp(level, t * t * (3 - 2 * t));
}

function levelPose(q: Quaternion, snapYaw: boolean) {
  const front = frontAxis.clone().applyQuaternion(q);
  let yaw = Math.atan2(front.x, front.z);
  if (snapYaw) yaw = Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
  return new Quaternion().setFromAxisAngle(topAxis, yaw);
}

export function recordPose(samples: PoseSample[], at: number, basis: number, q: Quaternion) {
  const last = samples.at(-1);
  const age = at - (last?.[0] ?? -Infinity);
  if (age < 0 || samples.length >= 900) return;
  if (last?.[1] === basis) {
    const dot = Math.abs((q.x * last[2] + q.y * last[3] + q.z * last[4] + q.w * last[5]) / unit);
    // Save the fast part of a core turn without filling the buffer with wrist jitter.
    const minimumAge = dot < Math.cos(6 / degrees) ? 24 : dot <= Math.cos(2 / degrees) ? 40 : 180;
    if (age < minimumAge) return;
  }
  samples.push([at, basis, Math.round(q.x * unit), Math.round(q.y * unit), Math.round(q.z * unit), Math.round(q.w * unit)]);
}

type Frame = { at: number; basis: number; q: Quaternion };
type PoseStep = { move: Turn; startIndex: number; endIndex: number };
type SliceAxis = 'R' | 'U' | 'F';
// Steps are 1-based. angle is signed radians about the same positive axis as coreDelta.
export type SlicePair = { fromStep: number; toStep: number; axis: Face; angle: number; coreDelta: Quaternion };
type SliceCandidate = Omit<SlicePair, 'axis' | 'coreDelta'> & { axis: SliceAxis; start: MoveEntry; end: MoveEntry };
type SliceBurst = { angle: number; members: SliceCandidate[] } &
  ({ before: number; after: number } | { before?: undefined; after?: undefined });
const sliceGapMs = 550;
const poseDelayMs = 240;
const quarter = Math.PI / 2;
const axisFaces = ['U', 'R', 'F'] as const;

function moveSpan(first: MoveEntry, last: MoveEntry) {
  if (first.cubeAt != null && last.cubeAt != null)
    return deviceDuration(first.cubeAt, last.cubeAt) ?? Infinity;
  return last.at >= first.at ? last.at - first.at : Infinity;
}

function twistAbout(q: Quaternion, axis: Vector3, near: number) {
  const angle = 2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w);
  return angle + 2 * Math.PI * Math.round((near - angle) / (2 * Math.PI));
}

function confirmSlice(samples: Frame[], candidates: SliceCandidate[], first: SliceCandidate,
    last: SliceCandidate, earliest: number) {
  const axis = sideVectors[first.axis];
  const angle = first === last ? first.angle : first.angle + last.angle;
  const delta = new Quaternion().setFromAxisAngle(axis, angle);
  const half = Math.abs(angle) === Math.PI;
  const next = candidates.find(candidate => candidate.fromStep > last.toStep);
  const until = Math.min(last.end.at + sliceGapMs, next ? Math.max(last.end.at, next.start.at + 25) : Infinity);
  let match: { before: number; after: number; angle: number; score: number } | undefined;
  for (let i = earliest; i < samples.length; i++) {
    const before = samples[i];
    if (before.at < first.start.at - sliceGapMs) continue;
    if (before.at > first.start.at + 45) break;
    const expected = before.q.clone().multiply(delta);
    for (let j = i + 1; j < samples.length; j++) {
      const after = samples[j];
      const previous = samples[j - 1];
      const gap = after.at - previous.at;
      if (after.basis !== before.basis || gap > sliceGapMs || after.at > until) break;
      if (after.at < last.end.at - 70 ||
          (after.at > last.end.at + poseDelayMs && (gap <= sampleGapMs || previous.at > last.end.at + 45))) continue;
      const error = expected.angleTo(after.q) * degrees;
      const travel = before.q.angleTo(after.q) * degrees;
      // A parallel outer-layer pair leaves the sensor still. Require strong
      // evidence along the predicted axis, even if the intermediate frame was lost.
      if (error > (half ? 45 : 36) || travel - error < (half ? 80 : 36)) continue;
      const score = error + 0.05 * (Math.abs(first.start.at - before.at) + Math.abs(last.end.at - after.at));
      if (!match || score < match.score) match = { before: i, after: j, angle, score };
    }
  }
  if (match && !half) {
    const before = samples[match.before], after = samples[match.after];
    const until = Math.min(after.at + 650, next?.start.at ?? Infinity);
    // An isolated apparent quarter turn that rolls right back without another
    // opposite pair is wrist motion, not a persistent change of the core.
    for (let i = match.after + 1; i < samples.length; i++) {
      const frame = samples[i];
      if (frame.at >= until || frame.basis !== before.basis || frame.at - samples[i - 1].at > sampleGapMs) break;
      if (before.q.angleTo(frame.q) < 25 / degrees) return undefined;
    }
  }
  // A direct half turn has the same matrix in both directions. If the gyroscope
  // saw the intermediate arc, use it to choose the visual direction.
  if (match && half && first === last) {
    const inverse = samples[match.before].q.clone().invert();
    for (let i = match.before + 1; i < match.after; i++) {
      const relative = inverse.clone().multiply(samples[i].q);
      const twist = twistAbout(relative, axis, 0);
      if (Math.abs(twist) > 25 / degrees && Math.abs(twist) < 145 / degrees &&
          relative.angleTo(new Quaternion().setFromAxisAngle(axis, twist)) < 35 / degrees) {
        match.angle = Math.sign(twist) * Math.PI;
        break;
      }
    }
  }
  return match;
}

function findSliceBursts(samples: Frame[], result: Result, steps: readonly PoseStep[]): SliceBurst[] {
  if (result.source !== 'gan' || samples.length < 2) return [];
  const candidates = steps.flatMap((first, i): SliceCandidate[] => {
    const next = steps[i + 1];
    if (!next || first.move[0] === next.move[0] || axis(first.move) !== axis(next.move)) return [];
    const half = first.move.endsWith('2');
    if (half !== next.move.endsWith('2') || (!half && first.move[1] === next.move[1])) return [];
    const start = result.moves[first.startIndex], end = result.moves[next.endIndex];
    if (moveSpan(start, end) > (half ? 220 : 160)) return [];
    const positive = axisFaces[axis(first.move)];
    // A face turn is clockwise about its outward normal. About the positive
    // axis, the core turns by the negative of the parallel outer-layer angle.
    // E.g. R' + L is +90° on +X, so both the slice angle and coreDelta are -90°.
    const inverse = start.move.endsWith("'");
    const angle = (half ? Math.PI : quarter) * (first.move[0] === positive ? 1 : -1) * (inverse ? -1 : 1);
    return [{ fromStep: i + 1, toStep: i + 2, axis: positive, angle, start, end }];
  });
  const bursts: SliceBurst[] = [];
  let nextStep = 1;
  let earliest = 0;
  for (const first of candidates) {
    if (first.fromStep < nextStep) continue;
    const second = Math.abs(first.angle) === quarter && candidates.find(candidate =>
      candidate.fromStep === first.toStep + 1 && candidate.axis === first.axis && candidate.angle === first.angle &&
      moveSpan(first.start, candidate.end) <= 220);
    const doubled = second && confirmSlice(samples, candidates, first, second, earliest);
    const match = doubled || confirmSlice(samples, candidates, first, first, earliest);
    if (!match) {
      const last = second || first;
      const previous = bursts.at(-1);
      const prior = previous?.members.at(-1);
      const tail = samples.at(-1)!;
      // A completed solve can stop the gyro during its final slice. Require a
      // recent measured burst on the same axis and allow only a trailing AUF.
      if (result.achieved === 'Full' && prior?.axis === first.axis && previous?.after !== undefined &&
          samples[previous.after].basis === tail.basis &&
          moveSpan(prior.end, first.start) <= sliceGapMs && result.moves.at(-1)!.at - tail.at <= sampleGapMs &&
          tail.at < last.end.at + 45 &&
          (last.toStep === steps.length || (last.toStep === steps.length - 1 && steps[last.toStep].move[0] === 'U'))) {
        const members = second ? [first, second] : [first];
        bursts.push({ angle: first.angle * members.length, members });
        break;
      }
      continue;
    }

    const last = doubled && second ? second : first;
    bursts.push({ before: match.before, after: match.after, angle: match.angle, members: last === first ? [first] : [first, last] });
    earliest = match.after;
    nextStep = last.toStep + 1;
  }
  return bursts;
}

const rawFrames = (result: Result): Frame[] => (result.poseSamples ?? []).map(([at, basis, x, y, z, w]) =>
  ({ at, basis, q: new Quaternion(x, y, z, w).normalize() }));
const rawSteps = (result: Result): PoseStep[] => result.moves.map(({ move }, i) => ({ move, startIndex: i, endIndex: i }));

export function prepareSolvePose(result: Result) {
  const fit = result.source === 'gan' ? fitClockAlignment(result.moves) : null;
  const clockAlignment: ClockAlignmentSummary | null = fit && {
    slope: fit.slope, intercept: fit.intercept, anchorCount: fit.anchorCount, rmseMs: fit.rmseMs,
  };
  const aligned = fit && fit.rmseMs <= 80;
  // Use the same timeline for grip switches, slice confirmation and move seeks.
  // The original receipt times and device durations still back the review metrics.
  const timing = aligned && result.poseSamples?.length
    ? { ...result, moves: result.moves.map(move => ({ ...move, at: fit.alignedMoveAt(move) })) } : result;
  return { timing, raw: rawFrames(result), clockAlignment };
}

export function sliceMoveIndices(result: Result, merged: readonly PoseStep[], prepared?: ReturnType<typeof prepareSolvePose>) {
  const indices = new Set<number>();
  if (result.source !== 'gan' || !result.poseSamples?.length || merged.length === result.moves.length) return indices;
  const { timing, raw: samples } = prepared ?? prepareSolvePose(result);
  const hidden = new Set(merged.flatMap(({ startIndex, endIndex }) => startIndex === endIndex ? [] : [startIndex, endIndex]));
  for (const { members } of findSliceBursts(samples, timing, rawSteps(timing))) {
    for (const pair of members) {
      if (hidden.has(pair.fromStep - 1) || hidden.has(pair.toStep - 1)) {
        indices.add(pair.fromStep - 1);
        indices.add(pair.toStep - 1);
      }
    }
  }
  // Keep any half-turn pair already confirmed in the merged representation.
  if (indices.size) {
    for (const { members } of findSliceBursts(samples, timing, merged)) {
      for (const pair of members) {
        for (let i = merged[pair.fromStep - 1].startIndex; i <= merged[pair.toStep - 1].endIndex; i++) indices.delete(i);
      }
    }
  }
  return indices;
}

function separateCore(samples: Frame[], bursts: SliceBurst[]) {
  const slicePairs: SlicePair[] = [];
  const bridged = new Set<number>();
  const hand: Frame[] = [];
  const cores = [new Quaternion()];
  let settledCore = cores[0];
  for (const { before, after, angle, members } of bursts) {
    const first = members[0], last = members.at(-1)!;
    const axis = sideVectors[first.axis];
    const pairAngle = angle / members.length;
    for (const { fromStep, toStep, axis: face } of members) {
      const coreDelta = new Quaternion().setFromAxisAngle(axis, pairAngle);
      slicePairs.push({ fromStep, toStep, axis: face, angle: pairAngle, coreDelta });
      while (cores.length < toStep) cores.push(cores.at(-1)!);
      cores.push(cores.at(-1)!.clone().multiply(coreDelta).normalize());
    }

    // The final inferred burst advances the move-boundary core only. The
    // remaining real samples still use the last gyro-confirmed core.
    if (after === undefined) break;

    // Take the discrete core change at the move boundary for replay. For the
    // sensor samples, remove the measured twist across its delayed gyro window.
    const inverseCore = settledCore.clone().invert();
    while (hand.length <= before) {
      const frame = samples[hand.length];
      hand.push({ ...frame, q: frame.q.clone().multiply(inverseCore).normalize() });
    }
    const inverse = samples[before].q.clone().invert();
    const total = twistAbout(inverse.clone().multiply(samples[after].q), axis, angle);
    let progress = 0;
    for (let i = before + 1; i <= after; i++) {
      const previous = samples[i - 1], frame = samples[i];
      if (frame.at - previous.at > sampleGapMs && previous.at <= last.end.at + poseDelayMs && frame.at >= first.start.at - 45)
        bridged.add(previous.at);
      const time = (frame.at - samples[before].at) / Math.max(1, samples[after].at - samples[before].at);
      const measured = twistAbout(inverse.clone().multiply(frame.q), axis, angle * time);
      progress = i === after ? 1 : Math.min(1, Math.max(progress, measured / total));
      const core = settledCore.clone().multiply(new Quaternion().setFromAxisAngle(axis, angle * progress));
      hand.push({ ...frame, q: frame.q.clone().multiply(core.invert()).normalize() });
    }
    settledCore = cores.at(-1)!;
  }
  if (!slicePairs.length) return { samples, slicePairs, cores, bridged };
  const inverse = settledCore.clone().invert();
  while (hand.length < samples.length) {
    const frame = samples[hand.length];
    hand.push({ ...frame, q: frame.q.clone().multiply(inverse).normalize() });
  }
  return { samples: hand, slicePairs, cores, bridged };
}
type Grip = { q: Quaternion; top: Face; front: Face; label: string };
export type RotationDetail = { step: number; degrees: number; move: string; fromGrip: string; toGrip: string };

const grips: Grip[] = faces.flatMap(top => faces.flatMap(front => {
  const up = sideVectors[top], forward = sideVectors[front];
  if (up.dot(forward) !== 0) return [];
  const basis = new Matrix4().makeBasis(up.clone().cross(forward), up, forward);
  return [{ q: new Quaternion().setFromRotationMatrix(basis).invert(), top, front,
    label: `${colorNames[front]}前 · ${colorNames[top]}顶` }];
}));
const whiteBottomGrips = ['F', 'L', 'B', 'R'].map(front => grips.find(grip => grip.top === 'U' && grip.front === front)!);
const gripSnapAngle = 31 / degrees;
const yawTiltFloor = Math.cos(50 / degrees);
const settleMs = 70;

function nearestGrip(q: Quaternion, choices = grips) {
  let grip = choices[0], dot = 0;
  for (const candidate of choices) {
    const similarity = Math.abs(q.dot(candidate.q));
    if (similarity > dot) { grip = candidate; dot = similarity; }
  }
  return { grip, angle: 2 * Math.acos(Math.min(1, dot)) };
}

function observedGrip(q: Quaternion, stable?: Grip) {
  if ((!stable || stable.top === 'U') && topAxis.clone().applyQuaternion(q).y >= yawTiltFloor) {
    // The vertical twist stays meaningful even with a sustained tilted wrist.
    const yaw = Math.atan2(2 * q.y * q.w, q.w * q.w - q.y * q.y) * degrees;
    const index = stable ? whiteBottomGrips.indexOf(stable) : Math.round(yaw / 90);
    const delta = (yaw - index * 90 + 540) % 360 - 180;
    // Require 60° to leave each held yaw sector, including the approach to y2.
    const quarters = Math.sign(delta) * Math.floor((Math.abs(delta) + 30) / 90);
    if (stable || Math.abs(delta) <= gripSnapAngle * degrees)
      return whiteBottomGrips[(index + quarters + 4) % 4];
  }
  const nearest = nearestGrip(q);
  return nearest.angle <= gripSnapAngle ? nearest.grip : undefined;
}

type GripSwitch = { from: Grip; to: Grip; at: number; previouslyHeldUntil: number; step: number; run: number };

function describeSwitch(from: Grip, to: Grip) {
  const delta = to.q.clone().multiply(from.q.clone().invert());
  const [x, y, z] = [delta.x, delta.y, delta.z].map(value => delta.w < 0 ? -value : value);
  const axes = [{ name: 'x', value: x }, { name: 'y', value: y }, { name: 'z', value: z }];
  // A compound grip change uses its dominant observer axis for the notation.
  const axis = axes.reduce((best, next) => Math.abs(next.value) > Math.abs(best.value) + 1e-6 ? next : best);
  const angle = Math.abs(delta.w) < 1e-6 ? 180 : 90;
  const exactAxis = axes.filter(component => Math.abs(component.value) > 1e-6).length === 1 ? axis.name : undefined;
  return { degrees: angle, move: axis.name + (angle === 180 ? '2' : axis.value > 0 ? "'" : ''), exactAxis };
}

function gripSwitches(samples: Frame[], moves: Result['moves'], connected: (a: Frame, b: Frame) => boolean,
    lastLayerFrom = Infinity): RotationDetail[] {
  if (moves.length < 2) return [];
  const began = moves[0].at;
  const frames = samples.filter(frame => frame.at >= began);
  const anchor = samples.findLast(frame => frame.at < began && began - frame.at <= 100);
  // Still samples are sparse. A nearby pre-start frame can anchor the first
  // turn if no frame was saved at the boundary, but can never emit a switch.
  if (anchor && frames[0]?.basis === anchor.basis && frames[0].at - began > 100 &&
      frames[0].at - anchor.at <= sampleGapMs) frames.unshift({ ...anchor, at: began });
  const switches: GripSwitch[] = [];
  const stepAt = (at: number) => moves.findIndex((move, i) => i > 0 && !move.recovered && move.at >= at) + 1;
  for (let run = 0, start = 0; start < frames.length; run++) {
    let end = start + 1;
    while (end < frames.length && connected(frames[end - 1], frames[end])) end++;

    let stable: Grip | undefined;
    let heldUntil = 0;
    let pending: { grip: Grip; at: number; seenAt: number; startedTurning: boolean; angle: number } | undefined;
    function settle() {
      if (!stable || !pending) return;
      const step = stepAt(pending.at);
      if (step) switches.push({ from: stable, to: pending.grip, at: pending.at, previouslyHeldUntil: heldUntil, step, run });
      stable = pending.grip;
      heldUntil = pending.seenAt;
      pending = undefined;
    }
    for (let i = start; i < end; i++) {
      const frame = frames[i];
      const observed = observedGrip(frame.q, stable);
      if (!observed) {
        if (pending && frame.at - pending.seenAt > 180) pending = undefined;
        continue;
      }
      if (!stable || observed === stable) {
        stable = observed;
        heldUntil = frame.at;
        pending = undefined;
        continue;
      }
      const angle = observed.q.angleTo(frame.q);
      if (pending?.grip === observed) {
        pending.seenAt = frame.at;
        pending.angle = Math.min(pending.angle, angle);
        if (frame.at - pending.at >= settleMs) settle();
      } else {
        const startedTurning = i > start && stable.q.angleTo(frames[i - 1].q) >= 25 / degrees;
        pending = { grip: observed, at: frame.at, seenAt: frame.at, startedTurning, angle };
      }
    }
    // Sparse streams can end immediately after a yaw lands on a live turn.
    // Nothing from the following calibration or dropout confirms that hold.
    if (stable && pending && pending.grip.top === stable.top && frames[end - 1].at - pending.seenAt <= 100) {
      const step = stepAt(pending.at);
      const moveAt = moves[step - 1]?.at;
      if (moveAt !== undefined && moveAt - pending.at <= 100 &&
          (pending.angle <= 22 / degrees || (pending.startedTurning && moveAt - pending.at <= 45))) settle();
    }
    start = end;
  }

  const stableSwitches: GripSwitch[] = [];
  for (const change of switches) {
    const previous = stableSwitches.at(-1);
    if (previous?.run === change.run && previous.to === change.from) {
      const elapsed = change.at - previous.at;
      const held = change.previouslyHeldUntil - previous.at;
      const yaw = previous.from.top === previous.to.top && change.from.top === change.to.top;
      // A last-layer wrist roll can spend extra time between its hold and the
      // return landing. Count how long the sideways grip was actually held.
      const lastLayerRoll = previous.step >= lastLayerFrom && previous.from.top === 'U' && held < 780 && elapsed < 1600;
      if (change.to === previous.from && (yaw ? (elapsed < 500 && held < 215) :
        elapsed < 700 || change.step - previous.step <= 3 || (elapsed < 1050 && held < 350) || lastLayerRoll)) {
        stableSwitches.pop();
        continue;
      }
      if (change.to !== previous.from && elapsed <= 380 && held <= 250) {
        const axis = describeSwitch(previous.from, previous.to).exactAxis;
        if (axis && axis === describeSwitch(change.from, change.to).exactAxis) {
          stableSwitches[stableSwitches.length - 1] = { ...change, from: previous.from };
          continue;
        }
      }
    }
    stableSwitches.push(change);
  }

  const byStep = new Map<number, RotationDetail>();
  for (const { step, from, to } of stableSwitches) {
    const { degrees, move } = describeSwitch(from, to);
    if (degrees >= (byStep.get(step)?.degrees ?? 0))
      byStep.set(step, { step, degrees, move, fromGrip: from.label, toGrip: to.label });
  }
  return [...byStep.values()];
}

const wristTiltFloor = Math.cos(60 / degrees);
const wristHoldFloor = 0.8;
const handUp = (q: Quaternion) => topAxis.clone().applyQuaternion(q).y;

function sliceLevelWindows(samples: Frame[], bursts: SliceBurst[], connected: (a: Frame, b: Frame) => boolean) {
  const windows: { from: number; to: number }[] = [];
  for (let start = 0; start < bursts.length;) {
    const first = bursts[start];
    if (first.before === undefined) break;
    let end = start + 1, after = first.after;
    let half = Math.abs(first.angle) === Math.PI;
    for (; end < bursts.length; end++) {
      const next = bursts[end];
      const previous = bursts[end - 1].members.at(-1)!;
      if (next.after === undefined || next.members[0].axis !== previous.axis ||
          next.members[0].start.at - previous.end.at > sampleGapMs) break;
      half ||= Math.abs(next.angle) === Math.PI;
      after = next.after;
    }
    // A fast M2 run must have a white-bottom hold on both sides and stay in
    // that hemisphere throughout. A sideways grip or a gyro break ends the evidence.
    if (half && handUp(samples[first.before].q) >= wristHoldFloor && handUp(samples[after].q) >= wristHoldFloor &&
        samples.slice(first.before + 1, after + 1).every((frame, index) =>
          handUp(frame.q) >= wristTiltFloor && connected(samples[first.before + index], frame))) {
      windows.push({ from: samples[first.before].at, to: samples[after].at });
    }
    start = end;
  }
  return windows;
}

export function poseDuringSolve(result: Result, lastLayerFrom?: number, reviewSteps?: readonly PoseStep[],
    prepared = prepareSolvePose(result)) {
  const { timing, raw, clockAlignment } = prepared;
  const steps = reviewSteps ?? rawSteps(result);
  const bursts = findSliceBursts(raw, timing, steps);
  const { samples, slicePairs, cores, bridged } = separateCore(raw, bursts);
  const connected = (before: Frame, after: Frame) => before.basis === after.basis &&
    (after.at - before.at <= sampleGapMs || (after.at - before.at <= sliceGapMs && bridged.has(before.at)));
  const levelWindows = sliceLevelWindows(samples, bursts, connected);
  function frameBefore(at: number) {
    let low = 0, high = samples.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (samples[middle].at <= at) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }
  function nearest(at: number) {
    if (Number.isNaN(at)) return undefined;
    let index = frameBefore(at);
    const before = samples[index], after = samples[index + 1];
    if (after && (!before || after.at - at < at - before.at))
      return after.at - at <= nearMs ? after : undefined;
    if (!before || at - before.at > nearMs) return undefined;
    // Match the earliest frame on ties, including calibration at the same time.
    while (samples[index - 1]?.at === before.at) index--;
    return samples[index];
  }
  function sampleAt(at: number, out: Quaternion) {
    const index = frameBefore(at);
    const before = samples[index];
    const after = samples[index + 1];
    if (!before || (at - before.at > sampleGapMs && (!after || !connected(before, after)))) return false;
    out.copy(before.q);
    // Extend the gap only between same-basis frames that proved a core turn.
    if (after && connected(before, after))
      out.slerp(after.q, (at - before.at) / (after.at - before.at));
    return true;
  }
  const moves = steps.map(({ endIndex }) => {
    const move = timing.moves[endIndex];
    if (move.recovered) return undefined;
    const near = nearest(move.at);
    if (near) return near;
    const before = samples[frameBefore(move.at)];
    const q = new Quaternion();
    return before && bridged.has(before.at) && sampleAt(move.at, q) ? { at: move.at, basis: before.basis, q } : undefined;
  });
  const origin = result.observationMs === null ? undefined : nearest(-result.observationMs);
  const rotationDetails = gripSwitches(samples, timing.moves, connected, lastLayerFrom);
  const rotations = rotationDetails.map(({ step, degrees }) => ({ step, degrees }));
  const coreAt = (step: number) => cores[Math.min(Math.max(0, step), cores.length - 1)];
  function replayHand(q: Quaternion, at: number, snapYaw = false) {
    const stabilized = stabilizePose(q, snapYaw);
    const window = levelWindows.find(({ from, to }) => from < at && at < to);
    if (!window) return stabilized;
    const up = handUp(q);
    if (up <= wristTiltFloor || up >= levelHigh) return stabilized;
    // Fade at the hold boundaries and retain the yaw and discrete core turns.
    const weight = Math.min(1, (at - window.from) / settleMs, (window.to - at) / settleMs,
      (up - wristTiltFloor) / (levelLow - wristTiltFloor));
    return stabilized.slerp(levelPose(q, snapYaw), weight * 0.85);
  }
  // Level the hands first, then restore the core that belongs to the visible step.
  function replayPoseAt(at: number, step: number, out: Quaternion) {
    if (!sampleAt(at, out)) return false;
    out.copy(replayHand(out, at)).multiply(coreAt(step));
    return true;
  }
  function seekPoseAt(step: number) {
    if (step < 0 || step > steps.length) return undefined;
    const entry = steps[step - 1];
    const at = entry ? timing.moves[entry.endIndex].at : timing.moves[0]?.at ?? 0;
    const q = new Quaternion();
    // Use the first nearby frame if no preceding sample covers this seek.
    if (!sampleAt(at, q)) {
      const nearby = nearest(at);
      if (!nearby) return undefined;
      q.copy(nearby.q);
    }
    return replayHand(q, at, true).multiply(coreAt(step));
  }
  function whiteBottomAt(at: number) {
    const q = new Quaternion();
    if (sampleAt(at, q)) {
      const current = nearestGrip(stabilizePose(q, true), whiteBottomGrips);
      if (current.angle <= gripSnapAngle) return current.grip.q.clone();
    }
    const last = frameBefore(at);
    for (let i = last; i >= 0 && samples[i].basis === samples[last].basis; i--) {
      const candidate = nearestGrip(stabilizePose(samples[i].q, true), whiteBottomGrips);
      if (candidate.angle <= gripSnapAngle) return candidate.grip.q.clone();
    }
    return undefined;
  }
  const moveAt = (rawIndex: number) => timing.moves[rawIndex].at;
  return { moves, origin, rotations, rotationDetails, sampleAt, whiteBottomAt, slicePairs, replayPoseAt, seekPoseAt,
    moveAt, clockAlignment };
}

export function gripLabel(q: Quaternion) {
  const directions = faces.map(face => ({ face, vector: sideVectors[face].clone().applyQuaternion(q) }));
  const find = (axis: Vector3) => directions.find(side => side.vector.dot(axis) > 0.83)?.face;
  const front = find(frontAxis);
  const top = find(topAxis);
  return front && top ? `${colorNames[front]}前 · ${colorNames[top]}顶` : '斜持';
}

// Estimate visible faces in a 3-face viewing direction (top + front + angled
// side, matching the 3D angled camera). Stabilizes upright white-bottom grips
// so lookahead matches the leveled 3-face review view.
export function pairLookahead(state: KPattern, slot: Slot, q: Quaternion) {
  const viewQ = stabilizePose(q, true);
  const eye = new Vector3(0.48, 0.42, 1).normalize();
  return piecesFor(slot).slice(-2).map(piece => {
    const location = locate(state, piece);
    const visible = location.stickers.filter(({ face }) =>
      sideVectors[face].clone().applyQuaternion(viewQ).dot(eye) > 0.20);
    return { role: piece.role === 'edge' ? '棱' : '角', position: location.location,
      visible: visible.map(({ face }) => face) };
  });
}

export type F2LPauseAdvice = {
  kind: 'transition' | 'execution'; actualSlot: Slot; actualTags: string[];
  recommended?: { slot: Slot; reasons: string[] };
};

function f2lPairFeatures(state: KPattern, slot: Slot, grip?: Grip) {
  const [edge, corner] = piecesFor(slot).slice(-2).map(piece => locate(state, piece));
  const edgeTop = edge.location.startsWith('U'), cornerTop = corner.location.startsWith('U');
  const bothTop = edgeTop && cornerTop;
  const adjacent = edge.stickers.every(sticker => corner.stickers.some(side => side.face === sticker.face));
  const matches = edge.stickers.filter(sticker => corner.stickers.some(side =>
    side.face === sticker.face && side.color === sticker.color)).length;
  const paired = adjacent && matches === 2;
  const nearPair = adjacent && bothTop && matches === 1;
  const trapped = (!edgeTop && !edge.home) || (!cornerTop && !corner.home);

  const back = grip && faces[(faces.indexOf(grip.front) + 3) % faces.length];
  const onFB = (face: Face) => face === grip?.front || face === back;
  // A U-layer edge is oriented when its U sticker has a current FB-axis color.
  // In a middle slot, compare the FB face's sticker to the same color axis.
  const eoSticker = edge.stickers.find(({ face }) => edgeTop ? face === 'U' : !edge.location.startsWith('D') && onFB(face));
  const noRotation = !!grip && !!eoSticker && onFB(eoSticker.color);
  const visible = ({ face }: { face: Face }) => face !== 'D' && face !== back;
  const edgeVisible = grip ? edge.stickers.filter(visible).length : 0;
  const cornerVisible = grip ? corner.stickers.filter(visible).length : 0;
  const bothVisible = edgeVisible > 0 && cornerVisible > 0;
  const obscured = !!grip && (edgeVisible === 0 || cornerVisible <= 1);
  const rearSlot = !!back && slot.includes(back);
  // Readiness and EO dominate. Visibility matters more than the one-point rear-slot tie-break.
  const score = (noRotation ? 36 : 0) + (paired ? 34 : nearPair ? 8 : 0) + (bothTop ? 8 : 0) +
    (edgeTop ? 9 : edge.home ? 2 : -6) + (cornerTop ? 10 : corner.home ? 2 : -7) +
    2 * (edgeVisible + cornerVisible) - (obscured ? 6 : 0) + Number(rearSlot);
  const tags = [grip && (noRotation ? '免转体' : '需转体'), paired ? '已成对' : nearPair && '准成对',
    bothTop ? '双块顶层' : trapped && '有块卡槽', obscured ? '有块遮挡' : bothVisible && '双块可见']
    .filter((tag): tag is string => typeof tag === 'string').slice(0, 3);
  return { slot, score, noRotation, paired, bothTop, bothVisible, rearSlot, tags };
}

export function adviseF2LPause(state: KPattern, actualSlot: Slot, kind: F2LPauseAdvice['kind'], q?: Quaternion): F2LPauseAdvice {
  const grip = q && nearestGrip(q, whiteBottomGrips).grip;
  const actual = f2lPairFeatures(state, actualSlot, grip);
  const advice: F2LPauseAdvice = { kind, actualSlot, actualTags: actual.tags };
  if (kind === 'transition' && grip) {
    const best = slots.filter(slot => !hasPair(state, slot)).map(slot => f2lPairFeatures(state, slot, grip))
      .sort((a, b) => b.score - a.score)[0];
    if (best && best.slot !== actualSlot && best.noRotation && (best.paired || best.bothTop) && best.score - actual.score >= 18) {
      const reasons = ['免转体', best.paired ? '已成对' : '双块顶层'];
      if (best.paired && best.bothTop) reasons.push('双块顶层');
      else if (best.rearSlot) reasons.push('后槽优先');
      else if (best.bothVisible) reasons.push('双块可见');
      advice.recommended = { slot: best.slot, reasons };
    }
  }
  return advice;
}
