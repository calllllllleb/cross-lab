// XuShuxi — deterministic CFOP cases from verified cubie transformations.
import type { KPattern } from 'cubing/kpuzzle';
import type { Quaternion } from 'three';
import { f2lAlgorithms, ollAlgorithms, pllAlgorithms } from './caseAlgorithms.ts';
import { apply, edgeNames, hasCross, hasF2L, hasOLL, hasPair, invert, parseTurns, slotPieces, slots, solved,
  type Face, type Slot } from './cube.ts';
import { toLocalMove } from './crossErgonomics.ts';

export type CaseStage = 'F2L' | 'OLL' | 'PLL';
type Difficulty = 'easy' | 'medium' | 'hard';
type PLLGroup = '棱换' | '角换' | '邻角换' | '对角换' | '跳过';
type OLLGroup = '十字' | '点' | '一字' | '小拐' | '其他' | '跳过';
type CaseLabel<Group extends string = string> = Readonly<{
  id: string; name: string; group: Group; refHtm: number;
}>;
type F2LCase = CaseLabel & {
  number: number | null; difficulty: Difficulty; noRotation: boolean | null; rearSlot: boolean | null; remainingSlots: number;
};
export type SegmentCaseInfo = {
  stage: CaseStage; id: string; label: string; group: string; difficulty: Difficulty; refHtm: number | null;
  extraHtm: number | null; noRotation?: boolean | null; rearSlot?: boolean | null; remainingSlots?: number;
};

const cube = solved.kpuzzle;
const auf = ['', 'U', 'U2', "U'"].map(move => cube.algToTransformation(move));
const yaw = ['', 'y', 'y2', "y'"].map(move => cube.algToTransformation(move));
const undoYaw = yaw.map(turn => turn.invert());

function register<T extends CaseLabel>(table: Map<number, T>, key: number, entry: T) {
  const previous = table.get(key);
  if (previous && previous.id !== entry.id) throw new Error(`Conflicting cases: ${previous.id} and ${entry.id}`);
  table.set(key, entry);
}

function pllKey({ patternData: { EDGES, CORNERS } }: KPattern) {
  let key = 0;
  for (let i = 0; i < 4; i++) key = key * 16 + EDGES.pieces[i] * 4 + CORNERS.pieces[i];
  return key;
}

function buildPLLTable() {
  const table = new Map<number, CaseLabel<PLLGroup>>();
  const skip = { id: 'Skip', name: 'PLL 跳过', group: '跳过', refHtm: 0 } as const;
  for (const align of auf) register(table, pllKey(solved.applyTransformation(align)), skip);
  for (const [id, group, formula] of pllAlgorithms) {
    const moves = parseTurns(formula);
    const entry = { id, group, name: `${id} Perm`, refHtm: moves.length };
    const setup = cube.algToTransformation(invert(moves).join(' '));
    for (let i = 0; i < yaw.length; i++) {
      const conjugate = undoYaw[i].applyTransformation(setup).applyTransformation(yaw[i]);
      for (const before of auf) {
        const initial = solved.applyTransformation(before.applyTransformation(conjugate));
        for (const after of auf) {
          const state = initial.applyTransformation(after);
          if (!hasOLL(state)) throw new Error(`Invalid PLL formula: ${id}`);
          register(table, pllKey(state), entry);
        }
      }
    }
  }
  if (table.size !== 288 || pllAlgorithms.length !== 21) throw new Error('Incomplete PLL case table');
  return table;
}

function ollKey({ patternData: { EDGES, CORNERS } }: KPattern) {
  let key = 0;
  for (let i = 0; i < 4; i++) key = key * 6 + EDGES.orientation[i] * 3 + CORNERS.orientation[i];
  return key;
}

function ollGroup({ patternData: { EDGES } }: KPattern): OLLGroup {
  const count = EDGES.orientation[0] + EDGES.orientation[1] + EDGES.orientation[2] + EDGES.orientation[3];
  if (count === 0) return '十字';
  if (count === 4) return '点';
  if (count === 2) return EDGES.orientation[0] === EDGES.orientation[2] ? '一字' : '小拐';
  return '其他';
}

type OLLCase = CaseLabel<OLLGroup> & { readonly number: number };
const ollNames: Partial<Record<number, string>> = { 21: 'H', 22: 'Pi', 26: 'Anti-Sune', 27: 'Sune', 33: 'T' };

function buildOLLTable() {
  const table = new Map<number, OLLCase>();
  table.set(ollKey(solved), { id: 'Skip', number: 0, name: 'OLL 跳过', group: '跳过', refHtm: 0 });
  ollAlgorithms.forEach((formula, i) => {
    const number = i + 1, id = `OLL ${number}`;
    const moves = parseTurns(formula);
    const initial = apply(invert(moves));
    if (!hasF2L(initial) || hasOLL(initial)) throw new Error(`Invalid OLL formula: ${id}`);
    const name = ollNames[number] ? `${id} · ${ollNames[number]}` : id;
    const entry = { id, number, name, group: ollGroup(initial), refHtm: moves.length };
    for (const align of auf) register(table, ollKey(initial.applyTransformation(align)), entry);
  });
  if (table.size !== 216 || ollAlgorithms.length !== 57) throw new Error('Incomplete OLL case table');
  return table;
}

