// XuShuxi — estimate Cross execution in the solver's fixed cube coordinates.
import { Quaternion, Vector3 } from 'three';
import { colorNames, combineTurns, faces, turns, vectors, type Face, type Turn } from './cube.ts';
import { evaluateStepExpectation, type PersonalMoveModel } from './moveModel.ts';

export type CrossStepPlan = {
  worldMove: Turn;
  localMove: Turn;
  displayMove: string;
  ccwDouble?: boolean;
  hand: 'L' | 'R';
  finger: string;
  rotationBefore?: string;
};

export type CrossErgonomics = {
  moves: Turn[];
  steps: CrossStepPlan[];
  score: number;
  startPose: Quaternion;
  stepPoses: Quaternion[];
  gripSummary: string;
  rotations: number;
  predictedMs?: number;
  personalCalibrated?: boolean;
};

const [U, R, F, D, L, B] = faces.map((_, i) => i);
const faceOf = (move: number) => Math.floor(move / 3);
const moveCodes = new Map(turns.map((move, i) => [move, i]));
const opposite = (a: number, b: number) => Math.abs(a - b) === 3;
const maxRotations = 2;

type Grip = {
  pose: Quaternion;
  white: number;
  front: Face;
  toWhiteDown: number;
  localMoves: number[];
  rolls: { grip: number; cost: number }[];
};

function buildGrips(): Grip[] {
  const directions = faces.map(face => new Vector3(...vectors[face]));
  const quarterRolls = [R, U, F].flatMap(axis => [-1, 1].map(sign => ({
    rotation: new Quaternion().setFromAxisAngle(directions[axis], sign * Math.PI / 2),
    cost: axis === U ? 142 : 168,
  })));
  const grips: Grip[] = [];
  const ids = new Map<string, number>();
  function add(pose: Quaternion) {
    const local = directions.map(direction => {
      const vector = direction.clone().applyQuaternion(pose);
      return directions.findIndex(dir => dir.dot(vector) > 0.99);
    });
    const key = local.join('');
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const white = local[D];
    const id = grips.length;
    ids.set(key, id);
    grips.push({ pose, white, front: faces[local.indexOf(F)], toWhiteDown: white === D ? 0 : white === U ? 2 : 1,
      localMoves: turns.map((_, move) => local[faceOf(move)] * 3 + move % 3), rolls: [] });
    return id;
  }
  add(new Quaternion());
  for (const grip of grips) grip.rolls = quarterRolls.map(({ rotation, cost }) => ({
    grip: add(grip.pose.clone().premultiply(rotation).normalize()), cost,
  }));
  return grips;
}

const grips = buildGrips();

export function toLocalMove(move: Turn, pose?: Quaternion): Turn {
  if (!pose) return move;
  let closest = grips[0];
  let similarity = Math.abs(closest.pose.dot(pose));
  for (const grip of grips) {
    // Absolute dot product treats q and -q as the same grip.
    const dot = Math.abs(grip.pose.dot(pose));
    if (dot > similarity) { closest = grip; similarity = dot; }
  }
  return turns[closest.localMoves[moveCodes.get(move)!]];
}

const isSide = (face: number) => face === R || face === L;
const isTopBottom = (face: number) => face === U || face === D;

// Costs are relative execution estimates, in millisecond-sized units.
const quarter = [75, 78, 128, 92, 78, 205];
const half = [108, 118, 188, 145, 118, 335];
const wristReset = [52, 0, 68, 39, 0, 38];
const right = 0, left = 1;
const handFactors = [1, 3];
const preferredHand = (face: number, power: number) => face === D
  ? (power === 1 ? right : left) : (power === 1 ? left : right);

function pairCost(previous: number, move: number, sameHand: boolean) {
  const a = faceOf(previous), b = faceOf(move);
  if ((a === F && b === B) || (a === B && b === F)) return 125;
  const sideAndVertical = (isSide(a) && isTopBottom(b)) || (isSide(b) && isTopBottom(a));
  if (!sameHand) return opposite(a, b) ? -32 : sideAndVertical ? -14 : 0;
  if (sideAndVertical && (a === D || b === D)) return 83 + ((a === D ? previous : move) % 3 === 2 ? 40 : 0);
  if (opposite(a, b) && isTopBottom(a)) return 72;
  return 0;
}

