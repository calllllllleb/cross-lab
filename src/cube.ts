// XuShuxi — one cubing.js state model for simulation, teaching and verification.
import { cube3x3x3 } from 'cubing/puzzles';
import { KPattern, type KPatternData } from 'cubing/kpuzzle';

const puzzle = await cube3x3x3.kpuzzle();
export const solved = puzzle.defaultPattern();
export const faces = ['U', 'R', 'F', 'D', 'L', 'B'] as const;
export type Face = typeof faces[number];
export type Turn = `${Face}${'' | "'" | '2'}`;
export const isTurn = (move: string): move is Turn => /^[URFDLB](?:2|')?$/.test(move);
export const axis = (face: string) => 'URFDLB'.indexOf(face[0]) % 3;
export const turns = faces.flatMap(face => [face, face + "'", face + '2'] as Turn[]);

export function parseTurns(alg: string): Turn[] {
  const tokens = alg.trim().split(/\s+/).filter(Boolean);
  if (!tokens.every(isTurn)) throw new Error('仅接受 U R F D L B 六个面的转动，可加 2 或撇号。');
  return tokens;
}
export const invert = (moves: readonly Turn[]): Turn[] =>
  [...moves].reverse().map(m => (m.endsWith('2') ? m : m.endsWith("'") ? m[0] : m + "'") as Turn);
export const apply = (moves: readonly Turn[], start = solved) => moves.reduce((p, m) => p.applyMove(m), start);
export const qtm = (moves: readonly Turn[]) => moves.reduce((n, m) => n + (m.endsWith('2') ? 2 : 1), 0);

// Compare face turns in HTM, combining adjacent turns of a single face.
export function combineTurns(moves: readonly Turn[]): Turn[] {
  const runs: { face: string; power: number }[] = [];
  for (const move of moves) {
    const power = move.endsWith('2') ? 2 : move.endsWith("'") ? 3 : 1;
    const last = runs.at(-1);
    if (last?.face === move[0]) {
      last.power = (last.power + power) % 4;
      if (!last.power) runs.pop();
    } else runs.push({ face: move[0], power });
  }
  return runs.map(({ face, power }) => (face + ['', '', '2', "'"][power]) as Turn);
}
export const netHtm = (moves: readonly Turn[]) => combineTurns(moves).length;
export const frames = (start: KPattern, moves: readonly Turn[]) => {
  const out = [start];
  for (const move of moves) out.push(out[out.length - 1].applyMove(move));
  return out;
};
export const edgeNames = ['UF', 'UR', 'UB', 'UL', 'DF', 'DR', 'DB', 'DL', 'FR', 'FL', 'BR', 'BL'] as const;
export const cornerNames = ['UFR', 'URB', 'UBL', 'ULF', 'DRF', 'DFL', 'DLB', 'DBR'] as const;
export const centerNames = ['U', 'L', 'F', 'R', 'B', 'D'] as const;
export const orbitNames = { EDGES: edgeNames, CORNERS: cornerNames, CENTERS: centerNames };
export type Orbit = keyof typeof orbitNames;
export const slots = ['BR', 'BL', 'FL', 'FR'] as const;
export type Slot = typeof slots[number];
export type Target = Slot | 'auto';
export type Mode = 'Cross' | 'XC' | 'Full';
export const modeNames: Record<Mode, string> = { Cross: 'Cross', XC: 'XCross', Full: '全还原' };
export const slotNames: Record<Slot, string> = { BR: '右后', BL: '左后', FL: '左前', FR: '右前' };
export const slotPieces = { BR: [10, 7], BL: [11, 6], FL: [9, 5], FR: [8, 4] } as const;
export const crossIndices = [4, 5, 6, 7] as const;
export type Piece = { orbit: 'EDGES' | 'CORNERS'; index: number; role: 'cross' | 'edge' | 'corner'; name: string };

export function piecesFor(slot?: Slot): Piece[] {
  const cross = crossIndices.map(index => ({ orbit: 'EDGES', index, role: 'cross', name: edgeNames[index] } as const));
  if (!slot) return cross;
  const [edge, corner] = slotPieces[slot];
  return [...cross,
    { orbit: 'EDGES', index: edge, role: 'edge', name: edgeNames[edge] },
    { orbit: 'CORNERS', index: corner, role: 'corner', name: cornerNames[corner] }];
}
export const vectors: Record<Face, readonly [number, number, number]> = {
  U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1],
};
// White-bottom, green-front is z2 from GAN's white-up convention.
export const colors: Record<Face, string> = {
  U: '#ffd04e', D: '#f6f6ef', R: '#fc8b41', L: '#f45459', F: '#36b877', B: '#4785f3',
};
export const colorNames: Record<Face, string> = { U: '黄', D: '白', R: '橙', L: '红', F: '绿', B: '蓝' };
const virtualFace: Record<Face, Face> = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'F', B: 'B' };
export const fromGanTurn = (move: Turn) => (virtualFace[move[0] as Face] + move.slice(1)) as Turn;
// The same z2 mapping converts the white-bottom training frame back to GAN notation.
export const toGanTurn = fromGanTurn;

export function stickers(p: KPattern, orbit: Orbit, position: number) {
  const { pieces, orientation } = p.patternData[orbit];
  const destination = orbitNames[orbit][position];
  const source = orbitNames[orbit][pieces[position]];
  return [...destination].map((face, i) => ({
    face: face as Face,
    color: source[(i + orientation[position]) % source.length] as Face,
  }));
}
export function locate(p: KPattern, piece: Piece) {
  const { pieces, orientation } = p.patternData[piece.orbit];
  const position = pieces.indexOf(piece.index);
  const twist = orientation[position];
  const location = orbitNames[piece.orbit][position];
  return { position, location, twist, stickers: stickers(p, piece.orbit, position),
    home: position === piece.index && twist === 0 };
}
const home = (p: KPattern, orbit: Orbit, at: number) =>
  p.patternData[orbit].pieces[at] === at && p.patternData[orbit].orientation[at] === 0;