// Pack the two tracked pieces after conjugating the target slot to FR.
// Precompute the exact y action on positions and orientations from cubing.js.
const [frEdge, frCorner] = slotPieces.FR;
const slotFrames = Object.fromEntries(slots.map(slot => {
  const [edge, corner] = slotPieces[slot];
  const i = yaw.findIndex(turn => turn.transformationData.EDGES.permutation[frEdge] === edge);
  function pieceCodes(orbit: 'EDGES' | 'CORNERS', piece: number, mod: number) {
    const forward = yaw[i].transformationData[orbit], inverse = undoYaw[i].transformationData[orbit];
    return Array.from({ length: 24 }, (_, key) => {
      const position = inverse.permutation[Math.floor(key / mod)];
      return position * mod + (key % mod + inverse.orientationDelta[piece] + forward.orientationDelta[position]) % mod;
    });
  }
  return [slot, { edges: pieceCodes('EDGES', edge, 2), corners: pieceCodes('CORNERS', corner, 3) }];
})) as Record<Slot, { edges: number[]; corners: number[] }>;

const f2lKey = (edge: number, corner: number) => corner * 24 + edge;
type F2LLabel = CaseLabel & { number: number | null; difficulty: Difficulty };
const difficultyByLength = (htm: number, easy: number, hard: number): Difficulty =>
  htm <= easy ? 'easy' : htm >= hard ? 'hard' : 'medium';

function buildF2LTable() {
  const table = new Map<number, F2LLabel>();
  f2lAlgorithms.forEach(([formula, group, refHtm], i) => {
    const number = i + 1, id = `F2L ${number}`;
    const initial = apply(invert(parseTurns(formula)));
    if (!hasCross(initial) || hasPair(initial, 'FR') || slots.some(slot => slot !== 'FR' && !hasPair(initial, slot)))
      throw new Error(`Invalid F2L formula: ${id}`);
    const entry = { id, number, name: `${id} · ${group}`, group, refHtm, difficulty: difficultyByLength(refHtm, 4, 8) };
    for (const align of auf) {
      const { EDGES, CORNERS } = initial.applyTransformation(align).patternData;
      const edge = EDGES.pieces.indexOf(frEdge), corner = CORNERS.pieces.indexOf(frCorner);
      if ((edge >= 4 && edge !== frEdge) || (corner >= 4 && corner !== frCorner)) throw new Error(`Invalid F2L case: ${id}`);
      register(table, f2lKey(edge * 2 + EDGES.orientation[edge], corner * 3 + CORNERS.orientation[corner]), entry);
    }
  });
  if (table.size !== 149 || f2lAlgorithms.length !== 41) throw new Error('Incomplete F2L case table');
  return table;
}

const pllTable = buildPLLTable();
const ollTable = buildOLLTable();
const f2lTable = buildF2LTable();

export function classifyPLL(state: KPattern): CaseLabel<PLLGroup> | null {
  return hasOLL(state) ? pllTable.get(pllKey(state)) ?? null : null;
}

export function classifyOLL(state: KPattern): OLLCase | null {
  return hasF2L(state) ? ollTable.get(ollKey(state)) ?? null : null;
}

const trapped = {
  edge: { id: 'F2L-trapped-edge', name: '棱卡他槽', group: '棱卡他槽', refHtm: 9 },
  corner: { id: 'F2L-trapped-corner', name: '角卡他槽', group: '角卡他槽', refHtm: 10 },
  both: { id: 'F2L-trapped-both', name: '双块卡他槽', group: '双块卡他槽', refHtm: 11 },
} as const;

export function classifyF2L(state: KPattern, slot: Slot, grip?: Quaternion): F2LCase | null {
  if (!hasCross(state)) return null;
  const { EDGES, CORNERS } = state.patternData;
  const [targetEdge, targetCorner] = slotPieces[slot];
  const edge = EDGES.pieces.indexOf(targetEdge), corner = CORNERS.pieces.indexOf(targetCorner);
  if (edge < 0 || corner < 0) return null;
  const frame = slotFrames[slot];
  const e = frame.edges[edge * 2 + EDGES.orientation[edge]];
  const c = frame.corners[corner * 3 + CORNERS.orientation[corner]];
  const edgeTrapped = e >= 8 && (e >> 1) !== frEdge;
  const cornerTrapped = c >= 12 && Math.floor(c / 3) !== frCorner;
  const trap = edgeTrapped ? cornerTrapped ? trapped.both : trapped.edge : cornerTrapped ? trapped.corner : null;
  const entry = trap ? { ...trap, number: null, difficulty: 'hard' as const } : f2lTable.get(f2lKey(e, c));
  if (!entry) return null;

  let noRotation: boolean | null = null, rearSlot: boolean | null = null;
  if (grip) {
    const local = (face: string) => toLocalMove(face as Face, grip);
    const onFB = (face: string) => {
      const side = local(face);
      return side === 'F' || side === 'B';
    };
    rearSlot = local(slot[0]) === 'B' || local(slot[1]) === 'B';
    // In the U layer, read the U sticker. In a slot, read the FB-axis sticker.
    const sides = edgeNames[edge];
    const sticker = edge < 4 ? sides.indexOf('U') : onFB(sides[0]) ? 0 : onFB(sides[1]) ? 1 : -1;
    if (sticker >= 0) noRotation = onFB(edgeNames[targetEdge][(sticker + EDGES.orientation[edge]) % 2]);
  }
  const remainingSlots = slots.reduce((count, current) => count + Number(!hasPair(state, current)), 0);
  return { ...entry, noRotation, rearSlot, remainingSlots };
}

export function lastLayerDifficulty(stage: 'OLL' | 'PLL', refHtm: number): Difficulty {
  return stage === 'OLL' ? difficultyByLength(refHtm, 8, 12) : difficultyByLength(refHtm, 10, 15);
}
