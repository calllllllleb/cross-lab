// XuShuxi — review windows, observed comparisons, and F2L practice priorities.
import { netHtm, type Slot } from './cube.ts';
import {
  extractF2lOriginContext, longPauseThresholdMs, recordedF2lSegments, type F2lDrillMode,
} from './f2lOriginDrill.ts';
import { summarizeRecordedSolve } from './solveAnalysis.ts';
import { f2lCommitIndex } from './solveFeatures.ts';
import { buildTrendSolveSeries, summarizeTrendRange, trendGroupStarts, type TrendSolvePoint } from './trendAnalytics.ts';
import { estimatedSeconds, type Result } from './training.ts';

export type ReviewWindow = 'session' | 'day' | 'last50' | 'last100';

export type ReviewComparisonMetric = {
  label: string;
  valueText: string;
  prevValueText: string | null;
  deltaText: string | null;
  improved: boolean | null;
  detail: string;
};

export type ReviewExampleSolve = {
  record: Result;
  elapsedMs: number;
  stepNumber: number;
  slot?: Slot;
  metricSummary: string;
};

export type ReviewOverview = {
  scopeLabel: string;
  sampleCount: number;
  prevSampleCount: number;
  isSmallSample: boolean;
  stability: {
    medianMs: number;
    p90Ms: number;
    iqrMs: number;
    prevMedianMs: number | null;
    prevP90Ms: number | null;
    summary: string;
    milestones: { label: string; detail: string; record?: Result }[];
  };
  speedVsFlow: {
    hasPrev: boolean;
    metrics: ReviewComparisonMetric[];
    verdict: string;
  };
  priority: {
    title: string;
    drillMode: F2lDrillMode;
    factText: string;
    inferenceText: string;
    fastExample: ReviewExampleSolve | null;
    slowExample: ReviewExampleSolve | null;
    f2lDrillTarget: { record: Result; slot: Slot; mode: F2lDrillMode } | null;
  } | null;
};

const cache = new WeakMap<readonly Result[], Map<ReviewWindow, ReviewOverview | null>>();
const sampleFloor = 10;
const seconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const tps = (value: number) => `${value.toFixed(2)} TPS`;
const scopes: Record<ReviewWindow, string> = {
  session: '最近一轮 GAN 全还原', day: '最新一天', last50: '最近 50 把', last100: '最近 100 把',
};

function comparison(label: string, value: number | null, prev: number | null, higherIsBetter: boolean, detail: string): ReviewComparisonMetric {
  const format = higherIsBetter ? tps : seconds;
  const precision = higherIsBetter ? 0.01 : 10;
  const delta = value !== null && prev !== null ? value - prev : null;
  const change = delta !== null && Math.abs(delta) >= precision / 2 ? delta : 0;
  return {
    label, valueText: value === null ? '无记录' : format(value), prevValueText: prev === null ? null : format(prev),
    deltaText: delta === null ? null : `${change > 0 ? '+' : change < 0 ? '−' : ''}${format(Math.abs(change))}`,
    improved: change === 0 ? null : higherIsBetter === (change > 0), detail,
  };
}

function comparisonVerdict(metrics: readonly ReviewComparisonMetric[], hasPrev: boolean, small: boolean) {
  if (small) return '样本少于 10 把，仅建议单把回看。';
  if (!hasPrev) return '相邻对照段少于 10 把，可先查看本段三项指标。';
  const details = metrics.flatMap(metric => metric.improved === null ? [] : [`${metric.label}${metric.improved ? '改善' : '变差'}`]);
  if (details.length) return `${details.join('，')}。`;
  return metrics.some(metric => metric.deltaText !== null) ? '有对照数据的指标持平。' : '两段缺少可配对的指标数据。';
}

type Signal = 'crossWait' | 'pairWait' | 'execution' | 'extraSteps';
type PairSample = {
  point: TrendSolvePoint;
  pair: ReturnType<typeof recordedF2lSegments>[number];
  netSteps: number;
  amount: number;
  stepNumber: number;
};

const signals: Record<Signal, { title: string; mode: F2lDrillMode; observation: string; inference: string }> = {
  crossWait: { title: 'Cross 到第一组等待', mode: 'transition', observation: 'Cross→F2L1 等待',
    inference: '推测：Cross 收尾时还没锁定第一组。用原局前导练习 Cross 收完后的找块和首转。' },
  pairWait: { title: 'F2L 组间衔接', mode: 'transition', observation: '组前及起手长间隔累计',
    inference: '推测：上一组收尾时尚未定位下一组。用原局前导练习在收尾时找块，再接下一组首转。' },
  execution: { title: 'F2L 组内执行', mode: 'technique', observation: '组内执行长间隔累计',
    inference: '推测：组内走法或换手尚不熟练。从原局组起点练习连贯出手。' },
  extraSteps: { title: 'F2L 走法步数', mode: 'technique', observation: '化简较参考多',
    inference: '推测：原走法有简化空间。从原局组起点尝试更短的走法，并检验能否稳定复现。' },
};

