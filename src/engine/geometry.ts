import { ArrowEntity, Direction } from '../types/game';
import { DIR_DELTA } from './puzzleGenerator';

export const SVG_VIEWBOX_SIZE = 560;
export const BOARD_PADDING = 18;

export function getBoardViewBox(cols: number, rows: number): { width: number; height: number; cellSize: number } {
  const innerW = SVG_VIEWBOX_SIZE - BOARD_PADDING * 2;
  const cellSize = innerW / cols;
  const height = BOARD_PADDING * 2 + cellSize * rows;
  return {
    width: SVG_VIEWBOX_SIZE,
    height,
    cellSize,
  };
}

export interface TrackSample {
  x: number;
  y: number;
  s: number;
  angleDeg: number;
}

export interface ArrowTrack {
  samples: TrackSample[];
  bodyLength: number;
  totalLength: number;
  cellSize: number;
  strokeWidth: number;
  headTipOffset: number;
}

export const ARROW_INK_COLOR = '#111827';
export const ARROW_INK_HOVER = '#000000';
export const ERROR_COLOR = '#DC2626';

export function getCellCenter(c: number, r: number, cols: number, rows: number): { x: number; y: number; cellSize: number } {
  const { width, height, cellSize } = getBoardViewBox(cols, rows);
  const offsetX = (width - cellSize * cols) / 2;
  const offsetY = (height - cellSize * rows) / 2;

  return {
    x: offsetX + (c + 0.5) * cellSize,
    y: offsetY + (r + 0.5) * cellSize,
    cellSize,
  };
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

function angleDeg(ax: number, ay: number, bx: number, by: number): number {
  return (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
}

export function dirToAngleDeg(dir: Direction): number {
  switch (dir) {
    case 'right':
      return 0;
    case 'down':
      return 90;
    case 'left':
      return 180;
    case 'up':
      return -90;
  }
}

/**
 * Builds a smooth rounded-corner polyline sampled by cumulative arc length,
 * extending far beyond the board so valid arrows snake all the way off the screen.
 */
export function buildArrowTrack(arrow: ArrowEntity, cols: number, rows: number): ArrowTrack {
  const centers = arrow.cells.map((cell) => getCellCenter(cell.c, cell.r, cols, rows));
  const cellSize = centers[0].cellSize;
  const { dc, dr } = DIR_DELTA[arrow.dir];

  const headCenter = centers[centers.length - 1];
  const neckLeadDist = cellSize * 0.25;
  const basePoint = {
    x: headCenter.x + dc * neckLeadDist,
    y: headCenter.y + dr * neckLeadDist,
  };

  // Extend straight exit ray 3600 SVG units past the head so it clears any screen edge
  const exitDist = 3600;
  const exitPoint = {
    x: basePoint.x + dc * exitDist,
    y: basePoint.y + dr * exitDist,
  };

  // Deduplicate waypoints if basePoint happens to coincide, otherwise append cleanly
  const waypoints: { x: number; y: number }[] = centers.map((p) => ({ x: p.x, y: p.y }));
  waypoints.push(basePoint);

  // Convert body waypoints into rounded-corner polyline points
  const bodyPoints: { x: number; y: number }[] = [waypoints[0]];
  const cornerRadius = cellSize * 0.28;
  const curveSteps = 6;

  for (let i = 1; i < waypoints.length - 1; i++) {
    const prev = waypoints[i - 1];
    const curr = waypoints[i];
    const next = waypoints[i + 1];

    const d1 = dist(prev.x, prev.y, curr.x, curr.y);
    const d2 = dist(curr.x, curr.y, next.x, next.y);

    if (d1 < 0.001 || d2 < 0.001) continue;

    const u1x = (curr.x - prev.x) / d1;
    const u1y = (curr.y - prev.y) / d1;
    const u2x = (next.x - curr.x) / d2;
    const u2y = (next.y - curr.y) / d2;

    // Check if collinear (straight segment)
    const dot = u1x * u2x + u1y * u2y;
    if (dot > 0.995) {
      continue;
    }

    const r = Math.min(cornerRadius, d1 * 0.45, d2 * 0.45);
    const pStart = { x: curr.x - u1x * r, y: curr.y - u1y * r };
    const pEnd = { x: curr.x + u2x * r, y: curr.y + u2y * r };

    for (let step = 0; step <= curveSteps; step++) {
      const t = step / curveSteps;
      const omt = 1 - t;
      bodyPoints.push({
        x: omt * omt * pStart.x + 2 * omt * t * curr.x + t * t * pEnd.x,
        y: omt * omt * pStart.y + 2 * omt * t * curr.y + t * t * pEnd.y,
      });
    }
  }

  bodyPoints.push(basePoint);

  // Build cumulative arc length for the body first to capture exact bodyLength
  const samples: TrackSample[] = [];
  let s = 0;

  for (let i = 0; i < bodyPoints.length; i++) {
    const p = bodyPoints[i];
    if (i > 0) {
      const prev = bodyPoints[i - 1];
      const seg = dist(prev.x, prev.y, p.x, p.y);
      if (seg < 0.001) continue;
      s += seg;
    }
    const nextP = bodyPoints[i + 1] ?? exitPoint;
    const prevP = i > 0 ? bodyPoints[i - 1] : p;
    const ang = i < bodyPoints.length - 1
      ? angleDeg(p.x, p.y, nextP.x, nextP.y)
      : dirToAngleDeg(arrow.dir);

    if (samples.length === 0) {
      samples.push({ x: p.x, y: p.y, s: 0, angleDeg: angleDeg(p.x, p.y, nextP.x, nextP.y) });
    } else {
      samples.push({ x: p.x, y: p.y, s, angleDeg: i > 0 && i === bodyPoints.length - 1 ? dirToAngleDeg(arrow.dir) : angleDeg(prevP.x, prevP.y, p.x, p.y) });
      // Update previous sample's forward angle cleanly
      samples[samples.length - 1].angleDeg = ang;
    }
  }

  const bodyLength = s;

  // Append exit ray sample
  samples.push({
    x: exitPoint.x,
    y: exitPoint.y,
    s: bodyLength + exitDist,
    angleDeg: dirToAngleDeg(arrow.dir),
  });

  const strokeWidth = Math.max(0.95, Math.min(2.8, cellSize * 0.095));
  const headTipOffset = cellSize * 0.19;

  return {
    samples,
    bodyLength,
    totalLength: bodyLength + exitDist,
    cellSize,
    strokeWidth,
    headTipOffset,
  };
}

function sampleAt(samples: TrackSample[], targetS: number): { x: number; y: number; angleDeg: number } {
  if (targetS <= 0) {
    const first = samples[0];
    const second = samples[1] ?? first;
    const segLen = Math.max(0.001, second.s - first.s);
    const ux = (second.x - first.x) / segLen;
    const uy = (second.y - first.y) / segLen;
    return {
      x: first.x + ux * targetS,
      y: first.y + uy * targetS,
      angleDeg: first.angleDeg,
    };
  }

  const last = samples[samples.length - 1];
  if (targetS >= last.s) {
    return { x: last.x, y: last.y, angleDeg: last.angleDeg };
  }

  // Binary search for segment containing targetS
  let lo = 0;
  let hi = samples.length - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= targetS && targetS <= samples[mid + 1].s) {
      const a = samples[mid];
      const b = samples[mid + 1];
      const span = Math.max(0.0001, b.s - a.s);
      const t = (targetS - a.s) / span;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angleDeg: angleDeg(a.x, a.y, b.x, b.y),
      };
    }
    if (samples[mid].s < targetS) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return { x: last.x, y: last.y, angleDeg: last.angleDeg };
}

