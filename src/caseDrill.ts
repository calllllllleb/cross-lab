// XuShuxi — deterministic setup, live target detection, and session stats for F2L/OLL/PLL drills.
import type { KPattern } from 'cubing/kpuzzle';
import { f2lAlgorithms, ollAlgorithms, pllAlgorithms } from './caseAlgorithms.ts';
import { classifyF2L, classifyOLL, classifyPLL } from './caseClassify.ts';
import {
  apply, combineTurns, hasCross, hasF2L, hasOLL, hasPair, invert, isSolved, parseTurns, slots, solved,
  type Face, type Slot, type Turn,
} from './cube.ts';
import { createScrambleGuide, type ScrambleGuide } from './scrambleGuide.ts';
import type { SlowCaseStat } from './bottleneckAnalysis.ts';

export type DrillStage = 'F2L' | 'OLL' | 'PLL';

export type DrillCaseItem = {
  stage: DrillStage;
  id: string;
  label: string;
  group: string;
  formula: Turn[]; // canonical reference formula (FR slot for F2L)
  refHtm: number;
  slot?: Slot;
  trapped?: boolean;
  historicalAvgMs?: number | null;
  historicalObsMs?: number | null;
  historicalOpMs?: number | null;
  historicalHtm?: number | null;
  historicalCount?: number;
};

export type SetupPlan = {
  canDirectSetup: boolean;
  setupMoves: Turn[];
  slotFormula: Turn[];
  targetPattern: KPattern;
  guide: ScrambleGuide | null;
  isOrderTwo: boolean;
  needBaseLabel: string | null;
  preAuf: '' | 'U' | "U'" | 'U2';
};

export type DrillRep = {
  id: string;
  item: DrillCaseItem;
  slot: Slot;
  elapsedMs: number;
  recognitionMs: number | null;
  executionMs: number;
  htm: number;
  qtm: number;
  tps: number | null;
  moves: Turn[];
  date: number;
};

const slotFaceMap: Record<Slot, Record<Face, Face>> = {
  FR: { U: 'U', D: 'D', F: 'F', R: 'R', B: 'B', L: 'L' },
  FL: { U: 'U', D: 'D', F: 'L', R: 'F', B: 'R', L: 'B' }, // y
  BL: { U: 'U', D: 'D', F: 'B', R: 'L', B: 'F', L: 'R' }, // y2
  BR: { U: 'U', D: 'D', F: 'R', R: 'B', B: 'L', L: 'F' }, // y'
};

export function conjugateF2LToSlot(moves: readonly Turn[], slot: Slot): Turn[] {
  if (slot === 'FR') return [...moves];
  const map = slotFaceMap[slot];
  return moves.map(move => (map[move[0] as Face] + move.slice(1)) as Turn);
}

const uAlignments = ['', 'U', "U'", 'U2'] as const;
const ollShortNames: Partial<Record<number, string>> = {
  21: 'H', 22: 'Pi', 23: 'U', 24: 'L', 25: 'T-OCLL', 26: 'Anti-Sune', 27: 'Sune', 33: 'T',
};

// Representative Cross-preserving FR setups for trapped F2L cases (piece in adjacent FL slot).
// Formula is the inverse of the setup so doing formula solves the FR slot cleanly.
const trappedF2LDefs = [
  { id: 'F2L-trapped-edge', label: '棱卡他槽', group: '棱卡他槽', setup: "R U R' L' U L", refHtm: 9 },
  { id: 'F2L-trapped-corner', label: '角卡他槽', group: '角卡他槽', setup: "R U R' L' U' L", refHtm: 10 },
  { id: 'F2L-trapped-both', label: '双块卡他槽', group: '双块卡他槽', setup: "R U R' U F U' F'", refHtm: 11 },
] as const;

const pllCases: DrillCaseItem[] = pllAlgorithms.map(([id, group, alg]) => {
  const formula = parseTurns(alg);
  return { stage: 'PLL', id, label: `${id} Perm`, group, formula, refHtm: formula.length };
});

const ollCases: DrillCaseItem[] = ollAlgorithms.map((alg, idx) => {
  const number = idx + 1;
  const id = `OLL ${number}`;
  const formula = parseTurns(alg);
  const info = classifyOLL(apply(invert(formula)));
  const label = ollShortNames[number] ? `${id} · ${ollShortNames[number]}` : id;
  return { stage: 'OLL', id, label, group: info?.group ?? '其他', formula, refHtm: formula.length };
});

const f2lCases: DrillCaseItem[] = [
  ...f2lAlgorithms.map(([alg, group, refHtm], idx): DrillCaseItem => {
    const number = idx + 1;
    const id = `F2L ${number}`;
    return { stage: 'F2L', id, label: `${id} · ${group}`, group, formula: parseTurns(alg), refHtm, slot: 'FR' };
  }),
  ...trappedF2LDefs.map(({ id, label, group, setup, refHtm }): DrillCaseItem => ({
    stage: 'F2L', id, label, group, formula: combineTurns(invert(parseTurns(setup))), refHtm, slot: 'FR', trapped: true,
  })),
];

const catalog: Record<DrillStage, DrillCaseItem[]> = { PLL: pllCases, OLL: ollCases, F2L: f2lCases };
const byKey = new Map<string, DrillCaseItem>(
  [...pllCases, ...ollCases, ...f2lCases].map(item => [`${item.stage}|${item.id}`, item]),
);

export function allDrillCases(stage: DrillStage): DrillCaseItem[] {
  return catalog[stage];
}

export function drillCaseById(stage: DrillStage, id: string): DrillCaseItem | null {
  return byKey.get(`${stage}|${id}`) ?? null;
}

