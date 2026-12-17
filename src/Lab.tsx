// XuShuxi — every playback frame and sticker change comes from the same KPattern simulation.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KPattern } from 'cubing/kpuzzle';
import { Quaternion } from 'three';
import { CubeView, highlightColors, stickerCss, type CubeOrientation, type CubeTransition } from './CubeView.tsx';
import { Icon } from './Icons.tsx';
import { ReplayShare } from './ReplayShare.tsx';
import { SolveDiagnostics, SolveSegments, SolveWaveform, formatTps } from './SolveRhythm.tsx';
import { analyzeSolve, type SlicePair } from './solveAnalysis.ts';
import type { PersonalMoveModel } from './moveModel.ts';
import type { PersonalStageBenchmark } from './stageBenchmark.ts';
import { stabilizePose } from './solvePose.ts';
import {
  apply, colorNames, crossCount, frames, hasCross, hasPair, invert, locate, netHtm, piecesFor, qtm, slotNames, slots,
  type Face, type Piece, type Slot, type Turn,
} from './cube.ts';
import { toLocalMove, type CrossStepPlan } from './crossErgonomics.ts';
import { conditions, RouteSearch, type CrossReferences, type SearchGroup, type StageReference } from './solver.ts';
import {
  deviceDuration, elapsedLowerBound, estimatedSeconds, lowerBoundSeconds, questionStart, type Question, type Result,
} from './training.ts';
import type { SolveAverages } from './trends.ts';

export type DrillMoveHandler = (move: Turn, at: number, cubeAt?: number | null, recovered?: boolean) => void;
export type CrossDrillDevice = {
  connected: boolean;
  pose?: Quaternion;
  poseAligned: boolean;
  poseLabel: string;
  pattern?: KPattern;
  canAlign: boolean;
  calibration?: { canStart: boolean; start?: () => void; confirm: (displayed: Quaternion) => boolean };
  alignWhiteBottom: (at?: number) => boolean;
  connect: () => void;
  subscribe: (handler: DrillMoveHandler | null) => void;
};

function StickerMapping({ piece, state }: { piece: Piece; state: ReturnType<typeof locate> }) {
  return <span className="mapping" title={state.stickers.map(({ color, face }) =>
    colorNames[color] + '色贴片朝 ' + face).join('，')}>
    {[...piece.name].map(color => {
      const side = state.stickers.find(x => x.color === color)!.face;
      return <span key={color}><i style={{ background: stickerCss(color as Face) }} />{side}</span>;
    })}
  </span>;
}