/**
 * Slices the arrow track for a given forward travel offset (in SVG units).
 * Returns SVG path data `d` and arrowhead position + rotation angle.
 */
export function sliceArrowAtOffset(
  track: ArrowTrack,
  offset: number
): { pathD: string; headX: number; headY: number; headAngleDeg: number } {
  const sStart = offset;
  const sEnd = offset + track.bodyLength;
  const { samples } = track;

  const startPt = sampleAt(samples, sStart);
  const endPt = sampleAt(samples, sEnd);

  const parts: string[] = [`M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)}`];

  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (smp.s > sStart + 0.05 && smp.s < sEnd - 0.05) {
      parts.push(`L ${smp.x.toFixed(2)} ${smp.y.toFixed(2)}`);
    }
  }

  parts.push(`L ${endPt.x.toFixed(2)} ${endPt.y.toFixed(2)}`);

  return {
    pathD: parts.join(' '),
    headX: endPt.x,
    headY: endPt.y,
    headAngleDeg: endPt.angleDeg,
  };
}

/**
 * Generates an SVG polygon/path string centered at (0,0) pointing along +X (0 deg),
 * scaled proportionally to cellSize.
 */
export function getArrowheadPath(cellSize: number): string {
  const tip = cellSize * 0.19;
  const back = -cellSize * 0.065;
  const wing = cellSize * 0.135;
  const notch = -cellSize * 0.012;
  return `M ${tip.toFixed(2)} 0 L ${back.toFixed(2)} ${(-wing).toFixed(2)} L ${notch.toFixed(2)} 0 L ${back.toFixed(2)} ${wing.toFixed(2)} Z`;
}
