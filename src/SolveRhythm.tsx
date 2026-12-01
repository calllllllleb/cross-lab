// XuShuxi — CFOP segment table, compact rhythm waveform, and visual diagnostic cards.
import { useRef, useState } from 'react';
import { colorNames, type Face, type Slot } from './cube.ts';
import { stickerCss } from './CubeView.tsx';
import { Icon } from './Icons.tsx';
import type { analyzeSolve, SolveSegment } from './solveAnalysis.ts';
import { lowerBoundSeconds } from './training.ts';

const positionNames: Record<string, string> = {
  UF: '顶前', UR: '顶右', UB: '顶后', UL: '顶左',
  DF: '底前', DR: '底右', DB: '底后', DL: '底左',
  FR: '前右槽', FL: '前左槽', BR: '后右槽', BL: '后左槽',
  UFR: '顶前右', URB: '顶后右', UBL: '顶后左', ULF: '顶前左',
  DRF: '底前右', DFL: '底前左', DLB: '底后左', DBR: '底后右',
};

function FaceSwatches({ code }: { code: string }) {
  const letters = [...code] as Face[];
  const label = letters.map(f => colorNames[f] ?? f).join('');
  return <span className="face-swatches" title={label} aria-label={label}>
    {letters.map((face, i) => <i key={i} style={{ background: stickerCss(face) }} />)}
  </span>;
}

const seconds = (ms: number | null) => ms === null ? '—' : (ms / 1000).toFixed(2) + ' s';
export function formatTps(tps: number | null, upperBound?: number | null) {
  if (tps !== null) return tps.toFixed(2);
  if (upperBound != null) return '≤' + upperBound.toFixed(2);
  return '—';
}
const clockLabel = { device: '设备时钟', received: '蓝牙估算', sim: '模拟输入' };