export function Timeline({ title, moves, start, pieces, active, onToggle, times, alt, compact, orientation, stepPoses, gripSummary,
  displayMoves, stepPlans, fullReview, stepOverride, externalSeek, onStepChange }:
  { title: string; moves: Turn[]; start: KPattern; pieces: Piece[]; active: Piece[];
    onToggle?: (piece: Piece) => void; times?: number[]; alt?: boolean; compact?: boolean;
    orientation?: CubeOrientation; stepPoses?: readonly Quaternion[]; gripSummary?: string;
    displayMoves?: readonly string[]; stepPlans?: readonly CrossStepPlan[]; fullReview?: FullStageReview;
    stepOverride?: number; externalSeek?: { step: number; seq: number };
    onStepChange?: (step: number) => void }) {
  const states = useMemo(() => fullReview?.states ?? frames(start, moves), [fullReview?.states, start, moves]);
  const analysis = fullReview?.analysis;
  const solveResult = fullReview?.result;
  const [internalStep, setInternalStep] = useState(stepOverride ?? 0);
  const step = stepOverride ?? internalStep;
  const setStep = (n: number) => { setInternalStep(n); onStepChange?.(n); };
  const selectedSegment = fullReview?.selected;
  const [playing, play] = useState(false);
  const [cameraReset, resetCamera] = useState(0);
  const [positionReset, resetPosition] = useState(0);
  const [playPose] = useState(() => new Quaternion());
  const playhead = useRef<{ at: number | null; step: number }>({ at: null, step: stepOverride ?? 0 });
  const lastExternalSeek = useRef(externalSeek?.seq ?? 0);
  const at = Math.min(step, moves.length);
  const segment = analysis?.segments.find(item => item.label === selectedSegment);
  const rangeStart = segment?.from ?? 0;
  const rangeEnd = segment?.to ?? moves.length;
  const seekKey = `${selectedSegment ?? ''}:${positionReset}`;
  const { sliceFrom, sliceTo } = useMemo(() => {
    const from = new Map<number, SlicePair>();
    const to = new Map<number, SlicePair>();
    for (const pair of analysis?.pose.slicePairs ?? []) {
      from.set(pair.fromStep, pair);
      to.set(pair.toStep, pair);
    }
    return { sliceFrom: from, sliceTo: to };
  }, [analysis]);
  const previous = useRef({ at, states, segment, seekKey });
  const committedStep = useRef(at);
  const prevAt = previous.current.at;
  let transitions: CubeTransition[] | undefined;
  if (previous.current.states === states && previous.current.seekKey === seekKey) {
    const duration = (i: number) => {
      const gap = times && times[i] - (times[i - 1] ?? 0);
      return gap !== undefined && Number.isFinite(gap) ? Math.max(55, Math.min(135, gap * 0.85)) : undefined;
    };
    if (at > prevAt && at - prevAt <= 6) {
      const list: CubeTransition[] = [];
      for (let i = prevAt; i < at;) {
        const pair = sliceFrom.get(i + 1);
        if (pair && pair.toStep <= at) {
          const startT = times?.[pair.fromStep - 2] ?? 0;
          const endT = times?.[pair.toStep - 1];
          const gap = endT !== undefined ? endT - startT : undefined;
          const sliceDuration = gap !== undefined && Number.isFinite(gap) ? Math.max(70, Math.min(140, gap * 0.9)) : 105;
          list.push({
            before: states[i],
            after: states[pair.toStep],
            move: moves[i],
            durationMs: sliceDuration,
            slice: { axis: pair.axis, angle: pair.angle, coreDelta: pair.coreDelta },
          });
          i = pair.toStep;
        } else {
          list.push({
            before: states[i],
            after: states[i + 1],
            move: moves[i],
            durationMs: duration(i),
            ccw: analysis?.ccwDoubles[i] ?? stepPlans?.[i]?.ccwDouble,
          });
          i++;
        }
      }
      transitions = list;
    } else if (at < prevAt) {
      const reverseSlice = prevAt - at === 2 ? sliceTo.get(prevAt) : undefined;
      if (reverseSlice && reverseSlice.fromStep === at + 1) {
        transitions = [{
          before: states[prevAt],
          after: states[at],
          move: invert([moves[at]])[0],
          durationMs: 105,
          slice: { axis: reverseSlice.axis, angle: -reverseSlice.angle, coreDelta: reverseSlice.coreDelta.clone().invert() },
        }];
      } else if (at === prevAt - 1) {
        const move = moves[at];
        const ccw = move.endsWith('2') ? !(analysis?.ccwDoubles[at] ?? stepPlans?.[at]?.ccwDouble) : undefined;
        transitions = [{ before: states[prevAt], after: states[at], move: invert([move])[0], durationMs: duration(at), ccw }];
      }
    }
  }
  useLayoutEffect(() => {
    const committed = segment && segment !== previous.current.segment ? segment.from : at;
    previous.current = { at: committed, states, segment, seekKey };
    committedStep.current = committed;
  });
  useLayoutEffect(() => {
    if (!segment) return;
    playhead.current = { at: null, step: segment.from };
    setStep(segment.from);
    play(false);
  }, [segment]);
  const canShowRecordedPose = !!solveResult?.poseSamples?.length;
  useLayoutEffect(() => {
    if (!externalSeek || externalSeek.seq === lastExternalSeek.current) return;
    lastExternalSeek.current = externalSeek.seq;
    const next = Math.min(moves.length, Math.max(0, externalSeek.step));
    playhead.current = { at: null, step: next };
    play(false);
    resetPosition(n => n + 1);
    resetCamera(n => n + 1);
    setInternalStep(next);
  }, [externalSeek, moves.length]);
  const formula = segment ?? analysis?.segments.find(item => item.to > item.from && at <= item.to);
  const formulaStart = formula?.from ?? 0;
  const formulaEnd = formula?.to ?? moves.length;
  const recorded = canShowRecordedPose;
  const seekPose = useMemo(() => {
    if (!analysis) return undefined;
    return analysis.pose.seekPoseAt(at)
      ?? (at === 0 && analysis.pose.origin ? stabilizePose(analysis.pose.origin.q, true) : undefined);
  }, [analysis, at]);
  const timedPose = recorded && (playing || playhead.current.at !== null);
  if (timedPose && playhead.current.at !== null && analysis) {
    analysis.pose.replayPoseAt(playhead.current.at, at, playPose);
  }
  const recordedPose = timedPose ? playPose : seekPose;
  const displayedOrientation: CubeOrientation = recorded
    ? { pose: recordedPose, angledView: orientation?.angledView ?? true, smoothPose: true, allowOrbit: true }
    : { ...orientation, pose: stepPoses?.[at - 1] ?? orientation?.pose,
      angledView: orientation?.angledView ?? true, allowOrbit: true };
  const current = states[at];
  const prev = states[Math.max(0, at - 1)];
  const nextMove = moves[at - 1];
  const crossReached = states.findIndex(hasCross);
  const pairSlot = slots.find(slot => pieces.at(-1)?.name === piecesFor(slot).at(-1)?.name);
  const pairReached = pairSlot ? states.findIndex(p => hasPair(p, pairSlot)) : -1;
  const changes = pieces.map(piece => {
    const before = locate(prev, piece);
    const after = locate(current, piece);
    return { piece, before, after, changed: before.position !== after.position || before.twist !== after.twist };
  });
  const touched = changes.filter(x => x.changed);
  const didCross = touched.some(({ piece }) => piece.role === 'cross');
  const didEdge = touched.some(({ piece }) => piece.role === 'edge');
  const didCorner = touched.some(({ piece }) => piece.role === 'corner');
  const shared = didCross && (didEdge || didCorner);
  const pairLabel = didEdge && didCorner ? 'F2L 棱和角' : didEdge ? 'F2L 棱' : 'F2L 角';

  useEffect(() => {
    if (!playing || recorded || at >= rangeEnd) return;
    const id = window.setTimeout(() => {
      setStep(at + 1);
      if (at + 1 === rangeEnd) play(false);
    }, times ? Math.max(210, Math.min(1750, times[at] - (times[at - 1] ?? 0))) : 680);
    return () => window.clearTimeout(id);
  }, [at, rangeEnd, playing, recorded, times]);
  const replayPoseAt = analysis?.pose.replayPoseAt;
  useEffect(() => {
    if (!playing || !recorded || !times?.length || !replayPoseAt) return;
    let frame = 0;
    const head = playhead.current;
    const start = head.at ?? (times[head.step - 1] ?? 0);
    const end = times[rangeEnd - 1];
    const started = performance.now();
    function tick(now: number) {
      if (head !== playhead.current) return;
      const time = Math.min(end, start + Math.max(0, now - started));
      head.at = time;
      let next = Math.min(rangeEnd, times!.findLastIndex(offset => offset <= time) + 1);
      const enteringSlice = sliceFrom.get(next);
      if (enteringSlice && enteringSlice.toStep <= rangeEnd) next = enteringSlice.toStep;
      if (next !== head.step) {
        head.step = next;
        setStep(next);
      }
      replayPoseAt!(time, committedStep.current, playPose);
      if (time >= end) play(false);
      else frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, recorded, times, replayPoseAt, playPose, rangeEnd, sliceFrom]);

  const jump = (i: number, reset = false) => {
    const next = Math.min(moves.length, Math.max(0, i));
    playhead.current = { at: null, step: next };
    if (reset) resetPosition(n => n + 1);
    play(false);
    setStep(next);
  };
  const stepBackward = () => {
    const pair = sliceTo.get(at);
    jump(pair && pair.fromStep - 1 >= rangeStart ? pair.fromStep - 1 : at - 1);
  };
  const stepForward = () => {
    const pair = sliceFrom.get(at + 1);
    jump(pair && pair.toStep <= rangeEnd ? pair.toStep : at + 1);
  };
  function togglePlayback() {
    if (playing) return play(false);
    if (rangeEnd === rangeStart) return;
    const next = at === rangeEnd ? rangeStart : at;
    if (at === rangeEnd) jump(rangeStart, true);
    resetCamera(n => n + 1);
    if (recorded && playhead.current.at === null) {
      const startPose = analysis?.pose.seekPoseAt(next)
        ?? (next === 0 && analysis?.pose.origin ? stabilizePose(analysis.pose.origin.q, true) : undefined);
      if (startPose) playPose.copy(startPose);
      else playPose.identity();
    }
    play(true);
  }

  const activeStep = analysis && at > 0 ? analysis.steps[at - 1] : undefined;
  const moveSeqRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = moveSeqRef.current;
    if (!compact || !rail) return;
    const currentBtn = rail.querySelector<HTMLElement>('button.current');
    if (!currentBtn) return;
    const targetLeft = currentBtn.offsetLeft - rail.clientWidth / 2 + currentBtn.offsetWidth / 2;
    const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth);
    const clamped = Math.max(0, Math.min(maxScroll, targetLeft));
    if (Math.abs(rail.scrollLeft - clamped) > 4) rail.scrollLeft = clamped;
  }, [compact, at, formulaStart, formulaEnd]);

  return <article className={compact ? 'route-player' : 'card review-card' + (alt ? ' route-alt' : '')}>
    {!compact && <div className="review-card-head">
      <div><div className="eyebrow">{alt ? '联合构造' : '逐步回放'}</div><h3>{title}</h3></div>
      <span className="pill">{at - rangeStart} / {rangeEnd - rangeStart}</span>
    </div>}
    {compact && <div className="stage-subbar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h3>{segment?.label ?? title}</h3>
        {segment && <button type="button" className="text-btn accent" onClick={() => { fullReview?.select(); jump(at); }}>切回整次</button>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        {gripSummary && <span className="pill" title={gripSummary} style={{ minWidth: 0, overflow: 'hidden' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{gripSummary}</span>
        </span>}
        <span className="pill">{at - rangeStart} / {rangeEnd - rangeStart}</span>
      </div>
    </div>}
    <div className="stage-viewport">
      <CubeView label={title + '三维魔方'} pattern={current} highlights={active}
        transitions={transitions} seekKey={seekKey}
        cameraReset={cameraReset} {...displayedOrientation} />
      <button className="icon-btn sm view-home" title="返回原始姿态" aria-label={title + '返回原始姿态'}
        onClick={() => resetCamera(cameraReset + 1)}><Icon name="grip" size={14} /></button>
    </div>
    <div className="playback-bar">
      <button className="icon-btn sm" title="重置" aria-label={title + '重置步数'} onClick={() => { jump(rangeStart, true); resetCamera(n => n + 1); }}><Icon name="reset" size={14} /></button>
      <button className="icon-btn sm" aria-label={title + '上一步'} onClick={stepBackward} disabled={at <= rangeStart}><Icon name="left" size={14} /></button>
      <button className="icon-btn sm filled" aria-label={title + (playing ? '暂停' : '播放')} disabled={rangeEnd === rangeStart}
        onClick={togglePlayback}><Icon name={playing ? 'pause' : 'play'} size={14} /></button>
      <button className="icon-btn sm" aria-label={title + '下一步'} onClick={stepForward} disabled={at >= rangeEnd}><Icon name="right" size={14} /></button>
      <input type="range" min={rangeStart} max={rangeEnd} value={at} aria-label={title + '跳转步数'}
        onChange={e => jump(Number(e.target.value), true)} />
    </div>
    <div ref={moveSeqRef} className="move-seq" aria-label={title + '步骤列表'}>
      {!segment && formula && <span className="pill" style={{ fontSize: 11, padding: '2px 8px' }}>{formula.label}</span>}
      <button className={at === formulaStart ? 'current' : ''} onClick={() => jump(formulaStart, true)}>起点</button>
      {moves.slice(formulaStart, formulaEnd).map((move, i) => {
        const position = formulaStart + i + 1;
        const plan = stepPlans?.[position - 1];
        const display = displayMoves?.[position - 1] ?? analysis?.labels[position - 1] ?? move;
        const stepTps = analysis?.steps[position - 1]?.tps;
        const handClass = plan ? (plan.hand === 'L' ? ' is-hand-l' : ' is-hand-r') : '';
        const btnTitle = plan ? `第 ${position} 步 ${display} · ${plan.finger}`
          : stepTps != null ? `第 ${position} 步 ${display} · ${stepTps.toFixed(2)} TPS` : undefined;
        return <span key={position} className="move-seq-item">
          {plan?.rotationBefore && <span className="move-rot-chip" title="滚腕转体">{plan.rotationBefore}</span>}
          <button className={(at === position ? 'current' : '') + handClass}
            title={btnTitle}
            aria-label={title + '第 ' + position + ' 步 ' + display} onClick={() => jump(position, true)}>{display}</button>
        </span>;
      })}
    </div>
    {analysis && <div className="step-tps-strip" aria-live="polite">
      {activeStep ? <>
        <span>第 {activeStep.number} 步 <b>{analysis.labels[activeStep.number - 1] ?? activeStep.move}</b>{activeStep.phase ? ' · ' + activeStep.phase : ''}</span>
        <span className="tps-readout">
          {activeStep.interval ? (activeStep.interval.ms / 1000).toFixed(2) + 's · ' : ''}
          <strong>{activeStep.tps !== null ? activeStep.tps.toFixed(2) + ' TPS' : activeStep.number === 1 ? '首步' : 'TPS —'}</strong>
        </span>
      </> : <>
        <span>起点 · {segment?.label ?? '整次回放'}</span>
        <span className="tps-readout">{rangeEnd - rangeStart} 步</span>
      </>}
    </div>}
    {!analysis && stepPlans && stepPlans.length > 0 && <div className="step-tps-strip is-finger" aria-live="polite">
      {at > 0 && stepPlans[at - 1] ? <>
        <span className="finger-cue">
          {stepPlans[at - 1].rotationBefore && <span className="move-rot-chip">{stepPlans[at - 1].rotationBefore}</span>}
          第 {at} 步 <b>{stepPlans[at - 1].displayMove}</b> · {stepPlans[at - 1].finger}
        </span>
        <span className={'finger-hand-badge ' + (stepPlans[at - 1].hand === 'L' ? 'is-l' : 'is-r')}>
          {stepPlans[at - 1].hand === 'L' ? '左手' : '右手'}
        </span>
      </> : <>
        <span>起手 · {gripSummary ?? '白底'}</span>
        <span className="finger-legend"><i className="is-l" />左手<i className="is-r" />右手</span>
      </>}
    </div>}
    {!compact && <>
      {at > 0 && <p className={'step-insight' + (shared ? ' shared' : '')}>
        {shared ? `${nextMove} 同时推进十字棱与${pairLabel}。` :
          touched.length ? `${nextMove} 改变了 ${touched.map(x => x.piece.name).join('、')}。` : `${nextMove} 未移动追踪目标块。`}
      </p>}
      <p className="milestones">十字归位：{crossReached < 0 ? '未归位' : '第 ' + crossReached + ' 步'}
        {' · '}槽位归位：{pairReached < 0 ? '未归位' : '第 ' + pairReached + ' 步'}
        {times && at > 0 ? ' · 偏移 ' + (times[at - 1] / 1000).toFixed(3) + ' s' : ''}</p>
      <div className="table-scroll"><table className="piece-table">
        <thead><tr><th>追踪块</th><th>转动前</th><th>转动后</th><th>状态</th></tr></thead>
        <tbody>{changes.map(({ piece, before, after, changed }) =>
          <tr key={piece.name} className={changed ? 'changed' : ''}>
            <td><label><input type="checkbox" checked={active.some(p => p.name === piece.name)}
              aria-label={'高亮 ' + piece.name + ' ' + title} onChange={() => onToggle?.(piece)} />
              <i className="piece-dot" style={{ background: highlightColors[piece.role] }} />{piece.name}</label></td>
            <td>{before.location} <StickerMapping piece={piece} state={before} /></td>
            <td>{after.location} <StickerMapping piece={piece} state={after} /></td>
            <td className={after.home ? 'home' : ''}>{after.home ? '归位' : after.twist ? '朝向 ' + after.twist : '异位'}</td>
          </tr>)}</tbody>
      </table></div>
    </>}
  </article>;
}

export function useFullStageReview(result?: Result, moveModel?: PersonalMoveModel, stageBenchmark?: PersonalStageBenchmark) {
  const [choice, choose] = useState<{ id: string; label?: string }>();
  const data = useMemo(() => {
    if (!result) return undefined;
    const rawMoves = result.moves.map(m => m.move);
    const start = questionStart(result.question);
    const analysis = analyzeSolve(result, frames(start, rawMoves), moveModel ? { moveModel } : undefined, stageBenchmark);
    return { result, start, moves: analysis.moves, times: analysis.times, states: analysis.states, analysis, moveModel };
  }, [result, moveModel, stageBenchmark]);
  return data && { ...data, selected: choice?.id === data.result.id ? choice.label : undefined,
    select: (label?: string) => choose({ id: data.result.id, label }) };
}
export type FullStageReview = NonNullable<ReturnType<typeof useFullStageReview>>;

export function FullStageExample({ review }: { review: FullStageReview }) {
  const [service] = useState(() => new RouteSearch());
  const [results, setResults] = useState<Partial<Record<string, StageReference>>>({});
  const { moves, states, analysis: { segments } } = review;
  const stage = segments.find(item => item.label === review.selected) ?? segments.find(item => item.to > item.from);
  const result = stage && results[stage.label];
  useEffect(() => {
    if (!stage || result) return;
    const controller = new AbortController();
    service.searchStage(stage.label, states[stage.from], moves.slice(stage.from), moves.slice(stage.from, stage.to),
      controller.signal, review.moveModel).then(answer => {
      if (!controller.signal.aborted) setResults(previous => ({ ...previous, [stage.label]: answer }));
    }).catch(() => {
      if (!controller.signal.aborted) setResults(previous => ({ ...previous,
        [stage.label]: { moves: null, shortest: false, state: 'error' } }));
    });
    return () => controller.abort();
  }, [moves, states, stage, result, service, review.moveModel]);
  useEffect(() => () => service.close(), [service]);
  const stageFrom = stage?.from ?? 0;
  const recordedStagePose = useMemo(() => {
    if (!review.result.poseSamples?.length) return undefined;
    return review.analysis.pose.seekPoseAt(stageFrom)
      ?? (stageFrom === 0 && review.analysis.pose.origin ? stabilizePose(review.analysis.pose.origin.q, true) : undefined);
  }, [review, stageFrom]);
  if (!stage) return <p className="muted">本次记录无法划分 CFOP 阶段。</p>;
  const entry = states[stage.from];
  const slot = slots.find(s => stage.label === 'F2L · ' + s);
  const pieces = slot ? piecesFor(slot).slice(-2) : stage.label === 'Cross' ? piecesFor() : [];
  const actual = netHtm(moves.slice(stage.from, stage.to));
  const route = result?.moves;
  const delta = route && actual - route.length;
  const grip = stage.label === 'Cross' ? result?.ergonomic : undefined;
  const shortestLength = result?.shortestLength;
  const confirmedShortest = result?.shortest || shortestLength !== undefined;
  const stageOrientation: CubeOrientation = { pose: grip?.startPose ?? recordedStagePose, angledView: true, smoothPose: true, allowOrbit: true };
  const displayMoves = route?.length
    ? (grip ? grip.steps.map(s => s.displayMove) : route.map(m => toLocalMove(m, recordedStagePose)))
    : undefined;
  return <div className="stage-example">
    <div className="stage-subbar" style={{ marginBottom: 8 }}>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <label className="route-select" style={{ marginBottom: 0 }}>阶段 <select value={stage.label} onChange={e => review.select(e.target.value)}>
          {segments.map(s => <option key={s.label} value={s.label}>{s.label}</option>)}
        </select></label>
        <span className="pill">实际 {actual}</span>
        <span className="pill">{result?.shortest ? '最短' : '参考'} {route?.length ?? '—'}
          {!result?.shortest && shortestLength !== undefined ? ` · 最短 ${shortestLength}` : ''}</span>
        {delta != null && <span className={'pill ' + (delta <= 0 ? 'emerald' : 'signal')}>
          {delta === 0 ? (result?.shortest ? '持平最优' : '持平参考') : (delta > 0 ? '+' : '') + delta + ' 步'}
        </span>}
        {grip?.personalCalibrated && grip.predictedMs != null && <span className="pill"
          title="基于你的个人动作耗时模型（熟练动作基准）预测的十字执行耗时；首次上手陌生路线可能略慢于预测值">
          预计 ≈{(grip.predictedMs / 1000).toFixed(2)}s
        </span>}
        {!!route?.length && result && !confirmedShortest && <button type="button" className="text-btn accent" onClick={() => {
          setResults(previous => ({ ...previous, [stage.label]: undefined }));
        }}>重试</button>}
      </div>
    </div>
    {route?.length ? <Timeline key={stage.label} title={stage.label} moves={route} start={entry}
      pieces={pieces} active={pieces} orientation={stageOrientation} stepPoses={grip?.stepPoses}
      gripSummary={grip?.gripSummary} displayMoves={displayMoves} stepPlans={grip?.steps} compact />
      : <div className="stage-viewport stage-placeholder" aria-live="polite">
        <span>{!result ? '正在求解…' : result.shortest ? '已达成' : result.state === 'timeout' ? '搜索超时' : '未能确认最短步数'}</span>
        {result && !result.shortest && <button className="btn secondary sm" onClick={() => {
          setResults(previous => ({ ...previous, [stage.label]: undefined }));
        }}>重新求解</button>}
      </div>}
  </div>;
}

function CrossDrill({ review, drillDevice }: { review: FullStageReview; drillDevice?: CrossDrillDevice }) {
  const crossPieces = useMemo(() => piecesFor(), []);
  const crossSeg = review.analysis.segments.find(s => s.label === 'Cross');
  const origMoves = crossSeg ? crossSeg.to - crossSeg.from : null;
  const origMs = crossSeg ? (crossSeg.total ?? crossSeg.totalLowerBound ?? null) : null;
  const fallbackPose = useMemo(() => {
    const raw = review.analysis.pose.moves[0]?.q ?? review.analysis.pose.origin?.q;
    return raw ? stabilizePose(raw, true) : undefined;
  }, [review]);

  type DrillState = {
    phase: 'ready' | 'running' | 'done';
    pattern: KPattern;
    moves: Turn[];
    motion?: { before: KPattern; move: Turn };
    startAt?: number;
    firstCubeAt?: number | null;
    elapsedMs: number | null;
    reps: number;
    bestMs: number | null;
    bestHtm: number | null;
  };

  const initial = (): DrillState => ({
    phase: 'ready',
    pattern: review.start,
    moves: [],
    elapsedMs: null,
    reps: 0,
    bestMs: null,
    bestHtm: null,
  });

  const [drill, setDrill] = useState<DrillState>(initial);
  const [liveMs, setLiveMs] = useState(0);
  const [cameraReset, resetCamera] = useState(0);
  const moveSeqRef = useRef<HTMLDivElement>(null);
  const drillRef = useRef(drill);
  drillRef.current = drill;

  // Reset drill state if the reviewed solve changes.
  useEffect(() => {
    setDrill(initial());
    setLiveMs(0);
  }, [review.result.id]);

  // Smooth live timer while drilling.
  useEffect(() => {
    if (drill.phase !== 'running' || drill.startAt === undefined) return;
    let raf = 0;
    const started = drill.startAt;
    const tick = () => {
      setLiveMs(Math.max(0, performance.now() - started));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [drill.phase, drill.startAt]);

  // Keep latest move visible in the single-row move strip.
  useEffect(() => {
    const rail = moveSeqRef.current;
    if (!rail) return;
    rail.scrollLeft = rail.scrollWidth;
  }, [drill.moves.length]);

  const restartDrill = () => {
    setDrill(prev => ({
      ...prev,
      phase: 'ready',
      pattern: review.start,
      moves: [],
      motion: undefined,
      startAt: undefined,
      firstCubeAt: undefined,
      elapsedMs: null,
    }));
    setLiveMs(0);
  };

  // Subscribe to physical GAN turns while this drill is mounted; blocks RR' nextQuestion gesture.
  useEffect(() => {
    if (!drillDevice) return;
    const onMove: DrillMoveHandler = (move, at, cubeAt) => {
      const cur = drillRef.current;
      if (cur.phase === 'done') return;
      const before = cur.pattern;
      const next = before.applyMove(move);
      const moves = [...cur.moves, move];
      const startAt = cur.phase === 'ready' ? at : cur.startAt!;
      const firstCubeAt = cur.phase === 'ready' ? cubeAt : cur.firstCubeAt;
      if (hasCross(next)) {
        const hwMs = firstCubeAt != null && cubeAt != null ? deviceDuration(firstCubeAt, cubeAt) : null;
        const elapsedMs = Math.max(0, hwMs ?? (at - startAt));
        const htm = netHtm(moves);
        const better = cur.bestMs === null || elapsedMs < cur.bestMs;
        setLiveMs(elapsedMs);
        setDrill({
          phase: 'done',
          pattern: next,
          moves,
          motion: { before, move },
          startAt,
          firstCubeAt,
          elapsedMs,
          reps: cur.reps + 1,
          bestMs: better ? elapsedMs : cur.bestMs,
          bestHtm: better ? htm : cur.bestHtm,
        });
      } else {
        setDrill({
          ...cur,
          phase: 'running',
          pattern: next,
          moves,
          motion: { before, move },
          startAt,
          firstCubeAt,
          elapsedMs: null,
        });
      }
    };
    drillDevice.subscribe(onMove);
    return () => drillDevice.subscribe(null);
  }, [drillDevice, review.start]);

  const solvedEdges = crossCount(drill.pattern);
  const htm = netHtm(drill.moves);
  const shownMs = drill.phase === 'done' ? (drill.elapsedMs ?? 0) : drill.phase === 'running' ? liveMs : 0;
  const shownTps = drill.phase === 'done' && shownMs > 0 ? (htm * 1000) / shownMs : null;
  const livePose = drillDevice?.pose;
  const pose = livePose ?? fallbackPose;
  const connected = !!drillDevice?.connected;

  return <article className="route-player">
    <div className="stage-subbar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h3>十字练习</h3>
        <span className={'pill ' + (drill.phase === 'done' ? 'emerald' : drill.phase === 'running' ? 'signal' : '')}>
          {drill.phase === 'done' ? '已完成' : drill.phase === 'running' ? '计时中' : '待转动'}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {!connected && drillDevice && <button type="button" className="btn primary sm" onClick={drillDevice.connect}>
          <Icon name="bluetooth" size={13} />连接 GAN i4
        </button>}
        {drill.bestMs !== null && <span className="pill emerald">
          最佳 {(drill.bestMs / 1000).toFixed(2)}s · {drill.bestHtm}步
        </span>}
        <span className="pill">{htm} 步</span>
      </div>
    </div>

    <div className="stage-viewport">
      <CubeView label="十字练习三维魔方" pattern={drill.pattern} highlights={crossPieces}
        motion={drill.motion} pose={pose} angledView smoothPose={!livePose}
        frontCentered={connected}
        allowOrbit={!connected} calibration={connected ? drillDevice?.calibration : undefined}
        cameraReset={cameraReset} />
      <span className={'drill-timer-badge phase-' + drill.phase} aria-live="off">
        {(shownMs / 1000).toFixed(2)} s
      </span>
      <span className="drill-dots-badge" aria-label={`白棱归位 ${solvedEdges} / 4`}>
        {[0, 1, 2, 3].map(i => <i key={i} className={i < solvedEdges ? 'on' : ''} />)}
      </span>
      {connected
        ? <button type="button" className="icon-btn sm view-home" title="白底绿前对齐姿态" aria-label="白底绿前对齐姿态"
            disabled={!drillDevice?.canAlign}
            onClick={() => drillDevice?.alignWhiteBottom()}><Icon name="compass" size={14} /></button>
        : <button type="button" className="icon-btn sm view-home" title="返回原始姿态" aria-label="十字练习返回原始姿态"
            onClick={() => resetCamera(n => n + 1)}><Icon name="grip" size={14} /></button>}
    </div>

    <div className="playback-bar drill-bar">
      <button type="button" className={'btn sm ' + (drill.phase === 'done' ? 'signal' : 'secondary')}
        onClick={restartDrill}>
        <Icon name="reset" size={13} />{drill.phase === 'done' ? '再来一遍' : '重来'}
      </button>
      <span className="drill-bar-meta">
        {origMoves != null && origMs != null ? `原记录 ${(origMs / 1000).toFixed(2)}s · ${origMoves} 步` : '同局白十字'}
      </span>
      <span className="pill" style={{ marginLeft: 'auto' }}>{qtm(drill.moves)} QTM</span>
    </div>

    <div ref={moveSeqRef} className="move-seq" aria-label="十字练习步骤">
      <span className="pill" style={{ fontSize: 11, padding: '2px 8px' }}>实转</span>
      {drill.moves.length === 0 ? <button type="button" className="current" disabled>起点</button>
        : drill.moves.map((m, i) => <button key={i} type="button"
          className={i === drill.moves.length - 1 ? 'current' : ''} disabled>{m}</button>)}
    </div>

    <div className="step-tps-strip" aria-live="polite">
      <span>
        {drill.phase === 'done'
          ? <>完成 · <b>{htm} 步</b>{shownTps !== null ? ` · ${shownTps.toFixed(2)} TPS` : ''}</>
          : drill.phase === 'running'
            ? <>白棱归位 <b>{solvedEdges} / 4</b></>
            : connected ? '转动手上魔方开始计时' : '连接 GAN i4 开始跟练'}
      </span>
      <span className="tps-readout">
        {drill.phase === 'done'
          ? <strong>{(shownMs / 1000).toFixed(2)} s</strong>
          : connected ? 'GAN 已接管' : '未连接'}
      </span>
    </div>
  </article>;
}

export function FullSolveWorkspace({ review, drillDevice, averages, actions, gestureHint, onStartF2lOriginDrill }:
  { review: FullStageReview; drillDevice?: CrossDrillDevice; averages?: SolveAverages; actions?: React.ReactNode;
    gestureHint?: React.ReactNode; onStartF2lOriginDrill?: (record: Result, slot: Slot, mode: 'technique' | 'transition') => void }) {
  const [stageTab, setStageTab] = useState<'replay' | 'ref' | 'drill'>('replay');
  const [mobilePanel, setMobilePanel] = useState<'segments' | 'waveform' | 'diag'>('segments');
  const [replayStep, setReplayStep] = useState(0);
  const [focusSlot, setFocusSlot] = useState<Slot | 'Cross' | undefined>();
  const [highlightFocus, setHighlightFocus] = useState(true);
  const [externalSeek, setExternalSeek] = useState<{ step: number; seq: number }>({ step: 0, seq: 0 });
  const { result, analysis } = review;
  const jumpTo = (step: number, target?: Slot | 'Cross') => {
    setReplayStep(step);
    setFocusSlot(target);
    if (target) setHighlightFocus(true);
    setExternalSeek(prev => ({ step, seq: prev.seq + 1 }));
  };
  const selectedSlot = slots.find(s => review.selected === 'F2L · ' + s);
  const activeTarget = focusSlot ?? selectedSlot ?? (review.selected === 'Cross' ? 'Cross' : undefined);
  const isCrossSelected = activeTarget === 'Cross';
  const effectiveStageTab = stageTab === 'drill' && !isCrossSelected ? 'replay' : stageTab;
  useEffect(() => {
    if (stageTab === 'drill' && !isCrossSelected) setStageTab('replay');
  }, [stageTab, isCrossSelected]);
  const focusPieces = useMemo(() => {
    if (!activeTarget) return [];
    return activeTarget === 'Cross' ? piecesFor() : piecesFor(activeTarget).slice(-2);
  }, [activeTarget]);
  const highlightedPieces = highlightFocus ? focusPieces : [];
  const elapsedEst = analysis.timings.estimatedElapsed;
  const elapsedDisplay = result.elapsedMs !== null
    ? (result.elapsedMs / 1000).toFixed(2) + ' s'
    : elapsedEst ? estimatedSeconds(elapsedEst.ms) + ' s'
    : elapsedLowerBound(result) !== null ? lowerBoundSeconds(elapsedLowerBound(result)!) + ' s' : '缺测';
  const elapsedTitle = elapsedEst
    ? `有 ${elapsedEst.missingSteps} 步蓝牙补包缺硬件时间戳：在实测下限 ${(elapsedEst.baseMs / 1000).toFixed(2)} s 基础上按本把步速填补 +${(elapsedEst.addedMs / 1000).toFixed(2)} s`
    : undefined;
  const heroTps = formatTps(analysis.timings.tps, analysis.timings.tpsUpperBound, analysis.timings.estimatedTps);
  const formatAvg = (value: number | null | undefined) => value == null ? '—' : value.toFixed(2) + ' s';
  const canShowRecordedPose = !!result.poseSamples?.length;
  const stageBaseline = analysis.stageBaseline?.enabled ? analysis.stageBaseline : null;
  const baselineDelta = stageBaseline ? stageBaseline.deltaMs : null;

  return <div className="review-workspace">
    <section className="card result-banner">
      <div className="result-banner-top">
        <div className="result-hero-left">
          <div className="result-hero-head">
            <div className="eyebrow">{result.source === 'gan' ? 'GAN 实体 · CFOP 全还原' : '模拟输入 · CFOP 全还原'}</div>
            <div className="result-time-row">
              <div className="result-big-time" data-testid="timer" title={elapsedTitle}>{elapsedDisplay}</div>
              {stageBaseline && baselineDelta !== null && <span
                className={'pill baseline-pill ' + (baselineDelta <= 0 ? 'emerald' : 'signal')}
                title={`对比近 ${stageBaseline.solveCount} 把同阶段/同局面均耗（与步数无关）：实测 ${(stageBaseline.actualMs / 1000).toFixed(2)}s vs 个人期望 ${(stageBaseline.expectedMs / 1000).toFixed(2)}s`}>
                较均速 {baselineDelta > 0 ? '+' : ''}{(baselineDelta / 1000).toFixed(2)}s
              </span>}
            </div>
            <span className="result-mobile-date">{new Date(result.date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          <div className="result-kpis">
            <div className="result-kpi"><span>Ao5</span><strong>{formatAvg(averages?.ao5)}</strong></div>
            <div className="result-kpi"><span>Ao12</span><strong>{formatAvg(averages?.ao12)}</strong></div>
            <div className="result-kpi"><span>总 TPS</span><strong className="accent">{heroTps === '—' ? '—' : heroTps}</strong></div>
            <div className="result-kpi"><span>总步数</span><strong data-testid="qtm">{analysis.timings.moves} 步</strong></div>
            <div className="result-kpi"><span>观察</span><strong>{result.observationMs === null ? '—' : (result.observationMs / 1000).toFixed(2) + ' s'}</strong></div>
          </div>
        </div>
        {actions && <div className="result-actions">{actions}</div>}
      </div>

      <div className="gesture-hint">
        <span>{result.question.facelets ? new Date(result.date).toLocaleString('zh-CN')
          : `${result.question.scramble.join(' ')} · ${new Date(result.date).toLocaleString('zh-CN')}`}</span>
        {gestureHint && <span>{gestureHint}</span>}
      </div>
    </section>

    <div className="review-split" data-mobile-panel={mobilePanel}>
      <div className="mobile-review-tabs" role="tablist" aria-label="复盘维度">
        <button type="button" role="tab" aria-selected={mobilePanel === 'segments'} aria-pressed={mobilePanel === 'segments'}
          onClick={() => setMobilePanel('segments')}>CFOP 分段</button>
        <button type="button" role="tab" aria-selected={mobilePanel === 'waveform'} aria-pressed={mobilePanel === 'waveform'}
          onClick={() => setMobilePanel('waveform')}>节奏波形</button>
        <button type="button" role="tab" aria-selected={mobilePanel === 'diag'} aria-pressed={mobilePanel === 'diag'}
          onClick={() => setMobilePanel('diag')}>关键优化</button>
      </div>

      <section className="card review-card cfop-rhythm-card" aria-label="本次复盘">
        <div className="review-card-head">
          <h2>CFOP 分段与节奏</h2>
          {(review.selected || focusSlot) && <button type="button" className="text-btn accent" onClick={() => {
            review.select();
            setFocusSlot(undefined);
          }}>显示整次</button>}
        </div>
        <div className="review-pane-segments">
          <SolveSegments segments={analysis.segments} timings={analysis.timings}
            stageBaseline={analysis.stageBaseline}
            selected={review.selected} onSelect={item => {
              review.select(item.label);
              const s = slots.find(slot => item.label === 'F2L · ' + slot);
              jumpTo(item.from, s ?? (item.label === 'Cross' ? 'Cross' : undefined));
            }} />
        </div>
        <div className="review-pane-waveform">
          <SolveWaveform analysis={analysis} observationMs={result.observationMs} at={replayStep}
            jump={step => { review.select(); jumpTo(step); setStageTab('replay'); }} />
        </div>
      </section>

      <div className="review-right-col">
        <section className="card review-card stage-card" aria-label="三维回放与参考解">
          <div className="review-card-head">
            <div className="seg" role="tablist" aria-label="舞台模式">
              <button role="tab" aria-selected={effectiveStageTab === 'replay'} aria-pressed={effectiveStageTab === 'replay'}
                onClick={() => setStageTab('replay')}>我的回放</button>
              <button role="tab" aria-selected={effectiveStageTab === 'ref'} aria-pressed={effectiveStageTab === 'ref'}
                onClick={() => setStageTab('ref')}>本段参考解</button>
              {isCrossSelected && <button role="tab" aria-selected={effectiveStageTab === 'drill'} aria-pressed={effectiveStageTab === 'drill'}
                onClick={() => setStageTab('drill')}>练习十字</button>}
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {effectiveStageTab === 'replay' && focusPieces.length > 0 && <button type="button"
                className={'btn sm ' + (highlightFocus ? 'primary' : 'secondary')}
                onClick={() => setHighlightFocus(v => !v)}>
                {highlightFocus ? '高亮目标块' : '显示全色'}
              </button>}
              {effectiveStageTab === 'replay' && selectedSlot && onStartF2lOriginDrill && <button type="button"
                className="btn primary sm"
                onClick={() => onStartF2lOriginDrill(result, selectedSlot, 'technique')}>
                原局练 {selectedSlot} ▶
              </button>}
              {effectiveStageTab === 'replay' && review.selected && <button type="button" className="text-btn accent"
                onClick={() => setStageTab('ref')}>查看 {review.selected} 最短解 →</button>}
            </div>
          </div>
          {effectiveStageTab === 'replay'
            ? <Timeline key={result.id} title="整次回放" moves={review.moves} times={review.times} start={review.start}
                pieces={focusPieces} active={highlightedPieces} fullReview={review} compact
                stepOverride={replayStep} externalSeek={externalSeek} onStepChange={setReplayStep} />
            : effectiveStageTab === 'ref'
              ? <FullStageExample key={result.id} review={review} />
              : <CrossDrill key={result.id} review={review} drillDevice={drillDevice} />}
        </section>

        <SolveDiagnostics analysis={analysis} at={replayStep} selectedSegment={review.selected}
          poseRecorded={canShowRecordedPose}
          replayCross={from => { review.select('Cross'); jumpTo(from, 'Cross'); setStageTab('replay'); }}
          selectSegment={seg => {
            review.select(seg.label);
            const s = slots.find(slot => seg.label === 'F2L · ' + slot);
            jumpTo(seg.from, s ?? (seg.label === 'Cross' ? 'Cross' : undefined));
            setStageTab('replay');
          }}
          jump={(step, slot) => { review.select(); jumpTo(step, slot); setStageTab('replay'); }} />
      </div>
    </div>
  </div>;
}

const shortestLabel = (group?: SearchGroup) => !group ? '搜索中' : group.shortest !== null ? group.shortest + ' 步' :
  group.state === 'timeout' ? '超时' : group.state === 'error' ? '失败' : '无已验证路线';

export function referenceFor(ref: CrossReferences | null, result: Result): Result['reference'] {
  if (!ref) return undefined;
  const actual = netHtm(result.moves.map(m => m.move));
  if (result.question.mode === 'Full') return undefined;
  const target = result.question.mode === 'Cross' ? ref.cross.shortest :
    result.question.target === 'auto' ? (slots.every(slot => ref.xc[slot]?.shortest != null)
      ? Math.min(...slots.map(slot => ref.xc[slot]!.shortest!)) : null)
      : ref.xc[result.question.target]?.shortest ?? null;
  return { cross: ref.cross.shortest, target, delta: target === null ? null : actual - target, condition: conditions };
}

type LabProps = {
  question: Question; results: CrossReferences | null; busy: boolean; error: string;
  result?: Result; averages?: SolveAverages; moveModel?: PersonalMoveModel; stageBenchmark?: PersonalStageBenchmark;
  retry: () => void; drillDevice?: CrossDrillDevice;
  backLabel?: string; onBack?: () => void; onPractice?: () => void; showActualFirst?: boolean; shareUrl?: string;
  onStartF2lOriginDrill?: (record: Result, slot: Slot, mode: 'technique' | 'transition') => void;
};

export function Lab(props: LabProps) {
  if (props.question.mode === 'Full') return <FullReview {...props} />;
  return <CrossReview {...props} />;
}

function LabNavBar({ backLabel, onBack, onPractice, replayId, shareUrl }: {
  backLabel?: string; onBack?: () => void; onPractice?: () => void; replayId?: string; shareUrl?: string;
}) {
  if (!onBack && !onPractice && !replayId) return null;
  return <div className="lab-nav-bar">
    {onBack ? <button type="button" className="btn secondary sm" onClick={onBack}>
      <Icon name="back" size={14} />{backLabel ?? '返回'}
    </button> : <span />}
    {replayId && <ReplayShare id={replayId} sharedUrl={shareUrl} />}
    {onPractice && <button type="button" className="text-btn" onClick={onPractice}>
      回到练习 <Icon name="arrow" size={13} />
    </button>}
  </div>;
}

function FullReview({ result, averages, moveModel, stageBenchmark, drillDevice, backLabel, onBack, onPractice, onStartF2lOriginDrill, shareUrl }: LabProps) {
  const review = useFullStageReview(result, moveModel, stageBenchmark);
  return <div className="lab-page">
    <LabNavBar backLabel={backLabel} onBack={onBack} onPractice={onPractice} replayId={result?.id} shareUrl={shareUrl} />
    {review && <FullSolveWorkspace review={review} averages={averages} drillDevice={drillDevice} onStartF2lOriginDrill={onStartF2lOriginDrill} />}
  </div>;
}

function CrossReview({ question, results, busy, error, result, retry, backLabel, onBack, onPractice, showActualFirst = false, shareUrl }: Omit<LabProps, 'results'> &
  { results: CrossReferences | null }) {
  const [slotOverride, setSlot] = useState<Slot | null>(null);
  const [leftIndex, setLeft] = useState(0);
  const [rightIndex, setRight] = useState(0);
  const [hidden, setHidden] = useState<string[]>([]);
  const [actual, setActual] = useState(showActualFirst);
  const replay = useMemo(() => ({
    moves: result?.moves.map(m => m.move) ?? [],
    times: result?.moves.map(m => m.at) ?? [],
  }), [result?.moves]);
  const start = useMemo(() => apply(question.scramble), [question.scramble]);
  const slot = slotOverride ?? (question.target !== 'auto' ? question.target :
    (result && result.achieved !== 'Cross' && result.achieved !== 'Full' ? result.achieved : [...slots].sort((a, b) =>
      (results?.xc[a]?.shortest ?? Infinity) - (results?.xc[b]?.shortest ?? Infinity))[0]));
  const pieces = piecesFor(slot);
  const active = pieces.filter(piece => !hidden.includes(piece.name));
  const onToggle = (piece: Piece) => setHidden(prev => prev.includes(piece.name) ? prev.filter(p => p !== piece.name) : [...prev, piece.name]);
  const leftGroup = results?.cross;
  const rightGroup = results?.xc[slot];
  const leftRoute = leftGroup?.routes[leftIndex] ?? leftGroup?.routes[0];
  const rightRoute = rightGroup?.routes[rightIndex] ?? rightGroup?.routes[0];
  const sharedRefs = result ? (busy ? result.reference ?? referenceFor(results, result) : referenceFor(results, result) ?? result.reference) : undefined;
  const hasCompare = actual && result && result.question.mode === 'Cross';

  return <div className="lab-page">
    <LabNavBar backLabel={backLabel} onBack={onBack} onPractice={onPractice} replayId={result?.id} shareUrl={shareUrl} />
    <section className="card result-banner">
      <div className="eyebrow">同一局面 · 六块追踪</div>
      <h1 style={{ marginTop: 4 }}>{result ? '训练复盘' : '路线教室'}</h1>
      <p className="mono" style={{ marginTop: 8, fontSize: 14, color: 'var(--ink-2)' }}>{question.scramble.join(' ')}</p>
      <div className="slot-grid" aria-label="XCross 槽位">
        {slots.map(s => <button key={s} className={'slot-card' + (slot === s ? ' selected' : '')}
          aria-pressed={slot === s} onClick={() => { setSlot(s); setRight(0); }}>
          <b>{s} <small>{slotNames[s]}</small></b><span>{shortestLabel(results?.xc[s])}</span>
        </button>)}
      </div>
      <div className="gesture-hint" style={{ marginTop: 14 }}>
        <span>{conditions}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span role="status">{busy ? '正在搜索并验证路线…' : error || '搜索结束'}</span>
          {!busy && (error || !leftRoute || !rightRoute) && <button className="text-btn accent" onClick={retry}>重新搜索</button>}
          {result && <button className="btn secondary sm" onClick={() => setActual(!actual)}>{actual ? '显示 Cross 参考' : '回放我的路线'}</button>}
        </div>
      </div>
      {result && <p className="muted" style={{ marginTop: 6 }}>
        {result.source === 'gan' ? 'GAN 实体' : '模拟输入'} · {result.qtm} QTM / {netHtm(result.moves.map(m => m.move))} HTM
        {' · '}参考最短 {sharedRefs?.target ?? '待验证'}
        {sharedRefs?.delta != null ? ' · 步差 ' + (sharedRefs.delta > 0 ? '+' : '') + sharedRefs.delta : ''}
      </p>}
    </section>

    <div className="routes-grid">
      <div>
        {!actual && <RouteSelect label="Cross 路线" group={leftGroup} value={leftIndex} onChange={setLeft} />}
        {actual && result ? <Timeline key={result.id + slot} title="我的操作" start={start} moves={replay.moves}
          times={replay.times} pieces={pieces} active={active} onToggle={onToggle} /> :
          leftRoute ? <Timeline key={leftRoute.key + slot} title="普通 Cross" start={start} moves={leftRoute.moves}
            pieces={pieces} active={active} onToggle={onToggle} orientation={{ pose: leftRoute.ergonomic?.startPose }}
            stepPoses={leftRoute.ergonomic?.stepPoses} gripSummary={leftRoute.ergonomic?.gripSummary}
            displayMoves={leftRoute.ergonomic?.steps.map(s => s.displayMove)} stepPlans={leftRoute.ergonomic?.steps} /> : <EmptyRoute title="普通 Cross" group={leftGroup} />}
      </div>
      <div>
        {hasCompare ? <RouteSelect label="参考 Cross 路线" group={leftGroup} value={leftIndex} onChange={setLeft} /> :
          <RouteSelect label="XC 路线" group={rightGroup} value={rightIndex} onChange={setRight} />}
        {hasCompare ? (leftRoute ? <Timeline key={leftRoute.key + slot} title="参考 Cross" start={start} moves={leftRoute.moves}
          pieces={pieces} active={active} onToggle={onToggle} orientation={{ pose: leftRoute.ergonomic?.startPose }}
          stepPoses={leftRoute.ergonomic?.stepPoses} gripSummary={leftRoute.ergonomic?.gripSummary}
          displayMoves={leftRoute.ergonomic?.steps.map(s => s.displayMove)} stepPlans={leftRoute.ergonomic?.steps} alt /> : <EmptyRoute title="参考 Cross" group={leftGroup} />) : rightRoute ? <Timeline key={rightRoute.key + slot} title={'XCross · ' + slot} start={start} moves={rightRoute.moves}
          pieces={pieces} active={active} onToggle={onToggle} alt /> : <EmptyRoute title={'XCross · ' + slot} group={rightGroup} />}
      </div>
    </div>
  </div>;
}

function RouteSelect({ label, group, value, onChange }: { label: string; group?: SearchGroup; value: number; onChange: (i: number) => void }) {
  return <label className="route-select">{label} <select value={value} onChange={e => onChange(Number(e.target.value))}
    disabled={!group?.routes.length}>
    {!group?.routes.length && <option value={0}>{shortestLabel(group)}</option>}
    {group?.routes.map((route, i) => <option key={route.key} value={i}>
      {i + 1} · {route.moves.length} 步
      {route.ergonomic?.personalCalibrated && route.ergonomic.predictedMs != null
        ? ` · 预计 ${(route.ergonomic.predictedMs / 1000).toFixed(2)}s` : ''}
      {route.moves.length === group.shortest ? ' · 最短' : ''}
    </option>)}
  </select><span>{group?.routes.length ?? 0} 条独立轨迹</span></label>;
}

function EmptyRoute({ title, group }: { title: string; group?: SearchGroup }) {
  return <article className="card empty-state"><Icon name="layers" size={24} /><h3>{title}</h3>
    <p>{!group ? '准备该路线…' : group.state === 'timeout' ? '搜索超时，当前没有通过验证的路线。' :
      group.state === 'error' ? '求解器出错，请重新搜索。' : '搜索深度内没有可展示的路线。'}</p></article>;
}
