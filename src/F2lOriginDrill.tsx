// XuShuxi — F2L original-state targeted drill cockpit: Technique (execution/routes) vs Transition (lead-in wait).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KPattern } from 'cubing/kpuzzle';
import { CubeView } from './CubeView.tsx';
import { Icon } from './Icons.tsx';
import type { CrossDrillDevice, DrillMoveHandler } from './Lab.tsx';
import {
  colorNames, colors, faces, piecesFor, slotNames, type Face, type Turn,
} from './cube.ts';
import {
  createF2lVariantContext, evaluateOriginRep, isLeadInComplete, isOriginGoalReached,
  type F2lDrillMode, type F2lOriginContext, type F2lOriginRep,
} from './f2lOriginDrill.ts';
import { RouteSearch } from './solver.ts';

type DrillPhase = 'leadin' | 'waiting' | 'running' | 'done';
type Motion = { before: KPattern; move: Turn };
type TimedTurn = { move: Turn; at: number; cubeAt?: number | null };

type LiveState = {
  phase: DrillPhase;
  pattern: KPattern;
  motion?: Motion;
  leadInIndex: number;
  leadInDoneAt: number | null;
  leadInDoneCubeAt: number | null;
  startAt: number | null;
  moves: TimedTurn[];
  lastRep: F2lOriginRep | null;
};

const sec = (ms: number | null | undefined) => ms == null ? '—' : `${(ms / 1000).toFixed(2)}s`;
const signedSec = (ms: number | null | undefined) =>
  ms == null ? '—' : `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(2)}s`;