function gatherSignals(points: readonly TrendSolvePoint[]) {
  const samples: Record<Signal, PairSample[]> = { crossWait: [], pairWait: [], execution: [], extraSteps: [] };
  for (const point of points) {
    const { moves, steps } = summarizeRecordedSolve(point.record);
    const pairs = recordedF2lSegments(point.record);
    for (const [index, pair] of pairs.entries()) {
      const { from, to, observation, caseInfo } = pair;
      const netSteps = netHtm(moves.slice(from, to));
      const entry = { point, pair, netSteps, stepNumber: from + 1 };
      const crossWait = index === 0 ? point.crossToF2l1Ms : null;
      if (crossWait !== null) samples.crossWait.push({ ...entry, amount: crossWait });
      if (caseInfo?.refHtm != null) samples.extraSteps.push({ ...entry, amount: netSteps - caseInfo.refHtm });

      const commit = f2lCommitIndex(moves, from, to);
      // Attribute the entry observation separately. Merged-step gaps may also
      // contain the first turn's execution, so the entry gap is counted once.
      let pairWait = 0, execution = 0, longestWait = 0, longestExecution = 0;
      let waitStep = from + 1, executionStep = commit + 1;
      let hasWait = index > 0 && observation !== null, hasExecution = commit + 1 === to;
      if (index > 0 && observation !== null && observation >= longPauseThresholdMs) pairWait = longestWait = observation;
      for (let i = from + 1; i < to; i++) {
        const gap = steps[i].interval?.ms;
        if (gap === undefined) continue;
        // Match replay's treatment of repeated top turns as a search signal.
        const topTurns = steps[i - 1].localMove[0] === 'U' && steps[i].localMove[0] === 'U';
        if (i <= commit || topTurns) {
          hasWait = true;
          if (gap >= longPauseThresholdMs) pairWait += gap;
          if (gap > longestWait) { longestWait = gap; waitStep = i + 1; }
        } else {
          hasExecution = true;
          if (gap >= longPauseThresholdMs) execution += gap;
          if (gap > longestExecution) { longestExecution = gap; executionStep = i + 1; }
        }
      }
      if (hasWait) samples.pairWait.push({ ...entry, amount: pairWait, stepNumber: waitStep });
      if (hasExecution) samples.execution.push({ ...entry, amount: execution, stepNumber: executionStep });
    }
  }
  return samples;
}

function sampleObservation(signal: Signal, sample: PairSample) {
  const { amount, pair, netSteps } = sample;
  const refHtm = pair.caseInfo?.refHtm;
  const steps = `回放 ${pair.to - pair.from} 步 · 化简 ${netSteps} 步${refHtm != null ? ` · 参考 ${refHtm} 步` : ''}`;
  return signal === 'extraSteps' ? steps : `${signals[signal].observation} ${seconds(amount)} · ${steps}`;
}

function example(signal: Signal, sample?: PairSample): ReviewExampleSolve | null {
  if (!sample) return null;
  return { record: sample.point.record, elapsedMs: sample.point.elapsedMs, stepNumber: sample.stepNumber,
    slot: sample.pair.slot, metricSummary: sampleObservation(signal, sample) };
}

function buildPriority(points: readonly TrendSolvePoint[]): ReviewOverview['priority'] {
  const samples = gatherSignals(points);
  // Put excess steps on the same scale using each solve's observed turning
  // rate. This estimate only ranks priorities; the facts report step counts.
  let highestTotal = 0;
  for (const sample of samples.extraSteps) {
    if (sample.amount > 0 && sample.point.pureTps) highestTotal += sample.amount * 1000 / sample.point.pureTps;
  }
  let signal: Signal = 'extraSteps';
  for (const candidate of ['crossWait', 'pairWait', 'execution'] as const) {
    const total = samples[candidate].reduce((sum, sample) =>
      sum + (sample.amount >= longPauseThresholdMs ? sample.amount : 0), 0);
    if (total > highestTotal) { signal = candidate; highestTotal = total; }
  }
  const threshold = signal === 'extraSteps' ? 1 : longPauseThresholdMs;
  const ordered = samples[signal].sort((a, b) => a.amount - b.amount || a.point.elapsedMs - b.point.elapsedMs);
  const slow = ordered.findLast(sample => sample.amount >= threshold && extractF2lOriginContext(sample.point.record, sample.pair.slot));
  if (!slow) return null;
  const otherSolves = ordered.filter(sample => sample.point.record !== slow.point.record && sample.amount <= slow.amount);
  const fast = (signal === 'extraSteps' ? otherSolves.find(sample => sample.pair.caseInfo?.id === slow.pair.caseInfo?.id) : undefined)
    ?? otherSolves[0];
  const { title, mode, observation, inference } = signals[signal];
  const affected = new Set(ordered.filter(sample => sample.amount >= threshold).map(sample => sample.point.record)).size;
  const condition = signal === 'extraSteps' ? '至少一组化简步数超过该组参考步数' : `${observation}达到 ${longPauseThresholdMs} ms`;
  return {
    title, drillMode: mode,
    factText: `本段 ${points.length} 把中有 ${affected} 把${condition}。示例 ${slow.pair.slot}：${sampleObservation(signal, slow)}。`,
    inferenceText: inference, fastExample: example(signal, fast), slowExample: example(signal, slow),
    f2lDrillTarget: { record: slow.point.record, slot: slow.pair.slot, mode },
  };
}