export const crossCount = (p: KPattern) => crossIndices.filter(i => home(p, 'EDGES', i)).length;
export const hasCross = (p: KPattern) => crossCount(p) === 4;
export const hasPair = (p: KPattern, slot: Slot) => {
  const [edge, corner] = slotPieces[slot];
  return home(p, 'EDGES', edge) && home(p, 'CORNERS', corner);
};
export const hasF2L = (p: KPattern) => hasCross(p) && slots.every(slot => hasPair(p, slot));
export const hasOLL = (p: KPattern) => hasF2L(p) &&
  p.patternData.EDGES.orientation.every(o => o === 0) && p.patternData.CORNERS.orientation.every(o => o === 0);
// Center twists are invisible on this cube and don't affect restoration.
export const isSolved = (p: KPattern) =>
  edgeNames.every((_, i) => home(p, 'EDGES', i)) && cornerNames.every((_, i) => home(p, 'CORNERS', i));
export function goal(p: KPattern, mode: Mode, target: Target): false | 'Cross' | Slot | 'Full' {
  if (mode === 'Full') return isSolved(p) && 'Full';
  if (!hasCross(p)) return false;
  if (mode === 'Cross') return 'Cross';
  return (target === 'auto' ? slots : [target]).find(slot => hasPair(p, slot)) ?? false;
}

// URFDLB facelet order as reported by GAN. Row/column axes describe the six
// face grids viewed from outside, independent of the cubing.js orbit order.
const gridAxes: Record<Face, [Face, Face]> = {
  U: ['R', 'F'], R: ['B', 'D'], F: ['R', 'D'],
  D: ['R', 'B'], L: ['F', 'D'], B: ['L', 'D'],
};
export function positionOf(name: string): [number, number, number] {
  return [...name].reduce<[number, number, number]>((v, f) => {
    const d = vectors[f as Face];
    return [v[0] + d[0], v[1] + d[1], v[2] + d[2]];
  }, [0, 0, 0]);
}
function gridIndex(name: string, face: Face) {
  const [right, down] = gridAxes[face];
  const pos = positionOf(name);
  const dot = (d: Face) => vectors[d].reduce((v, n, i) => v + n * pos[i], 0);
  return faces.indexOf(face) * 9 + (dot(down) + 1) * 3 + dot(right) + 1;
}
export function toFacelets(p: KPattern) {
  const out: string[] = [];
  for (const orbit of ['EDGES', 'CORNERS', 'CENTERS'] as const) {
    orbitNames[orbit].forEach((name, i) => {
      for (const { face, color } of stickers(p, orbit, i)) out[gridIndex(name, face)] = color;
    });
  }
  return out.join('');
}

// Rotate both sticker positions and their center-relative labels into the
// training frame. This is the same change of basis as fromGanTurn.
export function fromGanFacelets(raw: string) {
  const out: string[] = [];
  for (const names of Object.values(orbitNames)) {
    for (const name of names) {
      const rotated = [...name].map(f => virtualFace[f as Face]).join('');
      for (const f of name) {
        const face = f as Face;
        const color = raw[gridIndex(name, face)] as Face;
        out[gridIndex(rotated, virtualFace[face])] = virtualFace[color];
      }
    }
  }
  return out.join('');
}
const parity = (permutation: number[]) => permutation.reduce((n, x, i) =>
  n + permutation.slice(i + 1).filter(y => y < x).length, 0) % 2;

export function fromFacelets(value: string): KPattern {
  const illegal = () => new Error('设备报告的块状态非法；请检查 MAC 地址或重新连接。');
  if (!/^[URFDLB]{54}$/.test(value) || faces.some((f, i) => value[i * 9 + 4] !== f)) throw illegal();
  const data: KPatternData = { ...solved.patternData };
  for (const orbit of ['EDGES', 'CORNERS'] as const) {
    const names: readonly string[] = orbitNames[orbit];
    const pieces: number[] = [];
    const orientation: number[] = [];
    for (const name of names) {
      const raw = [...name].map(f => value[gridIndex(name, f as Face)]).join('');
      const piece = names.findIndex(n => (n + n).includes(raw));
      if (piece < 0) throw illegal();
      pieces.push(piece);
      orientation.push(names[piece].indexOf(raw[0]));
    }
    if (new Set(pieces).size !== names.length ||
        orientation.reduce((a, b) => a + b, 0) % names[0].length) throw illegal();
    data[orbit] = { pieces, orientation };
  }
  if (parity(data.EDGES.pieces) !== parity(data.CORNERS.pieces)) throw illegal();
  return new KPattern(puzzle, data);
}

export const example = parseTurns("F2 U R2 D B2 R2 U' L2 F2 D' R U' B L' F R D2 F' L2 U'");
export function randomScramble(): Turn[] {
  // A legal random-move scramble. Reroll trivially solved Cross states.
  for (;;) {
    const moves: Turn[] = [];
    while (moves.length < 22) {
      const choices = turns.filter(move => !moves.length || axis(move) !== axis(moves[moves.length - 1]));
      moves.push(choices[Math.floor(Math.random() * choices.length)]);
    }
    if (!hasCross(apply(moves))) return moves;
  }
}