function sumNullable(values: (number | null)[]) {
  let sum = 0;
  for (const value of values) {
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

export function SolveSegments({ segments, timings, selected, onSelect }:
  { segments: SolveSegment[]; timings: ReturnType<typeof analyzeSolve>['timings'];
    selected?: string; onSelect: (segment: SolveSegment) => void }) {
  const format = (ms: number | null, lower?: number | null) =>
    ms !== null ? (ms / 1000).toFixed(2) :
      lower != null ? lowerBoundSeconds(lower) : '—';
  const operation = (ms: number | null, lower?: number | null) =>
    ms === null && lower == null ? '缺测' : format(ms, lower);
  const incomplete = timings.elapsed === null || segments.some(segment => segment.operation === null || segment.total === null);
  const hasLowerBound = timings.elapsedLowerBound !== null || timings.operationLowerBound !== null ||
    segments.some(segment => segment.operationLowerBound !== null || segment.totalLowerBound !== null);

  const firstF2lIndex = segments.findIndex(segment => segment.label.startsWith('F2L · '));
  const f2lSegments = segments.filter(segment => segment.label.startsWith('F2L · '));
  const activeF2l = f2lSegments.filter(segment => segment.to > segment.from);
  const f2lMoves = activeF2l.reduce((sum, segment) => sum + (segment.to - segment.from), 0);
  const f2lObs = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.from === 0 ? 0 : segment.observation)) : null;
  const f2lOp = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.operation)) : 0;
  const f2lOpLower = f2lOp === null
    ? activeF2l.reduce((sum, segment) => sum + (segment.operation ?? segment.operationLowerBound ?? 0), 0) || null : null;
  const f2lTotal = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.total)) : 0;
  const f2lTotalLower = f2lTotal === null
    ? activeF2l.reduce((sum, segment) => sum + (segment.total ?? segment.totalLowerBound ?? 0), 0) || null : null;
  const f2lTps = f2lMoves > 0 && f2lTotal !== null && f2lTotal > 0 ? (f2lMoves * 1000) / f2lTotal : null;
  const f2lTpsUpper = f2lTps === null && f2lMoves > 0 && f2lTotalLower !== null && f2lTotalLower > 0
    ? (f2lMoves * 1000) / f2lTotalLower : null;
  const f2lExecTps = f2lMoves > 0 && f2lOp !== null && f2lOp > 0 ? (f2lMoves * 1000) / f2lOp : null;

  const totalTimeMs = timings.elapsed ?? timings.total;
  const maxRefMs = Math.max(1, totalTimeMs ?? timings.elapsedLowerBound ?? 1);
  const totalTps = formatTps(timings.tps ?? timings.splitTps, timings.tpsUpperBound ?? timings.splitTpsUpperBound);
  const barPct = (ms: number | null, lower?: number | null) => {
    const val = ms ?? lower ?? 0;
    return val > 0 ? Math.min(100, Math.round((val / maxRefMs) * 100)) : 0;
  };

  return <div className="solve-segments">
    <table aria-label="实际 CFOP 分段">
      <thead><tr><th scope="col">阶段</th><th scope="col">步数</th><th scope="col">观察</th>
        <th scope="col">操作</th><th scope="col">总计 (秒)</th><th scope="col">TPS</th></tr></thead>
      <tbody>{segments.flatMap((segment, index) => {
        const isF2lChild = segment.label.startsWith('F2L · ');
        const rows = [];
        if (index === firstF2lIndex) {
          const pct = barPct(f2lTotal, f2lTotalLower);
          rows.push(<tr key="F2L-total" className="f2l-summary-row">
            <th scope="row">F2L</th>
            <td>{f2lMoves}</td>
            <td>{format(f2lObs)}</td>
            <td>{operation(f2lOp, f2lOpLower)}</td>
            <td><span className="seg-time-cell">
              <span className="seg-mini-bar" aria-hidden="true"><i style={{ width: pct + '%', background: '#15803d' }} /></span>
              {format(f2lTotal, f2lTotalLower)}
            </span></td>
            <td className="tps-cell" title={f2lExecTps !== null ? `纯执行 ${f2lExecTps.toFixed(2)} TPS` : undefined}>
              {formatTps(f2lTps, f2lTpsUpper)}
            </td>
          </tr>);
        }
        const pct = barPct(segment.total, segment.totalLowerBound);
        const f2lSlot = isF2lChild ? segment.label.slice('F2L · '.length) : undefined;
        rows.push(<tr key={segment.label}
          className={(segment.label === selected ? 'selected' : '') + (isF2lChild ? ' f2l-child-row' : '')}>
          <th scope="row"><button type="button" className="text-btn" aria-pressed={segment.label === selected}
            onClick={() => onSelect(segment)}>
            {segment.label}{f2lSlot && <FaceSwatches code={f2lSlot} />}
          </button></th>
          <td title={segment.sharedWith ? '与 ' + segment.sharedWith + ' 同转完成' : undefined}>
            {segment.sharedWith ? '同转' : segment.to - segment.from}
          </td>
          <td>{format(segment.observation)}</td>
          <td>{operation(segment.operation, segment.operationLowerBound)}</td>
          <td><span className="seg-time-cell">
            {!isF2lChild && <span className="seg-mini-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>}
            {format(segment.total, segment.totalLowerBound)}
          </span></td>
          <td className="tps-cell" title={segment.executionTps !== null ? `纯执行 ${segment.executionTps.toFixed(2)} TPS` : undefined}>
            {formatTps(segment.tps, segment.tpsUpperBound)}
          </td>
        </tr>);
        return rows;
      })}</tbody>
      <tfoot>
        <tr className="solve-duration"><th scope="row">分段合计</th><td>{timings.moves}</td>
          <td>{format(timings.observation)}</td>
          <td>{operation(timings.operation, timings.operationLowerBound)}</td>
          <td><strong>{format(totalTimeMs, timings.elapsedLowerBound)}</strong></td>
          <td className="tps-cell" title="总 TPS（总步数 ÷ 总时长）"><strong>{totalTps}</strong></td>
        </tr>
      </tfoot>
    </table>
    {incomplete && <p className="rhythm-caption">
      {timings.missingEndpoints.length > 0 && `第 ${timings.missingEndpoints.join('、')} 步由蓝牙补包恢复，缺少时间戳。`}
      {hasLowerBound ? '≥ 时长下限，≤ TPS 上限。' : !timings.missingEndpoints.length && '部分时间戳缺失。'}
    </p>}
  </div>;
}

