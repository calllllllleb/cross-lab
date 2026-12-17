// XuShuxi — cuber-authentic mutually-exclusive bottleneck attribution and slow case ranking.
import { buildCaseDifficultyModel, predictSegmentDifficulty } from './caseDifficulty.ts';
import { frames, isSolved, netHtm, slots } from './cube.ts';
import { buildPersonalMoveModel, evaluateStepExpectation, type PersonalMoveModel } from './moveModel.ts';
import { analyzeSolve, type SegmentCaseInfo, type SolveSegment } from './solveAnalysis.ts';
import { f2lCommitIndex, isHandSwitchOrRegrip, transitionContext } from './solveFeatures.ts';
import { effectiveElapsedMs, questionStart, type Input, type Result } from './training.ts';

export type BottleneckExample = {
  record: Result;
  step?: number;
  segmentLabel?: string;
  lossMs: number;
  note: string;
};

export type BottleneckId =
  | 'f2l-lookahead'
  | 'regrip'
  | 'redundancy'
  | 'last-layer'
  | 'execution-lockup'
  | 'rotations';

export type BottleneckBucket = {
  id: BottleneckId;
  title: string;
  avgLossMs: number;
  sharePct: number;
  countPerSolve: number;
  detail: string;
  examples: BottleneckExample[];
};

export type SlowCaseStat = {
  stage: 'F2L' | 'OLL' | 'PLL';
  id: string;
  label: string;
  group: string;
  count: number;
  avgTotalMs: number;
  avgObsMs: number | null;
  avgOpMs: number | null;
  avgHtm: number;
  refHtm: number | null;
  avgExtraHtm: number | null;
  deltaVsStageAvgMs: number;
  worstRecord: Result;
  worstSegmentLabel: string;
};

export type SlowBigramStat = {
  key: string;
  prev: string;
  next: string;
  kind: '换手/换握' | '找块回拨' | '慢连贯';
  count: number;
  p50Ms: number;
  p90Ms: number;
  stallRatePct: number;
  totalLossMs: number;
  avgLossMs: number;
};

const definitions: Record<BottleneckId, { title: string; focus: string }> = {
  'f2l-lookahead': {
    title: 'F2L 观察与找块',
    focus: '重点减少换槽停顿和拨 U 扫视后的二次停顿，练慢拧不停手找下一组。',
  },
  regrip: {
    title: '换手与换握调整 (Regrip)',
    focus: '优化跨手/换握衔接，避免双转前和 F/B/D 面的临时重握。',
  },
  redundancy: {
    title: '解法冗余与绕路',
    focus: '从慢局面排行挑出多余步数最多的 F2L，换成标准短手法并减少往返消步。',
  },
  'last-layer': {
    title: 'OLL / PLL 末层卡顿',
    focus: '从末层慢局面排行挑最慢公式专项连刷，压低认公式与中途卡顿。',
  },
  'execution-lockup': {
    title: 'F2L / Cross 执行锁块',
    focus: '回看非换手场景下的突然卡壳，排查发力变形或手速失控导致的锁块。',
  },
  rotations: {
    title: '整块转体开销 (y / x / z)',
    focus: '优先消除可免转体局面里的习惯性转体，练习后槽与左手入槽。',
  },
};

const bucketIds = Object.keys(definitions) as BottleneckId[];
const trainingWindow = 80;
const refreshSolves = 50;

type Step = ReturnType<typeof analyzeSolve>['steps'][number];
type Analysis = ReturnType<typeof analyzeSolve>;
type Replay = {
  steps: Step[];
  segments: SolveSegment[];
  moves: ReturnType<typeof analyzeSolve>['moves'];
  median: number | null;
  loops: number;
  loopHtm: number;
  rotations: number;
  episodeExpectations?: Analysis['episodeExpectations'];
};
type EpisodeReview = Pick<Analysis, 'steps' | 'segments' | 'moves' | 'median' | 'loops' | 'episodeExpectations'> & {
  pose: Pick<Analysis['pose'], 'rotations'>;
};
type EpisodeWindow = {
  records: readonly Result[];
  moveModel: PersonalMoveModel;
  reviews: ReadonlyMap<Result, EpisodeReview>;
};

