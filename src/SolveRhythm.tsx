// XuShuxi — CFOP segment table, compact rhythm waveform, and visual diagnostic cards.
import { useRef, useState } from 'react';
import { colorNames, type Face, type Slot } from './cube.ts';
import { stickerCss } from './CubeView.tsx';
import { Icon } from './Icons.tsx';
import type { analyzeSolve, SolveSegment } from './solveAnalysis.ts';
import { estimatedSeconds, lowerBoundSeconds } from './training.ts';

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
const compactSeconds = (ms: number) => (ms / 1000).toFixed(2) + 's';
const signedCompactSeconds = (ms: number) => (ms >= 0 ? '+' : '') + (ms / 1000).toFixed(2) + 's';
const signedTableSeconds = (ms: number | null) => ms === null ? '—' : (ms >= 0 ? '+' : '') + (ms / 1000).toFixed(2);
const excessTone = (ms: number | null) =>
  ms === null ? '' : ms >= 250 ? ' is-slow' : ms >= 100 ? ' is-warm' : ms <= -150 ? ' is-fast' : '';
const benchmarkTitle = (bm: SolveSegment['benchmark'], solveCount?: number) => {
  if (!bm) return undefined;
  const actual = bm.expectedMs + bm.deltaMs;
  if (bm.basis === 'case') {
    return `实测 ${compactSeconds(actual)} − 个人 ${bm.basisLabel} 均耗 ${compactSeconds(bm.expectedMs)}（${bm.caseSamples} 样本，校准自近 ${solveCount ?? 100} 把阶段均耗 ${compactSeconds(bm.stagePriorMs)}）= ${signedCompactSeconds(bm.deltaMs)}`;
  }
  return `实测 ${compactSeconds(actual)} − 近 ${solveCount ?? 100} 把 ${bm.basisLabel} 均耗 ${compactSeconds(bm.expectedMs)} = ${signedCompactSeconds(bm.deltaMs)}`;
};
function shortCaseBadge(info: NonNullable<SolveSegment['caseInfo']>) {
  if (info.stage === 'PLL') return info.id;
  if (info.stage === 'OLL') return info.id;
  if (info.id.startsWith('F2L ')) return '#' + info.id.slice(4);
  return '卡槽';
}
function caseTooltip(info: NonNullable<SolveSegment['caseInfo']>) {
  const parts = [info.label];
  if (info.refHtm != null) parts.push(`参考 ${info.refHtm} 步`);
  if (info.extraHtm != null && info.extraHtm > 0) parts.push(`多走 +${info.extraHtm} 步`);
  if (info.rearSlot) parts.push('后槽');
  if (info.noRotation === true) parts.push('可免转体');
  else if (info.noRotation === false) parts.push('需转体');
  return parts.join(' · ');
}
export function formatTps(tps: number | null, upperBound?: number | null, estimatedTps?: number | null) {
  if (tps !== null) return tps.toFixed(2);
  if (estimatedTps != null) return '≈' + estimatedTps.toFixed(2);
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

export function SolveSegments({ segments, timings, stageBaseline, selected, onSelect }:
  { segments: SolveSegment[]; timings: ReturnType<typeof analyzeSolve>['timings'];
    stageBaseline?: ReturnType<typeof analyzeSolve>['stageBaseline'];
    selected?: string; onSelect: (segment: SolveSegment) => void }) {
  const showBaseline = stageBaseline?.enabled === true;
  const format = (ms: number | null, lower?: number | null, imputed?: number | null) =>
    ms !== null ? (ms / 1000).toFixed(2) :
      imputed != null ? estimatedSeconds(imputed) :
        lower != null ? lowerBoundSeconds(lower) : '—';
  const operation = (ms: number | null, lower?: number | null, imputed?: number | null) =>
    ms === null && imputed == null && lower == null ? '缺测' : format(ms, lower, imputed);
  const incomplete = timings.elapsed === null || segments.some(segment => segment.operation === null || segment.total === null);
  const hasImputed = timings.estimatedElapsed !== null || segments.some(segment => segment.imputedOperation !== null || segment.imputedTotal !== null);
  const hasLowerBound = timings.elapsedLowerBound !== null || timings.operationLowerBound !== null ||
    segments.some(segment => segment.operationLowerBound !== null || segment.totalLowerBound !== null);

  const firstF2lIndex = segments.findIndex(segment => segment.label.startsWith('F2L · '));
  const f2lSegments = segments.filter(segment => segment.label.startsWith('F2L · '));
  const activeF2l = f2lSegments.filter(segment => segment.to > segment.from);
  const f2lMoves = activeF2l.reduce((sum, segment) => sum + (segment.to - segment.from), 0);
  const f2lObs = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.from === 0 ? 0 : segment.observation)) : null;
  const f2lOp = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.operation)) : 0;
  const f2lOpImputed = f2lOp === null
    ? sumNullable(activeF2l.map(segment => segment.operation ?? segment.imputedOperation)) : null;
  const f2lOpLower = f2lOp === null
    ? activeF2l.reduce((sum, segment) => sum + (segment.operation ?? segment.operationLowerBound ?? 0), 0) || null : null;
  const f2lTotal = activeF2l.length ? sumNullable(activeF2l.map(segment => segment.total)) : 0;
  const f2lTotalImputed = f2lTotal === null
    ? sumNullable(activeF2l.map(segment => segment.total ?? segment.imputedTotal)) : null;
  const f2lTotalLower = f2lTotal === null
    ? activeF2l.reduce((sum, segment) => sum + (segment.total ?? segment.totalLowerBound ?? 0), 0) || null : null;
  const f2lTps = f2lMoves > 0 && f2lTotal !== null && f2lTotal > 0 ? (f2lMoves * 1000) / f2lTotal : null;
  const f2lTpsImputed = f2lTps === null && f2lMoves > 0 && f2lTotalImputed !== null && f2lTotalImputed > 0
    ? (f2lMoves * 1000) / f2lTotalImputed : null;
  const f2lTpsUpper = f2lTps === null && f2lMoves > 0 && f2lTotalLower !== null && f2lTotalLower > 0
    ? (f2lMoves * 1000) / f2lTotalLower : null;
  const f2lExecTps = f2lMoves > 0 && f2lOp !== null && f2lOp > 0 ? (f2lMoves * 1000) / f2lOp : null;
  const f2lBenchmarked = f2lSegments.filter(segment => segment.benchmark !== null);
  const f2lDelta = f2lBenchmarked.length > 0
    ? f2lBenchmarked.reduce((sum, segment) => sum + segment.benchmark!.deltaMs, 0) : null;
  const f2lExpected = f2lBenchmarked.length > 0
    ? f2lBenchmarked.reduce((sum, segment) => sum + segment.benchmark!.expectedMs, 0) : null;
  const f2lActualBench = f2lBenchmarked.length > 0
    ? f2lBenchmarked.reduce((sum, segment) => sum + segment.benchmark!.expectedMs + segment.benchmark!.deltaMs, 0) : null;

  const totalTimeMs = timings.elapsed ?? timings.total;
  const totalImputedMs = totalTimeMs === null ? timings.estimatedElapsed?.ms ?? null : null;
  const totalOpImputed = timings.operation === null
    ? sumNullable(segments.filter(s => s.to > s.from).map(s => s.operation ?? s.imputedOperation)) : null;
  const maxRefMs = Math.max(1, totalTimeMs ?? totalImputedMs ?? timings.elapsedLowerBound ?? 1);
  const totalTps = formatTps(timings.tps ?? timings.splitTps, timings.tpsUpperBound ?? timings.splitTpsUpperBound, timings.estimatedTps);
  const barPct = (ms: number | null, lower?: number | null, imputed?: number | null) => {
    const val = ms ?? imputed ?? lower ?? 0;
    return val > 0 ? Math.min(100, Math.round((val / maxRefMs) * 100)) : 0;
  };

  return <div className={'solve-segments' + (showBaseline ? ' has-baseline' : '')}>
    <table aria-label="实际 CFOP 分段">
      <thead><tr><th scope="col">阶段</th><th scope="col">步数</th><th scope="col">观察</th>
        <th scope="col">操作</th><th scope="col">总计 (秒)</th>
        {showBaseline && <th scope="col" title="相对个人近期同局面/同阶段均耗的差值（与实走步数无关），负值为快于均速，各段之和等于整把较均速">较均速</th>}
        <th scope="col">TPS</th></tr></thead>
      <tbody>{segments.flatMap((segment, index) => {
        const isF2lChild = segment.label.startsWith('F2L · ');
        const rows = [];
        if (index === firstF2lIndex) {
          const pct = barPct(f2lTotal, f2lTotalLower, f2lTotalImputed);
          rows.push(<tr key="F2L-total" className="f2l-summary-row">
            <th scope="row">F2L</th>
            <td>{f2lMoves}</td>
            <td>{format(f2lObs)}</td>
            <td>{operation(f2lOp, f2lOpLower, f2lOpImputed)}</td>
            <td><span className="seg-time-cell">
              <span className="seg-mini-bar" aria-hidden="true"><i style={{ width: pct + '%', background: '#15803d' }} /></span>
              {format(f2lTotal, f2lTotalLower, f2lTotalImputed)}
            </span></td>
            {showBaseline && <td className={'delta-cell' + excessTone(f2lDelta)}
              title={f2lDelta !== null && f2lExpected !== null && f2lActualBench !== null
                ? `F2L 实测 ${compactSeconds(f2lActualBench)} − 同局面个人期望 ${compactSeconds(f2lExpected)} = ${signedCompactSeconds(f2lDelta)}`
                : undefined}>
              {signedTableSeconds(f2lDelta)}
            </td>}
            <td className="tps-cell" title={f2lExecTps !== null ? `纯执行 ${f2lExecTps.toFixed(2)} TPS` : undefined}>
              {formatTps(f2lTps, f2lTpsUpper, f2lTpsImputed)}
            </td>
          </tr>);
        }
        const pct = barPct(segment.total, segment.totalLowerBound, segment.imputedTotal);
        const f2lSlot = isF2lChild ? segment.label.slice('F2L · '.length) : undefined;
        rows.push(<tr key={segment.label}
          className={(segment.label === selected ? 'selected' : '') + (isF2lChild ? ' f2l-child-row' : '')}>
          <th scope="row"><button type="button" className="text-btn" aria-pressed={segment.label === selected}
            onClick={() => onSelect(segment)}>
            {segment.label}{f2lSlot && <FaceSwatches code={f2lSlot} />}
            {segment.caseInfo && <span className={'case-chip is-' + segment.caseInfo.difficulty}
              title={caseTooltip(segment.caseInfo)}>{shortCaseBadge(segment.caseInfo)}</span>}
          </button></th>
          <td title={segment.sharedWith ? '与 ' + segment.sharedWith + ' 同转完成' : undefined}>
            {segment.sharedWith ? '同转' : segment.to - segment.from}
          </td>
          <td>{format(segment.observation)}</td>
          <td>{operation(segment.operation, segment.operationLowerBound, segment.imputedOperation)}</td>
          <td><span className="seg-time-cell">
            {!isF2lChild && <span className="seg-mini-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>}
            {format(segment.total, segment.totalLowerBound, segment.imputedTotal)}
          </span></td>
          {showBaseline && <td className={'delta-cell' + excessTone(segment.benchmark?.deltaMs ?? null)}
            title={benchmarkTitle(segment.benchmark, stageBaseline?.solveCount)}>
            {signedTableSeconds(segment.benchmark?.deltaMs ?? null)}
          </td>}
          <td className="tps-cell" title={segment.executionTps !== null ? `纯执行 ${segment.executionTps.toFixed(2)} TPS` : undefined}>
            {formatTps(segment.tps, segment.tpsUpperBound, segment.imputedTps)}
          </td>
        </tr>);
        return rows;
      })}</tbody>
      <tfoot>
        <tr className="solve-duration"><th scope="row">分段合计</th><td>{timings.moves}</td>
          <td>{format(timings.observation)}</td>
          <td>{operation(timings.operation, timings.operationLowerBound, totalOpImputed)}</td>
          <td><strong>{format(totalTimeMs, timings.elapsedLowerBound, totalImputedMs)}</strong></td>
          {showBaseline && <td className={'delta-cell' + excessTone(stageBaseline?.deltaMs ?? null)}
            title={stageBaseline
              ? `对比近 ${stageBaseline.solveCount} 把同阶段/同局面均耗：实测 ${compactSeconds(stageBaseline.actualMs)} − 期望 ${compactSeconds(stageBaseline.expectedMs)} = ${signedCompactSeconds(stageBaseline.deltaMs)}`
              : undefined}>
            <strong>{signedTableSeconds(stageBaseline?.deltaMs ?? null)}</strong>
          </td>}
          <td className="tps-cell" title="总 TPS（总步数 ÷ 总时长）"><strong>{totalTps}</strong></td>
        </tr>
      </tfoot>
    </table>
    {incomplete && <p className="rhythm-caption">
      {timings.missingEndpoints.length > 0 && `第 ${timings.missingEndpoints.join('、')} 步由蓝牙补包恢复，缺少硬件时间戳。`}
      {timings.estimatedElapsed
        ? `已在实测下限 ${(timings.estimatedElapsed.baseMs / 1000).toFixed(2)} s 基础上填补 +${(timings.estimatedElapsed.addedMs / 1000).toFixed(2)} s（≈ 为估算值）。`
        : hasImputed ? '≈ 为按相邻硬件锚点填补的估算值。'
        : hasLowerBound ? '≥ 时长下限，≤ TPS 上限。' : !timings.missingEndpoints.length && '部分时间戳缺失。'}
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
  const { steps, labels, pauses, median, threshold, pauseShare, missing, personalBaseline } = analysis;
  const modelEnabled = personalBaseline?.enabled === true;
  const largest = steps.reduce((ms, step) =>
    Math.max(ms, step.interval?.ms ?? 0, step.expectation?.expectedMs ?? 0), 1);
  const selected = steps[at - 1];
  const describeGap = (step: typeof steps[number]) => step.number === 1 ? '首步前观察 ' + seconds(observationMs)
    : step.interval ? seconds(step.interval.ms) + ' · ' + clockLabel[step.interval.clock] : '缺测';
  const describeStep = (step: typeof steps[number]) => {
    const display = labels[step.number - 1] ?? step.move;
    const localTag = step.localMove && step.localMove !== step.move ? `（手系 ${step.localMove}）` : '';
    const exp = step.expectation;
    if (exp && step.interval) {
      return `第 ${step.number} 步 ${display}${localTag} · ${step.phase ?? '还原'} · ${compactSeconds(step.interval.ms)} · 均值 ${compactSeconds(exp.meanMs)} (${signedCompactSeconds(exp.meanDeltaMs)}) · 典型 ${compactSeconds(exp.expectedMs)} · P${Math.round(exp.percentile)}`;
    }
    return `第 ${step.number} 步 ${display}${localTag} · ${step.phase ?? '还原'} · ${describeGap(step)}${step.tps !== null ? ` · ${step.tps.toFixed(2)} TPS` : ''}`;
  };
  const phasesPresent = (['Cross', 'F2L', 'OLL', 'PLL', 'AUF'] as const).filter(p => steps.some(s => s.phase === p));

  return <section className="rhythm-block" aria-label="节奏波形">
    <div className="rhythm-head">
      <div className="rhythm-title-group">
        <h3>节奏波形</h3>
        {phasesPresent.length > 0 && <div className="waveform-legend" aria-label="CFOP 阶段配色">
          {phasesPresent.map(phase => <span key={phase}><i style={{ background: phaseColors[phase] }} />{phase}</span>)}
          {modelEnabled && <>
            <span className="legend-sep" aria-hidden="true" />
            <span title="超出个人条件 P90 的突发异常停顿"><i style={{ background: 'var(--signal)' }} />突发</span>
            <span title="高于个人 P50 典型耗时（≥40ms）的偏慢段"><i style={{ background: '#f59e0b' }} />偏慢</span>
          </>}
        </div>}
      </div>
      <div className="rhythm-pills">
        <span className="pill">中位 {seconds(median)}</span>
        {modelEnabled && personalBaseline ? (
          <span className={'pill ' + (pauses.length ? 'signal' : 'emerald')}
            title={`超出个人条件 P90 阈值的单步突发停顿：共 ${pauses.length} 处${pauseShare !== null ? `（占总时长 ${Math.round(pauseShare * 100)}%）` : ''}`}>
            突发卡顿 {pauses.length} 处
          </span>
        ) : <>
          <span className={'pill ' + (pauses.length ? 'signal' : 'emerald')}>
            停顿 {median === null ? '—' : `${pauses.length} 处${pauseShare !== null ? ` · ${Math.round(pauseShare * 100)}%` : ''}`}
          </span>
          <span className="muted" style={{ fontSize: 11.5 }}>≥ {seconds(threshold)}</span>
        </>}
      </div>
    </div>
    <div className="waveform-chart" role="group" aria-label="逐步间隔图">
      {steps.map(step => {
        const display = labels[step.number - 1] ?? step.move;
        const barColor = step.interval ? (step.phase ? phaseColors[step.phase] : '#475569') : undefined;
        const exp = step.expectation;
        const actual = step.interval?.ms ?? 0;
        const barHeight = Math.max(8, 100 * actual / largest) + '%';
        const hasOver = !!(exp && step.interval && exp.excessMs > 0);
        const baseRatio = hasOver && actual > 0 ? Math.max(0, Math.min(100, (exp!.expectedMs / actual) * 100)) : 100;
        const overRatio = hasOver ? Math.max(0, 100 - baseRatio) : 0;
        const overClass = step.pause ? 'is-spike' : (exp?.excessMs ?? 0) >= 40 ? 'is-drag' : 'is-mild';
        const title = exp && step.interval
          ? `第 ${step.number} 步 ${display}${step.localMove !== step.move ? `（手系 ${step.localMove}）` : ''}${step.phase ? ' · ' + step.phase : ''} · 实测 ${compactSeconds(step.interval.ms)} · 条件均值 ${compactSeconds(exp.meanMs)} (${signedCompactSeconds(exp.meanDeltaMs)}) · 典型 P50 ${compactSeconds(exp.expectedMs)} · P${Math.round(exp.percentile)} (${exp.samples}样本)`
          : `第 ${step.number} 步 ${display}${step.phase ? ' · ' + step.phase : ''} · ${describeGap(step)}${step.tps !== null ? ` · ${step.tps.toFixed(2)} TPS` : ''}`;
        return <button key={step.number} type="button"
          aria-pressed={at === step.number}
          aria-label={title}
          title={title}
          className={step.pause ? 'long-gap' : step.interval ? (hasOver && (exp?.excessMs ?? 0) >= 40 ? 'slow-gap' : '') : 'no-gap'}
          onClick={() => jump(step.number)}>
          {hasOver ? <span className="bar-stack" style={{ height: barHeight }}>
            <i className={'bar-over ' + overClass}
              style={{ height: overRatio + '%', ...(overClass === 'is-mild' && barColor ? { background: barColor } : undefined) }} />
            <i className="bar-base" style={{ height: baseRatio + '%', ...(barColor ? { background: barColor } : undefined) }} />
          </span> : <>
            <span style={{
              height: barHeight,
              ...(barColor ? { background: barColor } : undefined),
            }} />
            {exp && <i className="bar-expected" aria-hidden="true"
              style={{ bottom: Math.min(96, Math.max(6, 100 * exp.expectedMs / largest)) + '%' }} />}
          </>}
        </button>;
      })}
    </div>
    <p className="rhythm-caption waveform-caption">
      {selected ? describeStep(selected)
        : missing > 0 ? `${missing} 段缺测` : '\u00a0'}
      {selected && missing > 0 ? ` · ${missing} 段缺测` : ''}
    </p>
  </section>;
}

export function SolveDiagnostics({ analysis, at, selectedSegment, jump, replayCross, selectSegment, poseRecorded }:
  { analysis: ReturnType<typeof analyzeSolve>; at: number; selectedSegment?: string;
    jump: (at: number, slot?: Slot) => void; replayCross: (from: number) => void;
    selectSegment?: (segment: SolveSegment) => void; poseRecorded: boolean }) {
  const { steps, labels, segments, pairs, pauses, median, threshold, loops, pose, lookahead, f2lPauseAdvice, personalBaseline } = analysis;
  const modelEnabled = personalBaseline?.enabled === true;
  const rotations = new Map(pose.rotationDetails.map(rotation => [rotation.step, rotation]));
  const crossSeg = segments.find(s => s.label === 'Cross');
  const crossMoves = crossSeg ? crossSeg.to - crossSeg.from : 0;
  const crossMs = crossSeg ? (crossSeg.total ?? crossSeg.totalLowerBound ?? null) : null;
  const crossPauses = crossSeg ? pauses.filter(p => p.number > crossSeg.from && p.number <= crossSeg.to).length : 0;
  const crossLoops = crossSeg ? loops.filter(l => l.from >= crossSeg.from && l.to <= crossSeg.to).length : 0;
  const crossWeak = !!crossSeg && crossMoves > 0 && (
    crossMoves >= 9 || (crossMs !== null && crossMs >= 2500) || crossPauses > 0 || crossLoops > 0
  );
  // Last-layer recognition naturally takes ~0.5-0.8s; when the personal model is active,
  // boundary expectations already filter normal recognition against personal P90.
  const ollRecogMin = Math.max(800, threshold * 1.6);
  const pllRecogMin = Math.max(900, threshold * 1.8);
  const aufRecogMin = Math.max(600, threshold * 1.2);
  const dedupedPauses = pauses.filter(p => {
    if (p.phase === 'F2L') return f2lPauseAdvice.has(p.number);
    if (modelEnabled) return true;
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
  const pauseLoss = (step: typeof shownPauses[number]) =>
    modelEnabled ? Math.max(0, step.expectation?.meanDeltaMs ?? 0) : (step.interval?.ms ?? 0);

  // Consolidate OLL and PLL (+ AUF) into at most ONE problem card per stage,
  // and merge multiple lookahead pauses within the same F2L slot into ONE card.
  const llCards: {
    kind: 'll';
    stage: 'OLL' | 'PLL';
    loss: number;
    segment?: SolveSegment;
    pauses: typeof shownPauses;
    peakStep?: typeof shownPauses[number];
    recogMs: number;
    execMs: number;
    benchmarkDeltaMs: number | null;
    benchmarkExpectedMs: number | null;
    hasRegrip: boolean;
  }[] = [];
  const consumedPauseNums = new Set<number>();
  const consumedSlowLabels = new Set<string>();

  for (const stage of ['OLL', 'PLL'] as const) {
    const stageSeg = segments.find(seg => seg.label === stage);
    const aufSeg = stage === 'PLL' ? segments.find(seg => seg.label === 'AUF') : undefined;
    const stagePauses = shownPauses.filter(p =>
      stage === 'OLL' ? p.phase === 'OLL' : (p.phase === 'PLL' || p.phase === 'AUF'),
    );
    const bm = stageSeg?.benchmark ?? null;
    const aufDelta = aufSeg?.benchmark?.deltaMs ?? 0;
    const benchmarkDeltaMs = bm ? bm.deltaMs + aufDelta : null;
    const benchmarkExpectedMs = bm ? bm.expectedMs + (aufSeg?.benchmark?.expectedMs ?? 0) : null;
    const stageSlow = benchmarkDeltaMs !== null
      ? benchmarkDeltaMs >= 350
      : (modelEnabled && stageSeg && stageSeg.evaluatedSteps >= 3 && stageSeg.paceExcessMs !== null && stageSeg.paceExcessMs >= 250);
    if (!stagePauses.length && !stageSlow) continue;
    for (const p of stagePauses) consumedPauseNums.add(p.number);
    if (stageSeg) consumedSlowLabels.add(stageSeg.label);
    let recogMs = 0, execMs = 0, hasRegrip = false;
    let peakStep: typeof shownPauses[number] | undefined;
    let peakVal = -1;
    for (const p of stagePauses) {
      const val = pauseLoss(p);
      if (val > peakVal) { peakVal = val; peakStep = p; }
      const prevPhase = steps[p.number - 2]?.phase;
      const isRecog = p.phase !== 'AUF' && (p.role === 'boundary' || (!!prevPhase && prevPhase !== p.phase));
      if (isRecog) recogMs += val;
      else execMs += val;
      if (p.regrip) hasRegrip = true;
    }
    const stepSumLoss = recogMs + execMs;
    const loss = benchmarkDeltaMs !== null && benchmarkDeltaMs > 0
      ? Math.max(benchmarkDeltaMs, stepSumLoss)
      : Math.max(stepSumLoss, stageSeg?.paceExcessMs ?? 0);
    llCards.push({
      kind: 'll', stage, loss, segment: stageSeg, pauses: stagePauses, peakStep,
      recogMs, execMs, benchmarkDeltaMs, benchmarkExpectedMs, hasRegrip,
    });
  }

  // Merge multiple lookahead pauses belonging to the same F2L slot into one lookahead problem card.
  const f2lLookaheadGroups = new Map<Slot, typeof shownPauses>();
  for (const p of shownPauses) {
    if (consumedPauseNums.has(p.number)) continue;
    const adv = f2lPauseAdvice.get(p.number);
    if (adv && adv.kind === 'transition') {
      const list = f2lLookaheadGroups.get(adv.actualSlot);
      if (list) list.push(p);
      else f2lLookaheadGroups.set(adv.actualSlot, [p]);
    }
  }
  const mergedLookaheadCards: { kind: 'pause'; loss: number; step: typeof shownPauses[number]; mergedCount: number }[] = [];
  for (const group of f2lLookaheadGroups.values()) {
    if (group.length < 2) continue;
    for (const p of group) consumedPauseNums.add(p.number);
    const peak = group.reduce((a, b) => pauseLoss(b) > pauseLoss(a) ? b : a);
    const totalLoss = group.reduce((sum, p) => sum + pauseLoss(p), 0);
    mergedLookaheadCards.push({ kind: 'pause', loss: totalLoss, step: peak, mergedCount: group.length });
  }

  const remainingPauses = shownPauses.filter(p => !consumedPauseNums.has(p.number));
  const slowSegments = segments.filter(seg => {
    if (seg.to <= seg.from || seg.label === 'AUF' || consumedSlowLabels.has(seg.label)) return false;
    if (crossWeak && seg.label === 'Cross') return false;
    const hasPauseInSeg = remainingPauses.some(p => p.number > seg.from && p.number <= seg.to);
    if (seg.benchmark) return seg.benchmark.deltaMs >= 350 && !hasPauseInSeg;
    return modelEnabled && seg.evaluatedSteps >= 3 && seg.paceExcessMs !== null && seg.paceExcessMs >= 250;
  }).sort((a, b) => (b.benchmark?.deltaMs ?? b.paceExcessMs ?? 0) - (a.benchmark?.deltaMs ?? a.paceExcessMs ?? 0));
  type MainCard = { kind: 'pause'; loss: number; step: typeof shownPauses[number]; mergedCount?: number }
    | { kind: 'pace'; loss: number; segment: SolveSegment }
    | typeof llCards[number];
  const mainCards: MainCard[] = [
    ...llCards,
    ...mergedLookaheadCards,
    ...remainingPauses.map(step => ({ kind: 'pause' as const, loss: pauseLoss(step), step })),
    ...slowSegments.map(segment => ({ kind: 'pace' as const, loss: segment.benchmark?.deltaMs ?? segment.paceExcessMs ?? 0, segment })),
  ].sort((a, b) => b.loss - a.loss);
  const maxPauseMetric = Math.max(1, ...mainCards.map(card => card.loss));
  const shownLoops = [...loops].sort((a, b) => a.from - b.from);
  const totalMainCards = mainCards.length + (crossWeak ? 1 : 0);
  const hasRotations = poseRecorded && pose.rotationDetails.length > 0;
  const tabs = [
    ...(crossWeak || mainCards.length > 0
      ? [{ id: 'pauses' as const, label: crossWeak && !mainCards.length ? '十字' : `问题 ${mainCards.length}` }] : []),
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
      {mainCards.map(card => {
        if (card.kind === 'll') {
          const { stage, loss, segment, pauses: stagePauses, peakStep, recogMs, execMs, benchmarkDeltaMs, benchmarkExpectedMs, hasRegrip } = card;
          const barPct = Math.max(16, Math.round((loss / maxPauseMetric) * 100));
          const targetStep = peakStep ? peakStep.number - 1 : (segment?.from ?? 0);
          const active = selectedSegment === stage || (peakStep ? at === peakStep.number - 1 : false);
          const caseLabel = segment?.caseInfo?.label;
          const segMoves = segment ? segment.to - segment.from : 0;
          const refHtm = segment?.caseInfo?.refHtm ?? null;
          const badgeText = benchmarkDeltaMs !== null && benchmarkDeltaMs > 0
            ? `+${compactSeconds(benchmarkDeltaMs)}`
            : modelEnabled ? `+${compactSeconds(loss)}` : seconds(loss);
          return <button key={'ll-' + stage} type="button"
            className={'diag-item' + (active ? ' is-active' : '')}
            onClick={() => peakStep ? jump(targetStep) : (segment && selectSegment ? selectSegment(segment) : jump(targetStep))}>
            <div className="diag-top">
              <span className={'diag-badge ' + (stagePauses.length ? 'is-pause' : 'is-pace')}>{badgeText}</span>
              <b className="diag-stage">
                {stage}{caseLabel && !caseLabel.startsWith(stage) ? ` · ${caseLabel}` : caseLabel && caseLabel !== stage ? ` · ${caseLabel.replace(/^OLL\s*/, '#')}` : ''}
              </b>
              <span className="diag-jump" aria-hidden="true">↗</span>
            </div>
            <div className="diag-meta">
              {recogMs > 0 && <span className="diag-tag is-hid">认态偏久</span>}
              {(execMs > 0 || (benchmarkDeltaMs !== null && benchmarkDeltaMs >= 350)) && <span className="diag-tag is-pause-tag">
                {execMs > 0 ? '公式卡顿' : '公式偏慢'}
              </span>}
              {hasRegrip && <span className="diag-tag is-rot">含换握</span>}
              {refHtm !== null && segMoves >= refHtm + 2 && <span className="diag-tag is-hid">{segMoves}步(参考{refHtm})</span>}
            </div>
            <div className="diag-meta">
              {benchmarkExpectedMs !== null && segment?.total != null && <span className="mono">
                实测 {compactSeconds(segment.total)} · 均 {compactSeconds(benchmarkExpectedMs)}
              </span>}
              {peakStep && <span className="mono">#{peakStep.number} {labels[peakStep.number - 1] ?? peakStep.move}</span>}
              {stagePauses.length > 1 && <span className="diag-tag">{stagePauses.length} 处合并</span>}
            </div>
            <span className="diag-bar" aria-hidden="true"><i style={{ width: barPct + '%' }} /></span>
          </button>;
        }
        if (card.kind === 'pace') {
          const seg = card.segment;
          const paceMs = seg.benchmark?.deltaMs ?? seg.paceExcessMs ?? 0;
          const segSlot = seg.label.startsWith('F2L · ') ? seg.label.slice('F2L · '.length) as Slot : undefined;
          const barPct = Math.max(16, Math.round((paceMs / maxPauseMetric) * 100));
          const active = selectedSegment === seg.label;
          return <button key={'pace-' + seg.label} type="button"
            className={'diag-item is-pace' + (active ? ' is-active' : '')}
            onClick={() => selectSegment ? selectSegment(seg) : jump(seg.from, segSlot)}>
            <div className="diag-top">
              <span className="diag-badge is-pace">+{compactSeconds(paceMs)}</span>
              <b className="diag-stage">{seg.label}{segSlot && <FaceSwatches code={segSlot} />}</b>
              <span className="diag-jump" aria-hidden="true">↗</span>
            </div>
            <div className="diag-meta">
              <span className="diag-tag is-hid">整段偏慢</span>
              {seg.benchmark && <span className="mono">
                实测 {compactSeconds(seg.benchmark.expectedMs + seg.benchmark.deltaMs)} · 均 {compactSeconds(seg.benchmark.expectedMs)}
              </span>}
            </div>
            <div className="diag-meta">
              {seg.caseInfo?.refHtm != null && (seg.to - seg.from) >= seg.caseInfo.refHtm + 2 && <span className="diag-tag is-hid">
                {seg.to - seg.from}步(参考{seg.caseInfo.refHtm})
              </span>}
              {seg.tps !== null && <span className="mono">{seg.tps.toFixed(2)} TPS</span>}
            </div>
            <span className="diag-bar is-pace" aria-hidden="true"><i style={{ width: barPct + '%' }} /></span>
          </button>;
        }
        const { step, mergedCount } = card;
        const previous = steps[step.number - 2]?.phase;
        const advice = f2lPauseAdvice.get(step.number);
        const nextPair = advice ? { slot: advice.actualSlot } : (step.phase === 'F2L' ? pairs.find(pair => pair.to >= step.number) : undefined);
        const stageTag = nextPair ? `F2L · ${nextPair.slot}`
          : previous && previous !== step.phase ? `${previous} → ${step.phase}` : (step.phase ?? '还原');
        const pieces = !advice ? lookahead.get(step.number) : undefined;
        const rotation = rotations.get(step.number);
        const ms = step.interval!.ms;
        const exp = step.expectation;
        const barMetric = card.loss;
        const barPct = Math.max(16, Math.round((barMetric / maxPauseMetric) * 100));
        const active = at === step.number - 1;
        const rec = advice?.recommended;
        return <div key={'pause-' + step.number} role="button" tabIndex={0}
          className={'diag-item' + (active ? ' is-active' : '')}
          onClick={() => jump(step.number - 1, nextPair?.slot)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(step.number - 1, nextPair?.slot); } }}>
          <div className="diag-top">
            <span className="diag-badge is-pause">
              {mergedCount && mergedCount > 1 && modelEnabled ? `+${compactSeconds(card.loss)}` : seconds(ms)}
            </span>
            <b className="diag-stage">{stageTag}{nextPair && <FaceSwatches code={nextPair.slot} />}</b>
            <span className="diag-jump" aria-hidden="true">↗</span>
          </div>
          <div className="diag-meta">
            <span className="mono">#{step.number} {labels[step.number - 1] ?? step.move} 前</span>
            {mergedCount && mergedCount > 1 && <span className="diag-tag">{mergedCount} 处找块合并</span>}
            {exp && <span className="diag-tag is-excess"
              title={`条件均值 ${compactSeconds(exp.meanMs)} · 较快 P25 ${compactSeconds(exp.fastMs)} · 典型 P50 ${compactSeconds(exp.expectedMs)} · P90 ${compactSeconds(exp.p90Ms)}（P${Math.round(exp.percentile)}，${exp.samples} 样本）`}>
              均值 {compactSeconds(exp.meanMs)} · {signedCompactSeconds(exp.meanDeltaMs)}
            </span>}
            {advice ? <span className={'diag-tag' + (advice.kind === 'execution' ? ' is-hid' : '')}>
              {advice.kind === 'transition' ? '观察找块' : step.regrip ? '换手/换握' : '组内锁块'}
            </span> : (step.phase === 'OLL' || step.phase === 'PLL' || step.phase === 'AUF') ? <span className="diag-tag is-hid">
              {previous && previous !== step.phase ? '观察偏久' : step.regrip ? '换握卡顿' : '公式卡顿'}
            </span> : step.regrip ? <span className="diag-tag is-rot">
              换手/换握{exp?.prevLocalMove ? ` ${exp.prevLocalMove}→${exp.localMove}` : ''}
            </span> : exp?.role === 'intra' && exp.prevLocalMove && <span className="diag-tag">
              手系 {exp.prevLocalMove}→{exp.localMove}
            </span>}
            {rotation && <span className="diag-tag is-rot" title={`${rotation.fromGrip} → ${rotation.toGrip}`}>
              转体 {rotation.move}
            </span>}
            {!rotation && step.regrip && (advice || step.phase === 'OLL' || step.phase === 'PLL') && exp?.prevLocalMove && <span className="diag-tag is-rot"
              title={step.wristShiftDeg >= 35 ? `手腕调整约 ${Math.round(step.wristShiftDeg)}°` : '跨手/换握衔接'}>
              {exp.prevLocalMove}→{exp.localMove}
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
