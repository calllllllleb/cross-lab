// XuShuxi — offline session review and training prescriptions from local GAN history.
import { analyzeBottleneckEpisodes, type BottleneckExample, type BottleneckId } from './bottleneckAnalysis.ts';
import { frames, netHtm } from './cube.ts';
import { buildPersonalMoveModel } from './moveModel.ts';
import { analyzeSolve, summarizeRecordedSolve } from './solveAnalysis.ts';
import { buildPersonalStageBenchmark } from './stageBenchmark.ts';
import { effectiveElapsedMs, questionStart, type Result } from './training.ts';
import { dailyTrendPoints, sessionTrendPoints, trendPoints, type TrendPoint } from './trends.ts';

const stages = ['Cross', 'F2L', 'OLL', 'PLL', 'AUF'] as const;
type Stage = typeof stages[number];
type CaseStage = 'F2L' | 'OLL' | 'PLL';

export type SessionGrade = 'breakthrough' | 'strong' | 'steady' | 'volatile' | 'rough';
export type ArcPattern = 'warmup' | 'fatigue' | 'peaked' | 'consistent' | 'short';

export type StageDeltaRow = {
  stage: Stage;
  avgMs: number | null;
  baselineAvgMs: number | null;
  deltaMs: number | null;
  caseAdjustedDeltaMs: number | null;
  avgHtm: number | null;
  baselineAvgHtm: number | null;
  avgTps: number | null;
  baselineAvgTps: number | null;
  avgRotations: number | null;
  baselineAvgRotations: number | null;
  count: number;
};

export type PacingBlock = {
  label: string;
  fromIndex: number;
  toIndex: number;
  count: number;
  avgMs: number | null;
  trimmedAvgMs: number | null;
  caseAdjustedDeltaMs: number | null;
  blowupCount: number;
};

export type SessionIssueRow = {
  id: BottleneckId;
  title: string;
  avgLossMs: number;
  baselineAvgLossMs: number | null;
  deltaMs: number | null;
  sharePct: number;
  episodeCount: number;
  detail: string;
  worstExample: BottleneckExample | null;
};

export type SessionCasePain = {
  stage: CaseStage;
  id: string;
  label: string;
  group: string;
  count: number;
  avgMs: number;
  expectedMs: number;
  avgDeltaMs: number;
  totalLossMs: number;
  worstMs: number;
  worstHtm: number;
  refHtm: number | null;
  worstRecord: Result;
  worstSegmentLabel: string;
};

export type SessionPrescription = {
  tag: string;
  title: string;
  body: string;
  drillCases?: { stage: CaseStage; ids: string[]; label: string };
};

type Highlight = { record: Result; elapsedMs: number; deltaMs: number | null; note: string };
export type SessionReport = {
  scopeTitle: string;
  scopeSubtitle: string;
  solveCount: number;
  durationMin: number | null;
  hasBaseline: boolean;
  baselineSolveCount: number;
  grade: SessionGrade;
  gradeLabel: string;
  headline: string;
  subSummary: string;
  overview: {
    avgMs: number | null;
    baselineAvgMs: number | null;
    deltaAvgMs: number | null;
    trimmedAvgMs: number | null;
    caseAdjustedDeltaMs: number | null;
    bestMs: number | null;
    bestAo5Ms: number | null;
    bestAo12Ms: number | null;
    avgHtm: number | null;
    baselineAvgHtm: number | null;
    avgTps: number | null;
    baselineAvgTps: number | null;
    avgRotations: number | null;
    baselineAvgRotations: number | null;
  };
  milestones: { label: string; detail: string; record?: Result }[];
  stageDeltas: StageDeltaRow[];
  bestStage: StageDeltaRow | null;
  worstStage: StageDeltaRow | null;
  pacing: {
    iqrMs: number | null;
    baselineIqrMs: number | null;
    blowupThresholdMs: number | null;
    blowupCount: number;
    blowupRatePct: number;
    baselineBlowupRatePct: number | null;
    fastCutoffSec: number | null;
    fastCount: number;
    fastRatePct: number;
    baselineFastRatePct: number | null;
    arcPattern: ArcPattern;
    arcLabel: string;
    arcSummary: string;
    blocks: PacingBlock[];
  };
  issues: SessionIssueRow[];
  worstCases: SessionCasePain[];
  highlights: { bestSolve: Highlight | null; worstSolve: Highlight | null };
  prescriptions: SessionPrescription[];
};

