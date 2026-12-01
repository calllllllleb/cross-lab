// XuShuxi — match real facelets against the assigned formula and its valid partial turns.
import type { KPattern } from 'cubing/kpuzzle';
import { apply, axis, combineTurns, frames, invert, parseTurns, solved, toFacelets, type Turn } from './cube.ts';

type Checkpoint = { step: number; next?: Turn; otherDone?: number; partial?: boolean };
export type ScrambleGuide = {
  formula: Turn[];
  targetFacelets: string;
  checkpoints: Map<string, Checkpoint>;
  checkpoint: Checkpoint | undefined;
  correction: Turn[];
};

// An i4 reports the two quarter turns of a half turn separately. Either
// direction can start it. The remaining quarter follows the same direction.
function progress(move: Turn) {
  const variants: { applied?: Turn; remaining?: Turn }[] = [{ remaining: move }, { applied: move }];
  if (move.endsWith('2')) {
    const clockwise = move[0] as Turn;
    const counterclockwise = invert([clockwise])[0];
    variants.push({ applied: clockwise, remaining: clockwise },
      { applied: counterclockwise, remaining: counterclockwise });
  }
  return variants;
}

export function createScrambleGuide(formula: readonly Turn[], pattern: KPattern, start: KPattern = solved): ScrambleGuide {
  const states = frames(start, formula);
  const checkpoints = new Map<string, Checkpoint>();
  for (const [i, move] of formula.entries()) {
    const state = states[i];
    for (const { applied, remaining } of progress(move)) {
      if (applied && remaining) checkpoints.set(toFacelets(state.applyMove(applied)), { step: i, next: remaining, partial: true });
    }
    const opposite = formula[i + 1];
    if (!opposite || move[0] === opposite[0] || axis(move) !== axis(opposite)) continue;
    // For adjacent opposite faces, either layer can be turned first.
    for (const later of progress(opposite)) {
      if (!later.applied) continue;
      const afterLater = state.applyMove(later.applied);
      for (const earlier of progress(move)) {
        const afterBoth = earlier.applied ? afterLater.applyMove(earlier.applied) : afterLater;
        if (earlier.remaining) {
          checkpoints.set(toFacelets(afterBoth), { step: i, next: earlier.remaining,
            otherDone: later.remaining ? undefined : i + 1, partial: !!earlier.applied });
        } else if (later.remaining) {
          checkpoints.set(toFacelets(afterBoth), { step: i + 1, next: later.remaining, partial: true });
        }
      }
    }
  }
  // Exact prefixes take precedence. A repeated state advances to its latest prefix.
  states.forEach((state, step) => checkpoints.set(toFacelets(state), { step, next: formula[step] }));
  return { formula: [...formula], targetFacelets: toFacelets(states[formula.length]),
    checkpoints, checkpoint: checkpoints.get(toFacelets(pattern)), correction: [] };
}

export async function solveScramblePath(current: KPattern, target: KPattern): Promise<Turn[]> {
  const targetFacelets = toFacelets(target);
  if (toFacelets(current) === targetFacelets) return [];
  const from = current.experimentalToTransformation();
  const to = target.experimentalToTransformation();
  if (!from || !to) throw new Error('Scramble path requires complete cube patterns.');

  // Solving T⁻¹S gives a path P with S·P = T. Verify it independently on S.
  const difference = solved.applyTransformation(to.invert().applyTransformation(from));
  const { experimentalSolve3x3x3IgnoringCenters, setSearchDebug } = await import('cubing/search');
  // Vite fingerprints the worker entry, so prefer the library's bundled URL in the browser.
  if (typeof window !== 'undefined') setSearchDebug({ prioritizeEsbuildWorkaroundForWorkerInstantiation: true });
  const alg = await experimentalSolve3x3x3IgnoringCenters(difference);
  const moves = combineTurns(parseTurns(alg.toString()));
  if (toFacelets(apply(moves, current)) !== targetFacelets)
    throw new Error('Scramble path did not reach the assigned target.');
  return moves;
}

const power = (move: Turn) => move.endsWith('2') ? 2 : move.endsWith("'") ? 3 : 1;

export function guideScramble(guide: ScrambleGuide, facelets: string, move: Turn): ScrambleGuide {
  const checkpoint = guide.checkpoints.get(facelets);
  if (checkpoint) return { ...guide, checkpoint, correction: [] };
  if (!guide.checkpoint) return guide;

  const correction = [...guide.correction];
  const undo = invert([move])[0];
  // Combine inverse turns anywhere in the leading parallel-layer run.
  // U and D commute, so correcting U while D is still turned leaves only D.
  let index = 0;
  while (correction[index] && axis(correction[index]) === axis(undo)) {
    if (correction[index][0] === undo[0]) {
      const amount = (power(correction[index]) + power(undo)) % 4;
      const replacement = (undo[0] + ['', '', '2', "'"][amount]) as Turn;
      correction.splice(index, 1, ...(amount ? [replacement] : []));
      return { ...guide, correction };
    }
    index++;
  }
  correction.unshift(undo);
  return { ...guide, correction };
}
