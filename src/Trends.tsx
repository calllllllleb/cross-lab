// XuShuxi — interactive local trend dashboard with daily, session, and per-solve views + CFOP breakdown.
import { useEffect, useMemo, useRef, useState } from 'react';
import { frames } from './cube.ts';
import { Icon } from './Icons.tsx';
import { cfopPhaseColors, cfopRatioBuckets } from './Lab.tsx';
import { analyzeSolve } from './solveAnalysis.ts';
import { questionStart, type Input, type Result } from './training.ts';
import {
  dailyTrendPoints, fullSolves, sessionTrendPoints, trendMetrics, trendPoints,
  type TrendMetric,
} from './trends.ts';

type TrendView = 'day' | 'session' | 'solve';
type SeriesDef = { key: string; label: string; color: string; bold?: boolean };
type ChartPoint = {
  xLabel: string;
  title: string;
  subtitle: string;
  values: Record<string, number | null>;
  tooltipRows: { label: string; value: number | null }[];
  showDot?: boolean;
};

const daySeries: readonly SeriesDef[] = [
  { key: 'avg', label: '日均', color: '#e04f26', bold: true },
  { key: 'ao5', label: '日最佳 Ao5', color: '#2563eb', bold: true },
  { key: 'best', label: '日最佳', color: '#15803d', bold: false },
];

const sessionSeries: readonly SeriesDef[] = [
  { key: 'avg', label: '轮均', color: '#e04f26', bold: true },
  { key: 'ao5', label: '轮最佳 Ao5', color: '#2563eb', bold: true },
  { key: 'best', label: '轮最佳', color: '#15803d', bold: false },
];

const solveSeries: readonly SeriesDef[] = [
  { key: 'value', label: '单次', color: '#7c7a74', bold: false },
  { key: 'ao5', label: 'Ao5', color: '#e04f26', bold: true },
  { key: 'ao12', label: 'Ao12', color: '#2563eb', bold: true },
];

const inset = { left: 50, right: 18, top: 18, bottom: 34 };

