// XuShuxi — map the GAN device clock onto the solve's host timeline.
import { deviceDuration, type MoveEntry } from './training.ts';

export type ClockAlignmentSummary = { slope: number; intercept: number; anchorCount: number; rmseMs: number };
type Anchor = { offset: number; host: number };

function regression(anchors: Anchor[]) {
  let x = 0, y = 0, xx = 0, xy = 0;
  // Center host values before accumulating products to preserve precision.
  const origin = anchors[0].host;
  for (const { offset, host } of anchors) {
    x += offset;
    y += host - origin;
    xx += offset * offset;
    xy += offset * (host - origin);
  }
  const n = anchors.length;
  const slope = (xy - x * y / n) / (xx - x * x / n);
  if (slope >= 0.95 && slope <= 1.05) return { slope, intercept: origin + (y - slope * x) / n };

  const offsets = anchors.map(({ host, offset }) => host - offset).sort((a, b) => a - b);
  return { slope: 1, intercept: (offsets[n >> 1] + offsets[(n - 1) >> 1]) / 2 };
}

export function fitClockAlignment(moves: readonly MoveEntry[]) {
  let zero: number | undefined;
  const anchors: Anchor[] = [];
  for (const move of moves) {
    if (move.recovered || move.cubeAt == null || !Number.isFinite(move.at)) continue;
    const offset = deviceDuration(zero ?? move.cubeAt, move.cubeAt);
    if (offset === null) continue;
    zero ??= move.cubeAt;
    anchors.push({ offset, host: move.at });
  }
  function enough(points: Anchor[]) {
    if (points.length < 3) return false;
    let low = Infinity, high = -Infinity;
    for (const { offset } of points) {
      low = Math.min(low, offset);
      high = Math.max(high, offset);
    }
    return high - low >= 200;
  }
  if (zero === undefined || !enough(anchors)) return null;
  const cubeZero = zero;
  let { slope, intercept } = regression(anchors);
  const residual = ({ offset, host }: Anchor) => host - (slope * offset + intercept);
  const inliers = anchors.filter(anchor => Math.abs(residual(anchor)) <= 120);
  const kept = enough(inliers) ? inliers : anchors;
  if (kept !== anchors && kept.length < anchors.length) ({ slope, intercept } = regression(kept));

  const rmseMs = Math.sqrt(kept.reduce((sum, anchor) => sum + residual(anchor) ** 2, 0) / kept.length);
  const toHostTime = (cubeOffset: number) => slope * cubeOffset + intercept;
  const toCubeOffset = (hostAt: number) => (hostAt - intercept) / slope;
  function alignedMoveAt(move: MoveEntry) {
    const offset = !move.recovered && move.cubeAt != null ? deviceDuration(cubeZero, move.cubeAt) : null;
    return offset === null ? move.at : toHostTime(offset);
  }
  return { slope, intercept, anchorCount: kept.length, rmseMs, toHostTime, toCubeOffset, alignedMoveAt };
}