export function drillCaseFromStat(stat: Pick<SlowCaseStat, 'stage' | 'id' | 'avgTotalMs' | 'avgObsMs' | 'avgOpMs' | 'avgHtm' | 'count'>): DrillCaseItem | null {
  const base = drillCaseById(stat.stage, stat.id);
  if (!base) return null;
  // The catalog's FR slot keeps the canonical F2L fingertricks in the drill guide.
  return {
    ...base,
    historicalAvgMs: stat.avgTotalMs,
    historicalObsMs: stat.avgObsMs,
    historicalOpMs: stat.avgOpMs,
    historicalHtm: stat.avgHtm,
    historicalCount: stat.count,
  };
}

export function isOrderTwoPLL(item: DrillCaseItem): boolean {
  if (item.stage !== 'PLL') return false;
  const twice = apply(item.formula, apply(item.formula, solved));
  return isSolved(twice) || uAlignments.slice(1).some(u => isSolved(twice.applyMove(u as Turn)));
}

export function isTargetCaseReady(
  pattern: KPattern,
  item: DrillCaseItem,
  slot: Slot,
  keptSlots?: readonly Slot[],
): boolean {
  if (item.stage === 'PLL') return classifyPLL(pattern)?.id === item.id;
  if (item.stage === 'OLL') return hasF2L(pattern) && classifyOLL(pattern)?.id === item.id;
  if (!hasCross(pattern) || hasPair(pattern, slot)) return false;
  if (!item.trapped) {
    const others = keptSlots ?? slots.filter(s => s !== slot);
    if (!others.every(s => hasPair(pattern, s))) return false;
  }
  return classifyF2L(pattern, slot)?.id === item.id;
}

export function isDrillGoalReached(
  pattern: KPattern,
  item: DrillCaseItem,
  slot: Slot,
  keptSlots?: readonly Slot[],
): boolean {
  if (item.stage === 'PLL') return isSolved(pattern);
  if (item.stage === 'OLL') return hasOLL(pattern);
  if (!hasCross(pattern) || !hasPair(pattern, slot)) return false;
  return (keptSlots ?? []).every(s => hasPair(pattern, s));
}

function pllBaseFix(pattern: KPattern): Turn[] | null {
  if (isSolved(pattern)) return [];
  for (const turn of ['U', "U'", 'U2'] as const) {
    if (isSolved(pattern.applyMove(turn))) return [turn];
  }
  return null;
}

export function buildSetupPlan(
  currentPattern: KPattern,
  item: DrillCaseItem,
  slot: Slot,
  options?: { randomAuf?: boolean; preAuf?: '' | 'U' | "U'" | 'U2' },
): SetupPlan {
  const slotFormula = item.stage === 'F2L' ? conjugateF2LToSlot(item.formula, slot) : item.formula;
  const preAuf = options?.preAuf !== undefined
    ? options.preAuf
    : options?.randomAuf
      ? uAlignments[Math.floor(Math.random() * uAlignments.length)]
      : '';
  const rawSetup = combineTurns([...invert(slotFormula), ...(preAuf ? [preAuf as Turn] : [])]);
  const isOrderTwo = isOrderTwoPLL(item);

  let canDirectSetup = false;
  let setupMoves = rawSetup;
  let needBaseLabel: string | null = null;

  if (item.stage === 'PLL') {
    const fix = pllBaseFix(currentPattern);
    if (fix !== null) {
      canDirectSetup = true;
      setupMoves = combineTurns([...fix, ...rawSetup]);
    } else {
      needBaseLabel = '请先复原魔方';
    }
  } else if (item.stage === 'OLL') {
    if (hasOLL(currentPattern)) canDirectSetup = true;
    else needBaseLabel = '请先完成前两层与黄顶 (OLL)';
  } else {
    if (hasF2L(currentPattern)) canDirectSetup = true;
    else needBaseLabel = '请先完成前两层 (F2L)';
  }

  if (canDirectSetup) {
    const targetPattern = apply(setupMoves, currentPattern);
    const guide = createScrambleGuide(setupMoves, currentPattern, currentPattern);
    return { canDirectSetup: true, setupMoves, slotFormula, targetPattern, guide, isOrderTwo, needBaseLabel: null, preAuf };
  }
  const targetPattern = apply(rawSetup, solved);
  return { canDirectSetup: false, setupMoves: rawSetup, slotFormula, targetPattern, guide: null, isOrderTwo, needBaseLabel, preAuf };
}

export function summarizeDrillReps(reps: readonly DrillRep[]) {
  const count = reps.length;
  if (!count) {
    return { count: 0, bestMs: null as number | null, avgMs: null as number | null, ao5Ms: null as number | null,
      avgHtm: null as number | null, avgTps: null as number | null };
  }
  let bestMs = Infinity, sumMs = 0, sumHtm = 0, sumTps = 0, tpsCount = 0;
  for (const rep of reps) {
    if (rep.elapsedMs < bestMs) bestMs = rep.elapsedMs;
    sumMs += rep.elapsedMs;
    sumHtm += rep.htm;
    if (rep.tps !== null) { sumTps += rep.tps; tpsCount++; }
  }
  let ao5Ms: number | null = null;
  if (count >= 5) {
    const last5 = reps.slice(-5).map(r => r.elapsedMs);
    ao5Ms = (last5.reduce((a, b) => a + b, 0) - Math.min(...last5) - Math.max(...last5)) / 3;
  }
  return {
    count,
    bestMs,
    avgMs: sumMs / count,
    ao5Ms,
    avgHtm: sumHtm / count,
    avgTps: tpsCount ? sumTps / tpsCount : null,
  };
}
