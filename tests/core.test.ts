// XuShuxi — independent facelet fixtures, cubie goals and 20 continuous device-event attempts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { GanCubeEvent } from 'gan-web-bluetooth';
import { KPattern } from 'cubing/kpuzzle';
import { Quaternion, Vector3 } from 'three';
import { apply, example, faces, frames, fromFacelets, fromGanFacelets, fromGanTurn, goal, hasCross, hasPair, invert, locate,
  parseTurns, piecesFor, randomScramble, slots, solved, toFacelets, type Turn } from '../src/cube.ts';
import { GanInput, normalizeMac, type Signal } from '../src/device.ts';
import { ganQuaternion, Pose } from '../src/pose.ts';
import { verifiedRoutes } from '../src/solver.ts';
import { analyzeSolve } from '../src/solveAnalysis.ts';
import { createScrambleGuide, guideScramble } from '../src/scrambleGuide.ts';
import { gripLabel, pairLookahead, poseDuringSolve, recordPose, type PoseSample } from '../src/solvePose.ts';
import { advance, invalidate, lowerBoundSeconds, makeResult, newAttempt, type Question, type Result } from '../src/training.ts';

test('scramble guidance follows checkpoints, split half turns and commuting corrections', () => {
  let pattern = solved;
  let guide = createScrambleGuide(parseTurns('R F2 U D L'), pattern);
  function turn(move: Turn) {
    pattern = pattern.applyMove(move);
    guide = guideScramble(guide, toFacelets(pattern), move);
  }
  turn('R');
  assert.equal(guide.checkpoint?.step, 1);
  turn('U'); turn('D');
  assert.deepEqual(guide.correction, ["D'", "U'"]);
  turn("U'");
  assert.deepEqual(guide.correction, ["D'"]);
  turn("D'");
  assert.deepEqual(guide.correction, []);
  assert.equal(guide.checkpoint?.next, 'F2');
  turn("F'");
  assert.deepEqual(guide.checkpoint, { step: 1, next: "F'", partial: true });
  turn("F'");
  assert.equal(guide.checkpoint?.step, 2);
  turn('D');
  assert.equal(guide.checkpoint?.otherDone, 3);
  turn('U');
  assert.equal(guide.checkpoint?.step, 4);
  turn("D'");
  assert.equal(guide.checkpoint?.step, 3);
  assert.deepEqual(guide.correction, []);
  turn('D'); turn('L');
  assert.equal(guide.checkpoint?.step, 5);
});

test('full-solve rhythm locates real pauses, reversible steps and CFOP splits', () => {
  const scramble = parseTurns('U R');
  const moves = parseTurns("R' R R' U'");
  const result: Result = {
    id: 'solve', date: 0, source: 'gan', question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble },
    achieved: 'Full', qtm: 4, observationMs: 900, elapsedMs: 1000,
    moves: moves.map((move, i) => ({ move, at: [0, 250, 350, 370][i],
      cubeAt: [0xffffffc0, 36, 136, 936][i] })),
  };
  const states = frames(apply(scramble), moves);
  const analysis = analyzeSolve(result, states);
  assert.deepEqual(analysis.steps.map(s => s.interval?.ms), [undefined, 100, 100, 800]);
  assert.deepEqual(analysis.steps.map(s => s.tps), [null, 10, 10, 1.25]);
  assert.equal(analysis.median, 100);
  assert.equal(analysis.pauseShare, 0.8);
  assert.deepEqual(analysis.pauses.map(s => s.number), [4]);
  assert.deepEqual(analysis.segments.filter(segment => segment.to > segment.from)
    .map(segment => [segment.label, segment.observation, segment.operation, segment.total, segment.estimatedObservation]),
  [['Cross', 900, 200, 200, false], ['AUF', 800, 0, 800, true]]);
  assert.deepEqual(analysis.segments.filter(({ from, to }) => to > from)
    .map(({ label, tps, tpsUpperBound, executionTps }) => [label, tps, tpsUpperBound, executionTps]),
  [['Cross', 15, null, 15], ['AUF', 1.25, null, null]]);
  assert.deepEqual(analysis.timings, { moves: 4, observation: 800, operation: 200, total: 1000,
    estimatedObservation: true, estimatedOperation: false, elapsed: 1000,
    tps: 4, tpsUpperBound: null, splitTps: 4, splitTpsUpperBound: null,
    elapsedLowerBound: null, operationLowerBound: null, missingEndpoints: [] });
  assert.deepEqual(analysis.loops, [{ from: 0, to: 2 }]);

  result.moves[1] = { move: 'R', at: 250, cubeAt: null, recovered: true };
  result.moves[3].cubeAt = null;
  const partial = analyzeSolve(result, states);
  assert.equal(partial.missing, 2);
  assert.equal(partial.segments[0].operation, 200);
  assert.equal(partial.segments.find(segment => segment.label === 'OLL')?.operation, 0);
  assert.deepEqual(partial.steps[3].interval, { clock: 'received', ms: 20 });
  assert.equal(partial.segments.at(-1)?.observation, 20);
  assert.equal(partial.timings.operation, 200);
  assert.equal(partial.timings.total, 220);
  assert.equal(partial.timings.elapsed, 1000);
  assert.deepEqual(partial.steps.map(s => s.tps), [null, null, null, 50]);
  assert.equal(partial.timings.tps, 4);
  assert.equal(partial.timings.splitTps, 4000 / 220);

  result.moves[2] = { move: "R'", at: 350, cubeAt: null, recovered: true };
  const unknown = analyzeSolve(result, states);
  assert.equal(unknown.segments[0].operation, null);
  assert.equal(unknown.timings.total, null);
  assert.equal(unknown.timings.elapsed, 1000);
  assert.equal(unknown.timings.splitTps, null);
  assert.equal(unknown.timings.splitTpsUpperBound, null);

  const pairScramble = parseTurns("R U R'");
  const insertion = invert(pairScramble);
  const pairStates = frames(apply(pairScramble), insertion);
  assert(hasCross(pairStates[0]));
  assert(!hasCross(pairStates[1]));
  const pair = analyzeSolve({ ...result, moves: insertion.map((move, i) => ({ move, at: i * 100 })) }, pairStates);
  assert.equal(pair.segments[0].to, 0);
  assert.deepEqual(pair.pairs, [{ slot: 'FR', to: 3 }]);
  assert.equal(pair.segments.find(segment => segment.label === 'F2L · FR')?.observation, result.observationMs);
  assert.equal(pair.segments.find(segment => segment.label === 'F2L · FR')?.operation, 200);

  const fourPairs = parseTurns("R U R' L' U L R' U R L U L'");
  const times = [0, 100, 220, 570, 670, 790, 990, 1090, 1190, 1590, 1710, 1850];
  const four = analyzeSolve({ ...result, source: 'sim', moves: fourPairs.map((move, i) => ({ move, at: times[i] })) },
    frames(apply(invert(fourPairs)), fourPairs));
  assert.deepEqual(four.segments.filter(segment => segment.label.startsWith('F2L'))
    .map(({ label, to, observation, operation, tps, executionTps }) => [label, to, observation, operation, tps, executionTps]),
  [['F2L · FR', 3, 900, 220, 3000 / 220, 3000 / 220], ['F2L · FL', 6, 350, 220, 3000 / 570, 3000 / 220],
    ['F2L · BR', 9, 200, 200, 7.5, 15], ['F2L · BL', 12, 400, 260, 3000 / 660, 3000 / 260]]);
});

