// XuShuxi — interactive dynamic Trends studio: volatility band + brush (vs overall avg), 2D quadrant scatter, and CFOP stacked evolution.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icons.tsx';
import { cfopPhaseColors, type HistoryEntry, type HistoryPointer } from './historySummary.ts';
import type { Slot } from './cube.ts';
import type { Input } from './training.ts';
import {
  buildCfopStackedSeries, buildTrendSolveSeries, summarizeTrendRange,
  type TrendSolvePoint as Point,
} from './trendAnalytics.ts';
import { sessionTrendPoints } from './trends.ts';
type TrendSolvePoint = Point<HistoryEntry>;

type TrendTab = 'band' | 'scatter' | 'cfop';
type ScatterMode = 'htm-tps' | 'pause-tps';
type CfopFilter = 'ALL' | 'Cross' | 'F2L' | 'OLL' | 'PLL';

const MONO_FONT = '11px "JetBrains Mono", "SF Mono", Consolas, monospace';
const SANS_FONT = '500 11px "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
const BAND_INSET = { left: 50, right: 18, top: 28, bottom: 32 };
const SCATTER_INSET = { left: 48, right: 20, top: 20, bottom: 36 };
const CFOP_INSET = { left: 48, right: 18, top: 18, bottom: 32 };

const fmtSec = (ms: number | null | undefined) => ms == null ? '—' : `${(ms / 1000).toFixed(2)}s`;
const fmtSecSpaced = (ms: number | null | undefined) => ms == null ? '—' : `${(ms / 1000).toFixed(2)} 秒`;
const fmtSigned = (ms: number | null | undefined) =>
  ms == null ? '—' : `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(2)}s`;

function quantile(values: readonly number[], q: number) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = (s.length - 1) * q;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

function aoNAt(values: readonly number[], n: number, endIdx: number): number | null {
  if (endIdx < n - 1) return null;
  const trim = Math.ceil(n * 0.05);
  const slice = values.slice(endIdx - n + 1, endIdx + 1).sort((a, b) => a - b);
  let sum = 0;
  for (let i = trim; i < n - trim; i++) sum += slice[i];
  return sum / (n - trim * 2);
}

function hexAlpha(hex: string, alpha: number) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  opts: { align?: 'left' | 'right' | 'center'; bg: string; fg: string; border?: string },
) {
  ctx.save();
  ctx.font = MONO_FONT;
  const metrics = ctx.measureText(text);
  const padX = 7;
  const bh = 18;
  const bw = metrics.width + padX * 2;
  const bx = opts.align === 'right' ? x - bw : opts.align === 'center' ? x - bw / 2 : x;
  const by = y - bh / 2;
  const r = 6;

  ctx.beginPath();
  ctx.moveTo(bx + r, by);
  ctx.arcTo(bx + bw, by, bx + bw, by + bh, r);
  ctx.arcTo(bx + bw, by + bh, bx, by + bh, r);
  ctx.arcTo(bx, by + bh, bx, by, r);
  ctx.arcTo(bx, by, bx + bw, by, r);
  ctx.closePath();
  ctx.fillStyle = opts.bg;
  ctx.fill();
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = opts.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + padX, y + 0.5);
  ctx.restore();
}