export function buildReviewOverview(history: readonly Result[], window: ReviewWindow): ReviewOverview | null {
  let byWindow = cache.get(history);
  if (!byWindow) cache.set(history, byWindow = new Map());
  const cached = byWindow.get(window);
  if (cached !== undefined) return cached;
  const series = buildTrendSolveSeries(history, window === 'session' ? 'gan' : undefined);
  if (!series.length) { byWindow.set(window, null); return null; }
  const start = window === 'session' || window === 'day' ? trendGroupStarts(series, window).at(-1)!
    : Math.max(0, series.length - (window === 'last50' ? 50 : 100));
  const points = series.slice(start);
  const stats = summarizeTrendRange(points)!;
  const sampleCount = stats.count;
  const prevPoints = series.slice(Math.max(0, start - sampleCount), start);
  const isSmallSample = sampleCount < sampleFloor;
  const hasPrev = !isSmallSample && prevPoints.length >= Math.min(sampleFloor, sampleCount);
  const prev = hasPrev ? summarizeTrendRange(prevPoints) : null;
  const metrics = [
    comparison('连续出手纯 TPS', stats.pureTpsAvg, prev?.pureTpsAvg ?? null, true, '取各把已知且小于 350 ms 的相邻回放间隔计算，再求平均。'),
    comparison('每把长间隔累计', stats.longPauseAvgMs, prev?.longPauseAvgMs ?? null, false, '每把累计所有已知且至少 350 ms 的回放间隔，再求平均。'),
    comparison('Cross 到第一组等待', stats.crossToF2l1AvgMs, prev?.crossToF2l1AvgMs ?? null, false, '取 Cross 收完到第一组首转的已知间隔求平均。'),
  ];
  const fastest = points.reduce((best, point) => point.elapsedMs < best.elapsedMs ? point : best);
  const slowest = points.reduce((worst, point) => point.elapsedMs > worst.elapsedMs ? point : worst);
  const milestone = (label: string, point: TrendSolvePoint) => ({ label, record: point.record,
    detail: point.record.elapsedMs === null ? `${estimatedSeconds(point.elapsedMs)}s` : seconds(point.elapsedMs) });
  const iqrMs = stats.p75Ms - stats.p25Ms;
  const rawPriority = buildPriority(points);
  const priority = !rawPriority ? null : isSmallSample ? {
    ...rawPriority,
    title: `单把回看建议：F2L · ${rawPriority.f2lDrillTarget?.slot ?? ''}（样本仅 ${sampleCount} 把）`,
    inferenceText: `当前有效样本仅 ${sampleCount} 把（少于 ${sampleFloor} 把），暂不下长期弱项结论；可直接回看或按原局重练这一组。`,
  } : rawPriority;
  const overview: ReviewOverview = {
    scopeLabel: scopes[window], sampleCount, prevSampleCount: prevPoints.length, isSmallSample,
    stability: {
      medianMs: stats.medianMs, p90Ms: stats.p90Ms, iqrMs, prevMedianMs: prev?.medianMs ?? null, prevP90Ms: prev?.p90Ms ?? null,
      summary: `中位 ${seconds(stats.medianMs)}，P90 ${seconds(stats.p90Ms)}，四分位距 ${seconds(iqrMs)}。${isSmallSample ? '样本少于 10 把，仅建议单把回看。' : ''}`,
      milestones: fastest === slowest ? [milestone('本段最快', fastest)] : [milestone('本段最快', fastest), milestone('本段最慢', slowest)],
    },
    speedVsFlow: { hasPrev, metrics, verdict: comparisonVerdict(metrics, hasPrev, isSmallSample) },
    priority,
  };
  byWindow.set(window, overview);
  return overview;
}