test('review merges consecutive quarter turns in pairs and preserves reversible turns', () => {
  function review(sequence: string) {
    const moves = parseTurns(sequence);
    const scramble = invert(moves);
    const rawStates = frames(apply(scramble), moves);
    const result: Result = { id: 'half-turn', date: 0, source: 'sim', achieved: 'Full', qtm: moves.length, observationMs: 500,
      elapsedMs: (moves.length - 1) * 200, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble },
      moves: moves.map((move, i) => ({ move, at: i * 200 })) };
    return { ...analyzeSolve(result, rawStates), rawStates };
  }

  for (const [sequence, move, phase] of [['U U', 'U2', 'AUF'], ["R' R'", 'R2', 'Cross']]) {
    const { moves, times, states, rawStates, steps, segments, timings } = review(sequence);
    assert.deepEqual(moves, [move]);
    assert.deepEqual(times, [200]);
    assert.deepEqual(states, [rawStates[0], rawStates[2]]);
    assert.deepEqual(steps, [{ number: 1, move, startIndex: 0, endIndex: 1, interval: null, tps: null, pause: false, phase }]);
    const active = segments.filter(({ from, to }) => to > from);
    assert.deepEqual(active.map(({ label, from, to, observation, operation, total, tps, executionTps }) =>
      [label, from, to, observation, operation, total, tps, executionTps]), [[phase, 0, 1, 500, 200, 200, 5, 5]]);
    assert.deepEqual([timings.moves, timings.total, timings.tps, timings.splitTps], [1, 200, 5, 5]);
  }
  const reversal = review("U U'");
  assert.deepEqual(reversal.moves, ['U', "U'"]);
  assert.deepEqual(reversal.loops, [{ from: 0, to: 2 }]);
  assert.deepEqual(review('U U U U').moves, ['U2', 'U2']);
  assert.deepEqual(review('U2 U2').moves, ['U2', 'U2']);
  assert.deepEqual(review('U U U U U').moves, ['U', 'U2', 'U2']); // The first turn reaches solved.
});

test('review preserves a Cross boundary and aligns F2L pairs, pauses and lookahead with merged steps', () => {
  const moves = parseTurns("R R U U R'");
  const scramble = invert(moves);
  const rawStates = frames(apply(scramble), moves);
  assert.equal(hasCross(rawStates[0]), false);
  assert.equal(hasCross(rawStates[1]), true);
  assert.equal(hasPair(rawStates[1], 'FR'), false);
  const times = [0, 100, 200, 300, 900];
  const neutral = new Quaternion();
  const poseSamples: PoseSample[] = [];
  recordPose(poseSamples, 300, 1, neutral);
  const result: Result = { id: 'cross-boundary', date: 0, source: 'gan', achieved: 'Full', qtm: 5, observationMs: 500,
    elapsedMs: 900, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble }, poseSamples,
    moves: moves.map((move, i) => ({ move, at: times[i], cubeAt: 1000 + times[i] })) };
  const analysis = analyzeSolve(result, rawStates);
  assert.deepEqual(analysis.moves, ['R', 'R', 'U2', "R'"]);
  assert.deepEqual(analysis.steps.map(({ phase }) => phase), ['Cross', 'F2L', 'F2L', 'F2L']);
  assert.deepEqual(analysis.segments.filter(({ from, to }) => to > from).map(({ label, from, to }) => [label, from, to]),
    [['Cross', 0, 1], ['F2L · FR', 1, 4]]);
  assert.deepEqual(analysis.pairs, [{ slot: 'FR', to: 4 }]);
  assert.deepEqual(analysis.pauses.map(({ number }) => number), [4]);
  assert.deepEqual([...analysis.lookahead], [[4, pairLookahead(rawStates[4], 'FR', neutral)]]);
});

