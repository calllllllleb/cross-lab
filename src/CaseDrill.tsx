// XuShuxi — hands-free physical GAN i4 & virtual targeted case drill cockpit (F2L / OLL / PLL).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KPattern } from 'cubing/kpuzzle';
import { CubeView } from './CubeView.tsx';
import { Icon } from './Icons.tsx';
import type { CrossDrillDevice, DrillMoveHandler } from './Lab.tsx';
import {
  allDrillCases, buildSetupPlan, isDrillGoalReached, isTargetCaseReady, summarizeDrillReps,
  type DrillCaseItem, type DrillRep, type DrillStage, type SetupPlan,
} from './caseDrill.ts';
import {
  colorNames, colors, faces, hasPair, netHtm, piecesFor, qtm, slots, solved, toFacelets,
  type Face, type Slot, type Turn,
} from './cube.ts';
import { guideScramble, type ScrambleGuide } from './scrambleGuide.ts';
import { deviceDuration } from './training.ts';

export type CaseDrillConfig = {
  stage: DrillStage;
  title: string;
  queue: DrillCaseItem[];
  slot?: Slot;
};

type DrillPhase = 'setup' | 'ready' | 'running' | 'done';

type Motion = { before: KPattern; move: Turn };

type LiveState = {
  phase: DrillPhase;
  pattern: KPattern;
  guide: ScrambleGuide | null;
  motion?: Motion;
  readyAt?: number;
  startAt?: number;
  firstCubeAt?: number | null;
  moves: Turn[];
  keptSlots: Slot[];
  lastRep: DrillRep | null;
};

const sec = (ms: number | null | undefined) => ms == null ? '—' : (ms / 1000).toFixed(2) + ' s';
const signedSec = (ms: number) => (ms >= 0 ? '+' : '') + (ms / 1000).toFixed(2) + ' s';