const actions = turns.map((_, move) => {
  const face = faceOf(move), power = move % 3;
  const hands = face === R ? [right] : face === L ? [left] : [right, left];
  const preferred = preferredHand(face, power);
  return hands.map(hand => {
    const factor = handFactors[hand];
    const alternate = hand !== preferred && !isSide(face) && face !== B && power !== 2 ? (face === F ? 26 : 32) : 0;
    const base = (power === 2 ? half : quarter)[face] + alternate;
    const next: number[] = [], costs: number[] = [];
    for (let wrists = 0; wrists < 9; wrists++) {
      const wrist = Math.floor(wrists / factor) % 3;
      const bend = power + 1;
      // A reversed side turn unwinds the wrist. A finger flick needs its thumb support back first.
      const end = isSide(face) && power !== 2 && (wrist === 0 || wrist === bend) ? bend : 0;
      next.push(wrists + (end - wrist) * factor);
      costs.push(base + (isSide(face) ? (wrist === bend || (wrist && power === 2) ? 25 : 0) : wrist ? wristReset[face] : 0));
    }
    const links = turns.flatMap((_, previous) => [pairCost(previous, move, hand === right), pairCost(previous, move, hand === left)]);
    return { hand, next, costs, links };
  });
});

type Choice = { score: number; predictedMs: number; grip: number; move: number; action: number; previous?: Choice };
type TurnTiming = (local: number, previous?: number, rollMs?: number) => number;
const personalTimings = new WeakMap<PersonalMoveModel, TurnTiming>();

function crossTiming(model: PersonalMoveModel): TurnTiming {
  const cached = personalTimings.get(model);
  if (cached) return cached;
  const means: (number | null)[] = [];
  const mean = (local: number, previous: number | undefined, hasRotation: boolean) => {
    const key = ((previous ?? turns.length) * turns.length + local) * 2 + Number(hasRotation);
    if (means[key] === undefined) {
      const prediction = evaluateStepExpectation(model, { role: 'intra', phase: 'Cross', actualMs: 1,
        localMove: turns[local], prevLocalMove: previous === undefined ? null : turns[previous], hasRotation });
      means[key] = prediction && (!hasRotation || prediction.tier !== 'global') ? prediction.meanMs : null;
    }
    return means[key];
  };
  const timing: TurnTiming = (local, previous, rollMs) => {
    // The gyro model measures the roll and its following turn in one interval.
    // A roll resets the finger sequence. Fall back to a roll cost when no rotation timing is available.
    const turn = mean(local, previous, false) ?? (local % 3 === 2 ? half : quarter)[faceOf(local)];
    return rollMs === undefined ? turn : mean(local, undefined, true) ?? turn + rollMs;
  };
  personalTimings.set(model, timing);
  return timing;
}

const cheaper = (predictedMs: number, score: number, current: Choice | undefined) =>
  !current || predictedMs < current.predictedMs || (predictedMs === current.predictedMs && score < current.score);

type Layer = { choices: (Choice | undefined)[]; active: number[] };
type Boundary = [Layer?, Layer?];
const statesPerGrip = 9 * 2;
const groupCount = grips.length * (maxRotations + 1);
const newLayer = (): Layer => ({ choices: Array(groupCount * statesPerGrip), active: [] });

function advance(source: Boundary | undefined, move: number, remaining: number, target: Layer, scale: number,
    timing: TurnTiming | undefined, swap = 0) {
  function place(gripId: number, rotations: number, wrists: number, previous: Choice | undefined, base: number, rollMs?: number) {
    // An earlier swap can change the actual preceding turn at this boundary.
    if (previous && faceOf(previous.move) === faceOf(move)) return;
    const grip = grips[gripId];
    if (grip.toWhiteDown > Math.min(remaining, maxRotations - rotations)) return;
    const local = grip.localMoves[move];
    const offset = (rotations * grips.length + gripId) * statesPerGrip;
    const preceding = previous && rollMs === undefined ? previous.action >> 1 : undefined;
    const predictedMs = timing ? (previous?.predictedMs ?? 0) + timing(local, preceding, rollMs) : 0;
    for (const { hand, next, costs, links } of actions[local]) {
      const score = base + swap + (costs[wrists] + (preceding === undefined ? 0 : links[previous!.action])) * scale;
      const id = offset + next[wrists] * 2 + hand;
      const current = target.choices[id];
      if (!cheaper(predictedMs, score, current)) continue;
      if (!current) target.active.push(id);
      target.choices[id] = { score, predictedMs, grip: gripId, move, action: local * 2 + hand, previous };
    }
  }

  if (!source) {
    grips.forEach((grip, i) => place(i, 0, 0, undefined, grip.white === D ? 0 : 30 * scale));
    return;
  }

  // A roll releases both wrists and breaks the previous finger combination.
  // Only the cheapest incoming hand state per orientation can win a roll.
  const rollFrom: (Choice | undefined)[] = [];
  for (const layer of source) {
    if (!layer) continue;
    for (const id of layer.active) {
      const previous = layer.choices[id]!;
      const group = Math.floor(id / statesPerGrip);
      const rotations = Math.floor(group / grips.length);
      const wrists = (id % statesPerGrip) >> 1;
      place(previous.grip, rotations, wrists, previous, previous.score);
      if (rotations < maxRotations && cheaper(previous.predictedMs, previous.score, rollFrom[group])) rollFrom[group] = previous;
    }
  }
  rollFrom.forEach((previous, group) => {
    if (!previous) return;
    const rotations = Math.floor(group / grips.length);
    for (const { grip, cost } of grips[previous.grip].rolls)
      place(grip, rotations + 1, 0, previous, previous.score + (cost + rotations * 105) * scale, cost);
  });
}