export function InteractiveTrends({
  history,
  openReview,
  startPractice,
  startF2lOriginDrill,
}: {
  history: HistoryEntry[];
  openReview: (record: HistoryPointer) => void;
  startPractice: () => void;
  startF2lOriginDrill?: (record: HistoryPointer, slot?: Slot, mode?: 'technique' | 'transition') => void;
}) {
  const [source, setSource] = useState<Input>(() =>
    buildTrendSolveSeries(history, 'gan').length ? 'gan' : buildTrendSolveSeries(history, 'sim').length ? 'sim' : 'gan',
  );
  const [view, setView] = useState<TrendTab>('band');
  const [rangeLimit, setRangeLimit] = useState(120);
  const [showMedianBand, setShowMedianBand] = useState(true);
  const [showAo5, setShowAo5] = useState(false);
  const [showAo12, setShowAo12] = useState(true);
  const [showAo100, setShowAo100] = useState(true);
  const [comparePrevWindow, setComparePrevWindow] = useState(false);
  const [scatterMode, setScatterMode] = useState<ScatterMode>('htm-tps');
  const [cfopGroupMode, setCfopGroupMode] = useState<'session' | 'day'>('session');
  const [cfopFilter, setCfopFilter] = useState<CfopFilter>('ALL');

  const allPoints = useMemo(() => buildTrendSolveSeries(history, source), [history, source]);
  const overallStats = useMemo(() => summarizeTrendRange(allPoints), [allPoints]);

  // Compute full-history WCA rolling Ao5 / Ao12 / Ao100 once so sliced windows stay continuous from the left edge!
  const fullAoData = useMemo(() => {
    const msVals = allPoints.map(p => p.elapsedMs);
    const secVals = msVals.map(v => v / 1000);
    const ao5: (number | null)[] = [];
    const ao12: (number | null)[] = [];
    const ao100: (number | null)[] = [];
    let bestSingle = Infinity;
    let bestAo5: number | null = null;
    let bestAo12: number | null = null;
    let bestAo100: number | null = null;
    for (let i = 0; i < msVals.length; i++) {
      if (msVals[i] < bestSingle) bestSingle = msVals[i];
      const a5 = aoNAt(secVals, 5, i);
      const a12 = aoNAt(secVals, 12, i);
      const a100 = aoNAt(secVals, 100, i);
      ao5.push(a5);
      ao12.push(a12);
      ao100.push(a100);
      if (a5 !== null && (bestAo5 === null || a5 * 1000 < bestAo5)) bestAo5 = a5 * 1000;
      if (a12 !== null && (bestAo12 === null || a12 * 1000 < bestAo12)) bestAo12 = a12 * 1000;
      if (a100 !== null && (bestAo100 === null || a100 * 1000 < bestAo100)) bestAo100 = a100 * 1000;
    }
    return {
      ao5,
      ao12,
      ao100,
      bestSingleMs: Number.isFinite(bestSingle) ? bestSingle : null,
      bestAo5Ms: bestAo5,
      bestAo12Ms: bestAo12,
      bestAo100Ms: bestAo100,
      latestAo5Sec: ao5.at(-1) ?? null,
      latestAo12Sec: ao12.at(-1) ?? null,
      latestAo100Sec: ao100.at(-1) ?? null,
    };
  }, [allPoints]);

  // Classic Studio Top KPIs (全量均值 / 历史最佳 / 最佳 Ao5 / 最佳 Ao12 / 最佳 Ao100)
  const heroKpis = useMemo(() => {
    if (!allPoints.length) return null;
    return {
      avgMs: overallStats?.avgMs ?? null,
      bestSingleMs: fullAoData.bestSingleMs,
      bestAo5Ms: fullAoData.bestAo5Ms,
      bestAo12Ms: fullAoData.bestAo12Ms,
      bestAo100Ms: fullAoData.bestAo100Ms,
    };
  }, [allPoints.length, overallStats, fullAoData]);

  const visibleStart = rangeLimit === Infinity ? 0 : Math.max(0, allPoints.length - rangeLimit);
  const visiblePoints = useMemo(
    () => visibleStart === 0 ? allPoints : allPoints.slice(visibleStart),
    [allPoints, visibleStart],
  );
  const visibleStats = useMemo(() => summarizeTrendRange(visiblePoints), [visiblePoints]);

  // Precomputed rolling band + full-history continuous Ao5/Ao12/Ao100 arrays for View A
  const bandSeries = useMemo(() => {
    const vals = visiblePoints.map(p => p.elapsedMs / 1000);
    const n = vals.length;
    const winSize = Math.max(7, Math.min(15, Math.round(n / 10)));
    const p25: number[] = [];
    const p50: number[] = [];
    const p75: number[] = [];
    for (let i = 0; i < n; i++) {
      const win = vals.slice(Math.max(0, i - winSize + 1), i + 1);
      p25.push(quantile(win, 0.25));
      p50.push(quantile(win, 0.5));
      p75.push(quantile(win, 0.75));
    }
    return {
      vals,
      p25,
      p50,
      p75,
      ao5: fullAoData.ao5.slice(visibleStart),
      ao12: fullAoData.ao12.slice(visibleStart),
      ao100: fullAoData.ao100.slice(visibleStart),
    };
  }, [visiblePoints, fullAoData, visibleStart]);

  // Continuous brush range inside visiblePoints [lo, hi] (float while dragging, integer when settled).
  const [brush, setBrush] = useState<{ lo: number; hi: number } | null>(null);
  const [brushDragging, setBrushDragging] = useState(false);
  const [brushZone, setBrushZone] = useState<'new' | 'move' | 'resize-lo' | 'resize-hi'>('new');
  const [clickedIdx, setClickedIdx] = useState<number | null>(null);
  const [bandHover, setBandHover] = useState<{ index: number; leftPct: number } | null>(null);
  const [pickedScatterId, setPickedScatterId] = useState<string | null>(null);
  const [scatterHover, setScatterHover] = useState<{ point: TrendSolvePoint; leftPct: number } | null>(null);
  const [cfopHover, setCfopHover] = useState<{ index: number; leftPct: number } | null>(null);

  useEffect(() => {
    setBrush(null);
    setClickedIdx(null);
    setBandHover(null);
  }, [visiblePoints.length, source, rangeLimit]);

  // Continuous visual range ONLY when the user has brushed a sub-range (null = full range, clean unobstructed chart).
  const visualBrush = useMemo(() => {
    if (!brush || !visiblePoints.length) return null;
    const maxI = visiblePoints.length - 1;
    return {
      lo: Math.max(0, Math.min(maxI, Math.min(brush.lo, brush.hi))),
      hi: Math.max(0, Math.min(maxI, Math.max(brush.lo, brush.hi))),
    };
  }, [brush, visiblePoints.length]);

  // Integer range when brushed (null = full visible range)
  const activeBrush = useMemo(() => {
    if (!visualBrush || !visiblePoints.length) return null;
    const maxI = visiblePoints.length - 1;
    return {
      lo: Math.max(0, Math.min(maxI, Math.round(visualBrush.lo))),
      hi: Math.max(0, Math.min(maxI, Math.round(visualBrush.hi))),
    };
  }, [visualBrush, visiblePoints.length]);

  const selectedSlice = useMemo(
    () => activeBrush ? visiblePoints.slice(activeBrush.lo, activeBrush.hi + 1) : visiblePoints,
    [visiblePoints, activeBrush],
  );
  const selectedStats = useMemo(() => summarizeTrendRange(selectedSlice), [selectedSlice]);

  const prevSlice = useMemo(() => {
    if (!selectedSlice.length) return [];
    const globalLo = (activeBrush ? visiblePoints[activeBrush.lo]?.index : visiblePoints[0]?.index) ?? 0;
    return allPoints.slice(Math.max(0, globalLo - selectedSlice.length), globalLo);
  }, [activeBrush, selectedSlice.length, visiblePoints, allPoints]);
  const prevStats = useMemo(() => prevSlice.length >= 5 ? summarizeTrendRange(prevSlice) : null, [prevSlice]);

  const refStats = comparePrevWindow ? prevStats : overallStats;
  const refLabel = comparePrevWindow ? `前 ${prevSlice.length} 把` : `全量均线 (${allPoints.length} 把)`;

  const latestSessionIds = useMemo(() => {
    if (!allPoints.length) return new Set<string>();
    const sessions = sessionTrendPoints(allPoints.map(p => p.record), 'elapsed', 1);
    const latest = sessions.at(-1);
    if (latest && latest.records.length >= 3) return new Set(latest.records.map(r => r.id));
    return new Set(allPoints.slice(-Math.min(30, allPoints.length)).map(p => p.record.id));
  }, [allPoints]);

  const cfopSeries = useMemo(
    () => buildCfopStackedSeries(allPoints, cfopGroupMode, 18),
    [allPoints, cfopGroupMode],
  );

  // ---------- View A Canvas: Volatility Band + Drag Brush + Overall Mean Baseline ----------
  const bandCanvasRef = useRef<HTMLCanvasElement>(null);
  const bandDragRef = useRef<{
    active: boolean;
    mode: 'new' | 'move' | 'resize-lo' | 'resize-hi';
    anchorFloat: number;
    startClientX: number;
    initLo: number;
    initHi: number;
    curLo: number;
    curHi: number;
    moved: boolean;
  }>({
    active: false, mode: 'new', anchorFloat: 0, startClientX: 0,
    initLo: 0, initHi: 0, curLo: 0, curHi: 0, moved: false,
  });
  const hoveredBandIdx = bandHover ? Math.min(visiblePoints.length - 1, bandHover.index) : null;
  const activeBrushLo = activeBrush?.lo ?? 0;
  const activeBrushHi = activeBrush?.hi ?? Math.max(0, visiblePoints.length - 1);

  useEffect(() => {
    if (view !== 'band' || !visiblePoints.length) return;
    const canvas = bandCanvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { vals, p25, p50, p75, ao5, ao12, ao100 } = bandSeries;
      const n = visiblePoints.length;
      const p03 = quantile(vals, 0.03);
      const p97 = quantile(vals, 0.97);
      const minY = Math.max(0, Math.floor((p03 - 0.7) * 2) / 2);
      const maxY = Math.max(minY + 2.5, Math.ceil((p97 + 0.9) * 2) / 2);
      const plotW = w - BAND_INSET.left - BAND_INSET.right;
      const plotH = h - BAND_INSET.top - BAND_INSET.bottom;
      const xOf = (i: number) => BAND_INSET.left + (n > 1 ? i / (n - 1) : 0.5) * plotW;
      const yOf = (sec: number) => BAND_INSET.top + (1 - (Math.min(maxY, Math.max(minY, sec)) - minY) / (maxY - minY)) * plotH;

      // Pixel-snapped horizontal grid & right-aligned JetBrains Mono Y ticks
      ctx.font = MONO_FONT;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;
      for (let tick = 0; tick <= 4; tick++) {
        const yv = minY + ((maxY - minY) * tick) / 4;
        const row = Math.round(yOf(yv)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.06)';
        ctx.beginPath();
        ctx.moveTo(BAND_INSET.left, row);
        ctx.lineTo(w - BAND_INSET.right, row);
        ctx.stroke();
        ctx.fillStyle = '#7c7a74';
        ctx.fillText(Number(yv.toFixed(1)).toString(), BAND_INSET.left - 9, row);
      }

      // Centered X-axis labels with studio tick spacing
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#7c7a74';
      const maxTicks = Math.max(2, Math.min(n, Math.floor(plotW / 80) + 1));
      const tickSet = new Set<number>();
      if (n <= maxTicks) {
        for (let i = 0; i < n; i++) tickSet.add(i);
      } else {
        for (let t = 0; t < maxTicks; t++) tickSet.add(Math.round((t * (n - 1)) / (maxTicks - 1)));
      }
      for (const idx of tickSet) {
        ctx.fillText(`#${visiblePoints[idx].number}`, xOf(idx), h - 10);
      }

      // Optional rolling median area gradient + P25–P75 stability ribbon
      if (showMedianBand) {
        const areaGrad = ctx.createLinearGradient(0, BAND_INSET.top, 0, BAND_INSET.top + plotH);
        areaGrad.addColorStop(0, 'rgba(224, 79, 38, 0.11)');
        areaGrad.addColorStop(1, 'rgba(224, 79, 38, 0.0)');
        ctx.beginPath();
        p50.forEach((v, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(v)) : ctx.lineTo(xOf(i), yOf(v)));
        ctx.lineTo(xOf(n - 1), BAND_INSET.top + plotH);
        ctx.lineTo(xOf(0), BAND_INSET.top + plotH);
        ctx.closePath();
        ctx.fillStyle = areaGrad;
        ctx.fill();

        ctx.fillStyle = 'rgba(224, 79, 38, 0.10)';
        ctx.beginPath();
        p75.forEach((v, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(v)) : ctx.lineTo(xOf(i), yOf(v)));
        for (let i = p25.length - 1; i >= 0; i--) ctx.lineTo(xOf(i), yOf(p25[i]));
        ctx.closePath();
        ctx.fill();
      }

      // Overall personal mean horizontal reference baseline
      if (overallStats) {
        const avgSec = overallStats.avgMs / 1000;
        if (avgSec >= minY && avgSec <= maxY) {
          const ay = Math.round(yOf(avgSec)) + 0.5;
          ctx.save();
          ctx.strokeStyle = 'rgba(21, 128, 61, 0.55)';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(BAND_INSET.left, ay);
          ctx.lineTo(w - BAND_INSET.right, ay);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
          drawBadge(ctx, w - BAND_INSET.right - 2, ay, `总均 ${avgSec.toFixed(2)}s`, {
            align: 'right',
            bg: 'rgba(255, 255, 255, 0.92)',
            fg: '#15803d',
            border: 'rgba(21, 128, 61, 0.28)',
          });
        }
      }

      // Hover / clicked vertical crosshairs
      if (clickedIdx !== null && clickedIdx < n) {
        const cx = Math.round(xOf(clickedIdx)) + 0.5;
        ctx.strokeStyle = 'rgba(224, 79, 38, 0.35)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(cx, BAND_INSET.top);
        ctx.lineTo(cx, BAND_INSET.top + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (hoveredBandIdx !== null && hoveredBandIdx !== clickedIdx) {
        const hx = Math.round(xOf(hoveredBandIdx)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.20)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, BAND_INSET.top);
        ctx.lineTo(hx, BAND_INSET.top + plotH);
        ctx.stroke();
      }

      // Individual solve scatter dots
      visiblePoints.forEach((pt, i) => {
        const inSel = i >= activeBrushLo && i <= activeBrushHi;
        const active = i === clickedIdx || i === hoveredBandIdx;
        if (active) return; // drawn on top after curves
        ctx.fillStyle = inSel ? '#e04f26' : '#a8a69e';
        ctx.globalAlpha = inSel ? 0.62 : 0.30;
        ctx.beginPath();
        ctx.arc(xOf(i), yOf(pt.elapsedMs / 1000), inSel ? 2.45 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;

      // Helper to stroke optional Ao curve
      const strokeSeries = (arr: readonly (number | null)[], color: string, width: number, dash: number[] = []) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < n; i++) {
          const v = arr[i];
          if (v === null) { started = false; continue; }
          if (!started) { ctx.moveTo(xOf(i), yOf(v)); started = true; }
          else ctx.lineTo(xOf(i), yOf(v));
        }
        ctx.stroke();
        ctx.restore();
      };

      // Optional Ao5 curve (amber, subtle thin)
      if (showAo5) strokeSeries(ao5, '#d97706', 1.45);
      // Optional Ao12 curve (cobalt dashed)
      if (showAo12) strokeSeries(ao12, '#2563eb', 1.7, [5, 3]);

      // Optional rolling median primary curve
      if (showMedianBand) {
        ctx.strokeStyle = '#e04f26';
        ctx.lineWidth = 2.15;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        p50.forEach((v, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(v)) : ctx.lineTo(xOf(i), yOf(v)));
        ctx.stroke();
      }

      // Optional Ao100 curve (violet bold smooth long-term trend on top)
      if (showAo100) strokeSeries(ao100, '#7c3aed', 2.45);

      // White-ringed active/hovered markers on top (Trends.tsx signature finish)
      const drawDot = (px: number, py: number, r: number, fill: string) => {
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 1.9;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      };
      const drawActiveMarker = (idx: number, isSelected: boolean) => {
        const px = xOf(idx);
        if (showMedianBand) drawDot(px, yOf(p50[idx]), 4.3, '#e04f26');
        if (showAo5 && ao5[idx] !== null) drawDot(px, yOf(ao5[idx]!), 3.6, '#d97706');
        if (showAo12 && ao12[idx] !== null) drawDot(px, yOf(ao12[idx]!), 3.8, '#2563eb');
        if (showAo100 && ao100[idx] !== null) drawDot(px, yOf(ao100[idx]!), 4.4, '#7c3aed');
        drawDot(px, yOf(visiblePoints[idx].elapsedMs / 1000), isSelected ? 5.2 : 4.6, '#141413');
      };
      if (hoveredBandIdx !== null && hoveredBandIdx !== clickedIdx) drawActiveMarker(hoveredBandIdx, false);
      if (clickedIdx !== null && clickedIdx < n) drawActiveMarker(clickedIdx, true);
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [view, visiblePoints, bandSeries, activeBrushLo, activeBrushHi, overallStats, showMedianBand, showAo5, showAo12, showAo100, clickedIdx, hoveredBandIdx]);

  function bandPointerInfo(clientX: number, rect: DOMRect) {
    const plotW = Math.max(1, rect.width - BAND_INSET.left - BAND_INSET.right);
    const localX = clientX - rect.left;
    const rel = Math.max(0, Math.min(1, (localX - BAND_INSET.left) / plotW));
    const n = visiblePoints.length;
    const floatIdx = n > 1 ? rel * (n - 1) : 0;
    const index = Math.round(floatIdx);
    const px = BAND_INSET.left + (n > 1 ? index / (n - 1) : 0.5) * plotW;
    return { index, floatIdx, localX, plotW, leftPct: (px / rect.width) * 100 };
  }

  function detectBrushZone(localX: number, plotW: number): 'new' | 'move' | 'resize-lo' | 'resize-hi' {
    if (!visualBrush || visiblePoints.length <= 1) return 'new';
    const maxI = visiblePoints.length - 1;
    const pxLo = BAND_INSET.left + (visualBrush.lo / maxI) * plotW;
    const pxHi = BAND_INSET.left + (visualBrush.hi / maxI) * plotW;
    const handleR = Math.min(12, Math.max(6, (pxHi - pxLo) * 0.3));
    if (Math.abs(localX - pxLo) <= handleR) return 'resize-lo';
    if (Math.abs(localX - pxHi) <= handleR) return 'resize-hi';
    if (localX > pxLo && localX < pxHi) return 'move';
    return 'new';
  }

  function applyQuickSpan(spanCount: number | 'all') {
    if (!visiblePoints.length) return;
    if (spanCount === 'all' || spanCount >= visiblePoints.length) {
      setBrush(null);
    } else {
      setBrush({ lo: Math.max(0, visiblePoints.length - spanCount), hi: visiblePoints.length - 1 });
    }
    setClickedIdx(null);
  }

  // ---------- View B Canvas: 2D Quadrant Scatter ----------
  const scatterCanvasRef = useRef<HTMLCanvasElement>(null);
  const scatterCoordsRef = useRef<{ point: TrendSolvePoint; px: number; py: number; leftPct: number }[]>([]);
  const scatterPool = useMemo(() => allPoints.slice(-240), [allPoints]);

  const pickedScatterPoint = useMemo(() => {
    if (!scatterPool.length) return null;
    if (pickedScatterId) {
      const found = scatterPool.find(p => p.record.id === pickedScatterId);
      if (found) return found;
    }
    return scatterPool.at(-1) ?? null;
  }, [scatterPool, pickedScatterId]);

  useEffect(() => {
    if (view !== 'scatter' || !scatterPool.length) return;
    const canvas = scatterCanvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const isHtm = scatterMode === 'htm-tps';
      const xs = scatterPool.map(p => isHtm ? p.htm : p.longPauseMs / 1000);
      const ys = scatterPool.map(p => isHtm ? p.tps : (p.pureTps ?? p.tps));
      const minX = Math.max(0, Math.floor(quantile(xs, 0.02) - (isHtm ? 3 : 0.25)));
      const maxX = Math.max(minX + (isHtm ? 12 : 2), Math.ceil(quantile(xs, 0.98) + (isHtm ? 3 : 0.35)));
      const minY = Math.max(0, Math.floor((quantile(ys, 0.02) - 0.5) * 2) / 2);
      const maxY = Math.max(minY + 2, Math.ceil((quantile(ys, 0.98) + 0.6) * 2) / 2);
      const plotW = w - SCATTER_INSET.left - SCATTER_INSET.right;
      const plotH = h - SCATTER_INSET.top - SCATTER_INSET.bottom;
      const xOf = (v: number) => SCATTER_INSET.left + ((Math.min(maxX, Math.max(minX, v)) - minX) / (maxX - minX)) * plotW;
      const yOf = (v: number) => SCATTER_INSET.top + (1 - (Math.min(maxY, Math.max(minY, v)) - minY) / (maxY - minY)) * plotH;

      // Grid lines (Y + light X)
      ctx.font = MONO_FONT;
      ctx.lineWidth = 1;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const yv = minY + (i / 4) * (maxY - minY);
        const row = Math.round(yOf(yv)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.06)';
        ctx.beginPath();
        ctx.moveTo(SCATTER_INSET.left, row);
        ctx.lineTo(w - SCATTER_INSET.right, row);
        ctx.stroke();
        ctx.fillStyle = '#7c7a74';
        ctx.fillText(yv.toFixed(1), SCATTER_INSET.left - 9, row);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (let i = 0; i <= 4; i++) {
        const xv = minX + (i / 4) * (maxX - minX);
        const col = Math.round(xOf(xv)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.04)';
        ctx.beginPath();
        ctx.moveTo(col, SCATTER_INSET.top);
        ctx.lineTo(col, SCATTER_INSET.top + plotH);
        ctx.stroke();
        ctx.fillStyle = '#7c7a74';
        ctx.fillText(isHtm ? `${Math.round(xv)}` : `${xv.toFixed(1)}s`, col, h - 18);
      }
      ctx.font = SANS_FONT;
      ctx.fillStyle = '#9c9a93';
      ctx.fillText(isHtm ? '总步数 (HTM)' : '每把长间隔累计 (≥350ms)', SCATTER_INSET.left + plotW / 2, h - 4);

      if (isHtm) {
        const baseSec = Math.round((overallStats?.medianMs ?? 11500) / 1000);
        const contours = [baseSec - 2, baseSec, baseSec + 2].filter(s => s >= 5);
        ctx.save();
        ctx.strokeStyle = 'rgba(124, 122, 116, 0.34)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        for (const sec of contours) {
          ctx.beginPath();
          let started = false;
          let lx = 0, ly = 0;
          for (let htm = minX; htm <= maxX; htm += 0.5) {
            const tps = htm / sec;
            if (tps >= minY && tps <= maxY) {
              const px = xOf(htm), py = yOf(tps);
              if (!started) { ctx.moveTo(px, py); started = true; }
              else ctx.lineTo(px, py);
              lx = px; ly = py;
            }
          }
          ctx.stroke();
          if (started) {
            drawBadge(ctx, Math.min(w - SCATTER_INSET.right - 2, lx), Math.max(SCATTER_INSET.top + 11, ly), `${sec}s`, {
              align: 'right',
              bg: 'rgba(255, 255, 255, 0.88)',
              fg: '#7c7a74',
              border: 'rgba(20, 20, 19, 0.10)',
            });
          }
        }
        ctx.restore();
      } else {
        const medX = quantile(xs, 0.5);
        const medY = quantile(ys, 0.5);
        const mx = Math.round(xOf(medX)) + 0.5;
        const my = Math.round(yOf(medY)) + 0.5;
        ctx.save();
        ctx.strokeStyle = 'rgba(124, 122, 116, 0.35)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(mx, SCATTER_INSET.top); ctx.lineTo(mx, SCATTER_INSET.top + plotH);
        ctx.moveTo(SCATTER_INSET.left, my); ctx.lineTo(w - SCATTER_INSET.right, my);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = SANS_FONT;
        ctx.fillStyle = '#9c9a93';
        ctx.textAlign = 'left';
        ctx.fillText('↖ 快且顺', SCATTER_INSET.left + 8, SCATTER_INSET.top + 14);
        ctx.fillText('↙ 手慢但连贯', SCATTER_INSET.left + 8, SCATTER_INSET.top + plotH - 8);
        ctx.textAlign = 'right';
        ctx.fillText('接不上 ↗', w - SCATTER_INSET.right - 8, SCATTER_INSET.top + 14);
        ctx.restore();
      }

      // Draw historical dots first, then latest session, then hover/picked on top
      const coords: { point: TrendSolvePoint; px: number; py: number; leftPct: number }[] = [];
      let pickedCoord: { px: number; py: number } | null = null;
      let hoveredCoord: { px: number; py: number } | null = null;

      for (const pass of [0, 1]) {
        for (const pt of scatterPool) {
          const isLatest = latestSessionIds.has(pt.record.id);
          if ((pass === 0 && isLatest) || (pass === 1 && !isLatest)) continue;
          const xv = isHtm ? pt.htm : pt.longPauseMs / 1000;
          const yv = isHtm ? pt.tps : (pt.pureTps ?? pt.tps);
          const px = xOf(xv), py = yOf(yv);
          coords.push({ point: pt, px, py, leftPct: (px / w) * 100 });
          const isPicked = pickedScatterPoint?.record.id === pt.record.id;
          const isHovered = scatterHover?.point.record.id === pt.record.id;
          if (isPicked) { pickedCoord = { px, py }; continue; }
          if (isHovered) { hoveredCoord = { px, py }; continue; }
          ctx.fillStyle = isLatest ? '#e04f26' : '#a8a69e';
          ctx.globalAlpha = isLatest ? 0.78 : 0.36;
          ctx.beginPath();
          ctx.arc(px, py, isLatest ? 3.8 : 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      scatterCoordsRef.current = coords;

      if (hoveredCoord) {
        ctx.beginPath();
        ctx.arc(hoveredCoord.px, hoveredCoord.py, 9, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(224, 79, 38, 0.16)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hoveredCoord.px, hoveredCoord.py, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = '#e04f26';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
      if (pickedCoord) {
        ctx.beginPath();
        ctx.arc(pickedCoord.px, pickedCoord.py, 10, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(20, 20, 19, 0.12)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(pickedCoord.px, pickedCoord.py, 5.4, 0, Math.PI * 2);
        ctx.fillStyle = '#141413';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [view, scatterPool, scatterMode, latestSessionIds, pickedScatterPoint, scatterHover, overallStats]);

  // ---------- View D Canvas: CFOP 4-Stage Stacked Evolution ----------
  const cfopCanvasRef = useRef<HTMLCanvasElement>(null);
  const hoveredCfopIdx = cfopHover ? Math.min(cfopSeries.length - 1, cfopHover.index) : null;

  useEffect(() => {
    if (view !== 'cfop' || !cfopSeries.length) return;
    const canvas = cfopCanvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const keys = cfopFilter === 'ALL' ? (['Cross', 'F2L', 'OLL', 'PLL'] as const) : ([cfopFilter] as const);
      const totals = cfopSeries.map(p => keys.reduce((s, k) => s + p[k], 0) / 1000);
      const maxY = Math.max(1, Math.ceil(Math.max(...totals) * 1.14));
      const n = cfopSeries.length;
      const plotW = w - CFOP_INSET.left - CFOP_INSET.right;
      const plotH = h - CFOP_INSET.top - CFOP_INSET.bottom;
      const xOf = (i: number) => CFOP_INSET.left + (n > 1 ? i / (n - 1) : 0.5) * plotW;
      const yOf = (sec: number) => CFOP_INSET.top + (1 - sec / maxY) * plotH;

      // Pixel-snapped Y grid & right-aligned ticks
      ctx.font = MONO_FONT;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const yv = (maxY * i) / 4;
        const row = Math.round(yOf(yv)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.06)';
        ctx.beginPath();
        ctx.moveTo(CFOP_INSET.left, row);
        ctx.lineTo(w - CFOP_INSET.right, row);
        ctx.stroke();
        ctx.fillStyle = '#7c7a74';
        ctx.fillText(Number(yv.toFixed(1)).toString(), CFOP_INSET.left - 9, row);
      }

      // Centered X labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#7c7a74';
      const maxTicks = Math.max(2, Math.min(n, Math.floor(plotW / 76) + 1));
      const tickSet = new Set<number>();
      if (n <= maxTicks) {
        for (let i = 0; i < n; i++) tickSet.add(i);
      } else {
        for (let t = 0; t < maxTicks; t++) tickSet.add(Math.round((t * (n - 1)) / (maxTicks - 1)));
      }
      for (const idx of tickSet) {
        ctx.fillText(cfopSeries[idx].label, xOf(idx), h - 10);
      }

      // Refined translucent vertical gradients + crisp strokes
      let acc = cfopSeries.map(() => 0);
      const topSeriesByKey: { key: 'Cross' | 'F2L' | 'OLL' | 'PLL'; color: string; ys: number[] }[] = [];
      for (const key of keys) {
        const next = cfopSeries.map((p, i) => acc[i] + p[key] / 1000);
        const col = cfopPhaseColors[key];
        const grad = ctx.createLinearGradient(0, CFOP_INSET.top, 0, CFOP_INSET.top + plotH);
        grad.addColorStop(0, hexAlpha(col, cfopFilter === 'ALL' ? 0.34 : 0.22));
        grad.addColorStop(1, hexAlpha(col, cfopFilter === 'ALL' ? 0.12 : 0.02));
        ctx.fillStyle = grad;
        ctx.beginPath();
        next.forEach((v, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(v)) : ctx.lineTo(xOf(i), yOf(v)));
        for (let i = acc.length - 1; i >= 0; i--) ctx.lineTo(xOf(i), yOf(acc[i]));
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = col;
        ctx.lineWidth = 2.15;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        next.forEach((v, i) => i === 0 ? ctx.moveTo(xOf(i), yOf(v)) : ctx.lineTo(xOf(i), yOf(v)));
        ctx.stroke();

        topSeriesByKey.push({ key, color: col, ys: next });
        acc = next;
      }

      // Hover guideline + white-ringed markers
      if (hoveredCfopIdx !== null && hoveredCfopIdx < n) {
        const hx = Math.round(xOf(hoveredCfopIdx)) + 0.5;
        ctx.strokeStyle = 'rgba(20, 20, 19, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, CFOP_INSET.top);
        ctx.lineTo(hx, CFOP_INSET.top + plotH);
        ctx.stroke();

        for (const s of topSeriesByKey) {
          ctx.beginPath();
          ctx.arc(hx, yOf(s.ys[hoveredCfopIdx]), 4.4, 0, Math.PI * 2);
          ctx.fillStyle = s.color;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
      }
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [view, cfopSeries, cfopFilter, hoveredCfopIdx]);

  const clickedPoint = clickedIdx !== null ? visiblePoints[clickedIdx] : null;
  const hoveredBandPoint = hoveredBandIdx !== null ? visiblePoints[hoveredBandIdx] : null;
  const activeCfopPoint = hoveredCfopIdx !== null ? cfopSeries[hoveredCfopIdx] : cfopSeries.at(-1) ?? null;
  const hoveredCfopPoint = hoveredCfopIdx !== null ? cfopSeries[hoveredCfopIdx] : null;

  return <section className="trends-page" aria-label="全还原动态趋势">
    <header className="page-head">
      <h1>全还原趋势</h1>
      <div className="trends-head-controls">
        <div className="seg" role="tablist" aria-label="动态趋势视图">
          <button type="button" role="tab" aria-selected={view === 'band'} aria-pressed={view === 'band'}
            onClick={() => setView('band')}>波动带</button>
          <button type="button" role="tab" aria-selected={view === 'scatter'} aria-pressed={view === 'scatter'}
            onClick={() => setView('scatter')}>二维象限</button>
          <button type="button" role="tab" aria-selected={view === 'cfop'} aria-pressed={view === 'cfop'}
            onClick={() => setView('cfop')}>CFOP 推移</button>
        </div>
        <div className="seg" role="group" aria-label="成绩来源">
          <button type="button" aria-pressed={source === 'gan'} onClick={() => setSource('gan')}>GAN 实体</button>
          <button type="button" aria-pressed={source === 'sim'} onClick={() => setSource('sim')}>模拟</button>
        </div>
      </div>
    </header>

    {!allPoints.length ? <div className="card empty-state">
      <Icon name="trend" size={28} />
      <b>{source === 'gan' ? '暂无 GAN 全还原记录' : '暂无模拟全还原记录'}</b>
      <button type="button" className="btn primary" onClick={startPractice}>开始练习</button>
    </div> : <>
      {heroKpis && <dl className={'kpi-strip' + (heroKpis.bestAo100Ms !== null ? ' is-5' : '')}>
        <div className="card kpi-card"><dt>全量均值 ({allPoints.length} 把)</dt><dd>{fmtSecSpaced(heroKpis.avgMs)}</dd></div>
        <div className="card kpi-card"><dt>历史最佳</dt><dd>{fmtSecSpaced(heroKpis.bestSingleMs)}</dd></div>
        <div className="card kpi-card"><dt>最佳 Ao5</dt><dd>{fmtSecSpaced(heroKpis.bestAo5Ms)}</dd></div>
        <div className="card kpi-card"><dt>最佳 Ao12</dt><dd>{fmtSecSpaced(heroKpis.bestAo12Ms)}</dd></div>
        {heroKpis.bestAo100Ms !== null && <div className="card kpi-card"><dt>最佳 Ao100</dt><dd>{fmtSecSpaced(heroKpis.bestAo100Ms)}</dd></div>}
      </dl>}

      {view === 'band' ? (
        <section className="card trend-plot">
          <div className="trend-plot-head">
            <h2>波动带走势 <small className="muted">· 秒</small></h2>
            <div className="trend-filters">
              <button type="button" className={'trend-toggle-pill' + (showMedianBand ? ' is-on' : '')}
                aria-pressed={showMedianBand}
                title="显示滚动中位线与 P25–P75 波动带"
                onClick={() => setShowMedianBand(v => !v)}>
                <i />滚动中位
              </button>
              <button type="button" className={'trend-toggle-pill' + (showAo5 ? ' is-on is-amber' : '')}
                aria-pressed={showAo5} disabled={allPoints.length < 5}
                title={allPoints.length < 5 ? '至少需要 5 把全还原记录' : '显示 WCA 滚动 Ao5（去一头一尾）'}
                onClick={() => setShowAo5(v => !v)}>
                <i />Ao5
              </button>
              <button type="button" className={'trend-toggle-pill' + (showAo12 ? ' is-on is-blue' : '')}
                aria-pressed={showAo12} disabled={allPoints.length < 12}
                title={allPoints.length < 12 ? '至少需要 12 把全还原记录' : '显示 WCA 滚动 Ao12（去一头一尾）'}
                onClick={() => setShowAo12(v => !v)}>
                <i />Ao12
              </button>
              <button type="button" className={'trend-toggle-pill' + (showAo100 && allPoints.length >= 100 ? ' is-on is-violet' : '')}
                aria-pressed={showAo100 && allPoints.length >= 100} disabled={allPoints.length < 100}
                title={allPoints.length < 100 ? `还差 ${100 - allPoints.length} 把解锁 Ao100` : '显示 WCA 滚动 Ao100（去最快 5 把与最慢 5 把），反映长期实力走势'}
                onClick={() => setShowAo100(v => !v)}>
                <i />Ao100
              </button>
              <button type="button" className={'trend-toggle-pill' + (comparePrevWindow ? ' is-on is-slate' : '')}
                aria-pressed={comparePrevWindow}
                title="开启后改为与前一段同等把数对比，默认对照全量个人均线"
                onClick={() => setComparePrevWindow(v => !v)}>
                <i />对照前段
              </button>
              <select aria-label="显示范围" value={rangeLimit === Infinity ? 'all' : String(rangeLimit)}
                onChange={e => setRangeLimit(e.target.value === 'all' ? Infinity : Number(e.target.value))}>
                <option value="120">最近 120 把</option>
                <option value="300">最近 300 把</option>
                <option value="all">全部 ({allPoints.length} 把)</option>
              </select>
              <div className="seg sm" role="group" aria-label="快速框选把数">
                {([12, 30, 50] as const).filter(k => k < visiblePoints.length).map(k => {
                  const isMatch = activeBrush && activeBrush.hi === visiblePoints.length - 1 && selectedSlice.length === k;
                  return <button key={k} type="button" aria-pressed={!!isMatch} onClick={() => applyQuickSpan(k)}>
                    {k}把
                  </button>;
                })}
                <button type="button"
                  aria-pressed={!activeBrush}
                  onClick={() => applyQuickSpan('all')}>全部</button>
              </div>
            </div>
          </div>

          <div className="trend-legend">
            {showMedianBand && <span><i style={{ background: '#e04f26' }} />滚动中位 + P25–P75</span>}
            <span><i style={{ background: '#15803d' }} />全量均线 ({fmtSec(overallStats?.avgMs)})</span>
            {showAo5 && fullAoData.latestAo5Sec !== null && <span><i style={{ background: '#d97706' }} />Ao5 ({fullAoData.latestAo5Sec.toFixed(2)}s)</span>}
            {showAo12 && fullAoData.latestAo12Sec !== null && <span><i style={{ background: '#2563eb' }} />Ao12 ({fullAoData.latestAo12Sec.toFixed(2)}s)</span>}
            {showAo100 && fullAoData.latestAo100Sec !== null && <span><i style={{ background: '#7c3aed' }} />Ao100 ({fullAoData.latestAo100Sec.toFixed(2)}s)</span>}
            <span className="trend-count">
              展示 {visiblePoints.length} / {allPoints.length} 把{visibleStats ? ` · 区间中位 ${fmtSec(visibleStats.medianMs)}` : ''}
            </span>
          </div>

          <div className="trend-chart-wrap">
            <canvas
              ref={bandCanvasRef}
              className="trend-chart"
              style={{
                touchAction: 'none',
                cursor: brushDragging
                  ? (brushZone === 'move' ? 'grabbing' : brushZone === 'new' ? 'crosshair' : 'ew-resize')
                  : (brushZone === 'move' ? 'grab' : brushZone === 'new' ? 'crosshair' : 'ew-resize'),
              }}
              role="img"
              aria-label="波动带走势图，支持拖动选区平移、拖拽两侧手柄缩放、拖选新区间与点击散点查看单把"
              onDoubleClick={() => {
                if (brush) setBrush(null);
              }}
              onPointerDown={e => {
                if (!visiblePoints.length) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const info = bandPointerInfo(e.clientX, rect);
                const zone = detectBrushZone(info.localX, info.plotW);
                const initLo = visualBrush?.lo ?? 0;
                const initHi = visualBrush?.hi ?? Math.max(0, visiblePoints.length - 1);
                bandDragRef.current = {
                  active: true,
                  mode: zone,
                  anchorFloat: info.floatIdx,
                  startClientX: e.clientX,
                  initLo,
                  initHi,
                  curLo: initLo,
                  curHi: initHi,
                  moved: false,
                };
                setBrushZone(zone);
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={e => {
                if (!visiblePoints.length) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const info = bandPointerInfo(e.clientX, rect);
                const drag = bandDragRef.current;
                if (drag.active) {
                  const maxI = Math.max(0, visiblePoints.length - 1);
                  if (!drag.moved && Math.abs(e.clientX - drag.startClientX) >= 4) {
                    drag.moved = true;
                    setBrushDragging(true);
                    setBandHover(null);
                  }
                  if (drag.moved) {
                    let nextLo = drag.initLo;
                    let nextHi = drag.initHi;
                    if (drag.mode === 'move') {
                      const span = drag.initHi - drag.initLo;
                      const delta = info.floatIdx - drag.anchorFloat;
                      nextLo = Math.max(0, Math.min(maxI - span, drag.initLo + delta));
                      nextHi = nextLo + span;
                    } else if (drag.mode === 'resize-lo') {
                      nextLo = Math.min(info.floatIdx, drag.initHi);
                      nextHi = Math.max(info.floatIdx, drag.initHi);
                    } else if (drag.mode === 'resize-hi') {
                      nextLo = Math.min(drag.initLo, info.floatIdx);
                      nextHi = Math.max(drag.initLo, info.floatIdx);
                    } else {
                      nextLo = Math.min(drag.anchorFloat, info.floatIdx);
                      nextHi = Math.max(drag.anchorFloat, info.floatIdx);
                    }
                    drag.curLo = nextLo;
                    drag.curHi = nextHi;
                    setBrush({ lo: nextLo, hi: nextHi });
                  }
                } else {
                  const zone = detectBrushZone(info.localX, info.plotW);
                  setBrushZone(zone);
                  setBandHover(zone === 'resize-lo' || zone === 'resize-hi' ? null : info);
                }
              }}
              onPointerLeave={() => {
                if (!bandDragRef.current.active) {
                  setBandHover(null);
                  setBrushZone('new');
                }
              }}
              onPointerUp={e => {
                const drag = bandDragRef.current;
                if (!drag.active) return;
                const info = bandPointerInfo(e.clientX, e.currentTarget.getBoundingClientRect());
                const wasMoved = drag.moved;
                drag.active = false;
                setBrushDragging(false);
                if (!wasMoved) {
                  if (drag.mode !== 'resize-lo' && drag.mode !== 'resize-hi') setClickedIdx(info.index);
                } else if (visiblePoints.length > 1) {
                  const maxI = visiblePoints.length - 1;
                  let sLo = Math.max(0, Math.min(maxI, Math.round(drag.curLo)));
                  let sHi = Math.max(0, Math.min(maxI, Math.round(drag.curHi)));
                  if (sHi - sLo < 1) {
                    if (sHi < maxI) sHi = sLo + 1;
                    else sLo = Math.max(0, sHi - 1);
                  }
                  if (sLo === 0 && sHi === maxI) {
                    setBrush(null);
                  } else {
                    setBrush({ lo: sLo, hi: sHi });
                  }
                }
              }}
              onPointerCancel={() => {
                bandDragRef.current.active = false;
                setBrushDragging(false);
              }}
            />

            {visualBrush && activeBrush && visiblePoints.length > 1 && (() => {
              const maxI = visiblePoints.length - 1;
              const loPct = (visualBrush.lo / maxI) * 100;
              const hiPct = (visualBrush.hi / maxI) * 100;
              const widthPct = Math.max(0.6, hiPct - loPct);
              const isFull = activeBrush.lo === 0 && activeBrush.hi === maxI;
              const spanF = visualBrush.hi - visualBrush.lo;
              const prevLoPct = Math.max(0, ((visualBrush.lo - spanF) / maxI) * 100);
              const prevWidthPct = Math.max(0, loPct - prevLoPct);
              const loNum = visiblePoints[activeBrush.lo]?.number;
              const hiNum = visiblePoints[activeBrush.hi]?.number;
              const midPct = Math.max(10, Math.min(90, (loPct + hiPct) / 2));
              return <div className={'brush-overlay' + (brushDragging ? ' is-dragging' : '')} aria-hidden="true">
                {!isFull && <>
                  <div className="brush-veil" style={{ left: 0, width: `${loPct}%` }} />
                  <div className="brush-veil" style={{ left: `${hiPct}%`, width: `${Math.max(0, 100 - hiPct)}%` }} />
                </>}
                {comparePrevWindow && prevWidthPct > 0.4 && <div className="brush-prev-window"
                  style={{ left: `${prevLoPct}%`, width: `${prevWidthPct}%` }} />}
                <div className={'brush-lens' + (brushZone === 'move' ? ' is-hover-move' : '')}
                  style={{ left: `${loPct}%`, width: `${widthPct}%` }}>
                  <span className={'brush-handle is-left' + (brushZone === 'resize-lo' ? ' is-active' : '')} />
                  <span className={'brush-handle is-right' + (brushZone === 'resize-hi' ? ' is-active' : '')} />
                </div>
                <div className={'brush-pill mono' + (brushDragging ? ' is-active' : '')} style={{ left: `${midPct}%` }}>
                  #{loNum} – #{hiNum} · {selectedSlice.length} 把
                </div>
              </div>;
            })()}

            {hoveredBandPoint && bandHover && hoveredBandIdx !== null && !brushDragging && <div className="trend-tooltip" aria-hidden="true"
              style={bandHover.leftPct > 64 ? { right: (100 - bandHover.leftPct + 2) + '%' } : { left: (bandHover.leftPct + 2) + '%' }}>
              <strong>第 #{hoveredBandPoint.number} 把 · {fmtSec(hoveredBandPoint.elapsedMs)}</strong>
              <small>{new Date(hoveredBandPoint.date).toLocaleString('zh-CN')}</small>
              <div className="trend-tooltip-grid">
                {showMedianBand && <div><span>滚动中位</span><b>{bandSeries.p50[hoveredBandIdx].toFixed(2)}s</b></div>}
                {showAo5 && <div><span>Ao5</span><b>{bandSeries.ao5[hoveredBandIdx] != null ? `${bandSeries.ao5[hoveredBandIdx]!.toFixed(2)}s` : '—'}</b></div>}
                {showAo12 && <div><span>Ao12</span><b>{bandSeries.ao12[hoveredBandIdx] != null ? `${bandSeries.ao12[hoveredBandIdx]!.toFixed(2)}s` : '—'}</b></div>}
                {showAo100 && allPoints.length >= 100 && <div><span>Ao100</span><b>{bandSeries.ao100[hoveredBandIdx] != null ? `${bandSeries.ao100[hoveredBandIdx]!.toFixed(2)}s` : '—'}</b></div>}
                <div><span>纯 TPS</span><b>{hoveredBandPoint.pureTps != null ? hoveredBandPoint.pureTps.toFixed(2) : '—'}</b></div>
                <div><span>总步数</span><b>{hoveredBandPoint.htm} 步</b></div>
              </div>
            </div>}
          </div>

          {selectedStats && <div className="trend-compare-grid">
            {(() => {
              const showDiff = Boolean(refStats && (comparePrevWindow || selectedSlice.length < allPoints.length));
              const dMed = showDiff && refStats ? selectedStats.medianMs - refStats.medianMs : null;
              const dP90 = showDiff && refStats ? selectedStats.p90Ms - refStats.p90Ms : null;
              const dTps = showDiff && refStats?.pureTpsAvg != null && selectedStats.pureTpsAvg != null
                ? selectedStats.pureTpsAvg - refStats.pureTpsAvg : null;
              const dPause = showDiff && refStats ? selectedStats.longPauseAvgMs - refStats.longPauseAvgMs : null;
              return <>
                <div className="trend-stat-card">
                  <div className="trend-stat-top">
                    <span>{activeBrush ? '已选中位数' : '当前区间中位数'}</span>
                    <small className="mono">{selectedStats.count} 把</small>
                  </div>
                  <div className="trend-stat-main">
                    <strong className="mono">{fmtSec(selectedStats.medianMs)}</strong>
                    {dMed !== null && <b className={'trend-delta mono ' + (dMed <= -50 ? 'is-good' : dMed >= 50 ? 'is-bad' : '')}>{fmtSigned(dMed)}</b>}
                  </div>
                  <small className="trend-stat-foot">
                    {showDiff ? `对比 ${refLabel} (${fmtSec(refStats?.medianMs)})` : `当前展示全部 ${allPoints.length} 把`}
                  </small>
                </div>
                <div className="trend-stat-card">
                  <div className="trend-stat-top">
                    <span>慢把 P90 上界</span>
                    <small className="mono">最慢 10%</small>
                  </div>
                  <div className="trend-stat-main">
                    <strong className="mono">{fmtSec(selectedStats.p90Ms)}</strong>
                    {dP90 !== null && <b className={'trend-delta mono ' + (dP90 <= -80 ? 'is-good' : dP90 >= 80 ? 'is-bad' : '')}>{fmtSigned(dP90)}</b>}
                  </div>
                  <small className="trend-stat-foot">
                    {showDiff ? `对照基准 ${fmtSec(refStats?.p90Ms)}` : '前 90% 还原均快于该值'}
                  </small>
                </div>
                <div className="trend-stat-card">
                  <div className="trend-stat-top">
                    <span>连续出手纯 TPS</span>
                    <small className="mono">剔除长停</small>
                  </div>
                  <div className="trend-stat-main">
                    <strong className="mono">{selectedStats.pureTpsAvg !== null ? selectedStats.pureTpsAvg.toFixed(2) : '—'}</strong>
                    {dTps !== null && <b className={'trend-delta mono ' + (dTps >= 0.08 ? 'is-good' : dTps <= -0.08 ? 'is-bad' : '')}>
                      {dTps >= 0 ? '+' : ''}{dTps.toFixed(2)}
                    </b>}
                  </div>
                  <small className="trend-stat-foot">仅计 &lt;350ms 连续出手</small>
                </div>
                <div className="trend-stat-card">
                  <div className="trend-stat-top">
                    <span>每把长间隔累计</span>
                    <small className="mono">≥350ms</small>
                  </div>
                  <div className="trend-stat-main">
                    <strong className="mono">{fmtSec(selectedStats.longPauseAvgMs)}</strong>
                    {dPause !== null && <b className={'trend-delta mono ' + (dPause <= -80 ? 'is-good' : dPause >= 80 ? 'is-bad' : '')}>{fmtSigned(dPause)}</b>}
                  </div>
                  <small className="trend-stat-foot">Cross→F2L1 均等 {fmtSec(selectedStats.crossToF2l1AvgMs)}</small>
                </div>
              </>;
            })()}
          </div>}

          {clickedPoint ? <div className="trend-selected">
            <div>
              <strong>第 #{clickedPoint.number} 把 · {fmtSec(clickedPoint.elapsedMs)}</strong>
              <small className="mono">
                {new Date(clickedPoint.date).toLocaleString('zh-CN')} · {clickedPoint.htm} 步 · 纯 TPS {clickedPoint.pureTps?.toFixed(2) ?? '—'} ·
                Cross {fmtSec(clickedPoint.crossMs)} / F2L {fmtSec(clickedPoint.f2lMs)} / OLL {fmtSec(clickedPoint.ollMs)} / PLL {fmtSec(clickedPoint.pllMs)}
              </small>
            </div>
            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
              {startF2lOriginDrill && clickedPoint.slowestF2lSlot && <button type="button" className="btn primary sm"
                onClick={() => startF2lOriginDrill(clickedPoint.record, clickedPoint.slowestF2lSlot!, 'transition')}>
                练这把 F2L · {clickedPoint.slowestF2lSlot} ▶
              </button>}
              <button type="button" className="btn secondary sm" onClick={() => openReview(clickedPoint.record)}>查看复盘 ↗</button>
            </div>
          </div> : <p className="trend-note">
            {activeBrush
              ? '拖动选区可左右平移，拖拉两侧手柄微调范围，双击图表或点「全部」取消框选；轻点散点可查看单把复盘。'
              : '未框选时默认统计当前全部把数；在图上直接按住拖拉可框选任意区间并平移对比，轻点散点可查看单把复盘。'}
          </p>}
        </section>
      ) : view === 'scatter' ? (
        <section className="card trend-plot">
          <div className="trend-plot-head">
            <h2>二维象限散点 <small className="muted">· {scatterMode === 'htm-tps' ? '步数 × 转速' : '停顿 × 纯执行 TPS'}</small></h2>
            <div className="seg sm" role="group" aria-label="象限维度">
              <button type="button" aria-pressed={scatterMode === 'htm-tps'} onClick={() => setScatterMode('htm-tps')}>步数 × 转速</button>
              <button type="button" aria-pressed={scatterMode === 'pause-tps'} onClick={() => setScatterMode('pause-tps')}>长停顿 × 纯执行 TPS</button>
            </div>
          </div>

          <div className="trend-legend">
            <span><i style={{ background: '#e04f26' }} />最新一轮</span>
            <span><i style={{ background: '#a8a69e' }} />近期历史 ({scatterPool.length} 把)</span>
            <span className="trend-count">点击任意散点查看单把拆解与原局训练</span>
          </div>

          <div className="scatter-layout">
            <div className="trend-chart-wrap" style={{ margin: 0 }}>
              <canvas
                ref={scatterCanvasRef}
                className="trend-chart scatter-chart"
                role="img"
                aria-label="二维象限散点图，点击任意散点查看单把拆解"
                onPointerMove={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left, y = e.clientY - rect.top;
                  let best: { point: TrendSolvePoint; leftPct: number } | null = null;
                  let bestD = 22 * 22;
                  for (const c of scatterCoordsRef.current) {
                    const d = (c.px - x) ** 2 + (c.py - y) ** 2;
                    if (d < bestD) { bestD = d; best = { point: c.point, leftPct: c.leftPct }; }
                  }
                  setScatterHover(best);
                }}
                onPointerLeave={() => setScatterHover(null)}
                onClick={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left, y = e.clientY - rect.top;
                  let best: TrendSolvePoint | null = null;
                  let bestD = 26 * 26;
                  for (const c of scatterCoordsRef.current) {
                    const d = (c.px - x) ** 2 + (c.py - y) ** 2;
                    if (d < bestD) { bestD = d; best = c.point; }
                  }
                  if (best) setPickedScatterId(best.record.id);
                }}
              />
              {scatterHover && <div className="trend-tooltip" aria-hidden="true"
                style={scatterHover.leftPct > 62 ? { right: (100 - scatterHover.leftPct + 2) + '%' } : { left: (scatterHover.leftPct + 2) + '%' }}>
                <strong>#{scatterHover.point.number} · {fmtSec(scatterHover.point.elapsedMs)}</strong>
                <small>{new Date(scatterHover.point.date).toLocaleString('zh-CN')}</small>
                <div className="trend-tooltip-grid">
                  <div><span>总步数</span><b>{scatterHover.point.htm} 步</b></div>
                  <div><span>总 / 纯 TPS</span><b>{scatterHover.point.tps.toFixed(2)} / {scatterHover.point.pureTps?.toFixed(2) ?? '—'}</b></div>
                  <div><span>长停顿累计</span><b>{fmtSec(scatterHover.point.longPauseMs)}</b></div>
                </div>
              </div>}
            </div>

            {pickedScatterPoint && <aside className="scatter-inspector">
              <div className="scatter-ins-head">
                <strong className="mono">#{pickedScatterPoint.number} · {fmtSec(pickedScatterPoint.elapsedMs)}</strong>
                <span className={'pill ' + (latestSessionIds.has(pickedScatterPoint.record.id) ? 'signal' : '')}>
                  {latestSessionIds.has(pickedScatterPoint.record.id) ? '最新一轮' : '近期历史'}
                </span>
              </div>
              <small className="muted">{new Date(pickedScatterPoint.date).toLocaleString('zh-CN')}</small>
              <dl className="scatter-ins-grid mono">
                <div><dt>步数 (回放/净)</dt><dd>{pickedScatterPoint.replaySteps} / {pickedScatterPoint.htm}</dd></div>
                <div><dt>纯执行 TPS</dt><dd>{pickedScatterPoint.pureTps?.toFixed(2) ?? '—'}</dd></div>
                <div><dt>长间隔累计</dt><dd>{fmtSec(pickedScatterPoint.longPauseMs)}</dd></div>
                <div><dt>Cross→F2L1</dt><dd>{fmtSec(pickedScatterPoint.crossToF2l1Ms)}</dd></div>
              </dl>
              {(() => {
                const c = pickedScatterPoint.crossMs ?? 0;
                const f = pickedScatterPoint.f2lMs ?? 0;
                const o = pickedScatterPoint.ollMs ?? 0;
                const p = pickedScatterPoint.pllMs ?? 0;
                const sum = Math.max(1, c + f + o + p);
                return <div className="scatter-cfop-block">
                  <div className="mini-cfop-bar" aria-hidden="true">
                    <i style={{ width: `${(c / sum) * 100}%`, background: cfopPhaseColors.Cross }} />
                    <i style={{ width: `${(f / sum) * 100}%`, background: cfopPhaseColors.F2L }} />
                    <i style={{ width: `${(o / sum) * 100}%`, background: cfopPhaseColors.OLL }} />
                    <i style={{ width: `${(p / sum) * 100}%`, background: cfopPhaseColors.PLL }} />
                  </div>
                  <div className="scatter-cfop-line mono muted">
                    C {fmtSec(pickedScatterPoint.crossMs)} · F {fmtSec(pickedScatterPoint.f2lMs)} · O {fmtSec(pickedScatterPoint.ollMs)} · P {fmtSec(pickedScatterPoint.pllMs)}
                  </div>
                </div>;
              })()}
              <div className="scatter-ins-actions">
                {startF2lOriginDrill && pickedScatterPoint.slowestF2lSlot && <button type="button" className="btn primary sm"
                  onClick={() => startF2lOriginDrill(pickedScatterPoint.record, pickedScatterPoint.slowestF2lSlot!, 'technique')}>
                  练 F2L · {pickedScatterPoint.slowestF2lSlot} 原局 ▶
                </button>}
                <button type="button" className="btn secondary sm" onClick={() => openReview(pickedScatterPoint.record)}>单把复盘 ↗</button>
              </div>
            </aside>}
          </div>
        </section>
      ) : (
        <section className="card trend-plot">
          <div className="trend-plot-head">
            <h2>CFOP 阶段推移 <small className="muted">· {cfopGroupMode === 'session' ? '按轮' : '按天'}</small></h2>
            <div className="trend-filters">
              <div className="seg sm" role="group" aria-label="聚合粒度">
                <button type="button" aria-pressed={cfopGroupMode === 'session'} onClick={() => setCfopGroupMode('session')}>按轮</button>
                <button type="button" aria-pressed={cfopGroupMode === 'day'} onClick={() => setCfopGroupMode('day')}>按天</button>
              </div>
              <div className="seg sm" role="group" aria-label="阶段筛选">
                {(['ALL', 'Cross', 'F2L', 'OLL', 'PLL'] as const).map(st => <button key={st} type="button"
                  aria-pressed={cfopFilter === st} onClick={() => setCfopFilter(st)}>
                  {st === 'ALL' ? '全部' : st}
                </button>)}
              </div>
            </div>
          </div>

          <div className="trend-legend">
            {(['Cross', 'F2L', 'OLL', 'PLL'] as const).map(st =>
              <span key={st} style={{ opacity: cfopFilter === 'ALL' || cfopFilter === st ? 1 : 0.35 }}>
                <i style={{ background: cfopPhaseColors[st] }} />{st}
              </span>)}
            <span className="trend-count">点击下方阶段卡片或顶部按钮单独查看斜率</span>
          </div>

          <div className="trend-chart-wrap">
            <canvas
              ref={cfopCanvasRef}
              className="trend-chart"
              role="img"
              aria-label="CFOP 四段堆叠面积推移图"
              onPointerMove={e => {
                if (!cfopSeries.length) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const plotW = Math.max(1, rect.width - CFOP_INSET.left - CFOP_INSET.right);
                const rel = Math.max(0, Math.min(1, (e.clientX - rect.left - CFOP_INSET.left) / plotW));
                const index = cfopSeries.length > 1 ? Math.round(rel * (cfopSeries.length - 1)) : 0;
                const px = CFOP_INSET.left + (cfopSeries.length > 1 ? index / (cfopSeries.length - 1) : 0.5) * plotW;
                setCfopHover({ index, leftPct: (px / rect.width) * 100 });
              }}
              onPointerLeave={() => setCfopHover(null)}
            />
            {hoveredCfopPoint && cfopHover && <div className="trend-tooltip" aria-hidden="true"
              style={cfopHover.leftPct > 64 ? { right: (100 - cfopHover.leftPct + 2) + '%' } : { left: (cfopHover.leftPct + 2) + '%' }}>
              <strong>{hoveredCfopPoint.label} · 总计 {fmtSec(hoveredCfopPoint.total)}</strong>
              <small>共 {hoveredCfopPoint.count} 把</small>
              <div className="trend-tooltip-grid">
                <div><span>Cross</span><b>{fmtSec(hoveredCfopPoint.Cross)}</b></div>
                <div><span>F2L</span><b>{fmtSec(hoveredCfopPoint.F2L)}</b></div>
                <div><span>OLL</span><b>{fmtSec(hoveredCfopPoint.OLL)}</b></div>
                <div><span>PLL</span><b>{fmtSec(hoveredCfopPoint.PLL)}</b></div>
              </div>
            </div>}
          </div>

          {activeCfopPoint && <div className="breakdown-grid">
            {(['Cross', 'F2L', 'OLL', 'PLL'] as const).map(st => {
              const ms = activeCfopPoint[st];
              const pct = activeCfopPoint.total > 0 ? Math.round((ms / activeCfopPoint.total) * 100) : 0;
              const isSelected = cfopFilter === st;
              return <button key={st} type="button" className={'breakdown-tile breakdown-tile-btn' + (isSelected ? ' is-selected' : '')}
                style={{ borderColor: isSelected ? cfopPhaseColors[st] : undefined }}
                onClick={() => setCfopFilter(prev => prev === st ? 'ALL' : st)}>
                <div className="breakdown-tile-head">
                  <span>{st} <small className="muted">({activeCfopPoint.label})</small></span>
                  <span className="mono">{pct}%</span>
                </div>
                <strong>{(ms / 1000).toFixed(2)} 秒</strong>
                <div className="breakdown-tile-bar"><i style={{ width: `${pct}%`, background: cfopPhaseColors[st] }} /></div>
              </button>;
            })}
          </div>}
        </section>
      )}
    </>}
  </section>;
}