function formatSessionSpan(startAt: number, endAt: number) {
  const s = new Date(startAt);
  const e = new Date(endAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const md = (d: Date) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const startDay = md(s), endDay = md(e);
  if (startAt === endAt || (startDay === endDay && hm(s) === hm(e))) return `${startDay} ${hm(s)}`;
  return startDay === endDay ? `${startDay} ${hm(s)}–${hm(e)}` : `${startDay} ${hm(s)} – ${endDay} ${hm(e)}`;
}

function TrendChart({ points, series, areaKey, selected, onSelect, metric, format, ariaLabel }:
  { points: ChartPoint[]; series: readonly SeriesDef[]; areaKey: string; selected: number;
    onSelect: (index: number) => void; metric: TrendMetric;
    format: (value: number | null | undefined) => string; ariaLabel: string }) {
  const surface = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ index: number; leftPct: number } | null>(null);
  const hoveredIndex = hover ? Math.min(points.length - 1, hover.index) : null;

  useEffect(() => {
    const canvas = surface.current!;
    const context = canvas.getContext('2d');
    if (!context) return;
    const values = points.flatMap(point => series.flatMap(({ key }) => {
      const v = point.values[key];
      return v === null || v === undefined ? [] : [v];
    }));
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height || !values.length) return;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * pixelRatio;
      canvas.height = height * pixelRatio;
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, width, height);

      const low = Math.min(...values);
      const high = Math.max(...values);
      const padding = Math.max((high - low) * 0.14, metric === 'moves' ? 1 : 0.12);
      const min = Math.max(0, low - padding);
      const max = high + padding;
      const plotWidth = width - inset.left - inset.right;
      const plotHeight = height - inset.top - inset.bottom;
      const x = (i: number) => inset.left + (points.length > 1 ? i / (points.length - 1) : 0.5) * plotWidth;
      const y = (value: number) => inset.top + (max - value) / (max - min) * plotHeight;

      context.font = '11px "JetBrains Mono", "SF Mono", Consolas, monospace';
      context.textAlign = 'right';
      context.textBaseline = 'middle';
      context.lineWidth = 1;
      for (let tick = 0; tick <= 4; tick++) {
        const value = min + (max - min) * tick / 4;
        const row = Math.round(y(value)) + 0.5;
        context.strokeStyle = 'rgba(20, 20, 19, 0.06)';
        context.beginPath();
        context.moveTo(inset.left, row);
        context.lineTo(width - inset.right, row);
        context.stroke();
        context.fillStyle = '#7c7a74';
        context.fillText(Number(value.toFixed(2)).toString(), inset.left - 9, row);
      }

      context.textAlign = 'center';
      context.fillStyle = '#7c7a74';
      const maxTicks = Math.max(2, Math.min(points.length, Math.floor(plotWidth / 76) + 1));
      const tickIndices = new Set<number>();
      if (points.length <= maxTicks) {
        for (let i = 0; i < points.length; i++) tickIndices.add(i);
      } else {
        for (let t = 0; t < maxTicks; t++) tickIndices.add(Math.round((t * (points.length - 1)) / (maxTicks - 1)));
      }
      for (const idx of tickIndices) {
        context.fillText(points[idx].xLabel, x(idx), height - 13);
      }

      const activeAreaKey = points.some(p => p.values[areaKey] != null) ? areaKey : series[0].key;
      const areaGradient = context.createLinearGradient(0, inset.top, 0, height - inset.bottom);
      areaGradient.addColorStop(0, activeAreaKey === 'value' ? 'rgba(124, 122, 116, 0.12)' : 'rgba(224, 79, 38, 0.13)');
      areaGradient.addColorStop(1, 'rgba(224, 79, 38, 0.0)');
      let segmentStart: number | null = null;
      const closeArea = (endIndex: number) => {
        if (segmentStart === null || endIndex <= segmentStart) return;
        context.lineTo(x(endIndex), height - inset.bottom);
        context.lineTo(x(segmentStart), height - inset.bottom);
        context.closePath();
        context.fillStyle = areaGradient;
        context.fill();
      };
      context.beginPath();
      points.forEach((point, i) => {
        const v = point.values[activeAreaKey];
        if (v === null || v === undefined) {
          if (segmentStart !== null) closeArea(i - 1);
          segmentStart = null;
          context.beginPath();
          return;
        }
        if (segmentStart === null) {
          segmentStart = i;
          context.moveTo(x(i), y(v));
        } else {
          context.lineTo(x(i), y(v));
        }
      });
      if (segmentStart !== null) closeArea(points.length - 1);

      context.strokeStyle = 'rgba(224, 79, 38, 0.35)';
      context.lineWidth = 1.25;
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(x(selected), inset.top);
      context.lineTo(x(selected), height - inset.bottom);
      context.stroke();
      context.setLineDash([]);

      if (hoveredIndex !== null && hoveredIndex !== selected) {
        context.strokeStyle = 'rgba(20, 20, 19, 0.22)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x(hoveredIndex), inset.top);
        context.lineTo(x(hoveredIndex), height - inset.bottom);
        context.stroke();
      }

      for (const { key, color, bold } of series) {
        context.strokeStyle = color;
        context.fillStyle = color;
        context.lineWidth = bold ? 2.35 : 1.65;
        context.lineJoin = 'round';
        context.lineCap = 'round';
        context.beginPath();
        let connected = false;
        points.forEach((point, i) => {
          const value = point.values[key];
          if (value === null || value === undefined) { connected = false; return; }
          if (connected) context.lineTo(x(i), y(value));
          else context.moveTo(x(i), y(value));
          connected = true;
        });
        context.stroke();
        points.forEach((point, i) => {
          const value = point.values[key];
          const active = i === selected || i === hoveredIndex;
          if (value === null || value === undefined) return;
          if (!active && !point.showDot && bold && i % 5 !== 0) return;
          context.beginPath();
          context.arc(x(i), y(value), active ? 4.8 : (point.showDot ? 3.2 : 2.5), 0, 2 * Math.PI);
          context.fill();
          if (active) {
            context.lineWidth = 2;
            context.strokeStyle = '#ffffff';
            context.stroke();
            context.strokeStyle = color;
          }
        });
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [points, series, areaKey, selected, hoveredIndex, metric]);

  function pointerToIndex(clientX: number, rect: DOMRect) {
    const plotWidth = Math.max(1, rect.width - inset.left - inset.right);
    const relative = (clientX - rect.left - inset.left) / plotWidth;
    const clamped = Math.max(0, Math.min(1, relative));
    const index = points.length > 1 ? Math.round(clamped * (points.length - 1)) : 0;
    return { index, leftPct: ((inset.left + (points.length > 1 ? index / (points.length - 1) : 0.5) * plotWidth) / rect.width) * 100 };
  }

  const hoveredPoint = hoveredIndex !== null ? points[hoveredIndex] : null;
  const flipTooltip = (hover?.leftPct ?? 0) > 66;

  return <div className="trend-chart-wrap">
    <canvas className="trend-chart" ref={surface} role="img"
      aria-label={ariaLabel}
      onPointerMove={event => setHover(pointerToIndex(event.clientX, event.currentTarget.getBoundingClientRect()))}
      onPointerLeave={() => setHover(null)}
      onClick={event => onSelect(pointerToIndex(event.clientX, event.currentTarget.getBoundingClientRect()).index)} />
    {hoveredPoint && hover && <div className="trend-tooltip" aria-hidden="true"
      style={flipTooltip ? { right: (100 - hover.leftPct + 2) + '%' } : { left: (hover.leftPct + 2) + '%' }}>
      <strong>{hoveredPoint.title}</strong>
      <small>{hoveredPoint.subtitle}</small>
      <div className="trend-tooltip-grid">
        {hoveredPoint.tooltipRows.map(row => <div key={row.label}>
          <span>{row.label}</span><b>{format(row.value)}</b>
        </div>)}
      </div>
    </div>}
  </div>;
}