const phaseColors: Record<string, string> = {
  Cross: '#2563eb',
  F2L: '#15803d',
  OLL: '#d97706',
  PLL: '#7c3aed',
  AUF: '#64748b',
};

export function SolveWaveform({ analysis, observationMs, at, jump }:
  { analysis: ReturnType<typeof analyzeSolve>; observationMs: number | null; at: number;
    jump: (at: number) => void }) {
  const { steps, labels, pauses, median, threshold, pauseShare, missing } = analysis;
  const largest = steps.reduce((ms, step) => Math.max(ms, step.interval?.ms ?? 0), 1);
  const selected = steps[at - 1];
  const describeGap = (step: typeof steps[number]) => step.number === 1 ? '首步前观察 ' + seconds(observationMs)
    : step.interval ? seconds(step.interval.ms) + ' · ' + clockLabel[step.interval.clock] : '缺测';
  const phasesPresent = (['Cross', 'F2L', 'OLL', 'PLL', 'AUF'] as const).filter(p => steps.some(s => s.phase === p));

  return <section className="rhythm-block" aria-label="节奏波形">
    <div className="rhythm-head">
      <div className="rhythm-title-group">
        <h3>节奏波形</h3>
        {phasesPresent.length > 0 && <div className="waveform-legend" aria-label="CFOP 阶段配色">
          {phasesPresent.map(phase => <span key={phase}><i style={{ background: phaseColors[phase] }} />{phase}</span>)}
        </div>}
      </div>
      <div className="rhythm-pills">
        <span className="pill">中位 {seconds(median)}</span>
        <span className={'pill ' + (pauses.length ? 'signal' : 'emerald')}>
          停顿 {median === null ? '—' : `${pauses.length} 处${pauseShare !== null ? ` · ${Math.round(pauseShare * 100)}%` : ''}`}
        </span>
        <span className="muted" style={{ fontSize: 11.5 }}>≥ {seconds(threshold)}</span>
      </div>
    </div>
    <div className="waveform-chart" role="group" aria-label="逐步间隔图">
      {steps.map(step => {
        const display = labels[step.number - 1] ?? step.move;
        const barColor = step.interval ? (step.phase ? phaseColors[step.phase] : '#475569') : undefined;
        return <button key={step.number} type="button"
          aria-pressed={at === step.number}
          aria-label={`第 ${step.number} 步 ${display}，${describeGap(step)}${step.tps !== null ? `，${step.tps.toFixed(2)} TPS` : ''}`}
          title={`第 ${step.number} 步 ${display}${step.phase ? ' · ' + step.phase : ''} · ${describeGap(step)}${step.tps !== null ? ` · ${step.tps.toFixed(2)} TPS` : ''}`}
          className={step.pause ? 'long-gap' : step.interval ? '' : 'no-gap'}
          onClick={() => jump(step.number)}>
          <span style={{
            height: Math.max(8, 100 * (step.interval?.ms ?? 0) / largest) + '%',
            ...(barColor ? { background: barColor } : undefined),
          }} />
        </button>;
      })}
    </div>
    <p className="rhythm-caption waveform-caption">
      {selected ? `第 ${selected.number} 步 ${labels[selected.number - 1] ?? selected.move} · ${selected.phase ?? '还原'} · ${describeGap(selected)}${selected.tps !== null ? ` · ${selected.tps.toFixed(2)} TPS` : ''}`
        : missing > 0 ? `${missing} 段缺测` : '\u00a0'}
      {selected && missing > 0 ? ` · ${missing} 段缺测` : ''}
    </p>
  </section>;
}