function replayFrom({ steps, segments, moves, median, loops, pose, episodeExpectations }: EpisodeReview): Replay {
  return {
    steps, segments, moves, median, loops: loops.length,
    loopHtm: loops.reduce((sum, loop) => sum + loop.to - loop.from, 0),
    rotations: pose.rotations.length, episodeExpectations,
  };
}

const replayCache = new WeakMap<Result, Replay | null>();
function replayFor(record: Result): Replay | null {
  const cached = replayCache.get(record);
  if (cached !== undefined) return cached;
  const states = frames(questionStart(record.question), record.moves.map(move => move.move));
  let replay: Replay | null = null;
  if (record.moves.length && isSolved(states.at(-1)!)) replay = replayFrom(analyzeSolve(record, states));
  replayCache.set(record, replay);
  return replay;
}

type CaseRow = {
  record: Result; segment: SolveSegment; info: SegmentCaseInfo;
  totalMs: number; observationMs: number | null; htm: number;
};
type BigramRow = {
  prev: string; next: string; values: number[]; stalls: number; totalLossMs: number;
};
type StallEpisode = { lossMs: number; peak: BottleneckExample };
type LastLayerIssue = { caseLabel: string; recognitionMs: number; episode?: StallEpisode };
type ExecutionEpisode = {
  id: 'regrip' | 'execution-lockup'; stall: StallEpisode; from: number; to: number; peakPair: string;
};

function addStall(episode: StallEpisode | undefined, example: BottleneckExample): StallEpisode {
  if (!episode) return { lossMs: example.lossMs, peak: example };
  episode.lossMs += example.lossMs;
  if (example.lossMs > episode.peak.lossMs) episode.peak = example;
  return episode;
}

const average = (total: number, count: number) => count ? total / count : 0;
const percent = (count: number, total: number) => (100 * average(count, total)).toFixed(0) + '%';
const seconds = (ms: number) => (ms / 1000).toFixed(2) + 's';
function averageKnown(values: readonly (number | null)[]) {
  const measured = values.filter(value => value !== null);
  return measured.length ? measured.reduce((sum, value) => sum + value, 0) / measured.length : null;
}

function leaderboard(rows: CaseRow[]): SlowCaseStat[] {
  const stageAverage = average(rows.reduce((sum, row) => sum + row.totalMs, 0), rows.length);
  const groups = new Map<string, CaseRow[]>();
  for (const row of rows) {
    const group = groups.get(row.info.id);
    if (group) group.push(row);
    else groups.set(row.info.id, [row]);
  }
  return [...groups.values()].filter(group => group.length >= 3).map(group => {
    const worst = group.reduce((a, b) => b.totalMs > a.totalMs ? b : a);
    const { stage, id, label, group: category, refHtm } = worst.info;
    const count = group.length;
    const avgTotalMs = group.reduce((sum, row) => sum + row.totalMs, 0) / count;
    return {
      stage, id, label, group: category, count, avgTotalMs, refHtm,
      avgObsMs: averageKnown(group.map(row => row.observationMs)),
      avgOpMs: averageKnown(group.map(row => row.segment.operation)),
      avgHtm: group.reduce((sum, row) => sum + row.htm, 0) / count,
      avgExtraHtm: averageKnown(group.map(row => row.info.extraHtm)),
      deltaVsStageAvgMs: avgTotalMs - stageAverage,
      worstRecord: worst.record,
      worstSegmentLabel: worst.segment.label,
    };
  }).sort((a, b) => b.deltaVsStageAvgMs - a.deltaVsStageAvgMs || b.count - a.count).slice(0, 8);
}

