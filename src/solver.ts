// XuShuxi — bounded calls to the upstream WASM; cubing.js independently verifies every route.
import type { KPattern } from 'cubing/kpuzzle';
import { apply, combineTurns, faces, frames, goal, hasCross, hasOLL, hasPair, invert, isSolved, locate, parseTurns, piecesFor, slots,
  solved, toFacelets, turns, type Piece, type Slot, type Turn } from './cube.ts';
import { evaluateCrossErgonomics, type CrossErgonomics } from './crossErgonomics.ts';
import type { PersonalMoveModel } from './moveModel.ts';

export type Route = { moves: Turn[]; key: string; ergonomic?: CrossErgonomics };
export type SearchGroup = { routes: Route[]; shortest: number | null; depth: number; state: 'done' | 'timeout' | 'error'; detail?: string };
export type CrossReferences = { cross: SearchGroup; xc: Partial<Record<Slot, SearchGroup>> };
export type StageReference = {
  moves: Turn[] | null; shortest: boolean; shortestLength?: number; ergonomic?: CrossErgonomics; state: SearchGroup['state'];
};
export const conditions = '白底十字 · 六面 18 种转动 · HTM · Cross 深度 ≤10 / XC 深度 ≤11';
const TIMEOUT_MS = 9000;
const MAX_ROUTES = 8;
const CROSS_SOLUTIONS = 160;
// The pinned binary uses BL, BR, FR, FL; the helper README lists a different
// order. Each slot mapping is independently verified against cubing.js.
const wasmSlot: Record<Slot, number> = { BL: 0, BR: 1, FR: 2, FL: 3 };

function ordered(moves: Turn[]) {
  const out = [...moves];
  // Adjacent opposite layers commute. Their written ordering is not a new route.
  for (let i = 1; i < out.length; i++) {
    const a = faces.indexOf(out[i - 1][0] as typeof faces[number]);
    const b = faces.indexOf(out[i][0] as typeof faces[number]);
    if (a - b === 3) [out[i - 1], out[i]] = [out[i], out[i - 1]];
  }
  return out.join(' ');
}
function* checkedRoutes(start: KPattern, raw: string[], reached: (p: KPattern) => unknown, normalizeCross = false) {
  for (const text of raw) {
    let moves: Turn[];
    try { moves = parseTurns(text); } catch { continue; }
    if (normalizeCross) moves = combineTurns(moves);
    const states = frames(start, moves);
    if (reached(states.at(-1)!) && !states.slice(0, -1).some(reached)) yield { moves, key: ordered(moves), states };
  }
}

function trajectory(states: KPattern[], pieces: Piece[]) {
  const traces = states.map(state => pieces.map(piece => {
    const { position, twist } = locate(state, piece);
    return position + ':' + twist;
  }));
  // Joint repetition marks a loop, while per-piece paths identify equivalent interleavings.
  if (new Set(traces.map(row => row.join(','))).size !== states.length) return null;
  return pieces.map((_, i) => traces.map(row => row[i])
    .filter((item, j, trace) => j === 0 || item !== trace[j - 1]).join('/')).join('|');
}

function crossGrip(start: KPattern, route: Route, pieces: Piece[], moveModel?: PersonalMoveModel): Route & { ergonomic: CrossErgonomics } {
  let ergonomic = evaluateCrossErgonomics(route.moves, true, moveModel);
  if (ergonomic.moves.some((move, i) => move !== route.moves[i])) {
    const states = frames(start, ergonomic.moves);
    // Commuting preserves the finish, but can change the first solved frame or introduce a loop.
    if (!hasCross(states.at(-1)!) || states.slice(0, -1).some(hasCross) || trajectory(states, pieces) === null)
      ergonomic = evaluateCrossErgonomics(route.moves, false, moveModel);
  }
  return { ...route, moves: ergonomic.moves, ergonomic };
}

function comparePersonalCross(a: ReturnType<typeof crossGrip>, b: ReturnType<typeof crossGrip>) {
  return a.ergonomic.predictedMs! - b.ergonomic.predictedMs! ||
    a.moves.length - b.moves.length || a.ergonomic.score - b.ergonomic.score;
}