export function SolveDiagnostics({ analysis, at, selectedSegment, jump, replayCross, poseRecorded }:
  { analysis: ReturnType<typeof analyzeSolve>; at: number; selectedSegment?: string;
    jump: (at: number, slot?: Slot) => void; replayCross: (from: number) => void; poseRecorded: boolean }) {
  const { steps, labels, segments, pairs, pauses, median, threshold, loops, pose, lookahead, f2lPauseAdvice } = analysis;
  const rotations = new Map(pose.rotationDetails.map(rotation => [rotation.step, rotation]));
  const crossSeg = segments.find(s => s.label === 'Cross');
  const crossMoves = crossSeg ? crossSeg.to - crossSeg.from : 0;
  const crossMs = crossSeg ? (crossSeg.total ?? crossSeg.totalLowerBound ?? null) : null;
  const crossPauses = crossSeg ? pauses.filter(p => p.number > crossSeg.from && p.number <= crossSeg.to).length : 0;
  const crossLoops = crossSeg ? loops.filter(l => l.from >= crossSeg.from && l.to <= crossSeg.to).length : 0;
  const crossWeak = !!crossSeg && crossMoves > 0 && (
    crossMoves >= 9 || (crossMs !== null && crossMs >= 2500) || crossPauses > 0 || crossLoops > 0
  );
  const maxPauseMs = pauses[0]?.interval?.ms ?? 1;
  // Last-layer recognition naturally takes ~0.5-0.8s; only surface OLL/PLL/AUF entry pauses when unusually long.
  const ollRecogMin = Math.max(800, threshold * 1.6);
  const pllRecogMin = Math.max(900, threshold * 1.8);
  const aufRecogMin = Math.max(600, threshold * 1.2);
  const dedupedPauses = pauses.filter(p => {
    if (p.phase === 'F2L') return f2lPauseAdvice.has(p.number);
    const prevPhase = steps[p.number - 2]?.phase;
    const isStageEntry = !!prevPhase && prevPhase !== p.phase;
    const ms = p.interval?.ms ?? 0;
    if (isStageEntry && p.phase === 'OLL') return ms >= ollRecogMin;
    if (isStageEntry && p.phase === 'PLL') return ms >= pllRecogMin;
    if (isStageEntry && p.phase === 'AUF') return ms >= aufRecogMin;
    return true;
  });
  const displayPauses = crossWeak
    ? dedupedPauses.filter(p => !crossSeg || p.number > crossSeg.to)
    : dedupedPauses;
  const shownPauses = [...(displayPauses.length || !crossWeak ? displayPauses : dedupedPauses)]
    .sort((a, b) => a.number - b.number);
  const shownLoops = [...loops].sort((a, b) => a.from - b.from);
  const totalMainCards = shownPauses.length + (crossWeak ? 1 : 0);
  const hasRotations = poseRecorded && pose.rotationDetails.length > 0;
  const tabs = [
    ...(crossWeak || shownPauses.length > 0 ? [{ id: 'pauses' as const, label: crossWeak && !shownPauses.length ? '十字' : `停顿 ${shownPauses.length}` }] : []),
    ...(loops.length > 0 ? [{ id: 'loops' as const, label: `往返 ${loops.length}` }] : []),
    ...(hasRotations ? [{ id: 'rotations' as const, label: `转体 ${pose.rotationDetails.length}` }] : []),
  ];
  const [selectedTab, setSelectedTab] = useState<'pauses' | 'loops' | 'rotations'>('pauses');
  const activeTab = tabs.some(t => t.id === selectedTab) ? selectedTab : (tabs[0]?.id ?? 'pauses');
  const rail = useRef<HTMLDivElement>(null);
  const canScroll = (activeTab === 'pauses' && totalMainCards > 3) || (activeTab === 'loops' && loops.length > 3);
  const scrollRail = (dir: -1 | 1) => {
    const el = rail.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth * 0.72), behavior: 'smooth' });
  };
  const shortGrip = (label: string) => label.endsWith('黄顶') ? label.slice(0, 1) : label.replace(' · ', '');

  return <section className="card review-card diag-card" aria-label="关键优化点">
    <div className="review-card-head" style={{ marginBottom: 10 }}>
      <h2>关键优化点</h2>
      <div className="rhythm-pills">
        {canScroll && <div className="diag-nav" aria-label="左右翻看优化点">
          <button type="button" className="icon-btn sm" aria-label="向左滚动" onClick={() => scrollRail(-1)}>
            <Icon name="left" size={13} />
          </button>
          <button type="button" className="icon-btn sm" aria-label="向右滚动" onClick={() => scrollRail(1)}>
            <Icon name="right" size={13} />
          </button>
        </div>}
        {tabs.length > 0 ? <div className="seg sm" role="tablist" aria-label="优化点分类">
          {tabs.map(t => <button key={t.id} type="button" role="tab"
            aria-selected={activeTab === t.id} aria-pressed={activeTab === t.id}
            onClick={() => setSelectedTab(t.id)}>{t.label}</button>)}
        </div> : median !== null ? <span className="pill emerald">节奏流畅</span> : null}
      </div>
    </div>

    {tabs.length === 0 || (activeTab === 'pauses' && totalMainCards === 0) ? <p className="muted" style={{ fontSize: 12.5 }}>
      {median === null ? '间隔数据不足' : '无明显停顿或多余往返'}
    </p> : activeTab === 'pauses' ? <div ref={rail}
      className={'diag-list' + (totalMainCards > 3 ? ' is-rail' : '')}
      onWheel={e => {
        if (totalMainCards > 3 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.currentTarget.scrollLeft += e.deltaY;
        }
      }}>
      {crossWeak && crossSeg && <button type="button"
        className={'diag-item is-cross' + (selectedSegment === 'Cross' ? ' is-active' : '')}
        onClick={() => replayCross(crossSeg.from)}>
        <div className="diag-top">
          <span className="diag-badge is-cross">{crossMoves} 步</span>
          <b className="diag-stage">十字回放</b>
          <span className="diag-jump" aria-hidden="true">↗</span>
        </div>
        <div className="diag-meta">
          <span className="mono">{seconds(crossMs)}</span>
          {crossSeg.tps !== null && <span className="mono">{crossSeg.tps.toFixed(2)} TPS</span>}
        </div>
        <div className="diag-meta">
          {crossMoves >= 9 && <span className="diag-tag is-hid">步数偏多</span>}
          {crossMs !== null && crossMs >= 2500 && <span className="diag-tag is-hid">耗时偏长</span>}
          {crossPauses > 0 && <span className="diag-tag is-pause-tag">停顿 {crossPauses}</span>}
          {crossLoops > 0 && <span className="diag-tag is-hid">往返 {crossLoops}</span>}
        </div>
        <span className="diag-bar is-cross" aria-hidden="true"><i style={{ width: Math.min(100, Math.round((crossMoves / 12) * 100)) + '%' }} /></span>
      </button>}
      {shownPauses.map(step => {
        const previous = steps[step.number - 2]?.phase;
        const advice = f2lPauseAdvice.get(step.number);
        const nextPair = advice ? { slot: advice.actualSlot } : (step.phase === 'F2L' ? pairs.find(pair => pair.to >= step.number) : undefined);
        const stageTag = nextPair ? `F2L · ${nextPair.slot}`
          : previous && previous !== step.phase ? `${previous} → ${step.phase}` : (step.phase ?? '还原');
        const pieces = !advice ? lookahead.get(step.number) : undefined;
        const rotation = rotations.get(step.number);
        const ms = step.interval!.ms;
        const barPct = Math.max(16, Math.round((ms / maxPauseMs) * 100));
        const active = at === step.number - 1;
        const rec = advice?.recommended;
        return <div key={'pause-' + step.number} role="button" tabIndex={0}
          className={'diag-item' + (active ? ' is-active' : '')}
          onClick={() => jump(step.number - 1, nextPair?.slot)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(step.number - 1, nextPair?.slot); } }}>
          <div className="diag-top">
            <span className="diag-badge is-pause">{seconds(ms)}</span>
            <b className="diag-stage">{stageTag}{nextPair && <FaceSwatches code={nextPair.slot} />}</b>
            <span className="diag-jump" aria-hidden="true">↗</span>
          </div>
          <div className="diag-meta">
            <span className="mono">#{step.number} {labels[step.number - 1] ?? step.move} 前</span>
            {advice ? <span className={'diag-tag' + (advice.kind === 'execution' ? ' is-hid' : '')}>
              {advice.kind === 'transition' ? '组间观察' : '组内卡顿'}
            </span> : (step.phase === 'OLL' || step.phase === 'PLL') && <span className="diag-tag is-hid">
              {previous && previous !== step.phase ? '观察偏久' : '公式卡顿'}
            </span>}
            {rotation && <span className="diag-tag is-rot" title={`${rotation.fromGrip} → ${rotation.toGrip}`}>
              转体 {rotation.move}
            </span>}
          </div>
          {rec ? <div className="diag-meta">
            <button type="button" className="diag-rec-btn"
              title={`点击在三维魔方高亮推荐槽位 F2L · ${rec.slot}`}
              onClick={e => { e.stopPropagation(); jump(step.number - 1, rec.slot); }}>
              先做 {rec.slot}<FaceSwatches code={rec.slot} />· {rec.reasons.slice(0, 2).join('·')}
            </button>
          </div> : advice && advice.actualTags.length > 0 ? <div className="diag-meta">
            {advice.actualTags.map(tag => <span key={tag} className={'diag-tag' + (
              tag === '免转体' || tag === '已成对' || tag === '双块可见' || tag === '双块顶层' ? ' is-vis'
                : tag === '需转体' || tag === '有块卡槽' || tag === '有块遮挡' ? ' is-hid' : ''
            )}>{tag}</span>)}
          </div> : pieces && <div className="diag-meta">
            {pieces.map(piece => {
              const pieceCode = nextPair ? (piece.role === '角' ? 'D' + nextPair.slot : nextPair.slot) : '';
              const posLabel = positionNames[piece.position] ?? piece.position;
              return <span key={piece.role} className={'diag-tag' + (piece.visible.length ? ' is-vis' : ' is-hid')}>
                {pieceCode && <FaceSwatches code={pieceCode} />}
                {piece.role}·{posLabel} {piece.visible.length ? '可见' : '遮挡'}
              </span>;
            })}
          </div>}
          <span className="diag-bar" aria-hidden="true"><i style={{ width: barPct + '%' }} /></span>
        </div>;
      })}
    </div> : activeTab === 'loops' ? <div ref={rail}
      className={'diag-list' + (loops.length > 3 ? ' is-rail' : '')}
      onWheel={e => {
        if (loops.length > 3 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.currentTarget.scrollLeft += e.deltaY;
        }
      }}>
      {shownLoops.map(loop => {
        const active = at === loop.from;
        return <button key={'loop-' + loop.to} type="button"
          className={'diag-item' + (active ? ' is-active' : '')}
          onClick={() => jump(loop.from)}>
          <div className="diag-top">
            <span className="diag-badge is-loop">-{loop.to - loop.from} 步</span>
            <b className="diag-stage">多余往返</b>
            <span className="diag-jump" aria-hidden="true">↗</span>
          </div>
          <div className="diag-meta">
            <span className="mono">第 {loop.from + 1}–{loop.to} 步</span>
          </div>
        </button>;
      })}
    </div> : <div className="diag-rot-scroll">
      <div className="diag-rot-chips">
        {pose.rotationDetails.map(rotation => <button key={rotation.step} type="button"
          className={'diag-rot-chip' + (at === rotation.step ? ' is-active' : '')}
          title={`${rotation.fromGrip} → ${rotation.toGrip}`}
          onClick={() => jump(rotation.step)}>
          #{rotation.step} · {rotation.move} · {shortGrip(rotation.fromGrip)}→{shortGrip(rotation.toGrip)}
        </button>)}
      </div>
    </div>}
  </section>;
}