test('a merged AUF separates observation from execution and maps timing and pose to its end turn', () => {
  const moves = parseTurns("R' U U");
  const scramble = invert(moves);
  const rawStates = frames(apply(scramble), moves);
  const poseSamples: PoseSample[] = [];
  const axis = new Vector3(0, 1, 0);
  recordPose(poseSamples, -500, 1, new Quaternion());
  recordPose(poseSamples, 0, 1, new Quaternion());
  recordPose(poseSamples, 200, 1, new Quaternion().setFromAxisAngle(axis, Math.PI / 4));
  recordPose(poseSamples, 400, 1, new Quaternion().setFromAxisAngle(axis, 3 * Math.PI / 4));
  const result: Result = { id: 'merged-auf', date: 0, source: 'gan', achieved: 'Full', qtm: 3, observationMs: 500,
    elapsedMs: 700, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble }, poseSamples,
    moves: moves.map((move, i) => ({ move, at: i * 200, cubeAt: [1000, 1500, 1700][i] })) };
  const analysis = analyzeSolve(result, rawStates);
  assert.deepEqual(analysis.moves, ["R'", 'U2']);
  assert.deepEqual(analysis.times, [0, 400]);
  assert.deepEqual(analysis.steps[1].interval, { clock: 'device', ms: 700 });
  assert.equal(analysis.steps[1].tps, 1000 / 700);
  const auf = analysis.segments.find(({ label }) => label === 'AUF')!;
  assert.deepEqual([auf.from, auf.to, auf.observation, auf.operation, auf.total, auf.tps, auf.executionTps],
    [1, 2, 500, 200, 700, 1000 / 700, 5]);
  assert.deepEqual([analysis.timings.moves, analysis.timings.total, analysis.timings.tps, analysis.timings.splitTps],
    [2, 700, 2000 / 700, 2000 / 700]);
  assert.deepEqual(analysis.pose.moves.map(frame => frame?.at), [0, 400]);
  assert.deepEqual(analysis.pose.rotations, [{ step: 2, degrees: 90 }]);
  assert.equal(analysis.pose.origin?.at, -500);
  const interpolated = new Quaternion();
  assert(analysis.pose.sampleAt(300, interpolated));
  assert(interpolated.angleTo(new Quaternion().setFromAxisAngle(axis, Math.PI / 2)) < 0.001);

  result.elapsedMs = null;
  Object.assign(result.moves[2], { cubeAt: null, recovered: true });
  const recovered = analyzeSolve(result, rawStates);
  const recoveredAuf = recovered.segments.find(({ label }) => label === 'AUF')!;
  assert.equal(recovered.steps[1].tps, null);
  assert.deepEqual([recoveredAuf.observation, recoveredAuf.operation, recoveredAuf.totalLowerBound, recoveredAuf.tpsUpperBound],
    [500, null, 500, 2]);
  assert.deepEqual([recovered.timings.tps, recovered.timings.tpsUpperBound, recovered.timings.splitTpsUpperBound], [null, 4, 4]);
  assert.deepEqual(recovered.timings.missingEndpoints, [2]);
});

test('last-layer splits separate OLL, PLL and final U alignment', () => {
  const oll = parseTurns("R U R' U R U2 R'");
  const pll = parseTurns("R U R' U' R' F R2 U' R' U' R U R' F'");
  const moves = [...oll, ...pll, 'U2'] as Turn[];
  function review(sequence: Turn[]) {
    const scramble = invert(sequence);
    const result: Result = { id: 'last-layer', date: 0, source: 'sim', achieved: 'Full', qtm: 0, observationMs: 700,
      elapsedMs: (sequence.length - 1) * 100, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble },
      moves: sequence.map((move, i) => ({ move, at: i * 100 })) };
    return analyzeSolve(result, frames(apply(scramble), sequence));
  }
  const result = review(moves);
  assert.deepEqual(result.segments.slice(-3).map(({ label, from, to }) => [label, from, to]), [
    ['OLL', 0, oll.length], ['PLL', oll.length, oll.length + pll.length],
    ['AUF', oll.length + pll.length, moves.length],
  ]);
  assert.deepEqual(result.segments.slice(-3).map(({ tps, executionTps }) => [tps, executionTps]), [
    [7000 / 600, 7000 / 600], [10, 14000 / 1300], [10, null],
  ]);
  assert.equal(result.steps.at(-1)?.phase, 'AUF');
  assert.equal(review(oll).segments.at(-1)?.sharedWith, 'OLL');
  const insertion = parseTurns("R U R'");
  const withF2L = review([...insertion, ...moves]);
  assert.equal(withF2L.segments.find(segment => segment.label === 'F2L · FR')?.to, insertion.length);
  assert.equal(withF2L.segments.find(segment => segment.label === 'OLL')?.from, insertion.length);
});