type Review = ReturnType<typeof summarizeRecordedSolve> & Pick<ReturnType<typeof analyzeSolve>, 'episodeExpectations'>;
type Segment = Review['segments'][number];
type SolveRow = {
  record: Result; review: Review; elapsedMs: number | null; adjustedMs: number | null; htm: number; tps: number | null;
};
type StageSample = { ms: number | null; adjustedMs: number | null; htm: number; tps: number | null; rotations: number };
type Options = { scopeTitle: string; scopeSubtitle?: string; baselineWindow?: number };

const reportCache = new WeakMap<readonly Result[], Map<string, { targets: Result[]; report: SessionReport }>>();
const isFullGan = (r: Result) => r.source === 'gan' && r.achieved === 'Full';
const validMs = (ms: number | null) => ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
const elapsed = (r: Result) => validMs(effectiveElapsedMs(r));
const known = (values: readonly (number | null)[]) => values.filter(value => value !== null);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
function mean(values: readonly (number | null)[]) {
  const measured = known(values);
  return measured.length ? sum(measured) / measured.length : null;
}
const diff = (a: number | null, b: number | null) => a !== null && b !== null ? a - b : null;
const tps = (htm: number, ms: number | null) => ms !== null && ms > 0 ? htm * 1000 / ms : null;
const sec = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const signed = (ms: number) => `${ms >= 0 ? '+' : '−'}${sec(Math.abs(ms))}`;
const rate = (count: number, total: number) => total ? 100 * count / total : 0;
const stageOf = (segment: Segment) => segment.label.startsWith('F2L · ') ? 'F2L' : segment.label;
const segmentMs = (s: Segment) => s.sharedWith ? 0 : validMs(s.total ?? s.imputedTotal);

function trimmedAvg(values: readonly number[]) {
  if (!values.length) return null;
  const trim = Math.floor(values.length * 0.05);
  return mean(trim ? values.toSorted((a, b) => a - b).slice(trim, -trim) : values);
}

function quantile(sorted: readonly number[], p: number) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low);
}

function reviewSolve(record: Result, moveModel?: ReturnType<typeof buildPersonalMoveModel>,
    benchmark?: ReturnType<typeof buildPersonalStageBenchmark>) {
  const rawMoves = record.moves.map(move => move.move);
  const review = moveModel ? analyzeSolve(record, frames(questionStart(record.question), rawMoves), { moveModel, summaryOnly: true }, benchmark)
    : summarizeRecordedSolve(record);
  const elapsedMs = elapsed(record);
  const htm = netHtm(rawMoves);
  const completeBenchmark = review.stageBaseline?.enabled && review.segments.every(s =>
    s.benchmark !== null || (s.to <= s.from && !s.sharedWith));
  return { record, review, elapsedMs, adjustedMs: completeBenchmark ? review.stageBaseline!.deltaMs : null,
    htm, tps: tps(htm, elapsedMs) } satisfies SolveRow;
}

function stageSamples(rows: readonly SolveRow[], stage: Stage): StageSample[] {
  const samples: StageSample[] = [];
  for (const { review } of rows) {
    const active = review.segments.filter(s => stageOf(s) === stage && s.to > s.from);
    if (!active.length) continue;
    const segments = review.segments.filter(s => stageOf(s) === stage && (s.to > s.from || s.sharedWith));
    const times = known(segments.map(segmentMs));
    const ms = times.length === segments.length ? sum(times) : null;
    const adjusted = known(segments.map(s => s.benchmark?.deltaMs ?? null));
    const htm = sum(active.map(s => netHtm(review.moves.slice(s.from, s.to))));
    const rotations = review.pose.rotations.filter(r => active.some(s => r.step > s.from && r.step <= s.to)).length;
    samples.push({ ms, adjustedMs: adjusted.length === segments.length ? sum(adjusted) : null, htm, tps: tps(htm, ms), rotations });
  }
  return samples;
}