type BreakdownStage = { key: 'Cross' | 'F2L' | 'OLL' | 'PLL'; avgMs: number | null; sharePct: number; color: string; count: number };
type TrendRecordCache = { tps: number | null; buckets: ReturnType<typeof cfopRatioBuckets> };
const trendRecordCache = new WeakMap<Result, TrendRecordCache>();
function cachedTrendRecord(record: Result): TrendRecordCache {
  let cached = trendRecordCache.get(record);
  if (!cached) {
    const analysis = analyzeSolve(record, frames(questionStart(record.question), record.moves.map(m => m.move)));
    cached = { tps: analysis.timings.tps, buckets: cfopRatioBuckets(analysis) };
    trendRecordCache.set(record, cached);
  }
  return cached;
}

export function Trends({ history, openReview, startPractice }:
  { history: Result[]; openReview: (record: Result) => void; startPractice: () => void }) {
  const [source, setSource] = useState<Input>(() => !fullSolves(history, 'gan').length && fullSolves(history, 'sim').length ? 'sim' : 'gan');
  const [view, setView] = useState<TrendView>('day');
  const [metric, setMetric] = useState<TrendMetric>('elapsed');
  const [dayLimit, setDayLimit] = useState(30);
  const [sessionLimit, setSessionLimit] = useState(30);
  const [solveLimit, setSolveLimit] = useState(30);
  const [selectedDayKey, selectDayKey] = useState('');
  const [selectedSessionId, selectSessionId] = useState('');
  const [selectedId, selectId] = useState('');

  const records = useMemo(() => fullSolves(history, source), [history, source]);
  const dayPoints = useMemo(() => view === 'day' ? dailyTrendPoints(records, metric, dayLimit) : [], [records, view, metric, dayLimit]);
  const sessionPoints = useMemo(() => view === 'session' ? sessionTrendPoints(records, metric, sessionLimit) : [], [records, view, metric, sessionLimit]);
  const solvePoints = useMemo(() => view === 'solve' ? trendPoints(records, metric, solveLimit) : [], [records, view, metric, solveLimit]);

  const unit = metric === 'moves' ? '步' : '秒';
  const format = (value: number | null | undefined) => value == null ? '—'
    : value.toFixed(metric === 'moves' && Number.isInteger(value) ? 0 : 2) + ' ' + unit;

  const isDay = view === 'day';
  const isSession = view === 'session';

  const dayIndex = dayPoints.findIndex(p => p.day === selectedDayKey);
  const selectedDayIdx = dayIndex < 0 ? Math.max(0, dayPoints.length - 1) : dayIndex;
  const selectedDay = dayPoints[selectedDayIdx];
  const latestDay = dayPoints.at(-1);

  const sessionIndex = sessionPoints.findIndex(p => p.id === selectedSessionId);
  const selectedSessionIdx = sessionIndex < 0 ? Math.max(0, sessionPoints.length - 1) : sessionIndex;
  const selectedSession = sessionPoints[selectedSessionIdx];
  const latestSession = sessionPoints.at(-1);

  const solveIndex = solvePoints.findIndex(p => p.record.id === selectedId);
  const selectedSolveIdx = solveIndex < 0 ? Math.max(0, solvePoints.length - 1) : solveIndex;
  const selectedSolve = solvePoints[selectedSolveIdx];
  const latestSolve = solvePoints.at(-1);

  const hasRecords = isDay ? !!latestDay : isSession ? !!latestSession : !!latestSolve;

  const groupedPoints = isDay ? dayPoints : isSession ? sessionPoints : null;
  const bestInRange = groupedPoints
    ? groupedPoints.reduce<number | null>((acc, p) => p.best === null ? acc : acc === null ? p.best : Math.min(acc, p.best), null)
    : solvePoints.reduce<number | null>((acc, p) => p.value === null ? acc : acc === null ? p.value : Math.min(acc, p.value), null);
  const bestAo5InRange = groupedPoints
    ? groupedPoints.reduce<number | null>((acc, p) => p.ao5 === null ? acc : acc === null ? p.ao5 : Math.min(acc, p.ao5), null)
    : null;
  const bestAo12InRange = groupedPoints
    ? groupedPoints.reduce<number | null>((acc, p) => p.ao12 === null ? acc : acc === null ? p.ao12 : Math.min(acc, p.ao12), null)
    : null;

  const kpis = isDay && latestDay ? ([
    [`${latestDay.label} 均值`, latestDay.avg],
    ['区间最佳', bestInRange],
    ['最佳 Ao5', bestAo5InRange],
    ['最佳 Ao12', bestAo12InRange],
  ] as const) : isSession && latestSession ? ([
    [`第 ${latestSession.number} 轮均值`, latestSession.avg],
    ['区间最佳', bestInRange],
    ['最佳 Ao5', bestAo5InRange],
    ['最佳 Ao12', bestAo12InRange],
  ] as const) : latestSolve ? ([
    ['最近一次', latestSolve.value],
    ['区间最佳', bestInRange],
    ['最近 Ao5', latestSolve.ao5],
    ['最近 Ao12', latestSolve.ao12],
  ] as const) : [];

  const chartPoints = useMemo<ChartPoint[]>(() => {
    if (isDay) {
      return dayPoints.map(p => ({
        xLabel: p.label,
        title: p.day,
        subtitle: `共 ${p.count} 次全还原`,
        values: { avg: p.avg, ao5: p.ao5, best: p.best },
        tooltipRows: [
          { label: '日均', value: p.avg },
          { label: '日最佳', value: p.best },
          { label: '日最佳 Ao5', value: p.ao5 },
          { label: '日最佳 Ao12', value: p.ao12 },
        ],
        showDot: true,
      }));
    }
    if (isSession) {
      return sessionPoints.map(p => ({
        xLabel: p.label,
        title: `第 ${p.number} 轮`,
        subtitle: `${formatSessionSpan(p.startAt, p.endAt)} · 共 ${p.count} 次`,
        values: { avg: p.avg, ao5: p.ao5, best: p.best },
        tooltipRows: [
          { label: '轮均', value: p.avg },
          { label: '轮最佳', value: p.best },
          { label: '轮最佳 Ao5', value: p.ao5 },
          { label: '轮最佳 Ao12', value: p.ao12 },
        ],
        showDot: true,
      }));
    }
    return solvePoints.map(p => ({
      xLabel: '#' + p.number,
      title: `第 ${p.number} 次`,
      subtitle: new Date(p.record.date).toLocaleString('zh-CN'),
      values: { value: p.value, ao5: p.ao5, ao12: p.ao12 },
      tooltipRows: [
        { label: '单次', value: p.value },
        { label: 'Ao5', value: p.ao5 },
        { label: 'Ao12', value: p.ao12 },
      ],
    }));
  }, [isDay, isSession, dayPoints, sessionPoints, solvePoints]);

  const breakdownRecords = useMemo(() => {
    if (isDay) return selectedDay?.records ?? [];
    if (isSession) return selectedSession?.records ?? [];
    return solvePoints.map(p => p.record);
  }, [isDay, isSession, selectedDay, selectedSession, solvePoints]);

  const breakdown = useMemo(() => {
    const totals: Record<'Cross' | 'F2L' | 'OLL' | 'PLL', { sum: number; count: number }> = {
      Cross: { sum: 0, count: 0 },
      F2L: { sum: 0, count: 0 },
      OLL: { sum: 0, count: 0 },
      PLL: { sum: 0, count: 0 },
    };
    let tpsSum = 0;
    let tpsCount = 0;
    for (const record of breakdownRecords) {
      const { tps, buckets } = cachedTrendRecord(record);
      if (tps !== null) {
        tpsSum += tps;
        tpsCount++;
      }
      for (const bucket of buckets) {
        if (bucket.label in totals) {
          const k = bucket.label as 'Cross' | 'F2L' | 'OLL' | 'PLL';
          totals[k].sum += bucket.ms;
          totals[k].count++;
        }
      }
    }
    const keys = ['Cross', 'F2L', 'OLL', 'PLL'] as const;
    const raw = keys.map(key => ({
      key,
      avgMs: totals[key].count ? totals[key].sum / totals[key].count : null,
      count: totals[key].count,
      color: cfopPhaseColors[key],
    }));
    const avgTotal = raw.reduce((s, item) => s + (item.avgMs ?? 0), 0);
    const stages: BreakdownStage[] = raw.map(item => ({
      ...item,
      sharePct: item.avgMs !== null && avgTotal > 0 ? Math.round((item.avgMs / avgTotal) * 100) : 0,
    }));
    return {
      stages,
      avgTps: tpsCount ? tpsSum / tpsCount : null,
      hasData: avgTotal > 0,
    };
  }, [breakdownRecords]);

  const activeSeries = isDay ? daySeries : isSession ? sessionSeries : solveSeries;
  const activeSelectedIdx = isDay ? selectedDayIdx : isSession ? selectedSessionIdx : selectedSolveIdx;
  const groupSolveTotal = groupedPoints ? groupedPoints.reduce((s, p) => s + p.count, 0) : 0;

  return <section className="trends-page" aria-label="全还原趋势">
    <header className="page-head">
      <h1>全还原趋势</h1>
      <div className="trends-head-controls">
        <div className="seg" role="group" aria-label="聚合维度">
          <button aria-pressed={isDay} onClick={() => setView('day')}>按天</button>
          <button aria-pressed={isSession} title="连续练习记为 1 轮（间隔超过 30 分钟自动切分）"
            onClick={() => setView('session')}>按轮</button>
          <button aria-pressed={view === 'solve'} onClick={() => setView('solve')}>单次</button>
        </div>
        <div className="seg" role="group" aria-label="成绩来源">
          <button aria-pressed={source === 'gan'} onClick={() => setSource('gan')}>GAN 实体</button>
          <button aria-pressed={source === 'sim'} onClick={() => setSource('sim')}>模拟</button>
        </div>
      </div>
    </header>

    {!hasRecords ? <div className="card empty-state">
      <Icon name="trend" size={28} />
      <b>{source === 'gan' ? '暂无 GAN 全还原记录' : '暂无模拟全还原记录'}</b>
      <button className="btn primary" onClick={startPractice}>开始练习</button>
    </div> : <>
      <dl className="kpi-strip">
        {kpis.map(([label, value]) => <div className="card kpi-card" key={label}><dt>{label}</dt><dd>{format(value)}</dd></div>)}
      </dl>

      <section className="card trend-plot">
        <div className="trend-plot-head">
          <h2>{trendMetrics[metric]} <small className="muted">· {unit}</small></h2>
          <div className="trend-filters">
            <select aria-label="统计指标" value={metric} onChange={event => setMetric(event.target.value as TrendMetric)}>
              {(Object.keys(trendMetrics) as TrendMetric[]).map(key => <option key={key} value={key}>{trendMetrics[key]}</option>)}
            </select>
            {isDay ? <select aria-label="天数范围" value={dayLimit} onChange={event => setDayLimit(Number(event.target.value))}>
              <option value="14">最近 14 天</option>
              <option value="30">最近 30 天</option>
              <option value="90">最近 90 天</option>
              <option value="Infinity">全部天数</option>
            </select> : isSession ? <select aria-label="轮次范围" value={sessionLimit} onChange={event => setSessionLimit(Number(event.target.value))}>
              <option value="15">最近 15 轮</option>
              <option value="30">最近 30 轮</option>
              <option value="Infinity">全部轮次</option>
            </select> : <select aria-label="记录范围" value={solveLimit} onChange={event => setSolveLimit(Number(event.target.value))}>
              <option value="30">最近 30 次</option>
              <option value="100">最近 100 次</option>
              <option value="Infinity">全部记录</option>
            </select>}
          </div>
        </div>
        <div className="trend-legend">
          {activeSeries.map(({ key, label, color }) =>
            <span key={key}><i style={{ background: color }} />{label}</span>)}
          <span className="trend-count" title={isSession ? '相邻两把间隔超过 30 分钟自动切分为新一轮练习' : undefined}>
            {isDay ? `${dayPoints.length} 天 · 共 ${groupSolveTotal} 次`
              : isSession ? `${sessionPoints.length} 轮 · 共 ${groupSolveTotal} 次`
              : `${solvePoints.length} / ${records.length} 次练习`}
          </span>
        </div>
        {bestInRange === null ? <p className="trend-empty muted">当前范围没有可用的{trendMetrics[metric]}数据。</p>
          : <TrendChart
              points={chartPoints}
              series={activeSeries}
              areaKey={groupedPoints ? 'avg' : 'ao5'}
              selected={activeSelectedIdx}
              metric={metric}
              format={format}
              ariaLabel={trendMetrics[metric] + (isDay ? '按天趋势，横轴为日期。可点击图表或用下方滑块定位。'
                : isSession ? '按练习轮次趋势，横轴为轮次编号。可点击图表或用下方滑块定位。'
                : '趋势，横轴为练习次数。可点击图表或用下方滑块定位。')}
              onSelect={idx => isDay ? selectDayKey(dayPoints[idx].day)
                : isSession ? selectSessionId(sessionPoints[idx].id)
                : selectId(solvePoints[idx].record.id)} />}
        {isDay && selectedDay ? <div className="trend-selected">
          <div>
            <strong>{selectedDay.day} · 日均 {format(selectedDay.avg)}</strong>
            <small>共 {selectedDay.count} 次 · 最佳 {format(selectedDay.best)} · 最佳 Ao5 {format(selectedDay.ao5)} · 最佳 Ao12 {format(selectedDay.ao12)}</small>
          </div>
          <input type="range" aria-label="选择趋势日期" min="0" max={Math.max(0, dayPoints.length - 1)} value={selectedDayIdx}
            disabled={dayPoints.length < 2} onChange={event => selectDayKey(dayPoints[Number(event.target.value)].day)} />
          <button className="btn secondary sm" onClick={() => openReview(selectedDay.bestRecord)}>查看当日最佳</button>
        </div> : isSession && selectedSession ? <div className="trend-selected">
          <div>
            <strong>第 {selectedSession.number} 轮 · 轮均 {format(selectedSession.avg)}</strong>
            <small>{formatSessionSpan(selectedSession.startAt, selectedSession.endAt)} · 共 {selectedSession.count} 次 · 最佳 {format(selectedSession.best)} · Ao5 {format(selectedSession.ao5)}</small>
          </div>
          <input type="range" aria-label="选择练习轮次" min="0" max={Math.max(0, sessionPoints.length - 1)} value={selectedSessionIdx}
            disabled={sessionPoints.length < 2} onChange={event => selectSessionId(sessionPoints[Number(event.target.value)].id)} />
          <button className="btn secondary sm" onClick={() => openReview(selectedSession.bestRecord)}>查看本轮最佳</button>
        </div> : selectedSolve && <div className="trend-selected">
          <div>
            <strong>第 {selectedSolve.number} 次 · {format(selectedSolve.value)}</strong>
            <small>{new Date(selectedSolve.record.date).toLocaleString('zh-CN')}</small>
          </div>
          <input type="range" aria-label="选择趋势记录" min="0" max={Math.max(0, solvePoints.length - 1)} value={selectedSolveIdx}
            disabled={solvePoints.length < 2} onChange={event => selectId(solvePoints[Number(event.target.value)].record.id)} />
          <button className="btn secondary sm" onClick={() => openReview(selectedSolve.record)}>查看复盘</button>
        </div>}
      </section>

      {breakdown.hasData && <section className="card cfop-breakdown" aria-label="CFOP 阶段平均拆解">
        <div className="review-card-head" style={{ marginBottom: 0 }}>
          <h2>CFOP 阶段平均{isDay && selectedDay ? ` · ${selectedDay.day}` : isSession && selectedSession ? ` · 第 ${selectedSession.number} 轮` : ''}</h2>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {isDay && selectedDay && <span className="pill">{selectedDay.count} 次</span>}
            {isSession && selectedSession && <span className="pill">{selectedSession.count} 次</span>}
            {breakdown.avgTps !== null && <span className="pill signal">平均 {breakdown.avgTps.toFixed(2)} TPS</span>}
          </div>
        </div>
        <div className="breakdown-grid">
          {breakdown.stages.map(stage => <button type="button" key={stage.key} className="breakdown-tile"
            style={{ textAlign: 'left', borderColor: metric === stage.key ? stage.color : undefined }}
            onClick={() => setMetric(stage.key)}>
            <div className="breakdown-tile-head">
              <span>{stage.key}</span>
              <span className="mono">{stage.sharePct}%</span>
            </div>
            <strong>{stage.avgMs === null ? '—' : (stage.avgMs / 1000).toFixed(2) + ' 秒'}</strong>
            <div className="breakdown-tile-bar"><i style={{ width: stage.sharePct + '%', background: stage.color }} /></div>
          </button>)}
        </div>
      </section>}
    </>}
  </section>;
}