test('a recovered finishing turn leaves a measured lower bound rather than an exact time', () => {
  const moves = parseTurns("R U R' U R U2 R' R U R' U' R' F R2 U' R' U' R U R' F'");
  const scramble = invert(moves);
  const result: Result = { id: 'recovered-end', date: 0, source: 'gan', achieved: 'Full', qtm: 0, observationMs: 2500,
    elapsedMs: null, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble },
    moves: moves.map((move, i) => ({ move, at: i * 1000,
      cubeAt: i === moves.length - 1 ? null : 1000 + i * 100, recovered: i === moves.length - 1 })) };
  const { steps, segments, timings } = analyzeSolve(result, frames(apply(scramble), moves));
  const pll = segments.find(segment => segment.label === 'PLL')!;
  assert.equal(steps.at(-1)?.tps, null);
  assert.equal(pll.operation, null);
  assert.equal(pll.operationLowerBound, 1200);
  assert.equal(pll.totalLowerBound, 1300);
  assert.equal(pll.tps, null);
  assert.equal(pll.tpsUpperBound, 14000 / 1300);
  assert.equal(pll.executionTps, null);
  assert.equal(timings.elapsed, null);
  assert.equal(timings.elapsedLowerBound, 1900);
  assert.equal(timings.tps, null);
  assert.equal(timings.tpsUpperBound, 21000 / 1900);
  assert.equal(timings.splitTps, null);
  assert.equal(timings.splitTpsUpperBound, 21000 / 1900);
  assert.equal(timings.operationLowerBound, 1800);
  assert.deepEqual(timings.missingEndpoints, [21]);
  assert.equal(lowerBoundSeconds(1209), '≥1.20');
});

test('TPS is null for zero-duration intervals and segments without a positive duration', () => {
  const moves = parseTurns('R U');
  const scramble = invert(moves);
  const result: Result = { id: 'zero-time', date: 0, source: 'sim', achieved: 'Full', qtm: 2, observationMs: 500,
    elapsedMs: 0, question: { mode: 'Full', number: 1, observation: 15, target: 'auto', scramble },
    moves: moves.map(move => ({ move, at: 0 })) };
  const { steps, segments, timings } = analyzeSolve(result, frames(apply(scramble), moves));
  assert.deepEqual(steps[1].interval, { ms: 0, clock: 'sim' });
  assert.deepEqual(steps.map(step => step.tps), [null, null]);
  assert.deepEqual(segments.filter(({ from, to }) => to > from).map(({ label, from, to }) => [label, from, to]),
    [['Cross', 0, 1], ['AUF', 1, 2]]);
  assert.ok(segments.some(({ from, to }) => from === to));
  for (const { total, tps, tpsUpperBound, executionTps } of segments) {
    assert.equal(total, 0);
    assert.deepEqual([tps, tpsUpperBound, executionTps], [null, null, null]);
  }
  assert.equal(timings.total, 0);
  assert.deepEqual([timings.tps, timings.tpsUpperBound, timings.splitTps, timings.splitTpsUpperBound], [null, null, null, null]);
});

test('pose review detects real rotation, skips calibration jumps and locates visible F2L stickers', () => {
  const poseSamples: PoseSample[] = [];
  const neutral = new Quaternion();
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  const roll = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
  recordPose(poseSamples, -90, 1, neutral);
  recordPose(poseSamples, 0, 1, neutral); // sparse hold, followed by two motion samples
  recordPose(poseSamples, 80, 1, neutral);
  recordPose(poseSamples, 180, 1, yaw);
  recordPose(poseSamples, 245, 2, roll); // changed calibration, not a turn of the cube
  recordPose(poseSamples, 500, 2, roll);
  const result: Result = {
    id: 'pose', date: 0, source: 'gan', question: { number: 1, mode: 'Full', target: 'auto', observation: 15, scramble: ['R'] },
    achieved: 'Full', qtm: 4, observationMs: 100, elapsedMs: 1200, poseSamples,
    moves: [{ move: 'R', at: 0 }, { move: "R'", at: 200 }, { move: 'U', at: 500 }, { move: "U'", at: 1200 }],
  };
  const pose = poseDuringSolve(result);
  assert.deepEqual(pose.rotations, [{ step: 2, degrees: 90 }]);
  assert.equal(gripLabel(pose.origin!.q), '绿前 · 黄顶');
  assert.equal(gripLabel(pose.moves[1]!.q), '红前 · 黄顶');
  assert.equal(pose.moves[3], undefined);
  const interpolated = new Quaternion();
  assert(pose.sampleAt(45, interpolated));
  assert(interpolated.angleTo(neutral.clone().slerp(yaw, 0.5)) < 0.001);
  assert(pose.sampleAt(220, interpolated));
  assert(interpolated.angleTo(yaw) < 0.001);
  assert(!pose.sampleAt(900, interpolated));
  assert.deepEqual(pairLookahead(solved, 'FR', neutral), [
    { role: '棱', position: 'FR', visible: ['F', 'R'] }, { role: '角', position: 'DRF', visible: ['R', 'F'] },
  ]);
});