function stageDeltasFor(target: SolveRow[], baseline: SolveRow[]): StageDeltaRow[] {
  return stages.map(stage => {
    const now = stageSamples(target, stage), prior = stageSamples(baseline, stage);
    const avgMs = mean(now.map(s => s.ms)), baselineAvgMs = mean(prior.map(s => s.ms));
    return {
      stage, avgMs, baselineAvgMs, deltaMs: diff(avgMs, baselineAvgMs), count: now.filter(s => s.ms !== null).length,
      caseAdjustedDeltaMs: mean(now.map(s => s.adjustedMs)), avgHtm: mean(now.map(s => s.htm)),
      baselineAvgHtm: mean(prior.map(s => s.htm)), avgTps: mean(now.map(s => s.tps)), baselineAvgTps: mean(prior.map(s => s.tps)),
      avgRotations: mean(now.map(s => s.rotations)), baselineAvgRotations: mean(prior.map(s => s.rotations)),
    };
  });
}

function casesFor(rows: SolveRow[]): SessionCasePain[] {
  const groups = new Map<string, SessionCasePain & { worstDeltaMs: number }>();
  for (const { record, review } of rows) {
    for (const segment of review.segments) {
      const { caseInfo, benchmark, from, to, label } = segment;
      if (!caseInfo || benchmark?.basis !== 'case') continue;
      const { id, stage, label: caseLabel, group, refHtm } = caseInfo;
      const { expectedMs, deltaMs } = benchmark;
      const actual = expectedMs + deltaMs;
      const key = `${stage}|${id}`;
      let row = groups.get(key);
      if (!row) {
        row = { stage, id, label: caseLabel, group, count: 0, avgMs: 0, expectedMs,
          avgDeltaMs: 0, totalLossMs: 0, worstMs: 0, worstDeltaMs: -Infinity, worstHtm: 0, refHtm,
          worstRecord: record, worstSegmentLabel: label };
        groups.set(key, row);
      }
      row.count++;
      row.avgMs += actual;
      row.totalLossMs += Math.max(0, deltaMs);
      if (deltaMs > row.worstDeltaMs) {
        row.worstDeltaMs = deltaMs;
        row.worstMs = actual;
        row.worstHtm = netHtm(review.moves.slice(from, to));
        row.worstRecord = record;
        row.worstSegmentLabel = label;
      }
    }
  }
  return [...groups.values()].flatMap(({ worstDeltaMs, ...row }) => {
    row.avgMs /= row.count;
    row.avgDeltaMs = row.avgMs - row.expectedMs;
    row.totalLossMs = Math.max(0, row.avgDeltaMs * row.count);
    const qualified = row.count >= 3
      ? row.avgDeltaMs >= 150
      : row.avgDeltaMs >= 120 && worstDeltaMs >= 450;
    return qualified ? [row] : [];
  }).sort((a, b) =>
    (b.avgDeltaMs * Math.min(b.count, 8)) - (a.avgDeltaMs * Math.min(a.count, 8)) || b.avgDeltaMs - a.avgDeltaMs,
  ).slice(0, 5);
}

function bestOf(points: TrendPoint[], metric: 'value' | 'ao5' | 'ao12') {
  return points.reduce<TrendPoint | null>((best, current) => current.value !== null && current[metric] !== null &&
    (!best || current[metric] < best[metric]!) ? current : best, null);
}