function bigramKind(prev: string, next: string): SlowBigramStat['kind'] {
  if (prev[0] === 'U' && next[0] === 'U') return '找块回拨';
  if (isHandSwitchOrRegrip(prev, next)) return '换手/换握';
  return '慢连贯';
}

function slowBigramsFor(bigrams: ReadonlyMap<string, BigramRow>): SlowBigramStat[] {
  const rows = [...bigrams]
    .filter(([, row]) => row.values.length >= 12)
    .map(([key, { prev, next, values, stalls, totalLossMs }]): SlowBigramStat => {
      const count = values.length;
      values.sort((a, b) => a - b);
      const quantile = (p: number) => {
        const i = (count - 1) * p;
        const low = Math.floor(i);
        return values[low] + (values[Math.ceil(i)] - values[low]) * (i - low);
      };
      const p50Ms = quantile(0.5);
      const p90Ms = quantile(0.9);
      return {
        key, prev, next, kind: bigramKind(prev, next), count,
        p50Ms, p90Ms, stallRatePct: (100 * stalls) / count,
        totalLossMs, avgLossMs: totalLossMs / count,
      };
    });
  // Filter out fast clean fingertricks (e.g. 67ms R'->U) so only genuinely slow
  // or high-stall-rate transitions appear as fingertrick bottlenecks.
  const flagged = rows.filter(row => row.p50Ms >= 115 || row.stallRatePct >= 22);
  const pool = flagged.length >= 4 ? flagged : rows;
  return pool
    .sort((a, b) => (b.p50Ms * (1 + b.stallRatePct / 100)) - (a.p50Ms * (1 + a.stallRatePct / 100)) || b.count - a.count)
    .slice(0, 6);
}