test('six faces, inverses, doubles and independent GAN facelet reference', () => {
  for (const f of faces) {
    const fwd = solved.applyMove(f);
    assert(!fwd.isIdentical(solved), f);
    assert(fwd.applyMove(f + "'").isIdentical(solved), f);
    assert(fwd.applyMove(f).isIdentical(solved.applyMove(f + '2')), f);
    assert(fwd.applyMove(f).applyMove(f).applyMove(f).isIdentical(solved), f);
    assert(fromGanTurn(fromGanTurn(f)).endsWith(f));
  }
  // Facelet fixture from gan-web-bluetooth's toKociembaFacelets example.
  const ganFR = 'UUFUUFLLFUUURRRRRRFFRFFDFFDRRBDDBDDBLLDLLDLLDLBBUBBUBB';
  assert.equal(toFacelets(apply(parseTurns('F R'))), ganFR);
  assert(fromFacelets(ganFR).isIdentical(apply(parseTurns('F R'))));
  assert.equal(normalizeMac('a1b2c3d4e5f6'), 'A1:B2:C3:D4:E5:F6');
  assert.equal(normalizeMac('not-an-address'), null);
});

test('legal random scrambles invert and round-trip across GAN facelets', () => {
  for (let i = 0; i < 100; i++) {
    const moves = randomScramble();
    const scrambled = apply(moves);
    assert.equal(moves.length, 22);
    assert(!hasCross(scrambled));
    assert(apply(invert(moves), scrambled).isIdentical(solved));
    assert(fromFacelets(toFacelets(scrambled)).isIdentical(scrambled));
    assert.equal(fromGanFacelets(toFacelets(scrambled)), toFacelets(apply(moves.map(fromGanTurn))));
  }
});

test('goals distinguish position, edge flips, corner twists and target slots', () => {
  assert.equal(goal(apply(['U']), 'Cross', 'auto'), 'Cross');
  const eo = [...solved.patternData.EDGES.orientation];
  eo[4] = eo[0] = 1;
  const flip = new KPattern(solved.kpuzzle, { ...solved.patternData, EDGES: { ...solved.patternData.EDGES, orientation: eo } });
  assert(!hasCross(flip));
  assert.equal(locate(flip, piecesFor()[0]).twist, 1);
  const co = [...solved.patternData.CORNERS.orientation];
  co[4] = 1; co[0] = 2;
  const twist = new KPattern(solved.kpuzzle, { ...solved.patternData, CORNERS: { ...solved.patternData.CORNERS, orientation: co } });
  assert(hasCross(twist));
  assert(!hasPair(twist, 'FR'));
  assert.equal(goal(twist, 'XC', 'FR'), false);
  assert.equal(goal(twist, 'XC', 'auto'), 'BR');
  const first = toFacelets(solved);
  const corrupt = [...first]; [corrupt[7], corrupt[19]] = [corrupt[19], corrupt[7]];
  assert.throws(() => fromFacelets(corrupt.join('')), /非法/);
});

test('verification rejects invalid/ineffective moves and commuting duplicate routes', () => {
  const start = apply(['R', 'L']);
  const out = verifiedRoutes(start, ["R' L'", "L' R'", "R' L' U", "R' R R' L'", 'x', 'U']);
  assert.deepEqual(out.map(r => r.moves), [["R'", "L'"]]);
  assert.equal(verifiedRoutes(apply(['R']), ["R'"], 'FR').length, 1);
});

test('continuous quaternion mapping, calibration, sign equivalence and freshness', () => {
  const pose = new Pose();
  const t = Math.SQRT1_2;
  assert(!pose.ingest({ x: 0, y: 0, z: 0, w: 0 }, 0));
  assert(!pose.align(0));
  pose.ingest({ x: 0, y: 0, z: 0, w: 1 }, 10);
  assert(!pose.align(9000));
  assert(pose.align(20));
  const cases = [
    [{ x: t, y: 0, z: 0, w: t }, [0, 1, 0]],
    [{ x: 0, y: t, z: 0, w: t }, [1, 0, 0]],
    [{ x: 0, y: 0, z: t, w: t }, [0, 0, 1]],
  ] as const;
  const initial = [[0, 0, 1], [0, 1, 0], [1, 0, 0]] as const;
  cases.forEach(([raw, expected], i) => {
    pose.ingest(raw, 30 + i);
    assert(new Vector3(...initial[i]).applyQuaternion(pose.orientation).distanceTo(new Vector3(...expected)) < 1e-8);
    const before = pose.orientation.clone();
    pose.ingest({ x: -raw.x, y: -raw.y, z: -raw.z, w: -raw.w }, 40 + i);
    assert(before.angleTo(pose.orientation) < 1e-7);
  });
  const initialRaw = { x: t, y: 0, z: 0, w: t };
  pose.ingest(initialRaw, 100); pose.align(100);
  const goalQ = new Quaternion().setFromAxisAngle(new Vector3(2, -1, 3).normalize(), 1.13);
  const z2 = new Quaternion(0, 0, 1, 0);
  const raw = ganQuaternion(initialRaw)!.multiply(z2.clone().multiply(goalQ).multiply(z2));
  pose.ingest({ x: raw.x, y: -raw.z, z: raw.y, w: raw.w }, 120);
  assert(pose.orientation.angleTo(goalQ) < 1e-7);
  // A drag calibrates the screen frame. A subsequent cube-local rotation
  // acts on the right of the chosen screen pose even when the axes differ.
  const displayed = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 3);
  assert(pose.align(5100, displayed));
  assert(pose.orientation.angleTo(displayed) < 1e-7);
  const quarter = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
  const next = raw.clone().multiply(z2.clone().multiply(quarter).multiply(z2));
  pose.ingest({ x: next.x, y: -next.z, z: next.y, w: next.w }, 5200);
  const expected = new Vector3(0, 0, 1).applyQuaternion(quarter).applyQuaternion(displayed);
  assert(new Vector3(0, 0, 1).applyQuaternion(pose.orientation).distanceTo(expected) < 1e-8);
  assert(!pose.align(10000, 'whiteTop'));
  assert(pose.align(5200, 'whiteTop'));
  assert.equal(gripLabel(pose.orientation), '绿前 · 白顶');
  const whiteTop = new Pose();
  whiteTop.ingest({ x: 0, y: 0, z: 0, w: 1 }, 0);
  assert(whiteTop.align(0, 'whiteTop'));
  whiteTop.ingest({ x: 0, y: 0, z: -t, w: t }, 10);
  assert.equal(gripLabel(whiteTop.orientation), '红前 · 白顶');
  pose.reset();
  assert(!pose.aligned);
});