function milestonesFor(prior: Result[], targets: Result[], points: TrendPoint[], avgMs: number | null) {
  const milestones: SessionReport['milestones'] = [];
  const priorPoints = trendPoints(prior, 'elapsed', prior.length);
  for (const [metric, label] of [['value', '新 PB'], ['ao5', '新最佳 Ao5'], ['ao12', '新最佳 Ao12']] as const) {
    const before = bestOf(priorPoints, metric)?.[metric];
    const best = bestOf(points, metric);
    const value = best?.[metric];
    // Trend values are in seconds. Round numerical noise to avoid treating a tied Ao as a record.
    if (before != null && value != null && (before - value) * 1000 > 1e-6) {
      milestones.push({ label, detail: `${sec(value * 1000)}，快过原纪录 ${sec((before - value) * 1000)}`, record: best!.record });
    }
  }

  // Compare complete day/round cohorts of at least five timed solves, using the site's grouping rules.
  if (avgMs === null || points.filter(p => p.value !== null).length < 5) return milestones;
  const throughTarget = [...prior, ...targets];
  for (const [group, label] of [[dailyTrendPoints, '新日均纪录'], [sessionTrendPoints, '新轮均纪录']] as const) {
    const current = group(throughTarget, 'elapsed', 1)[0];
    if (current.count !== targets.length || current.records.some((r, i) => r !== targets[i])) continue;
    const priorAverages = known(group(prior, 'elapsed', prior.length)
      .filter(item => item.records.filter(r => elapsed(r) !== null).length >= 5).map(item => item.avg));
    const previous = Math.min(...priorAverages) * 1000;
    if (priorAverages.length && previous - avgMs > 1e-6) {
      milestones.push({ label, detail: `${sec(avgMs)}，快过原纪录 ${sec(previous - avgMs)}` });
    }
  }
  return milestones;
}

const arcLabels: Record<ArcPattern, string> = {
  warmup: '慢热渐入佳境', fatigue: '后程下滑', peaked: '中程巅峰', consistent: '全程平稳', short: '样本较短',
};

function pacingFor(rows: SolveRow[], baseline: SolveRow[]): SessionReport['pacing'] {
  const times = known(rows.map(r => r.elapsedMs)).sort((a, b) => a - b);
  const prior = known(baseline.map(r => r.elapsedMs)).sort((a, b) => a - b);
  const iqrMs = diff(quantile(times, 0.75), quantile(times, 0.25));
  const baselineIqrMs = diff(quantile(prior, 0.75), quantile(prior, 0.25));
  const reference = prior.length ? prior : times;
  const median = quantile(reference, 0.5);
  const fast = quantile(reference, 0.25);
  const q3 = quantile(reference, 0.75);
  // The median floor keeps very tight timing distributions from labeling ordinary misses as blowups.
  const threshold = q3 === null || fast === null || median === null ? null : Math.max(q3 + 1.5 * (q3 - fast), median * 1.25);
  const isBlowup = (ms: number) => threshold !== null && ms > threshold;
  const isFast = (ms: number) => fast !== null && ms <= fast;
  const blowupCount = times.filter(isBlowup).length, fastCount = times.filter(isFast).length;

  const parts = rows.length >= 9 ? ['前程', '中程', '后程'] : ['全程'];
  const measuredCounts: number[] = [], adjustedCounts: number[] = [];
  const blocks = parts.map((part, i): PacingBlock => {
    // Indices are zero-based and the upper bound is exclusive, matching Array.slice.
    const fromIndex = Math.floor(rows.length * i / parts.length);
    const toIndex = Math.floor(rows.length * (i + 1) / parts.length);
    const block = rows.slice(fromIndex, toIndex);
    const measured = known(block.map(r => r.elapsedMs));
    const adjusted = known(block.map(r => r.adjustedMs));
    measuredCounts.push(measured.length);
    adjustedCounts.push(adjusted.length);
    return { label: `${part} #${fromIndex + 1}–${toIndex}`, fromIndex, toIndex, count: block.length,
      avgMs: mean(measured), trimmedAvgMs: trimmedAvg(measured), caseAdjustedDeltaMs: mean(adjusted),
      blowupCount: measured.filter(isBlowup).length };
  });
  let arcPattern: ArcPattern = 'short';
  let arcSummary = `有用时的记录共 ${times.length} 把，分三段至少需要 9 把且每段至少 3 把有效用时。`;
  if (parts.length === 3 && measuredCounts.every(count => count >= 3)) {
    const adjusted = blocks.every((b, i) => adjustedCounts[i] >= Math.ceil(b.count * 0.75));
    const [first, middle, last] = blocks.map(b => (adjusted ? b.caseAdjustedDeltaMs : b.trimmedAvgMs)!);
    const margin = Math.max(250, (median ?? 0) * 0.03);
    if (Math.min(first, last) - middle >= margin) arcPattern = 'peaked';
    else if (first - last >= margin) arcPattern = 'warmup';
    else if (last - Math.min(first, middle) >= margin) arcPattern = 'fatigue';
    else arcPattern = 'consistent';
    const fmt = adjusted ? signed : sec;
    arcSummary = `${adjusted ? '同难度净差' : '截尾均速'}前程 ${fmt(first)}、中程 ${fmt(middle)}、后程 ${fmt(last)}。`;
    if (arcPattern === 'fatigue') arcSummary += `后程从第 ${blocks[2].fromIndex + 1} 把开始，比前中程较快一段慢 ${sec(last - Math.min(first, middle))}。`;
  }
  return { iqrMs, baselineIqrMs, blowupThresholdMs: threshold, blowupCount, blowupRatePct: rate(blowupCount, times.length),
    baselineBlowupRatePct: prior.length ? rate(prior.filter(isBlowup).length, prior.length) : null, fastCutoffSec: fast === null ? null : fast / 1000,
    fastCount, fastRatePct: rate(fastCount, times.length), baselineFastRatePct: prior.length ? rate(prior.filter(isFast).length, prior.length) : null,
    arcPattern, arcLabel: arcLabels[arcPattern], arcSummary, blocks };
}