export function CaseDrill({ config, drillDevice, onBack }: {
  config: CaseDrillConfig;
  drillDevice?: CrossDrillDevice;
  onBack: () => void;
}) {
  const [stage, setStage] = useState<DrillStage>(config.stage);
  const [queue, setQueue] = useState<DrillCaseItem[]>(() => config.queue.length ? config.queue : [allDrillCases(config.stage)[0]]);
  const [queueIndex, setQueueIndex] = useState(0);
  const slot: Slot = 'FR';
  const [randomOrder, setRandomOrder] = useState(config.queue.length > 1);
  const [randomAuf, setRandomAuf] = useState(config.stage !== 'F2L');
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [showAlg, setShowAlg] = useState(false);
  const [angledView, setAngledView] = useState(true);
  const [cameraReset, setCameraReset] = useState(0);
  const [setupSeq, setSetupSeq] = useState(0);
  const [reps, setReps] = useState<DrillRep[]>([]);
  const [liveMs, setLiveMs] = useState(0);

  const activeItem = queue[queueIndex % queue.length] ?? allDrillCases(stage)[0];
  const connected = !!drillDevice?.connected;
  const physicalPattern = drillDevice?.pattern;
  const initialPattern = connected && physicalPattern ? physicalPattern : solved;

  const plan = useMemo<SetupPlan>(
    () => buildSetupPlan(initialPattern, activeItem, slot, { randomAuf }),
    // Re-plan explicitly on case/slot/setupSeq/connection change rather than every move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeItem.id, activeItem.stage, slot, randomAuf, setupSeq, connected],
  );

  const makeInitialState = (basePattern: KPattern, nextPlan: SetupPlan, prevRep: DrillRep | null = null): LiveState => {
    const alreadyReady = isTargetCaseReady(basePattern, activeItem, slot);
    const kept = activeItem.stage === 'F2L'
      ? slots.filter(s => s !== slot && hasPair(basePattern, s))
      : [];
    return {
      phase: alreadyReady ? 'ready' : 'setup',
      pattern: basePattern,
      guide: alreadyReady ? null : nextPlan.guide,
      readyAt: alreadyReady ? performance.now() : undefined,
      moves: [],
      keptSlots: kept,
      lastRep: prevRep,
    };
  };

  const [state, setState] = useState<LiveState>(() => makeInitialState(initialPattern, plan));
  const stateRef = useRef(state);
  stateRef.current = state;
  const planRef = useRef(plan);
  planRef.current = plan;
  const itemRef = useRef(activeItem);
  itemRef.current = activeItem;
  const slotRef = useRef(slot);
  slotRef.current = slot;

  // Re-initialize state whenever a new setup plan is triggered.
  useEffect(() => {
    const base = connected && drillDevice?.pattern ? drillDevice.pattern : solved;
    const freshPlan = buildSetupPlan(base, activeItem, slot, { randomAuf });
    planRef.current = freshPlan;
    setState(prev => makeInitialState(base, freshPlan, prev.lastRep));
    setLiveMs(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem.id, activeItem.stage, slot, randomAuf, setupSeq, connected]);

  // If the GAN cube connects or syncs its physical snapshot while waiting in setup with no moves yet, adopt it.
  useEffect(() => {
    if (!connected || !physicalPattern) return;
    setState(prev => {
      if (prev.phase !== 'setup') return prev;
      if (toFacelets(prev.pattern) === toFacelets(physicalPattern)) return prev;
      const fresh = buildSetupPlan(physicalPattern, itemRef.current, slotRef.current, { randomAuf });
      planRef.current = fresh;
      return makeInitialState(physicalPattern, fresh, prev.lastRep);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, physicalPattern]);

  // Smooth live timer while running.
  useEffect(() => {
    if (state.phase !== 'running' || state.startAt === undefined) return;
    let raf = 0;
    const started = state.startAt;
    const tick = () => {
      setLiveMs(Math.max(0, performance.now() - started));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.phase, state.startAt]);

  // Hands-free auto-advance from done -> next setup after a short readable beat.
  useEffect(() => {
    if (state.phase !== 'done' || !autoAdvance) return;
    const id = window.setTimeout(() => {
      advanceNext();
    }, 1150);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, autoAdvance]);

  function advanceNext() {
    if (queue.length > 1) {
      setQueueIndex(prev => {
        if (!randomOrder) return (prev + 1) % queue.length;
        let next = Math.floor(Math.random() * queue.length);
        if (next === prev % queue.length) next = (prev + 1) % queue.length;
        return next;
      });
    }
    setSetupSeq(n => n + 1);
  }

  function applyTurn(move: Turn, at: number, cubeAt?: number | null) {
    const cur = stateRef.current;
    const item = itemRef.current;
    const targetSlot = slotRef.current;
    const before = cur.pattern;
    const next = before.applyMove(move);
    const facelets = toFacelets(next);

    if (cur.phase === 'done') {
      // Allow manual turns while viewing done state to keep physical pattern synced.
      setState(prev => ({ ...prev, pattern: next, motion: { before, move } }));
      return;
    }

    if (cur.phase === 'setup') {
      if (isTargetCaseReady(next, item, targetSlot)) {
        const kept = item.stage === 'F2L' ? slots.filter(s => s !== targetSlot && hasPair(next, s)) : [];
        setState({
          phase: 'ready',
          pattern: next,
          guide: null,
          motion: { before, move },
          readyAt: at,
          moves: [],
          keptSlots: kept,
          lastRep: cur.lastRep,
        });
        setLiveMs(0);
        return;
      }
      // If user restored the base state (e.g. solved cube / F2L / OLL), automatically build live guide!
      if (!cur.guide) {
        const fresh = buildSetupPlan(next, item, targetSlot, { randomAuf });
        if (fresh.canDirectSetup) {
          planRef.current = fresh;
          setState(prev => ({ ...prev, pattern: next, guide: fresh.guide, motion: { before, move } }));
          return;
        }
      }
      const nextGuide = cur.guide ? guideScramble(cur.guide, facelets, move) : null;
      setState(prev => ({ ...prev, pattern: next, guide: nextGuide, motion: { before, move } }));
      return;
    }

    if (cur.phase === 'ready' || cur.phase === 'running') {
      const startAt = cur.phase === 'ready' ? at : cur.startAt!;
      const firstCubeAt = cur.phase === 'ready' ? cubeAt : cur.firstCubeAt;
      const moves = [...cur.moves, move];
      const recognitionMs = cur.readyAt !== undefined ? Math.max(0, startAt - cur.readyAt) : null;

      if (isDrillGoalReached(next, item, targetSlot, cur.keptSlots)) {
        const hwMs = firstCubeAt != null && cubeAt != null ? deviceDuration(firstCubeAt, cubeAt) : null;
        const executionMs = Math.max(1, hwMs ?? (at - startAt));
        const htm = netHtm(moves);
        const q = qtm(moves);
        const rep: DrillRep = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          item,
          slot: targetSlot,
          elapsedMs: executionMs,
          recognitionMs,
          executionMs,
          htm,
          qtm: q,
          tps: executionMs > 0 ? (htm * 1000) / executionMs : null,
          moves,
          date: Date.now(),
        };
        setLiveMs(executionMs);
        setReps(prev => [...prev, rep]);
        setState({
          phase: 'done',
          pattern: next,
          guide: null,
          motion: { before, move },
          moves,
          keptSlots: cur.keptSlots,
          lastRep: rep,
        });
      } else {
        setState(prev => ({
          ...prev,
          phase: 'running',
          pattern: next,
          motion: { before, move },
          startAt,
          firstCubeAt,
          moves,
        }));
      }
    }
  }

  // Subscribe to physical GAN turns while this drill cockpit is mounted.
  useEffect(() => {
    if (!drillDevice) return;
    const handler: DrillMoveHandler = (move, at, cubeAt) => applyTurn(move, at, cubeAt);
    drillDevice.subscribe(handler);
    return () => drillDevice.subscribe(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drillDevice, randomAuf]);

  // Keyboard support in simulation mode.
  useEffect(() => {
    if (connected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (stateRef.current.phase === 'setup') jumpToVirtualTarget();
        else advanceNext();
        return;
      }
      const f = e.key.toUpperCase();
      if (!faces.includes(f as Face)) return;
      e.preventDefault();
      applyTurn((f + (e.shiftKey ? "'" : '')) as Turn, performance.now());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, queue.length, randomOrder]);

  function jumpToVirtualTarget() {
    const target = planRef.current.targetPattern;
    const kept = itemRef.current.stage === 'F2L'
      ? slots.filter(s => s !== slotRef.current && hasPair(target, s))
      : [];
    setState(prev => ({
      phase: 'ready',
      pattern: target,
      guide: null,
      readyAt: performance.now(),
      moves: [],
      keptSlots: kept,
      lastRep: prev.lastRep,
    }));
    setLiveMs(0);
  }

  function switchStage(nextStage: DrillStage) {
    setStage(nextStage);
    const all = allDrillCases(nextStage);
    setQueue([all[0]]);
    setQueueIndex(0);
    setRandomAuf(nextStage !== 'F2L');
    setSetupSeq(n => n + 1);
  }

  function selectSingleCase(id: string) {
    const found = allDrillCases(stage).find(c => c.id === id);
    if (!found) return;
    setQueue([found]);
    setQueueIndex(0);
    setSetupSeq(n => n + 1);
  }

  const stats = useMemo(() => summarizeDrillReps(reps), [reps]);
  const highlights = useMemo(() => {
    if (activeItem.stage === 'F2L') return piecesFor(slot).slice(-2);
    return [];
  }, [activeItem.stage, slot]);

  const currentGuide = state.guide;
  const activePlan = planRef.current;
  const setupFormula = currentGuide?.formula ?? activePlan.setupMoves;
  const checkpoint = currentGuide?.checkpoint;
  const correction = currentGuide?.correction ?? [];
  const lastRep = state.lastRep;
  const shownMs = state.phase === 'running' ? liveMs : state.phase === 'done' && lastRep ? lastRep.elapsedMs : (lastRep?.elapsedMs ?? null);
  const histCompareMs = activeItem.historicalOpMs ?? activeItem.historicalAvgMs ?? null;
  const lastDeltaMs = lastRep && lastRep.item.id === activeItem.id && histCompareMs != null
    ? lastRep.elapsedMs - histCompareMs : null;

  const phasePill = state.phase === 'ready'
    ? { cls: 'emerald', text: '已就绪 · 转动即计时' }
    : state.phase === 'running'
      ? { cls: 'blue', text: '计时中' }
      : state.phase === 'done'
        ? { cls: 'emerald', text: '已完成' }
        : { cls: 'signal', text: activePlan.canDirectSetup || currentGuide ? '请按引导起手' : (activePlan.needBaseLabel ?? '准备起手') };

  const livePose = connected ? drillDevice?.pose : undefined;
  const poseUpsideDown = !!(livePose && (1 - 2 * (livePose.x * livePose.x + livePose.z * livePose.z)) < -0.45);
  const allInStage = useMemo(() => allDrillCases(stage), [stage]);

  return <section className="case-drill-page" aria-label="弱项专项连刷">
    <div className="lab-nav-bar">
      <button type="button" className="btn secondary sm" onClick={onBack}>
        <Icon name="back" size={14} />返回趋势
      </button>
      <div className="drill-head-right">
        <div className="seg sm" role="group" aria-label="专项阶段">
          {(['PLL', 'OLL', 'F2L'] as const).map(s => <button key={s} type="button"
            aria-pressed={stage === s} onClick={() => switchStage(s)}>{s}</button>)}
        </div>
        {queue.length === 1 && <select aria-label="选择练习局面" value={activeItem.id}
          onChange={e => selectSingleCase(e.target.value)} className="drill-case-select">
          {allInStage.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>}
      </div>
    </div>

    {queue.length > 1 && <div className="card drill-playlist-bar">
      <div className="drill-playlist-chips" role="group" aria-label="连刷队列">
        <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>{config.title}</span>
        {queue.map((item, idx) => <button key={item.id} type="button"
          className={'drill-q-chip' + (idx === queueIndex % queue.length ? ' is-active' : '')}
          onClick={() => { setQueueIndex(idx); setSetupSeq(n => n + 1); }}>
          {item.label}
          {item.historicalAvgMs != null && <small>{(item.historicalAvgMs / 1000).toFixed(2)}s</small>}
        </button>)}
      </div>
      <div className="seg sm">
        <button type="button" aria-pressed={!randomOrder} onClick={() => setRandomOrder(false)}>顺序</button>
        <button type="button" aria-pressed={randomOrder} onClick={() => setRandomOrder(true)}>随机</button>
      </div>
    </div>}

    <div className="case-drill-grid">
      {/* Left: 3D Stage & Live Setup Guide */}
      <section className="card drill-stage-card">
        <div className="review-card-head">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: 16 }}>{activeItem.label}</h2>
            <span className={'pill ' + phasePill.cls}>{phasePill.text}</span>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {!connected && drillDevice && <button type="button" className="btn primary sm" onClick={drillDevice.connect}>
              <Icon name="bluetooth" size={13} />连接 GAN i4
            </button>}
            <button type="button" className={'btn sm ' + (randomAuf ? 'primary' : 'secondary')}
              title="起手末尾随机附加 U/U'/U2，训练真实识别"
              onClick={() => setRandomAuf(v => !v)}>随机 AUF</button>
            <button type="button" className="btn secondary sm"
              onClick={() => setAutoAdvance(v => !v)}>{autoAdvance ? '自动连刷 开' : '手动换题'}</button>
          </div>
        </div>

        {/* Setup Guide Strip */}
        <div className={'drill-setup-strip is-' + state.phase}>
          {state.phase === 'setup' ? <>
            <div className="drill-setup-head">
              <b>{currentGuide ? '起手引导 · 白底绿前（黄顶绿前橙右）' : activePlan.needBaseLabel ? `${activePlan.needBaseLabel}，然后按白底绿前起手` : '起手公式 · 白底绿前'}</b>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {poseUpsideDown && drillDevice?.canAlign && <button type="button" className="btn signal sm"
                  title="当前模型为白顶（黄底），请握白底绿前点击此处对齐，与起手公式方向一致"
                  onClick={() => drillDevice.alignWhiteBottom()}>
                  模型白顶(黄底) · 点此对齐白底绿前
                </button>}
                {activePlan.isOrderTwo && <span className="pill emerald">二阶对称 · 做一遍公式也能起手</span>}
                {!connected && <button type="button" className="btn primary sm" onClick={jumpToVirtualTarget}>
                  直接进入局面 (Space)
                </button>}
              </div>
            </div>
            {correction.length > 0 ? <div className="drill-moves-row">
              <span className="pill signal">先纠错</span>
              {correction.map((m, i) => {
                const f = m[0] as Face;
                return <span key={i} className="drill-move-pill is-err" title={`${colorNames[f]}面 (${m})`}>
                  <i className="drill-face-dot" style={{ background: colors[f] }} aria-hidden="true" />{m}
                </span>;
              })}
            </div> : <div className="drill-moves-row">
              {setupFormula.map((m, i) => {
                const done = checkpoint && (i < checkpoint.step || checkpoint.otherDone === i);
                const next = checkpoint && i === checkpoint.step;
                const shown = next && checkpoint?.partial && checkpoint.next ? checkpoint.next : m;
                const f = shown[0] as Face;
                return <span key={i} className={'drill-move-pill' + (done ? ' is-done' : next ? ' is-next' : '')}
                  title={`白底绿前 · ${colorNames[f]}面 (${shown})`}>
                  <i className="drill-face-dot" style={{ background: colors[f] }} aria-hidden="true" />
                  {shown}
                </span>;
              })}
            </div>}
          </> : state.phase === 'ready' ? <div className="drill-ready-banner">
            <strong>目标局面已就绪 — 直接开拧！</strong>
            <span>
              {activeItem.historicalAvgMs != null
                ? `历史均耗 ${sec(activeItem.historicalAvgMs)}（参考 ${activeItem.refHtm} 步）`
                : `参考 ${activeItem.refHtm} 步`}
            </span>
          </div> : state.phase === 'running' ? <div className="drill-moves-row">
            <span className="pill blue">{state.moves.length} 步</span>
            {state.moves.slice(-14).map((m, i) => <span key={i} className="drill-move-pill">{m}</span>)}
          </div> : lastRep && <div className="drill-done-banner">
            <strong>完成 · {sec(lastRep.elapsedMs)}</strong>
            <span>{lastRep.htm} 步 (参考 {activeItem.refHtm}) · {lastRep.tps != null ? lastRep.tps.toFixed(2) + ' TPS' : '—'}</span>
            {lastDeltaMs != null && <span className={'pill ' + (lastDeltaMs <= 0 ? 'emerald' : 'signal')}>
              较历史执行 {signedSec(lastDeltaMs)}
            </span>}
          </div>}
        </div>

        <div className="drill-cube-stage">
          <CubeView
            label="专项刷题三维魔方"
            pattern={state.pattern}
            highlights={highlights}
            motion={state.motion}
            pose={connected ? drillDevice?.pose : undefined}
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
              title="按当前握持校准为白底绿前（黄顶绿前橙右）；也可直接拖动魔方微调姿态"
              onClick={() => drillDevice?.alignWhiteBottom()}>
              <Icon name="compass" size={14} />白底绿前对齐
            </button> : <button type="button" className="dock-btn" onClick={() => setCameraReset(n => n + 1)}>
              <Icon name="grip" size={14} />重置视角
            </button>}
            <button type="button" className="dock-btn accent" onClick={advanceNext}>
              下一组 →
            </button>
          </div>
        </div>

        {!connected && <div className="face-pad drill-face-pad" aria-label="模拟面转">
          {faces.map(f => <div className="face-buttons" key={f}><i style={{ background: colors[f] }} title={colorNames[f]} />
            {([f, f + "'", f + '2'] as Turn[]).map(m => <button key={m} type="button" aria-label={'模拟 ' + m}
              onClick={() => applyTurn(m, performance.now())}>{m}</button>)}</div>)}
        </div>}
      </section>

      {/* Right: Telemetry, Reference Formula & Rep Log */}
      <div className="drill-side-col">
        <section className="card drill-timer-card">
          <div className="drill-timer-top">
            <span className="eyebrow">{state.phase === 'running' ? '当前执行计时' : lastRep ? `上次 · ${lastRep.item.label}` : '等待开始'}</span>
            {lastDeltaMs != null && <span className={'pill ' + (lastDeltaMs <= 0 ? 'emerald' : 'signal')}>
              较历史 {signedSec(lastDeltaMs)}
            </span>}
          </div>
          <div className={'drill-big-time phase-' + state.phase}>
            {shownMs != null ? (shownMs / 1000).toFixed(2) + ' s' : '0.00 s'}
          </div>
          {activeItem.historicalAvgMs != null && <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            历史均值 {sec(activeItem.historicalAvgMs)}
            {activeItem.historicalObsMs != null && activeItem.historicalOpMs != null
              ? `（观察 ${(activeItem.historicalObsMs / 1000).toFixed(2)}s / 操作 ${(activeItem.historicalOpMs / 1000).toFixed(2)}s）` : ''}
            {activeItem.historicalHtm != null ? ` · 均步 ${activeItem.historicalHtm.toFixed(1)}` : ''}
          </p>}

          <dl className="drill-kpi-grid">
            <div><dt>本轮次数</dt><dd>{stats.count}</dd></div>
            <div><dt>本轮均速</dt><dd>{sec(stats.avgMs)}</dd></div>
            <div><dt>本轮 Ao5</dt><dd>{sec(stats.ao5Ms)}</dd></div>
            <div><dt>本轮最佳</dt><dd className="emerald">{sec(stats.bestMs)}</dd></div>
          </dl>
        </section>

        <section className="card drill-alg-card">
          <div className="review-card-head" style={{ marginBottom: 6 }}>
            <h3 style={{ fontSize: 13.5 }}>参考解法（{activePlan.slotFormula.length} 步）</h3>
            <button type="button" className="text-btn accent" onClick={() => setShowAlg(v => !v)}>
              {showAlg ? '隐藏公式' : '显示参考公式'}
            </button>
          </div>
          {showAlg ? <code className="drill-alg-code">{activePlan.slotFormula.join(' ')}</code>
            : <p className="muted" style={{ fontSize: 12 }}>已隐藏公式以训练记忆与手感，卡住时点击右上角查看。</p>}
        </section>

        <section className="card drill-log-card">
          <div className="review-card-head" style={{ marginBottom: 8 }}>
            <h3 style={{ fontSize: 13.5 }}>本轮记录 ({reps.length})</h3>
            {reps.length > 0 && <button type="button" className="text-btn" onClick={() => setReps([])}>清空本轮</button>}
          </div>
          {reps.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>
            完成一次起手并拧完目标局面后，这里会实时记录每次的执行用时、步数与 TPS。
          </p> : <div className="drill-rep-list">
            {[...reps].reverse().map((rep, i) => {
              const num = reps.length - i;
              const baseOp = rep.item.historicalOpMs ?? rep.item.historicalAvgMs ?? null;
              const delta = baseOp != null ? rep.elapsedMs - baseOp : null;
              return <div className="drill-rep-row" key={rep.id}>
                <span className="mono muted">#{num}</span>
                <b>{rep.item.id}</b>
                <span className="mono"><strong>{(rep.elapsedMs / 1000).toFixed(2)}s</strong></span>
                <span className="mono muted">{rep.htm}步{rep.tps != null ? ` · ${rep.tps.toFixed(1)}` : ''}</span>
                {delta != null && <span className={'mono ' + (delta <= 0 ? 'is-fast-txt' : 'is-slow-txt')}>
                  {delta >= 0 ? '+' : ''}{(delta / 1000).toFixed(2)}s
                </span>}
              </div>;
            })}
          </div>}
        </section>
      </div>
    </div>
  </section>;
}