export function F2lOriginDrill({
  initialContext,
  initialMode = 'technique',
  drillDevice,
  onBack,
  backLabel = '返回复盘',
  onOpenFullReplay,
}: {
  initialContext: F2lOriginContext;
  initialMode?: F2lDrillMode;
  drillDevice?: CrossDrillDevice;
  onBack: () => void;
  backLabel?: string;
  onOpenFullReplay?: () => void;
}) {
  const [ctx, setCtx] = useState<F2lOriginContext>(initialContext);
  const canTransition = ctx.leadInMoves.length > 0;
  const [mode, setMode] = useState<F2lDrillMode>(initialMode === 'transition' && canTransition ? 'transition' : 'technique');
  const [autoReset, setAutoReset] = useState(true);
  const [angledView, setAngledView] = useState(true);
  const [cameraReset, setCameraReset] = useState(0);
  const [previewOrigStep, setPreviewOrigStep] = useState<number | null>(null);
  const [reps, setReps] = useState<F2lOriginRep[]>([]);
  const [liveMs, setLiveMs] = useState(0);
  const [shortestRoute, setShortestRoute] = useState<{ moves: Turn[]; shortest: boolean } | null>(null);
  const [searchingRoute, setSearchingRoute] = useState(false);

  const connected = !!drillDevice?.connected;
  const livePose = connected ? drillDevice?.pose : undefined;
  const poseUpsideDown = !!(livePose && (1 - 2 * (livePose.x * livePose.x + livePose.z * livePose.z)) < -0.45);

  const makeFresh = (targetCtx: F2lOriginContext, targetMode: F2lDrillMode, prevRep: F2lOriginRep | null = null): LiveState => {
    const isTrans = targetMode === 'transition' && targetCtx.leadInMoves.length > 0;
    return {
      phase: isTrans ? 'leadin' : 'waiting',
      pattern: isTrans ? targetCtx.transitionStart : targetCtx.techniqueStart,
      leadInIndex: 0,
      leadInDoneAt: null,
      leadInDoneCubeAt: null,
      startAt: null,
      moves: [],
      lastRep: prevRep,
    };
  };

  const [state, setState] = useState<LiveState>(() => makeFresh(ctx, mode));
  const stateRef = useRef(state);
  stateRef.current = state;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Reset when initialContext changes from parent.
  useEffect(() => {
    setCtx(initialContext);
    const nextMode: F2lDrillMode = initialMode === 'transition' && initialContext.leadInMoves.length > 0 ? 'transition' : 'technique';
    setMode(nextMode);
    setPreviewOrigStep(null);
    setReps([]);
    setState(makeFresh(initialContext, nextMode, null));
    setLiveMs(0);
  }, [initialContext, initialMode]);

  // Search shortest reference route for the active F2L start state.
  useEffect(() => {
    const service = new RouteSearch();
    const ctrl = new AbortController();
    setShortestRoute(null);
    setSearchingRoute(true);
    service.searchStage(`F2L · ${ctx.slot}`, ctx.techniqueStart, ctx.originalMoves, ctx.originalMoves, ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted) return;
        setShortestRoute(res.moves?.length ? { moves: res.moves, shortest: res.shortest } : null);
        setSearchingRoute(false);
      })
      .catch(() => { if (!ctrl.signal.aborted) setSearchingRoute(false); });
    return () => { ctrl.abort(); service.close(); };
  }, [ctx]);

  // Live timer while running or waiting after lead-in.
  useEffect(() => {
    if (state.phase !== 'running' && !(state.phase === 'waiting' && state.leadInDoneAt !== null)) return;
    let raf = 0;
    const anchor = state.phase === 'running' ? (state.startAt ?? performance.now()) : (state.leadInDoneAt ?? performance.now());
    const tick = () => {
      setLiveMs(Math.max(0, performance.now() - anchor));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.phase, state.startAt, state.leadInDoneAt]);

  // Auto-reset back to exact start state after a short readable beat.
  useEffect(() => {
    if (state.phase !== 'done' || !autoReset) return;
    const id = window.setTimeout(() => {
      setState(prev => makeFresh(ctxRef.current, modeRef.current, prev.lastRep));
      setLiveMs(0);
    }, 1350);
    return () => window.clearTimeout(id);
  }, [state.phase, autoReset]);

  function resetRound(nextCtx = ctxRef.current, nextMode = modeRef.current) {
    setPreviewOrigStep(null);
    setState(prev => makeFresh(nextCtx, nextMode, prev.lastRep));
    setLiveMs(0);
  }

  function switchMode(nextMode: F2lDrillMode) {
    if (nextMode === 'transition' && !ctx.leadInMoves.length) return;
    setMode(nextMode);
    resetRound(ctx, nextMode);
  }

  function spawnVariant() {
    const nextCtx = createF2lVariantContext(initialContext);
    const nextMode: F2lDrillMode = mode === 'transition' && nextCtx.leadInMoves.length > 0 ? 'transition' : 'technique';
    setCtx(nextCtx);
    setMode(nextMode);
    setPreviewOrigStep(null);
    setState(prev => makeFresh(nextCtx, nextMode, prev.lastRep));
    setLiveMs(0);
  }

  function restoreOriginal() {
    setCtx(initialContext);
    resetRound(initialContext, mode);
  }

  function applyTurn(move: Turn, at: number, cubeAt?: number | null) {
    setPreviewOrigStep(null);
    const cur = stateRef.current;
    const activeCtx = ctxRef.current;
    const activeMode = modeRef.current;
    if (cur.phase === 'done') return;

    const before = cur.pattern;
    const next = before.applyMove(move);

    if (cur.phase === 'leadin') {
      if (isLeadInComplete(next, activeCtx)) {
        setState({
          ...cur,
          phase: 'waiting',
          pattern: next,
          motion: { before, move },
          leadInIndex: activeCtx.leadInMoves.length,
          leadInDoneAt: at,
          leadInDoneCubeAt: cubeAt ?? null,
          startAt: null,
          moves: [],
        });
        setLiveMs(0);
        return;
      }
      const nextIdx = activeCtx.leadInMoves[cur.leadInIndex] === move ? cur.leadInIndex + 1 : cur.leadInIndex;
      setState({ ...cur, pattern: next, motion: { before, move }, leadInIndex: nextIdx });
      return;
    }

    const startAt = cur.phase === 'waiting' ? at : (cur.startAt ?? at);
    const nextMoves: TimedTurn[] = [...cur.moves, { move, at, cubeAt }];

    if (isOriginGoalReached(next, activeCtx)) {
      const rep = evaluateOriginRep(activeCtx, activeMode, nextMoves, cur.leadInDoneAt, cur.leadInDoneCubeAt);
      setReps(prev => [...prev, rep]);
      setLiveMs(activeMode === 'transition' && rep.waitMs !== null ? rep.waitMs : rep.opMs);
      setState({
        ...cur,
        phase: 'done',
        pattern: next,
        motion: { before, move },
        startAt,
        moves: nextMoves,
        lastRep: rep,
      });
      return;
    }

    setState({
      ...cur,
      phase: 'running',
      pattern: next,
      motion: { before, move },
      startAt,
      moves: nextMoves,
    });
  }

  // Subscribe to physical GAN turns as virtual-cube wireless controller!
  useEffect(() => {
    if (!drillDevice) return;
    const handler: DrillMoveHandler = (move, at, cubeAt) => applyTurn(move, at, cubeAt);
    drillDevice.subscribe(handler);
    return () => drillDevice.subscribe(null);
  }, [drillDevice]);

  // Keyboard support in simulation mode.
  useEffect(() => {
    if (connected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === ' ') { e.preventDefault(); resetRound(); return; }
      const f = e.key.toUpperCase();
      if (!faces.includes(f as Face)) return;
      e.preventDefault();
      applyTurn((f + (e.shiftKey ? "'" : '')) as Turn, performance.now());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [connected]);

  // Preview original solve frames when stepping through original solution.
  const origFrames = useMemo(() => {
    const list: KPattern[] = [ctx.techniqueStart];
    for (const m of ctx.originalMoves) list.push(list.at(-1)!.applyMove(m));
    return list;
  }, [ctx]);

  const displayedPattern = previewOrigStep !== null ? origFrames[Math.min(previewOrigStep, origFrames.length - 1)] : state.pattern;
  const highlights = useMemo(() => piecesFor(ctx.slot).slice(-2), [ctx.slot]);
  const lastRep = state.lastRep;

  const phasePill = state.phase === 'leadin'
    ? { cls: 'amber', text: `先收完前导 ${ctx.leadInMoves.length} 步` }
    : state.phase === 'waiting'
      ? { cls: 'emerald', text: mode === 'transition' && state.leadInDoneAt !== null ? '前导完成 · 正在计等待' : '原局就绪 · 转动即计时' }
      : state.phase === 'running'
        ? { cls: 'blue', text: '目标组计时中' }
        : { cls: 'emerald', text: '完成 · 对比原局' };

  const stepSummaryLine = [
    `回放 ${ctx.replaySteps} 步`,
    `化简 ${ctx.netSteps} 步`,
    shortestRoute ? `本局最短 ${shortestRoute.moves.length} 步` : ctx.refHtm !== null ? `参考 ${ctx.refHtm} 步` : null,
  ].filter(Boolean).join(' · ');

  return <section className="case-drill-page" aria-label="F2L 原局专项训练">
    <div className="lab-nav-bar">
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn secondary sm" onClick={onBack}>
          <Icon name="back" size={14} />{backLabel}
        </button>
        {onOpenFullReplay && <button type="button" className="text-btn accent" onClick={onOpenFullReplay}>
          打开完整复盘 ↗
        </button>}
      </div>
      <div className="drill-head-right">
        <div className="seg sm" role="group" aria-label="F2L 训练模式">
          <button type="button" aria-pressed={mode === 'technique'} onClick={() => switchMode('technique')}>
            练手法（比走法）
          </button>
          <button type="button" aria-pressed={mode === 'transition'} disabled={!canTransition}
            title={canTransition ? '从上一组或 Cross 末 2 步开始，专门练两组衔接等待' : '该组为整把起手，无前导步'}
            onClick={() => switchMode('transition')}>
            练衔接（前 {ctx.leadInMoves.length} 步起）
          </button>
        </div>
      </div>
    </div>

    <div className="case-drill-grid">
      {/* Left: 3D Virtual-Mirror Stage + Route Comparison */}
      <section className="card drill-stage-card">
        <div className="review-card-head">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: 16 }}>
              F2L · {ctx.slot} ({slotNames[ctx.slot]}) · {ctx.caseLabel}
              {ctx.isVariant && ctx.variantLabel && <span className="pill blue" style={{ marginLeft: 6 }}>{ctx.variantLabel}</span>}
            </h2>
            <span className={'pill ' + phasePill.cls}>{phasePill.text}</span>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {!connected && drillDevice && <button type="button" className="btn primary sm" onClick={drillDevice.connect}>
              <Icon name="bluetooth" size={13} />连接 GAN i4
            </button>}
            <button type="button" className="btn secondary sm" onClick={() => setAutoReset(v => !v)}>
              {autoReset ? '自动重置 开' : '手动重来'}
            </button>
          </div>
        </div>

        {/* Mode Instruction Banner */}
        <div className={'drill-setup-strip is-' + (state.phase === 'done' ? 'done' : state.phase === 'waiting' ? 'ready' : 'setup')}>
          <div className="drill-setup-head">
            <b>
              {mode === 'transition'
                ? `练衔接 · 先做完 ${ctx.leadInPhase === 'Cross' ? 'Cross' : `上一组 ${ctx.leadInSlot ?? ''}`} 末 ${ctx.leadInMoves.length} 步，不停顿直接接 ${ctx.slot}`
                : `练手法 · 直接拧目标 ${ctx.slot} 槽（只计首转到末转）`}
            </b>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="pill emerald">GAN 控屏免起手</span>
              {poseUpsideDown && drillDevice?.canAlign && <button type="button" className="btn signal sm"
                onClick={() => drillDevice.alignWhiteBottom()}>
                模型白顶 · 点此对齐白底绿前
              </button>}
            </div>
          </div>

          {mode === 'transition' && state.phase === 'leadin' ? <div className="drill-moves-row">
            <span className="pill amber">前导步</span>
            {ctx.leadInMoves.map((m, i) => {
              const f = m[0] as Face;
              const done = i < state.leadInIndex;
              const next = i === state.leadInIndex;
              return <span key={i} className={'drill-move-pill' + (done ? ' is-done' : next ? ' is-next' : '')}>
                <i className="drill-face-dot" style={{ background: colors[f] }} aria-hidden="true" />{m}
              </span>;
            })}
            <span className="muted" style={{ fontSize: 12 }}>收完后立刻接 {ctx.slot} 目标角棱</span>
          </div> : state.phase === 'done' && lastRep ? <div className="drill-done-banner">
            <strong>{lastRep.verdict}</strong>
            <span className="mono">
              {mode === 'transition' && lastRep.waitMs !== null ? `等待 ${sec(lastRep.waitMs)} · ` : ''}
              操作 {sec(lastRep.opMs)} · {lastRep.replaySteps} 步 (净 {lastRep.netSteps})
            </span>
          </div> : <div className="drill-moves-row" style={{ justifyContent: 'space-between' }}>
            <span className="muted" style={{ fontSize: 12 }}>
              原局实测：{ctx.origWaitMs !== null ? `等待 ${sec(ctx.origWaitMs)} · ` : ''}操作 {sec(ctx.origOpMs)} · {stepSummaryLine}
            </span>
            {state.moves.length > 0 && <span className="mono" style={{ fontSize: 12 }}>
              本次：{state.moves.map(m => m.move).join(' ')}
            </span>}
          </div>}
        </div>

        {/* 3D Cube Stage */}
        <div className="drill-cube-stage">
          <CubeView
            label="F2L 原局训练三维魔方"
            pattern={displayedPattern}
            highlights={highlights}
            motion={previewOrigStep !== null ? undefined : state.motion}
            pose={connected ? drillDevice?.pose : ctx.startPose}
            angledView={angledView}
            frontCentered={connected}
            allowOrbit={!connected}
            calibration={connected ? drillDevice?.calibration : undefined}
            cameraReset={cameraReset}
          />
          <div className="floating-dock drill-dock">
            {connected && drillDevice && <>
              <span className={'pill ' + (drillDevice.poseAligned && drillDevice.poseLabel === '实时姿态' ? 'emerald' : '')}>
                <i className={drillDevice.poseAligned && drillDevice.poseLabel === '实时姿态' ? 'dot on' : 'dot'} />
                {drillDevice.poseLabel}
              </span>
              <span className="dock-sep" aria-hidden="true" />
            </>}
            <button type="button" className="dock-btn" onClick={() => setAngledView(v => !v)}>
              <Icon name="eye" size={14} />{angledView ? '正视' : '立体视角'}
            </button>
            {connected ? <button type="button" className={'dock-btn' + (poseUpsideDown ? ' accent' : '')}
              disabled={!drillDevice?.canAlign}
              onClick={() => drillDevice?.alignWhiteBottom()}>
              <Icon name="compass" size={14} />白底绿前对齐
            </button> : <button type="button" className="dock-btn" onClick={() => setCameraReset(n => n + 1)}>
              <Icon name="grip" size={14} />重置视角
            </button>}
            <button type="button" className="dock-btn" onClick={() => resetRound()}>
              <Icon name="reset" size={14} />重来
            </button>
            <button type="button" className="dock-btn accent" onClick={spawnVariant}>
              同类变式 →
            </button>
          </div>
        </div>

        {/* Side-by-side Original vs Shortest Route Comparison */}
        <div className="origin-routes-grid">
          <div className="origin-route-box">
            <div className="origin-route-head">
              <b>{ctx.isVariant ? '原局走法参考' : '上次原走法'}</b>
              <span className="mono muted">回放 {ctx.replaySteps} 步 · 化简 {ctx.netSteps} 步</span>
            </div>
            <code className="drill-alg-code">{ctx.originalMoves.join(' ')}</code>
            {!ctx.isVariant && ctx.originalMoves.length > 0 && <div className="origin-preview-controls">
              <button type="button" className="text-btn accent"
                onClick={() => setPreviewOrigStep(p => p === null ? 0 : (p >= origFrames.length - 1 ? 0 : p + 1))}>
                {previewOrigStep === null ? '逐步回看原走法 ▶' : `第 ${previewOrigStep}/${ctx.originalMoves.length} 步 · 下一步 ▶`}
              </button>
              {previewOrigStep !== null && <button type="button" className="text-btn" onClick={() => setPreviewOrigStep(null)}>退出回看</button>}
            </div>}
          </div>
          <div className="origin-route-box is-ref">
            <div className="origin-route-head">
              <b>{shortestRoute?.shortest ? '本局最短解' : '本局参考短解'}</b>
              <span className="mono">
                {shortestRoute ? `${shortestRoute.moves.length} 步` : searchingRoute ? '求解中…' : ctx.refHtm !== null ? `参考 ${ctx.refHtm} 步` : '—'}
              </span>
            </div>
            <code className="drill-alg-code">
              {shortestRoute ? shortestRoute.moves.join(' ') : searchingRoute ? '正在搜索该局最短路线…' : '暂无更短路线'}
            </code>
            {ctx.isVariant && <div className="origin-preview-controls">
              <button type="button" className="text-btn accent" onClick={restoreOriginal}>切回最初原局</button>
            </div>}
          </div>
        </div>

        {!connected && <div className="face-pad drill-face-pad" aria-label="模拟面转">
          {faces.map(f => <div className="face-buttons" key={f}><i style={{ background: colors[f] }} title={colorNames[f]} />
            {([f, f + "'", f + '2'] as Turn[]).map(m => <button key={m} type="button" aria-label={'模拟 ' + m}
              onClick={() => applyTurn(m, performance.now())}>{m}</button>)}</div>)}
        </div>}
      </section>

      {/* Right: Diff vs Original Solve + Rep History */}
      <div className="drill-side-col">
        <section className="card drill-timer-card">
          <div className="drill-timer-top">
            <span className="eyebrow">
              {state.phase === 'running' ? '目标组执行中'
                : state.phase === 'waiting' && state.leadInDoneAt !== null ? '衔接等待计时'
                  : lastRep ? `第 ${reps.length} 遍 · 对比原局` : '对比原局实测'}
            </span>
            {ctx.solveElapsedMs !== null && <span className="pill">原局整把 {sec(ctx.solveElapsedMs)}</span>}
          </div>
          <div className={'drill-big-time phase-' + (state.phase === 'leadin' ? 'setup' : state.phase === 'waiting' ? 'ready' : state.phase)}>
            {sec(state.phase === 'running' || (state.phase === 'waiting' && state.leadInDoneAt !== null) ? liveMs
              : lastRep ? (mode === 'transition' && lastRep.waitMs !== null ? lastRep.waitMs : lastRep.opMs) : 0)}
          </div>

          <div className="origin-diff-list">
            {mode === 'transition' && <div className="origin-diff-row">
              <div>
                <b>衔接等待</b>
                <small className="muted">原局 {sec(ctx.origWaitMs)}</small>
              </div>
              <div className="mono" style={{ textAlign: 'right' }}>
                <strong>{lastRep ? sec(lastRep.waitMs) : '—'}</strong>
                {lastRep?.deltaWaitMs != null && <span className={lastRep.deltaWaitMs <= 0 ? 'is-fast-txt' : 'is-slow-txt'}>
                  {signedSec(lastRep.deltaWaitMs)}
                </span>}
              </div>
            </div>}
            <div className="origin-diff-row">
              <div>
                <b>操作耗时（首转→末转）</b>
                <small className="muted">原局 {sec(ctx.origOpMs)}</small>
              </div>
              <div className="mono" style={{ textAlign: 'right' }}>
                <strong>{lastRep ? sec(lastRep.opMs) : '—'}</strong>
                {lastRep?.deltaOpMs != null && <span className={lastRep.deltaOpMs <= 0 ? 'is-fast-txt' : 'is-slow-txt'}>
                  {signedSec(lastRep.deltaOpMs)}
                </span>}
              </div>
            </div>
            <div className="origin-diff-row">
              <div>
                <b>步数（回放 / 化简）</b>
                <small className="muted">原局 {ctx.replaySteps} 步 (净 {ctx.netSteps})</small>
              </div>
              <div className="mono" style={{ textAlign: 'right' }}>
                <strong>{lastRep ? `${lastRep.replaySteps} 步 (净 ${lastRep.netSteps})` : '—'}</strong>
                {lastRep && <span className={lastRep.deltaSteps <= 0 ? 'is-fast-txt' : 'is-slow-txt'}>
                  {lastRep.deltaSteps > 0 ? `+${lastRep.deltaSteps}` : lastRep.deltaSteps} 步
                </span>}
              </div>
            </div>
            <div className="origin-diff-row">
              <div>
                <b>组内卡顿 (≥350ms)</b>
                <small className="muted">原局 {ctx.origIntraPauses} 处</small>
              </div>
              <div className="mono" style={{ textAlign: 'right' }}>
                <strong>{lastRep ? `${lastRep.intraPauses} 处` : '—'}</strong>
                {lastRep && <span className={lastRep.intraPauses <= ctx.origIntraPauses ? 'is-fast-txt' : 'is-slow-txt'}>
                  {lastRep.intraPauses - ctx.origIntraPauses > 0 ? `+${lastRep.intraPauses - ctx.origIntraPauses}` : lastRep.intraPauses - ctx.origIntraPauses} 处
                </span>}
              </div>
            </div>
          </div>
        </section>

        <section className="card drill-log-card">
          <div className="review-card-head" style={{ marginBottom: 8 }}>
            <h3 style={{ fontSize: 13.5 }}>本轮原局记录 ({reps.length})</h3>
            {reps.length > 0 && <button type="button" className="text-btn" onClick={() => setReps([])}>清空</button>}
          </div>
          {reps.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>
            {connected
              ? '实体 GAN 已作为无线手柄接管屏幕：直接拧手上魔方即可，完成后自动重置回原局起始态。'
              : '连接 GAN i4 或点击下方模拟键开练，完成后自动对比你上次那把的等待、操作与步数。'}
          </p> : <div className="drill-rep-list">
            {[...reps].reverse().map((rep, i) => {
              const num = reps.length - i;
              const primaryDelta = rep.mode === 'transition' ? rep.deltaWaitMs : rep.deltaOpMs;
              return <div className="drill-rep-row" key={rep.id}>
                <span className="mono muted">#{num}</span>
                <b>{rep.mode === 'transition' ? '衔接' : '手法'}</b>
                <span className="mono">
                  {rep.mode === 'transition' && rep.waitMs !== null ? `等 ${sec(rep.waitMs)} · ` : ''}
                  <strong>{sec(rep.opMs)}</strong>
                </span>
                <span className="mono muted">{rep.replaySteps}步</span>
                {primaryDelta != null && <span className={'mono ' + (primaryDelta <= 0 ? 'is-fast-txt' : 'is-slow-txt')}>
                  {signedSec(primaryDelta)}
                </span>}
              </div>;
            })}
          </div>}
        </section>
      </div>
    </div>
  </section>;
}