function issuesFor(rows: SolveRow[], baseline: SolveRow[], model: ReturnType<typeof buildPersonalMoveModel>): SessionIssueRow[] {
  const summarize = (cohort: SolveRow[]) => analyzeBottleneckEpisodes(cohort.map(r => r.record), model,
    new Map(cohort.map(r => [r.record, r.review])));
  const now = summarize(rows), prior = summarize(baseline.slice(-60));
  const baselineById = new Map(prior.buckets.map(bucket => [bucket.id, bucket.avgLossMs]));
  return now.buckets.map(bucket => {
    const baselineAvgLossMs = prior.solveCount ? baselineById.get(bucket.id)! : null;
    return { id: bucket.id, title: bucket.title, avgLossMs: bucket.avgLossMs, baselineAvgLossMs,
      deltaMs: diff(bucket.avgLossMs, baselineAvgLossMs), sharePct: bucket.sharePct,
      episodeCount: Math.round(bucket.countPerSolve * now.solveCount), detail: bucket.detail, worstExample: bucket.examples[0] ?? null };
  });
}

const gradeLabels: Record<SessionGrade, string> = {
  breakthrough: '纪录突破', strong: '发挥强劲', steady: '发挥平稳', volatile: '波动偏大', rough: '发挥吃紧',
};

function gradeFor(overview: SessionReport['overview'], pacing: SessionReport['pacing'], milestoneCount: number): SessionGrade {
  if (milestoneCount) return 'breakthrough';
  const margin = Math.max(200, (overview.baselineAvgMs ?? overview.avgMs ?? 0) * 0.025);
  if ((overview.deltaAvgMs ?? 0) >= margin && (overview.caseAdjustedDeltaMs ?? 0) >= -margin) return 'rough';
  if ((pacing.baselineBlowupRatePct !== null && pacing.blowupRatePct >= pacing.baselineBlowupRatePct + 12) ||
      (pacing.baselineIqrMs !== null && pacing.iqrMs !== null && pacing.iqrMs >= pacing.baselineIqrMs * 1.35 + 200)) return 'volatile';
  if ((overview.caseAdjustedDeltaMs ?? overview.deltaAvgMs ?? 0) <= -margin) return 'strong';
  return 'steady';
}

function highlight(row: SolveRow | undefined, best: boolean): Highlight | null {
  if (!row || row.elapsedMs === null) return null;
  const { record, review, elapsedMs, adjustedMs } = row;
  const pivot = review.segments.reduce<Segment | null>((pick, s) => {
    const delta = s.benchmark?.deltaMs;
    const selected = pick?.benchmark?.deltaMs ?? 0;
    return delta != null && (best ? delta < selected : delta > selected) ? s : pick;
  }, null);
  const note = [best ? `本段最快 ${sec(elapsedMs)}` : `用时 ${sec(elapsedMs)}`];
  if (adjustedMs !== null) note.push(`同难度净差 ${signed(adjustedMs)}`);
  if (pivot?.benchmark) {
    note.push(`${pivot.caseInfo?.label ?? pivot.label} ${best ? '快' : '慢'} ${sec(Math.abs(pivot.benchmark.deltaMs))}`);
  } else if (!best && review.pauses[0]) {
    const peak = review.pauses[0];
    if (peak.interval) note.push(`回看第 ${peak.number} 步 ${peak.localMove} 前的 ${sec(peak.interval.ms)} 停顿`);
  }
  return { record, elapsedMs, deltaMs: adjustedMs, note: note.join('，') + '。' };
}