const whiteLocation = ['顶', '右', '前', '底', '左', '后'];
const frontLabel = (grip: Grip) => colorNames[grip.front] + '前';

function fingerAction(face: number, power: number, hand: number) {
  if (isSide(face)) return '手腕';
  if (power === 2) return '双拨';
  if (face === B) return '无名指';
  if (hand === preferredHand(face, power)) return face === D ? '无名指' : '食指';
  if (face === D) return '无名推';
  return face === F ? '拇/食推' : '食推';
}

function rotationNotation(from: Quaternion, to: Quaternion) {
  const delta = to.clone().multiply(from.clone().invert());
  const axes = [{ name: 'x', value: delta.x }, { name: 'y', value: delta.y }, { name: 'z', value: delta.z }];
  const axis = axes.reduce((best, next) => Math.abs(next.value) > Math.abs(best.value) + 1e-6 ? next : best);
  const value = delta.w < 0 ? -axis.value : axis.value;
  return axis.name + (Math.abs(delta.w) < 1e-6 ? '2' : value > 0 ? "'" : '');
}

export function evaluateCrossErgonomics(moves: readonly Turn[], reorder = true, moveModel?: PersonalMoveModel): CrossErgonomics {
  const timing = moveModel?.ready ? crossTiming(moveModel) : undefined;
  const codes = combineTurns(moves).map(move => moveCodes.get(move)!);
  const layers: Boundary[] = Array.from({ length: codes.length + 1 }, () => []);
  // The integer tie-break preserves the input order when a swap offers no gain.
  const scale = codes.length + 1;
  for (const [i, move] of codes.entries()) {
    const source = i === 0 ? undefined : layers[i];
    const remaining = codes.length - i - 1;
    advance(source, move, remaining, layers[i + 1][0] ??= newLayer(), scale, timing);
    const next = codes[i + 1];
    if (reorder && remaining > 0 && opposite(faceOf(move), faceOf(next)) &&
        (i === 0 || faceOf(codes[i - 1]) !== faceOf(next)) &&
        (i + 2 >= codes.length || faceOf(codes[i + 2]) !== faceOf(move))) {
      // Consume an adjacent opposite pair in the opposite order as another DP branch.
      const intermediate = newLayer();
      advance(source, next, remaining, intermediate, scale, timing, 1);
      advance([intermediate], move, remaining - 1, layers[i + 2][1] ??= newLayer(), scale, timing);
    }
    layers[i] = [];
  }

  let best: Choice | undefined;
  let rotations = 0;
  for (const layer of layers.at(-1)!) {
    if (!layer) continue;
    for (const id of layer.active) {
      const choice = layer.choices[id]!;
      if (!cheaper(choice.predictedMs, choice.score, best)) continue;
      best = choice;
      rotations = Math.floor(id / (grips.length * statesPerGrip));
    }
  }
  const plan: Choice[] = [];
  for (let step = best; step; step = step.previous) plan.push(step);
  plan.reverse();
  const start = grips[plan[0]?.grip ?? 0];
  const end = grips[best?.grip ?? 0];
  const gripSummary = !rotations ? `${frontLabel(end)} · 白底` :
    `${start.white === D ? frontLabel(start) : `白${whiteLocation[start.white]}起手`} → ${frontLabel(end)}白底`;
  const steps = plan.map(({ action, move, grip }, i): CrossStepPlan => {
    // The scored action encodes the local turn and the hand used at this grip.
    const local = Math.floor(action / 2), hand = action % 2;
    const face = faceOf(local), power = local % 3;
    const localMove = turns[local];
    const ccwDouble = power === 2 && ((face === U && hand === left) || (face === D && hand === right));
    const step: CrossStepPlan = { worldMove: turns[move], localMove, displayMove: ccwDouble ? `${localMove}'` : localMove,
      hand: hand === right ? 'R' : 'L', finger: (hand === right ? '右' : '左') + fingerAction(face, power, hand) };
    if (ccwDouble) step.ccwDouble = true;
    const previous = plan[i - 1];
    if (previous && previous.grip !== grip) step.rotationBefore = rotationNotation(grips[previous.grip].pose, grips[grip].pose);
    return step;
  });
  return { moves: steps.map(step => step.worldMove), steps, score: Math.floor((best?.score ?? 0) / scale),
    startPose: start.pose.clone(), stepPoses: plan.map(step => grips[step.grip].pose.clone()), gripSummary, rotations,
    ...(timing ? { predictedMs: best?.predictedMs ?? 0, personalCalibrated: true } : {}) };
}