function summarize(history: readonly Result[], limit: number, source: Input, episodeWindow?: EpisodeWindow) {
  const full = history.filter(record => record.achieved === 'Full').sort((a, b) => a.date - b.date);
  const training = full.filter(record => record.source === 'gan');
  const window = episodeWindow?.records ?? (limit ? full.filter(record => record.source === source).slice(-limit) : []);
  const cases: Record<SlowCaseStat['stage'], CaseRow[]> = { OLL: [], PLL: [], F2L: [] };
  const bigrams = new Map<string, BigramRow>();
  const regripPairs = new Map<string, number>();
  const totals = bucketIds.map(id => ({ id, loss: 0, count: 0, examples: [] as BottleneckExample[] }));
  const byId = new Map(totals.map(total => [total.id, total]));
  const recordIssue = (id: BottleneckId, example: BottleneckExample, count = 1) => {
    const bucket = byId.get(id)!;
    bucket.loss += example.lossMs;
    bucket.count += count;
    bucket.examples.push(example);
    bucket.examples.sort((a, b) => b.lossMs - a.lossMs || b.record.date - a.record.date);
    if (bucket.examples.length > 3) bucket.examples.pop();
  };

  let solveCount = 0, elapsedSum = 0, elapsedCount = 0;
  let rotations = 0, earlyRotations = 0, unnecessaryRotations = 0, loops = 0, loopHtm = 0;
  let extraF2lHtm = 0, redundantSlotExtraHtm = 0;
  let knownLookaheadSlots = 0, rearLookaheadSlots = 0, uScanSlots = 0;
  const lastLayerIssueCounts = { OLL: 0, PLL: 0 };
  const executionSolveCounts = { regrip: 0, 'execution-lockup': 0 };
  let llRecogLoss = 0, llExecLoss = 0;
  let expectedCaseMs = 0, measuredCaseMs = 0, comparedCaseCount = 0, difficultySolveCount = 0;
  let prior = 0, refreshAt = 0;
  let models: { move: ReturnType<typeof buildPersonalMoveModel>; difficulty: ReturnType<typeof buildCaseDifficultyModel> } | undefined;

  for (const record of window) {
    const review = episodeWindow?.reviews.get(record);
    const replay = episodeWindow ? (review?.steps.length && review.segments.length ? replayFrom(review) : null) : replayFor(record);
    if (!replay) continue;
    if (!episodeWindow) {
      while (prior < training.length && training[prior].date < record.date) prior++;
      if (!models || prior >= refreshAt) {
        const past = training.slice(Math.max(0, prior - trainingWindow), prior);
        models = { move: buildPersonalMoveModel(past), difficulty: buildCaseDifficultyModel(past) };
        refreshAt = prior + (models.move.ready ? refreshSolves : 1);
      }
    }
    const moveModel = episodeWindow?.moveModel ?? models!.move;
    solveCount++;
    const effElapsed = effectiveElapsedMs(record);
    if (effElapsed !== null && Number.isFinite(effElapsed) && effElapsed >= 0) {
      elapsedSum += effElapsed;
      elapsedCount++;
    }
    rotations += replay.rotations;
    loops += replay.loops;
    loopHtm += replay.loopHtm;
    const cleanStepMs = Math.min(95, (replay.median ?? 105) * 0.85);
    const lastLayer: Record<'OLL' | 'PLL', LastLayerIssue> = {
      OLL: { caseLabel: '', recognitionMs: 0 },
      PLL: { caseLabel: 'AUF', recognitionMs: 0 },
    };
    const executionAffected = new Set<ExecutionEpisode['id']>();
    let compared = false;

    const finishExecutionEpisode = ({ id, stall, from, to, peakPair }: ExecutionEpisode) => {
      executionAffected.add(id);
      if (id === 'regrip') regripPairs.set(peakPair, (regripPairs.get(peakPair) ?? 0) + 1);
      const { peak, lossMs } = stall;
      const note = from === to ? peak.note
        : `连续 ${to - from + 1} 步失分 +${seconds(lossMs)}（最严重：${peak.note}）`;
      recordIssue(id, { ...peak, lossMs, note });
    };

    for (const segment of replay.segments) {
      const { caseInfo, label, from, to, total, observation } = segment;
      if (to <= from) continue;
      if (label === 'OLL' || label === 'PLL') lastLayer[label].caseLabel = caseInfo?.label ?? '';

      // Price every extra HTM at the clean pace. Count slots with at least two extra HTM.
      const extraHtm = caseInfo?.stage === 'F2L' ? Math.max(0, caseInfo.extraHtm ?? 0) : 0;
      if (caseInfo && extraHtm > 0) {
        extraF2lHtm += extraHtm;
        if (extraHtm >= 2) redundantSlotExtraHtm += extraHtm;
        recordIssue('redundancy', {
          record, step: from + 1, segmentLabel: label, lossMs: extraHtm * cleanStepMs,
          note: `${caseInfo.label} 实走 ${caseInfo.refHtm! + extraHtm} 步（参考 ${caseInfo.refHtm} 步，多 +${extraHtm} 步）。`,
        }, Number(extraHtm >= 2));
      }

      const isF2lSeg = label.startsWith('F2L · ');
      const commitIdx = isF2lSeg ? f2lCommitIndex(replay.moves, from, to) : from;
      let lookahead: StallEpisode | undefined;
      let hasUScan = false;
      let executionEpisode: ExecutionEpisode | undefined;

      for (let i = from; i < to; i++) {
        const step = replay.steps[i];
        const isEarly = step.phase === 'Cross' || step.phase === 'F2L';
        if (isEarly && step.hasRotation) {
          earlyRotations++;
          if (caseInfo?.noRotation === true) unnecessaryRotations++;
        }
        const context = transitionContext(record.moves, replay.steps, i);
        const expectation = replay.episodeExpectations ? replay.episodeExpectations[i]
          : context ? evaluateStepExpectation(moveModel, context) : null;
        const isStall = !!(context && expectation && (expectation.anomalous || (context.actualMs > expectation.slowMs && expectation.excessMs >= 60)));
        const stallLoss = isStall && expectation ? expectation.excessMs : 0;

        if (!episodeWindow && step.role === 'intra' && !step.hasRotation && step.sliceRole !== 'second' && i > 0) {
          const actualMs = context?.actualMs ?? (source === 'sim' ? step.interval?.ms : undefined);
          if (actualMs) {
            const prev = replay.steps[i - 1].localMove;
            const next = step.localMove;
            const key = `${prev} → ${next}`;
            let row = bigrams.get(key);
            if (!row) bigrams.set(key, row = { prev, next, values: [], stalls: 0, totalLossMs: 0 });
            row.values.push(actualMs);
            if (isStall) {
              row.stalls++;
              row.totalLossMs += stallLoss;
            }
          }
        }

        if (!context || !expectation || stallLoss <= 0) continue;

        // Reserve the clean-turn cost in redundant slots before attributing any stall excess.
        const lossMs = extraHtm > 0 ? Math.min(stallLoss, context.actualMs - cleanStepMs) : stallLoss;
        if (lossMs <= 0) continue;
        const example = { record, step: step.number, segmentLabel: label, lossMs, note: '' };

        // The whole last-layer stage owns its gaps, including rotations, regrips and final AUF.
        if (step.phase === 'OLL' || step.phase === 'PLL' || step.phase === 'AUF') {
          const issue = lastLayer[step.phase === 'OLL' ? 'OLL' : 'PLL'];
          issue.episode = addStall(issue.episode, example);
          // A final AUF belongs to execution even though the replay marks its start as a boundary.
          if (step.phase !== 'AUF' && step.role === 'boundary') issue.recognitionMs += lossMs;
          continue;
        }
        if (!isEarly) continue;

        const prevLocal = context.prevLocalMove;
        const pair = `${prevLocal}→${step.localMove}`;
        const timing = `${pair} 实测 ${context.actualMs.toFixed(0)} ms（个人 P50 ${expectation.expectedMs.toFixed(0)} ms）`;
        if (step.hasRotation) {
          example.note = `${caseInfo?.noRotation ? '可免转体' : '整块转体'}：${timing}`;
          recordIssue('rotations', example);
          continue;
        }

        const isUFidget = i > from && ((prevLocal === 'U' && step.localMove === "U'") ||
          (prevLocal === "U'" && step.localMove === 'U'));
        if (isF2lSeg && (i <= commitIdx || isUFidget)) {
          const reason = isUFidget ? 'U 回拨找块' : i > from ? '拨 U 扫视后卡顿' : 'F2L 换槽观察';
          example.note = `${reason}：${timing}`;
          lookahead = addStall(lookahead, example);
          if (i > from) hasUScan = true;
          continue;
        }

        const id = step.regrip ? 'regrip' : 'execution-lockup';
        const reason = step.regrip ? (step.wristShiftDeg >= 35 ? `换握 ${Math.round(step.wristShiftDeg)}°` : '跨手/换握')
          : `${step.phase} 执行锁块`;
        example.note = `${reason}：${timing}`;
        // A different category, an unflagged step or a segment boundary starts a new episode.
        if (executionEpisode?.id === id && executionEpisode.to === i - 1) {
          if (lossMs > executionEpisode.stall.peak.lossMs) executionEpisode.peakPair = pair;
          addStall(executionEpisode.stall, example);
          executionEpisode.to = i;
        } else {
          if (executionEpisode) finishExecutionEpisode(executionEpisode);
          executionEpisode = { id, stall: addStall(undefined, example), from: i, to: i, peakPair: pair };
        }
      }

      if (executionEpisode) finishExecutionEpisode(executionEpisode);
      if (lookahead) {
        const { peak, lossMs } = lookahead;
        recordIssue('f2l-lookahead', {
          ...peak, lossMs, note: `${label} 找块失分 +${seconds(lossMs)}（主要诱因：${peak.note}）。`,
        });
        if (hasUScan) uScanSlots++;
        if (caseInfo?.rearSlot != null) {
          knownLookaheadSlots++;
          if (caseInfo.rearSlot) rearLookaheadSlots++;
        }
      }

      if (!models || !caseInfo || total === null || total <= 0 || segment.estimatedOperation ||
          (source === 'gan' && from > 0 && (record.moves[replay.steps[from - 1].endIndex].cubeAt == null ||
            record.moves[replay.steps[from].startIndex].cubeAt == null))) continue;
      const htm = caseInfo.refHtm !== null && caseInfo.extraHtm !== null
        ? caseInfo.refHtm + caseInfo.extraHtm : netHtm(replay.moves.slice(from, to));
      cases[caseInfo.stage].push({
        record, segment, info: caseInfo, totalMs: total,
        observationMs: from > 0 ? observation : null, htm,
      });
      const prediction = from > 0 ? predictSegmentDifficulty(models.difficulty, caseInfo) : null;
      if (prediction) {
        expectedCaseMs += prediction.expected.totalMs;
        measuredCaseMs += total;
        comparedCaseCount++;
        compared = true;
      }
    }

    if (compared) difficultySolveCount++;
    for (const id of executionAffected) executionSolveCounts[id]++;
    for (const stage of ['OLL', 'PLL'] as const) {
      const { caseLabel, recognitionMs, episode } = lastLayer[stage];
      if (!episode) continue;
      const { peak, lossMs } = episode;
      const executionMs = lossMs - recognitionMs;
      const name = caseLabel && !caseLabel.startsWith(stage) ? `${stage} · ${caseLabel}` : caseLabel || stage;
      lastLayerIssueCounts[stage]++;
      llRecogLoss += recognitionMs;
      llExecLoss += executionMs;
      recordIssue('last-layer', {
        ...peak, lossMs, segmentLabel: stage,
        note: `${name} 失分 +${seconds(lossMs)}（认态 +${seconds(recognitionMs)} · 公式 +${seconds(executionMs)}）`,
      });
    }
  }

  const avgRotationsPerSolve = average(rotations, solveCount);
  const unnecessaryRotationsPerSolve = average(unnecessaryRotations, solveCount);
  const avgF2lExtraHtm = average(extraF2lHtm, solveCount);
  const avgLoopsPerSolve = average(loops, solveCount);
  const avgLoopHtmPerSolve = average(loopHtm, solveCount);
  const topRegrips = [...regripPairs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  const llTotal = llRecogLoss + llExecLoss;
  const lookaheadCount = byId.get('f2l-lookahead')!.count;
  const redundantSlotCount = byId.get('redundancy')!.count;
  const countPerSolve = (id: BottleneckId) => average(byId.get(id)!.count, solveCount).toFixed(2);

  const details: Record<BottleneckId, string> = {
    'f2l-lookahead': `每把 ${countPerSolve('f2l-lookahead')} 组 F2L 出现找块卡顿（占 ${percent(lookaheadCount, solveCount * slots.length)} 槽位），含拨 U 扫视/回拨占 ${percent(uScanSlots, lookaheadCount)}${knownLookaheadSlots ? `，后槽占 ${percent(rearLookaheadSlots, knownLookaheadSlots)}` : ''}。`,
    regrip: `发生于 ${percent(executionSolveCounts.regrip, solveCount)} 对局（均 ${countPerSolve('regrip')} 处换握断档）${topRegrips.length ? `，高频痛点：${topRegrips.join('、')}` : ''}。`,
    redundancy: `每把 ${countPerSolve('redundancy')} 组 F2L 多走步（均多 +${average(redundantSlotExtraHtm, redundantSlotCount).toFixed(1)} 步），全程往返 ${avgLoopsPerSolve.toFixed(2)} 处（可消 ${avgLoopHtmPerSolve.toFixed(1)} 步）。`,
    'last-layer': `OLL ${percent(lastLayerIssueCounts.OLL, solveCount)} 局卡顿、PLL ${percent(lastLayerIssueCounts.PLL, solveCount)} 局卡顿${llTotal > 0 ? `（认态占 ${percent(llRecogLoss, llTotal)}，公式执行/换握占 ${percent(llExecLoss, llTotal)}）` : ''}。`,
    'execution-lockup': `发生于 ${percent(executionSolveCounts['execution-lockup'], solveCount)} 对局（均 ${countPerSolve('execution-lockup')} 处非换手锁块，含 Cross 与 F2L 组内卡壳）。`,
    rotations: `每把转体 ${average(earlyRotations, solveCount).toFixed(2)} 次，其中 ${unnecessaryRotationsPerSolve.toFixed(2)} 次发生在可免转体 F2L 局面。`,
  };

  const buckets: BottleneckBucket[] = totals.map(({ id, loss, count, examples }) => ({
    id, title: definitions[id].title, detail: details[id], examples,
    avgLossMs: Math.round(average(loss, solveCount) * 1024) / 1024,
    sharePct: 0,
    countPerSolve: average(count, solveCount),
  })).sort((a, b) => b.avgLossMs - a.avgLossMs);

  const avgTotalExcessMs = buckets.reduce((sum, bucket) => sum + bucket.avgLossMs, 0);
  for (const bucket of buckets) bucket.sharePct = 100 * average(bucket.avgLossMs, avgTotalExcessMs);
  const avgExpectedCaseMs = average(expectedCaseMs, difficultySolveCount);
  const avgMeasuredCaseMs = average(measuredCaseMs, difficultySolveCount);

  return {
    buckets,
    avgTotalExcessMs,
    topFocus: avgTotalExcessMs > 0 ? definitions[buckets[0].id].focus : null,
    slowOll: leaderboard(cases.OLL),
    slowPll: leaderboard(cases.PLL),
    slowF2l: leaderboard(cases.F2L),
    slowBigrams: slowBigramsFor(bigrams),
    avgRotationsPerSolve,
    unnecessaryRotationsPerSolve,
    avgF2lExtraHtm,
    avgLoopsPerSolve,
    avgLoopHtmPerSolve,
    difficultySummary: {
      solveCount,
      measuredElapsedSolveCount: elapsedCount,
      avgElapsedMs: average(elapsedSum, elapsedCount),
      avgTotalExcessMs,
      avgRotations: avgRotationsPerSolve,
      avgExtraF2lHtm: avgF2lExtraHtm,
      avgLoops: avgLoopsPerSolve,
      comparedCaseCount,
      difficultySolveCount,
      avgExpectedCaseMs,
      avgMeasuredCaseMs,
      avgCaseDeltaMs: avgMeasuredCaseMs - avgExpectedCaseMs,
    },
  };
}

// Session cohorts share the same pre-session move model and their already analyzed replays.
export function analyzeBottleneckEpisodes(
  records: readonly Result[], moveModel: PersonalMoveModel, reviews: ReadonlyMap<Result, EpisodeReview>,
) {
  const { buckets, difficultySummary: { solveCount } } = summarize([], 0, 'gan', { records, moveModel, reviews });
  return { buckets, solveCount };
}

const summaryCache = new WeakMap<readonly Result[], Map<string, ReturnType<typeof summarize>>>();
export function analyzeLongTermBottlenecks(history: readonly Result[], options?: { limit?: number; source?: Input }) {
  const limit = Math.max(0, Math.trunc(options?.limit ?? 200) || 0);
  const source = options?.source ?? 'gan';
  const key = `${source}|${limit}`;
  let summaries = summaryCache.get(history);
  if (!summaries) summaryCache.set(history, summaries = new Map());
  const cached = summaries.get(key);
  if (cached) return cached;
  const summary = summarize(history, limit, source);
  summaries.set(key, summary);
  return summary;
}