const issuePractice: Record<BottleneckId, { tag: string; action: string }> = {
  'f2l-lookahead': { tag: '观察衔接', action: '做 5 把慢拧 F2L，当前组入槽前报出下一组的角棱位置，记录换槽后第一步前的停顿。' },
  regrip: { tag: '握法衔接', action: '从回放截取卡点前后各一步，按原握姿慢做 10 次。选一套能连续完成的指法，再做 5 次计时。' },
  redundancy: { tag: '路线减步', action: '复原该槽起始局面，先数实走 HTM，再连做 5 次标准解并逐次记步。' },
  'last-layer': { tag: '末层连贯', action: '重做回放中的末层局面 5 次，分别计认态和执行，保留能连续完成的握法。' },
  'execution-lockup': { tag: '发力连贯', action: '截取卡点前后的触发动作，放慢做 10 次。连续完成 5 次后再提速。' },
  rotations: { tag: '减转体', action: '重建回放的入槽前状态，各试一次原解和当前握姿下的解法，记录转体和完成时间。' },
};

const shortIssueTitle = (title: string) => title.replace(/\s*\([^)]*\)/g, '');

function prescriptionsFor(report: Pick<SessionReport, 'overview' | 'pacing' | 'issues' | 'stageDeltas' | 'worstCases' | 'highlights'>) {
  const { overview, pacing, issues, stageDeltas, worstCases, highlights } = report;
  const prescriptions: SessionPrescription[] = [];
  const pain = worstCases[0];
  if (pain) {
    const items = worstCases.filter(item => item.stage === pain.stage).slice(0, 3);
    const extra = pain.refHtm !== null && pain.worstHtm >= pain.refHtm + 2 ? `（最慢局走了 ${pain.worstHtm} 步，参考 ${pain.refHtm} 步）` : '';
    prescriptions.push({ tag: '公式补短', title: `优先连刷 ${pain.label}`, drillCases: {
      stage: pain.stage, ids: items.map(item => item.id), label: items.map(item => item.label).join('、'),
    }, body: `本次出现 ${pain.count} 次，均耗 ${sec(pain.avgMs)}，比你平时（${sec(pain.expectedMs)}）慢 ${sec(pain.avgDeltaMs)}${extra}。直接点右侧开刷把肌肉记忆拉回基准线。` });
  }

  const issue = issues.filter(row => row.worstExample).toSorted((a, b) =>
    Math.max(0, b.deltaMs ?? 0) - Math.max(0, a.deltaMs ?? 0) || b.avgLossMs - a.avgLossMs)[0];
  if (issue?.worstExample) {
    const example = issue.worstExample;
    const { tag, action } = issuePractice[issue.id];
    const comparison = (issue.deltaMs ?? 0) >= 30 ? `（较近期多 +${sec(issue.deltaMs!)}）` : '';
    const anchor = [example.segmentLabel, example.step === undefined ? null : `#${example.step}`].filter(Boolean).join(' ');
    prescriptions.push({ tag, title: `压低${shortIssueTitle(issue.title)}`, body: `本轮均损 ${sec(issue.avgLossMs)}/把${comparison}，最重一次在 ${anchor}（+${sec(example.lossMs)}）。${action}` });
  }

  const cross = stageDeltas[0];
  if (pacing.arcPattern === 'fatigue' || pacing.arcPattern === 'peaked') {
    const start = pacing.blocks.at(-1)!.fromIndex + 1;
    prescriptions.push({ tag: '体能节奏', title: `在第 ${start} 把前短休`,
      body: `${pacing.arcSummary}下轮在后程开始前停 2 分钟，回来做 5 把，复测后程净差。` });
  } else if ((cross.deltaMs ?? 0) >= 200) {
    prescriptions.push({ tag: '十字优化', title: '集中复测 Cross 首步到完成',
      body: `Cross 均耗 ${sec(cross.avgMs!)}，较近期慢 ${sec(cross.deltaMs!)}。抽 5 个打乱，观察阶段完整规划再起步，逐把记 HTM 和用时。` });
  }

  if (prescriptions.length < 2) {
    const cutoff = pacing.fastCutoffSec;
    const goal = cutoff === null ? '' : `以 ${sec(cutoff * 1000)} 为快局线，`;
    prescriptions.push({ tag: '稳定性', title: '做 5 把连续计时复测', body: overview.avgMs === null
      ? '本次没有可用的全程用时。先检查 GAN 时间戳，连续录 5 把再对照各段。'
      : `本次均速 ${sec(overview.avgMs)}，快局占 ${pacing.fastRatePct.toFixed(0)}%。${goal}逐把记录快局和大崩局。` });
  }
  if (prescriptions.length < 2) {
    const best = highlights.bestSolve;
    prescriptions.push({ tag: '复盘对照', title: best ? '复走本次最快局' : '复测带完整时间戳的 CFOP 分段',
      body: best ? `${best.note}用同一打乱复走 3 次，逐段记录步数和是否出现停顿。`
        : `本次识别到 ${stageDeltas.filter(s => s.count > 0).length} 个有用时的阶段。完整录入一把后逐段查看首尾时间。` });
  }
  return prescriptions;
}