const packetState = (serial: number, facelets: string, timestamp: number): GanCubeEvent => ({
  type: 'FACELETS', serial, timestamp, facelets, state: { CP: [], CO: [], EP: [], EO: [] },
});
const packetMove = (serial: number, move: Turn, at: number, recovered = false): GanCubeEvent => ({
  type: 'MOVE', serial, move, localTimestamp: recovered ? null : at, cubeTimestamp: recovered ? null : at,
  timestamp: at, face: faces.indexOf(move[0] as typeof faces[number]), direction: move.endsWith("'") ? 1 : 0,
});
const packetGyro = (at: number): Extract<GanCubeEvent, { type: 'GYRO' }> => ({ type: 'GYRO', timestamp: at,
  quaternion: { x: 0, y: 0.2, z: 0.3, w: Math.sqrt(0.87) } });
const question: Question = { number: 1, scramble: example, mode: 'XC', target: 'auto', observation: 15 };

test('full-solve first scramble turn anchors white-top pose once, including after reconnect', () => {
  const signals: Signal[] = [];
  const device = new GanInput(event => signals.push(event), () => {});
  device.armScrambleAlignment(true);
  device.begin(1); device.transportReady('GAN fixture', 1);
  device.ingest(packetState(1, toFacelets(solved), 2), 2);
  device.ingest(packetGyro(10), 10);
  assert(!device.ready);
  device.ingest(packetMove(2, 'R', 20), 20);
  assert(device.ready);
  assert.equal(gripLabel(device.pose.orientation), '绿前 · 白顶');
  assert.equal(device.scrambleAlignment, 'done');
  assert.deepEqual(signals.filter(e => e.type === 'ready'), [{ type: 'ready', scrambleMove: 'R' }]);
  assert(device.physical?.isIdentical(apply(['R'])));
  assert.equal(signals.filter(e => e.type === 'move').length, 0);
  const basis = device.pose.basis;
  device.ingest({ ...packetGyro(25), quaternion: { x: 0.2, y: 0, z: 0, w: Math.sqrt(0.96) } }, 25);
  const turned = device.pose.orientation.clone();
  device.ingest(packetMove(3, "R'", 30), 30);
  device.ingest(packetMove(4, 'F', 40), 40);
  assert.equal(device.pose.basis, basis);
  assert(device.pose.orientation.angleTo(turned) < 1e-7);
  assert.equal(signals.filter(e => e.type === 'move').length, 2);
  device.ingest({ type: 'DISCONNECT', timestamp: 50 }, 50);
  device.armScrambleAlignment(true);
  device.begin(60); device.transportReady('GAN fixture', 60);
  device.ingest(packetState(0, toFacelets(solved), 61), 61);
  assert(!device.pose.aligned);
  device.ingest(packetGyro(62), 62);
  device.ingest(packetMove(1, 'U', 63), 63);
  assert(device.ready);
  assert.equal(gripLabel(device.pose.orientation), '绿前 · 白顶');
  assert.equal(device.pose.basis, basis + 1);
});

test('automatic pose alignment requires a fresh gyro and a live move from solved', () => {
  for (const scenario of ['missing', 'stale', 'recovered', 'scrambled', 'manual']) {
    const device = new GanInput(() => {}, () => {});
    device.armScrambleAlignment(true);
    device.begin(1); device.transportReady('GAN fixture', 1);
    device.ingest(packetState(0, toFacelets(scenario === 'scrambled' ? apply(['R']) : solved), 2), 2);
    if (scenario !== 'missing') device.ingest(packetGyro(3), 3);
    if (scenario === 'manual') assert(device.align(4));
    const at = scenario === 'stale' ? 5000 : 10;
    device.ingest(packetMove(1, 'U', at, scenario === 'recovered'), at);
    assert.equal(device.pose.aligned, scenario === 'manual', scenario);
    if (scenario === 'manual') assert.equal(gripLabel(device.pose.orientation), '绿前 · 黄顶');
    if (scenario === 'missing' || scenario === 'stale') assert.equal(device.scrambleAlignment, 'missed');
  }
});