export function verifiedRoutes(start: KPattern, raw: string[], slot?: Slot, moveModel?: PersonalMoveModel): Route[] {
  const kept: Route[] = [];
  const words = new Set<string>();
  const trajectories = new Set<string>();
  const pieces = piecesFor(slot);
  const target = (p: KPattern) => slot ? goal(p, 'XC', slot) : hasCross(p);
  for (const { moves, key, states } of checkedRoutes(start, raw, target, !slot)) {
    if (words.has(key)) continue;
    const signature = trajectory(states, pieces);
    if (signature === null || trajectories.has(signature)) continue;
    words.add(key);
    trajectories.add(signature);
    kept.push({ moves, key });
  }
  kept.sort((a, b) => a.moves.length - b.moves.length);
  if (slot) return kept.slice(0, MAX_ROUTES);

  // Compare the shortest and shortest + 1 together. Group longer routes by HTM.
  const ranked: Route[] = [];
  for (let from = 0; from < kept.length && ranked.length < MAX_ROUTES;) {
    const throughLength = kept[from].moves.length + (from === 0 && moveModel?.ready ? 1 : 0);
    let to = from + 1;
    while (to < kept.length && kept[to].moves.length <= throughLength) to++;
    const group = kept.slice(from, to).map(route => crossGrip(start, route, pieces, moveModel));
    group.sort(moveModel?.ready ? comparePersonalCross : (a, b) => a.ergonomic.score - b.ergonomic.score);
    ranked.push(...group.slice(0, MAX_ROUTES - ranked.length));
    from = to;
  }
  return ranked;
}

type WorkerMessage = { type: 'ready' | 'solution' | 'depth' | 'done' | 'error' | 'cancelled'; data: string | null };
type SolverRequest = {
  solverType: 'Cross' | 'Xcross' | 'Xxcross' | 'Xxxcross' | 'Xxxxcross' | 'LLSubsteps' | 'LL';
  maxLength: number; slot?: number; slot1?: number; slot2?: number; slot3?: number; ll?: string[];
};

const ollKey = (p: KPattern) => [...p.patternData.EDGES.orientation.slice(0, 4),
  ...p.patternData.CORNERS.orientation.slice(0, 4)].join('');
const pllKey = (p: KPattern) => [...p.patternData.EDGES.pieces.slice(0, 4),
  ...p.patternData.CORNERS.pieces.slice(0, 4)].join('');

// Compose standard last-layer algorithms on the verified state model.
// Each formula preserves F2L. The projections cover 216 OLL and 288 PLL states.
function lastLayerRoutes(key: (pattern: KPattern) => string, algs: string[]) {
  const formulas = ['U', 'U2', ...algs].map(parseTurns).flatMap(moves => [moves, invert(moves)]);
  const queue = [{ pattern: solved, back: [] as Turn[] }];
  const routes = new Map([[key(solved), [] as Turn[]]]);
  for (const { pattern, back } of queue) {
    for (const moves of formulas) {
      const next = apply(moves, pattern);
      const id = key(next);
      if (routes.has(id)) continue;
      const path = [...invert(moves), ...back];
      routes.set(id, path);
      queue.push({ pattern: next, back: path });
    }
  }
  return routes;
}
let ollRoutes: ReturnType<typeof lastLayerRoutes> | undefined;
let pllRoutes: ReturnType<typeof lastLayerRoutes> | undefined;
const uAlignments: Turn[] = ['U', "U'", 'U2'];
export const hasPLL = (p: KPattern) => isSolved(p) || uAlignments.some(turn => isSolved(p.applyMove(turn)));

function stageGoal(label: string, start: KPattern, end: KPattern): { reached: (p: KPattern) => boolean; request?: SolverRequest } {
  if (label === 'Cross') return { reached: hasCross, request: { solverType: 'Cross', maxLength: 9 } };
  if (label === 'OLL') return { reached: hasOLL, request: { solverType: 'LLSubsteps', ll: ['CO', 'EO'], maxLength: 16 } };
  if (label === 'PLL') return { reached: hasPLL, request: { solverType: 'LL', maxLength: 18 } };
  if (label === 'AUF') return { reached: isSolved };
  const target = slots.find(slot => label === 'F2L · ' + slot);
  if (!target) throw new Error('无法识别此 CFOP 阶段。');
  // Compare the same checkpoint goal. A coincidentally solved slot that the
  // player did not keep through this segment does not add a constraint.
  const kept = slots.filter(slot => slot === target || (hasPair(start, slot) && hasPair(end, slot)));
  const [slot1, slot2, slot3] = kept.map(slot => wasmSlot[slot]);
  const requests: SolverRequest[] = [
    { solverType: 'Xcross', slot: slot1, maxLength: 11 },
    { solverType: 'Xxcross', slot1, slot2, maxLength: 12 },
    { solverType: 'Xxxcross', slot1, slot2, slot3, maxLength: 14 },
    { solverType: 'Xxxxcross', maxLength: 16 },
  ];
  return { reached: p => hasCross(p) && kept.every(slot => hasPair(p, slot)), request: requests[kept.length - 1] };
}