export function buildSessionReport(history: readonly Result[], targetRecords: readonly Result[], options: Options): SessionReport | null {
  const targets = targetRecords.filter(isFullGan).sort((a, b) => a.date - b.date);
  if (!targets.length) return null;
  const baselineWindow = Math.max(0, Math.trunc(options.baselineWindow ?? 100) || 0);
  const key = JSON.stringify([options.scopeTitle, options.scopeSubtitle, baselineWindow, targets.map(r => r.id)]);
  let reports = reportCache.get(history);
  if (!reports) reportCache.set(history, reports = new Map());
  const cached = reports.get(key);
  if (cached && targets.every((record, i) => record === cached.targets[i])) return cached.report;

  const targetIds = new Set(targets.map(r => r.id));
  const first = targets[0], last = targets.at(-1)!;
  const priorHistory = history.filter(r => isFullGan(r) && r.date < first.date && !targetIds.has(r.id)).sort((a, b) => a.date - b.date);
  const baselineSolves = priorHistory.slice(Math.max(0, priorHistory.length - baselineWindow));
  const hasBaseline = baselineSolves.length >= 10;
  const stageBenchmark = buildPersonalStageBenchmark(priorHistory, { stageWindow: 100, caseWindow: 250 });
  const moveModel = buildPersonalMoveModel(priorHistory, { maxSolves: 200 });
  const rows = targets.map(r => reviewSolve(r, moveModel, stageBenchmark));
  const baseline = hasBaseline ? baselineSolves.map(r => reviewSolve(r)) : [];
  const avgMs = mean(rows.map(r => r.elapsedMs)), baselineAvgMs = mean(baseline.map(r => r.elapsedMs));
  const points = trendPoints(targets, 'elapsed', targets.length);
  const bestAo5 = bestOf(points, 'ao5')?.ao5 ?? null;
  const bestAo12 = bestOf(points, 'ao12')?.ao12 ?? null;
  const timed = rows.filter(r => r.elapsedMs !== null);
  const best = timed.reduce<SolveRow | undefined>((a, b) => !a || b.elapsedMs! < a.elapsedMs! ? b : a, undefined);
  const worst = timed.reduce<SolveRow | undefined>((a, b) => {
    if (!a) return b;
    if (b.adjustedMs !== null && a.adjustedMs !== null) return b.adjustedMs > a.adjustedMs ? b : a;
    if (b.adjustedMs !== a.adjustedMs) return b.adjustedMs !== null ? b : a;
    return b.elapsedMs! > a.elapsedMs! ? b : a;
  }, undefined);

  const overview: SessionReport['overview'] = {
    avgMs, baselineAvgMs, deltaAvgMs: diff(avgMs, baselineAvgMs), trimmedAvgMs: trimmedAvg(known(rows.map(r => r.elapsedMs))),
    caseAdjustedDeltaMs: mean(rows.map(r => r.adjustedMs)), bestMs: best?.elapsedMs ?? null,
    bestAo5Ms: bestAo5 === null ? null : bestAo5 * 1000, bestAo12Ms: bestAo12 === null ? null : bestAo12 * 1000,
    avgHtm: mean(rows.map(r => r.htm)), baselineAvgHtm: mean(baseline.map(r => r.htm)),
    avgTps: mean(rows.map(r => r.tps)), baselineAvgTps: mean(baseline.map(r => r.tps)),
    avgRotations: mean(rows.map(r => r.review.pose.rotations.length)), baselineAvgRotations: mean(baseline.map(r => r.review.pose.rotations.length)),
  };
  const milestones = milestonesFor(priorHistory, targets, points, avgMs);
  const stageDeltas = stageDeltasFor(rows, baseline);
  const compared = stageDeltas.filter(row => row.deltaMs !== null).sort((a, b) => a.deltaMs! - b.deltaMs!);
  const bestStage = compared.length && compared[0].deltaMs! < 0 ? compared[0] : null;
  const worstStage = compared.length && compared.at(-1)!.deltaMs! > 0 ? compared.at(-1)! : null;
  const pacing = pacingFor(rows, baseline);
  const issues = issuesFor(rows, baseline, moveModel);
  const worstCases = casesFor(rows);
  const highlights = { bestSolve: highlight(best, true), worstSolve: highlight(worst, false) };
  const grade = gradeFor(overview, pacing, milestones.length);

  const comparison = overview.deltaAvgMs === null ? '' : overview.deltaAvgMs === 0 ? '，与近期均速相同'
    : `，较近期${overview.deltaAvgMs < 0 ? '快' : '慢'} ${sec(Math.abs(overview.deltaAvgMs))}`;
  const milestone = milestones[0] ? `，达成${milestones[0].label} ${milestones[0].detail.split('，')[0]}` : '';
  const headline = `本次 ${targets.length} 把，${avgMs === null ? '全程用时缺测' : `均速 ${sec(avgMs)}${comparison}`}${milestone}。`;
  const notes: string[] = [];
  if (overview.caseAdjustedDeltaMs !== null) {
    const count = rows.filter(r => r.adjustedMs !== null).length;
    notes.push(`${count} 把同难度净差平均 ${signed(overview.caseAdjustedDeltaMs)}`);
  } else notes.push('可比较的完整分段不足，暂无同难度净差');
  if (bestStage) notes.push(`${bestStage.stage} 提速最多（${signed(bestStage.deltaMs!)}）`);
  if (worstStage) notes.push(`${worstStage.stage} 回落最多（${signed(worstStage.deltaMs!)}）`);
  if (pacing.arcPattern === 'fatigue') notes.push(`第 ${pacing.blocks.at(-1)!.fromIndex + 1} 把起后程下滑`);
  const mostWorsened = issues.filter(row => (row.deltaMs ?? 0) >= 30).sort((a, b) => b.deltaMs! - a.deltaMs!)[0];
  if (mostWorsened) notes.push(`${shortIssueTitle(mostWorsened.title)}失分增幅最大（${signed(mostWorsened.deltaMs!)}/把）`);

  const report: SessionReport = {
    scopeTitle: options.scopeTitle,
    scopeSubtitle: options.scopeSubtitle ?? (hasBaseline ? `对照本次开始前 ${baselineSolves.length} 把` : `此前基线 ${baselineSolves.length} 把`),
    solveCount: targets.length, durationMin: targets.length > 1 ? (last.date - first.date) / 60000 : null,
    hasBaseline, baselineSolveCount: baselineSolves.length, grade, gradeLabel: gradeLabels[grade], headline,
    subSummary: notes.join('，') + '。', overview, milestones, stageDeltas, bestStage, worstStage, pacing,
    issues, worstCases, highlights, prescriptions: prescriptionsFor({ overview, pacing, issues, stageDeltas, worstCases, highlights }),
  };
  reports.set(key, { targets, report });
  return report;
}