test('20 virtual XC questions on an arbitrary physical state, with one persistent pose calibration', () => {
  let clock = 100;
  let physical = apply(parseTurns("R U' F L2 D"));
  let serial = 251;
  let a = newAttempt(question, clock);
  let count = 0;
  const signals: Signal[] = [];
  const device = new GanInput(e => {
    signals.push(e);
    if (e.type === 'move') {
      a = advance(a, fromGanTurn(e.move), e.at, e.cubeAt, e.recovered);
      if (a.phase === 'confirming') device.verifyState(e.at, 'finish');
    } else if (e.type === 'verified' && a.phase === 'confirming') {
      assert(makeResult(a, 'gan', String(count), Date.now()));
      a = { ...a, phase: 'done' };
      count++;
    } else if (e.type === 'lost') a = invalidate(a, e.reason);
  }, () => {});
  device.begin(clock); device.transportReady('GAN i4 replay fixture', clock);
  const snapshot = () => device.ingest(packetState(serial, toFacelets(physical), clock), clock);
  const move = (m: Turn) => {
    physical = physical.applyMove(m);
    serial = (serial + 1) & 65535;
    clock += 45;
    device.ingest(packetMove(serial, m, clock), clock);
  };
  snapshot();
  assert(a.pattern.isIdentical(apply(example)));
  device.ingest(packetGyro(clock), clock);
  assert(device.align(clock));
  move('U'); // Explicit input validation turn is never applied to the virtual question.
  assert(device.ready);
  assert.equal(a.moves.length, 0);
  device.ingest({ ...packetGyro(clock), quaternion: { x: 0.2, y: 0, z: 0, w: Math.sqrt(0.96) } } as GanCubeEvent, clock);
  const aligned = device.pose.orientation.clone();
  for (let i = 0; i < 20; i++) {
    const scramble = i === 0 ? example : randomScramble();
    a = newAttempt({ ...question, number: i + 1, scramble, target: slots[i % 4] }, clock);
    const initial = a.pattern;
    snapshot();
    assert.equal(a.pattern, initial);
    assert(device.pose.orientation.angleTo(aligned) < 1e-7);
    const quarterMoves = invert(scramble).flatMap(m => m.endsWith('2') ? [m[0] as Turn, m[0] as Turn] : [m]);
    for (const m of quarterMoves) {
      if (a.phase === 'confirming') break;
      move(fromGanTurn(m));
    }
    assert.equal(a.phase, 'confirming');
    clock += 5;
    snapshot();
    assert.equal(a.phase, 'done');
    assert(device.physical?.isIdentical(physical));
  }
  assert.equal(count, 20);
  assert.equal(signals.filter(e => e.type === 'ready').length, 1);
  assert(!signals.some(e => e.type === 'lost'));
});

test('duplicate, history recovery, mismatch, disconnect and new alignment', () => {
  const signals: Signal[] = [];
  const d = new GanInput(e => signals.push(e), () => {});
  d.begin(1); d.transportReady('GAN fixture', 1);
  d.ingest(packetState(255, toFacelets(solved), 1), 1);
  d.ingest(packetGyro(1), 1); assert(d.align(1));
  d.ingest(packetMove(256, 'U', 10), 10);
  assert(d.ready);
  d.ingest(packetMove(256, 'U', 11), 11);
  const physical = apply(['U', 'R', 'F']);
  d.ingest(packetState(258, toFacelets(physical), 12), 12);
  d.ingest(packetMove(257, 'R', 13, true), 13);
  d.ingest(packetMove(258, 'F', 14), 14);
  assert(d.physical?.isIdentical(physical));
  assert.equal(signals.filter(e => e.type === 'move').length, 2);
  d.ingest(packetState(258, toFacelets(solved), 16), 16);
  assert.equal(d.status, 'fault');
  assert(!d.pose.aligned);
  d.begin(20); d.transportReady('GAN fixture', 20);
  d.ingest(packetState(10, toFacelets(physical), 20), 20);
  d.ingest(packetMove(11, 'L', 21), 21);
  assert(!d.ready);
  d.ingest(packetGyro(23), 23); assert(d.align(23));
  assert(d.ready);
  const a = advance(newAttempt(question, 30), 'F', 35);
  d.ingest({ type: 'DISCONNECT', timestamp: 40 }, 40);
  assert(!d.ready);
  const failed = invalidate(a, '断开');
  assert.equal(advance(failed, 'F', 43), failed);
  assert.equal(makeResult(failed, 'gan', 'failed', 0), null);
});