export class RouteSearch {
  private worker: Worker | null = null;

  close() {
    this.worker?.terminate();
    this.worker = null;
  }
  private request(scramble: Turn[], request: SolverRequest, maxSolutions: number, signal: AbortSignal):
    Promise<{ raw: string[]; state: SearchGroup['state']; detail?: string }> {
    if (signal.aborted) return Promise.reject(new DOMException('搜索已取消', 'AbortError'));
    return new Promise((resolve, reject) => {
      const fresh = !this.worker;
      const worker = this.worker ?? new Worker(import.meta.env.BASE_URL + 'solver/worker-persistent.js');
      this.worker = worker;
      const raw: string[] = [];
      const send = () => worker.postMessage({
        type: 'solve', ...request, scramble: scramble.join(' '), maxSolutions,
        allowedMoves: turns, maxRotCount: 0,
      });
      const finish = (state: SearchGroup['state'], detail?: string) => {
        window.clearTimeout(timer);
        worker.onmessage = worker.onerror = null;
        signal.removeEventListener('abort', abort);
        if (state !== 'done') this.close();
        resolve({ raw, state, detail });
      };
      const abort = () => {
        window.clearTimeout(timer);
        this.close();
        reject(new DOMException('搜索已取消', 'AbortError'));
      };
      const timer = window.setTimeout(() => finish('timeout'), TIMEOUT_MS);
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = () => finish('error', '求解 Worker 启动失败。');
      worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        switch (data.type) {
          case 'ready': send(); break;
          case 'solution': if (data.data !== null) raw.push(data.data); break;
          case 'done': finish('done'); break;
          case 'error': finish('error', data.data ?? undefined); break;
          case 'cancelled': finish('timeout'); break;
        }
      };
      if (!fresh) send();
    });
  }

  private async run(scramble: Turn[], start: KPattern, slot: Slot | undefined, signal: AbortSignal,
      moveModel?: PersonalMoveModel): Promise<SearchGroup> {
    const depth = slot ? 11 : 10;
    const { raw, state, detail } = await this.request(scramble, {
      solverType: slot ? 'Xcross' : 'Cross', slot: slot ? wasmSlot[slot] : undefined, maxLength: depth,
    }, slot ? 36 : CROSS_SOLUTIONS, signal);
    const routes = verifiedRoutes(start, raw, slot, moveModel);
    // Only a normally completed depth-first iterative search may claim shortest.
    let shortest: number | null = null;
    if (state === 'done' && raw.length) {
      if (!slot && moveModel?.ready) {
        // The fastest personal route can occupy a slot ahead of a proven shortest route.
        const first = checkedRoutes(start, [raw[0]], hasCross, true).next().value;
        if (first && trajectory(first.states, piecesFor()) !== null) shortest = first.moves.length;
      } else {
        try {
          const candidate = parseTurns(raw[0]);
          if (goal(apply(candidate, start), slot ? 'XC' : 'Cross', slot ?? 'auto') &&
              routes[0]?.moves.length === candidate.length) shortest = candidate.length;
        } catch { /* The worker returned an unrecognized result. */ }
      }
    }
    return { routes, state, depth, shortest, detail };
  }

  async search(scramble: Turn[], signal: AbortSignal, update: (partial: CrossReferences) => void, moveModel?: PersonalMoveModel) {
    const start = apply(scramble);
    const cross = await this.run(scramble, start, undefined, signal, moveModel);
    const xc: CrossReferences['xc'] = {};
    update({ cross, xc: {} });
    for (const slot of slots) {
      xc[slot] = await this.run(scramble, start, slot, signal);
      update({ cross, xc: { ...xc } });
    }
  }

  async searchStage(label: string, start: KPattern, remaining: Turn[], actual: Turn[], signal: AbortSignal,
      moveModel?: PersonalMoveModel): Promise<StageReference> {
    signal.throwIfAborted();
    const { reached, request } = stageGoal(label, start, apply(actual, start));
    if (reached(start)) return label === 'Cross'
      ? { moves: [], shortest: true, shortestLength: 0, ergonomic: evaluateCrossErgonomics([], true, moveModel), state: 'done' }
      : { moves: [], shortest: true, state: 'done' };
    if (!request) {
      const move = uAlignments.find(turn => reached(start.applyMove(turn)));
      return { moves: move ? [move] : null, shortest: !!move, state: move ? 'done' : 'error' };
    }
    // Reversing the remaining moves of a verified full solve reconstructs
    // this exact frame, including for attempts started from captured facelets.
    const scramble = combineTurns(invert(remaining));
    if (toFacelets(apply(scramble)) !== toFacelets(start)) throw new Error('本段起点无法通过还原记录验证。');

    const candidates = [combineTurns(actual)];
    if (label === 'OLL') {
      ollRoutes ??= lastLayerRoutes(ollKey, ["F R U R' U' F'", "R U R' U R U2 R'"]);
      const fallback = ollRoutes.get(ollKey(start));
      if (fallback) candidates.push(combineTurns(fallback));
    } else if (label === 'PLL') {
      pllRoutes ??= lastLayerRoutes(pllKey, ["R U R' U' R' F R2 U' R' U' R U R' F'", "R U' R U R U R U' R' U' R2"]);
      const fallback = pllRoutes.get(pllKey(start));
      if (fallback) candidates.push(combineTurns(fallback));
    }
    const best = candidates.map(moves => {
      const goalIndex = frames(start, moves).findIndex(reached);
      return goalIndex < 0 ? null : moves.slice(0, goalIndex);
    }).filter((moves): moves is Turn[] => moves !== null).sort((a, b) => a.length - b.length)[0];
    if (label === 'Cross') {
      const maxLength = Math.min(request.maxLength, best ? best.length + 1 : Infinity);
      const { raw, state } = await this.request(scramble, { ...request, maxLength }, CROSS_SOLUTIONS, signal);
      const first = raw.length ? checkedRoutes(start, [raw[0]], hasCross, true).next().value : undefined;
      const proven = state === 'done' && first && (!best || first.moves.length <= best.length) ? first.moves.length : undefined;
      const shortestLength = best?.length === 1 ? 1 : proven;
      const texts = best ? [...raw, best.join(' ')] : raw;
      if (moveModel?.ready) {
        const recommendation = verifiedRoutes(start, texts, undefined, moveModel)[0];
        return { moves: recommendation?.moves ?? null, shortest: !!recommendation && recommendation.moves.length === shortestLength,
          shortestLength, ergonomic: recommendation?.ergonomic, state };
      }
      const candidates = new Map<string, Route>();
      for (const { moves, key } of checkedRoutes(start, texts, hasCross, true)) {
        if (!candidates.has(key)) candidates.set(key, { moves, key });
      }
      const routes = [...candidates.values()];
      const minimum = Math.min(...routes.map(route => route.moves.length));
      const pieces = piecesFor();
      let recommendation: ReturnType<typeof crossGrip> | undefined;
      let cost = Infinity;
      for (const route of routes) {
        if (route.moves.length > minimum + 1) continue;
        const ranked = crossGrip(start, route, pieces);
        // The hand-tuned score requires a clear advantage for an extra turn.
        const score = ranked.ergonomic.score + (route.moves.length - minimum) * 30;
        if (score < cost || (score === cost && route.moves.length < recommendation!.moves.length)) {
          recommendation = ranked;
          cost = score;
        }
      }
      return { moves: recommendation?.moves ?? null, shortest: !!recommendation && recommendation.moves.length === shortestLength,
        shortestLength, ergonomic: recommendation?.ergonomic, state };
    }
    const maxLength = Math.min(request.maxLength, best ? best.length - 1 : Infinity);
    if (maxLength === 0) return { moves: best, shortest: true, state: 'done' };
    const { raw, state } = await this.request(scramble, { ...request, maxLength }, 1, signal);
    if (raw.length) {
      const moves = parseTurns(raw[0]);
      if (reached(apply(moves, start))) return { moves, shortest: state === 'done', state };
      return { moves: best ?? null, shortest: false, state: 'error' };
    }
    return { moves: best ?? null, shortest: state === 'done' && !!best && maxLength >= best.length - 1, state };
  }
}