test('GAN i4 reconnects to the granted device and an explicit disconnect stays disconnected', async t => {
  const { connectGanCube } = createRequire(import.meta.url)('gan-web-bluetooth') as typeof import('gan-web-bluetooth');
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const priorBluetooth = Object.getOwnPropertyDescriptor(navigator, 'bluetooth');
  const storage = new Map<string, string>();
  let picks = 0, connections = 0, lookups = 0;
  let failConnection = false;
  const notifications = Object.assign(new EventTarget(), {
    async startNotifications() {},
    async stopNotifications() {},
  });
  const commands = { async writeValue() {} };
  const gatt = {
    connected: false,
    async connect() {
      connections++;
      if (failConnection) throw new DOMException('Connection failed', 'NetworkError');
      this.connected = true;
      return this;
    },
    async getPrimaryServices() {
      return [{ uuid: '00000010-0000-fff7-fff6-fff5fff4fff0', async getCharacteristic(uuid: string) {
        return uuid.startsWith('0000fff5') ? commands : notifications;
      } }];
    },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      peripheral.dispatchEvent(new Event('gattserverdisconnected'));
    },
  };
  const peripheral = Object.assign(new EventTarget(), { id: 'browser-id', name: 'GAN i4 fixture', gatt });
  // Exercise the installed GAN driver with a synthetic GATT transport.
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: true, localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } } });
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
    async requestDevice() { picks++; return peripheral; },
    async getDevices() { lookups++; return [peripheral]; },
  } });
  t.after(() => {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (priorBluetooth) Object.defineProperty(navigator, 'bluetooth', priorBluetooth);
    else Reflect.deleteProperty(navigator, 'bluetooth');
  });
  const signals: Signal[] = [];
  const d = new GanInput(e => signals.push(e), () => {});
  const mac = 'C1:23:45:67:89:AB';
  const askMac = async () => { throw new Error('Unexpected MAC prompt'); };
  await d.connect(mac, connectGanCube, askMac);
  d.ingest(packetState(8, toFacelets(solved), performance.now()));
  d.ingest(packetGyro(performance.now()));
  assert(d.align(performance.now()));
  d.ingest(packetMove(9, 'R', performance.now()));
  assert(d.ready);
  gatt.disconnect();
  assert.equal(d.status, 'fault');
  assert(d.autoReconnecting);
  d.tick(performance.now() + 500);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(d.status, 'syncing');
  assert.equal(connections, 2);
  assert.equal(picks, 1);
  assert.deepEqual([...storage.values()], ['browser-id']);
  d.ingest(packetState(12, toFacelets(apply(['F'])), performance.now()));
  assert.equal(d.serial, 12);
  assert(!d.ready);
  assert.equal(signals.filter(e => e.type === 'lost').length, 1);
  // Another interruption before a live turn cannot start a reconnect loop.
  gatt.disconnect();
  d.tick(performance.now() + 1000);
  assert.equal(connections, 2);
  assert(!d.autoReconnecting);
  await d.connect('', connectGanCube, askMac);
  d.ingest(packetState(13, toFacelets(solved), performance.now()));
  await d.disconnect();
  d.tick(performance.now() + 1000);
  assert.equal(connections, 3);
  assert.equal(picks, 1);
  assert(!d.autoReconnecting);
  // After a reload, the browser can return the granted device by its stored ID.
  const reloaded = new GanInput(() => {}, () => {});
  await reloaded.connect(mac, connectGanCube, askMac);
  assert.equal(reloaded.status, 'syncing');
  assert.equal(lookups, 1);
  assert.equal(picks, 1);
  await reloaded.disconnect();
  failConnection = true;
  await reloaded.connect(mac, connectGanCube, askMac);
  assert.equal(reloaded.status, 'fault');
  assert(!reloaded.autoReconnecting);
});

test('ahead snapshot retries after driver debounce and accepts late history before fresh start verification', () => {
  const signals: Signal[] = [];
  const commands: string[] = [];
  const d = new GanInput(e => signals.push(e), () => {});
  const transport = {
    async sendCubeCommand(command: { type: string }) { commands.push(command.type); },
    async disconnect() {},
  };
  d.begin(1); d.transportReady('GAN i4 fixture', 1);
  // Keep the real request path and replace just the Bluetooth transport.
  Object.assign(d, { conn: transport });
  d.ingest(packetState(40, toFacelets(solved), 2), 2);
  d.ingest(packetGyro(3), 3); assert(d.align(3));
  d.ingest(packetMove(41, 'U', 10), 10);
  const latest = toFacelets(apply(['U', 'R']));
  d.ingest(packetState(42, latest, 100), 100);
  d.tick(699);
  assert.deepEqual(commands, []);
  d.tick(700);
  d.tick(1000);
  assert.equal(d.status, 'connected');
  assert.equal(d.serial, 41);
  assert.deepEqual(commands, ['REQUEST_FACELETS']);
  d.tick(1300);
  assert.equal(commands.length, 2);
  d.verifyState(1350, 'start');
  d.ingest(packetMove(42, 'R', 1500, true), 1500);
  assert.equal(d.serial, 42);
  assert.equal(toFacelets(d.physical!), latest);
  assert(!signals.some(e => e.type === 'verified' || e.type === 'lost'));
  d.tick(1650);
  assert.equal(commands.length, 3);
  d.ingest(packetState(42, latest, 1660), 1660);
  assert.deepEqual(signals.filter(e => e.type === 'verified'),
    [{ type: 'verified', purpose: 'start', facelets: latest }]);
});

test('unresolved move gap or snapshot verification timeout invalidates the attempt', () => {
  for (const pending of ['history', 'verification']) {
    const signals: Signal[] = [];
    const d = new GanInput(e => signals.push(e), () => {});
    d.begin(1); d.transportReady('GAN fixture', 1);
    d.ingest(packetState(5, toFacelets(solved), 2), 2);
    if (pending === 'history') {
      d.ingest(packetState(6, toFacelets(apply(['R'])), 10), 10);
      d.ingest(packetState(7, toFacelets(apply(['R', 'F'])), 2100), 2100);
      // Newer snapshots must not restart the recovery deadline.
      d.tick(2510);
      assert.match(d.error, /转动 #5，快照 #7/);
    } else {
      d.verifyState(10, 'finish');
      d.tick(5000);
    }
    assert(signals.some(e => e.type === 'lost'));
    assert(!signals.some(e => e.type === 'verified'));
  }
});
