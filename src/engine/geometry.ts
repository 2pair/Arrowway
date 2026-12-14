import { ArrowEntity, Direction, PuzzleBoard } from '../types/game';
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
  coordStr: string;
}

export interface ArrowTrack {
  samples: TrackSample[];
  bodyLength: number;
  totalLength: number;
  cellSize: number;
  strokeWidth: number;
  headTipOffset: number;
}

export interface RestSlice {
  pathD: string;
  headX: number;
  headY: number;
  headAngleDeg: number;
}

export interface BoardArrowGeometry {
  tracksById: Map<string, ArrowTrack>;
  restSlices: Map<string, RestSlice>;
  arrowheadPath: string;
  cellSize: number;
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

export interface SvgViewBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridLayoutMetrics {
  cellSize: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  dotR: number;
}

export function getGridLayout(cols: number, rows: number): GridLayoutMetrics {
  const { width: vbWidth, height: vbHeight, cellSize } = getBoardViewBox(cols, rows);
  const width = cellSize * cols;
  const height = cellSize * rows;
  return {
    cellSize,
    originX: (vbWidth - width) / 2,
    originY: (vbHeight - height) / 2,
    width,
    height,
    dotR: Math.max(0.55, Math.min(1.2, cellSize * 0.032)),
  };
}

export function mapClientPointToGridCell(
  clientX: number,
  clientY: number,
  svgRect: { left: number; top: number; width: number; height: number },
  viewBox: SvgViewBoxRect,
  gridOriginX: number,
  gridOriginY: number,
  cellSize: number,
  cols: number,
  rows: number
): { c: number; r: number } | null {
  if (svgRect.width <= 0 || svgRect.height <= 0 || viewBox.w <= 0 || viewBox.h <= 0 || cellSize <= 0) {
    return null;
  }

  const scale = Math.min(svgRect.width / viewBox.w, svgRect.height / viewBox.h);
  if (scale <= 0) return null;

  const renderedW = viewBox.w * scale;
  const renderedH = viewBox.h * scale;
  const renderedLeft = svgRect.left + (svgRect.width - renderedW) / 2;
  const renderedTop = svgRect.top + (svgRect.height - renderedH) / 2;

  const svgX = viewBox.x + (clientX - renderedLeft) / scale;
  const svgY = viewBox.y + (clientY - renderedTop) / scale;

  const c = Math.floor((svgX - gridOriginX) / cellSize);
  const r = Math.floor((svgY - gridOriginY) / cellSize);
  if (c < 0 || c >= cols || r < 0 || r >= rows) {
    return null;
  }
  return { c, r };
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
  const { width, height, cellSize } = getBoardViewBox(cols, rows);
  const offsetX = (width - cellSize * cols) / 2;
  const offsetY = (height - cellSize * rows) / 2;

  const centers = arrow.cells.map((cell) => ({
    x: offsetX + (cell.c + 0.5) * cellSize,
    y: offsetY + (cell.r + 0.5) * cellSize,
  }));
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

  // Convert body waypoints into rounded-corner polyline points
  const waypoints = [...centers, basePoint];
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

    if (u1x * u2x + u1y * u2y > 0.995) continue;

    const r = Math.min(cornerRadius, d1 * 0.45, d2 * 0.45);
    const pStartX = curr.x - u1x * r;
    const pStartY = curr.y - u1y * r;
    const pEndX = curr.x + u2x * r;
    const pEndY = curr.y + u2y * r;

    for (let step = 0; step <= curveSteps; step++) {
      const t = step / curveSteps;
      const omt = 1 - t;
      bodyPoints.push({
        x: omt * omt * pStartX + 2 * omt * t * curr.x + t * t * pEndX,
        y: omt * omt * pStartY + 2 * omt * t * curr.y + t * t * pEndY,
      });
    }
  }

  bodyPoints.push(basePoint);

  // Build deduplicated cumulative arc-length samples with pre-formatted coordinates
  const dedupedPoints: { x: number; y: number; s: number }[] = [];
  let s = 0;
  for (let i = 0; i < bodyPoints.length; i++) {
    const p = bodyPoints[i];
    if (dedupedPoints.length > 0) {
      const prev = dedupedPoints[dedupedPoints.length - 1];
      const seg = dist(prev.x, prev.y, p.x, p.y);
      if (seg < 0.001) continue;
      s += seg;
    }
    dedupedPoints.push({ x: p.x, y: p.y, s });
  }

  const exitAngle = dirToAngleDeg(arrow.dir);
  const samples: TrackSample[] = dedupedPoints.map((p, idx) => {
    const nextP = dedupedPoints[idx + 1];
    return {
      x: p.x,
      y: p.y,
      s: p.s,
      angleDeg: nextP ? angleDeg(p.x, p.y, nextP.x, nextP.y) : exitAngle,
      coordStr: `${p.x.toFixed(2)} ${p.y.toFixed(2)}`,
    };
  });

  const bodyLength = s;
  samples.push({
    x: exitPoint.x,
    y: exitPoint.y,
    s: bodyLength + exitDist,
    angleDeg: exitAngle,
    coordStr: `${exitPoint.x.toFixed(2)} ${exitPoint.y.toFixed(2)}`,
  });

  return {
    samples,
    bodyLength,
    totalLength: bodyLength + exitDist,
    cellSize,
    strokeWidth: Math.max(0.95, Math.min(2.8, cellSize * 0.095)),
    headTipOffset: cellSize * 0.19,
  };
}

function sampleAt(
  samples: TrackSample[],
  targetS: number
): { x: number; y: number; angleDeg: number; segIdx: number } {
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
      segIdx: 0,
    };
  }

  const lastIdx = samples.length - 1;
  const last = samples[lastIdx];
  if (targetS >= last.s) {
    return { x: last.x, y: last.y, angleDeg: last.angleDeg, segIdx: lastIdx };
  }

  let lo = 0;
  let hi = lastIdx - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const a = samples[mid];
    const b = samples[mid + 1];
    if (a.s <= targetS && targetS <= b.s) {
      const span = Math.max(0.0001, b.s - a.s);
      const t = (targetS - a.s) / span;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angleDeg: angleDeg(a.x, a.y, b.x, b.y),
        segIdx: mid,
      };
    }
    if (a.s < targetS) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return { x: last.x, y: last.y, angleDeg: last.angleDeg, segIdx: lastIdx };
}

/**
 * Slices the arrow track for a given forward travel offset (in SVG units).
 * Returns SVG path data `d` and arrowhead position + rotation angle.
 */
export function sliceArrowAtOffset(
  track: ArrowTrack,
  offset: number
): RestSlice {
  const sStart = offset;
  const sEnd = offset + track.bodyLength;
  const { samples } = track;

  const startPt = sampleAt(samples, sStart);
  const endPt = sampleAt(samples, sEnd);

  const parts: string[] = [`M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)}`];
  const fromIdx = Math.max(0, startPt.segIdx + 1);
  const toIdx = Math.min(samples.length - 1, endPt.segIdx);

  for (let i = fromIdx; i <= toIdx; i++) {
    const smp = samples[i];
    if (smp.s > sStart + 0.05 && smp.s < sEnd - 0.05) {
      parts.push(`L ${smp.coordStr}`);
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

const boardGeometryCache = new WeakMap<PuzzleBoard, BoardArrowGeometry>();

/**
 * Computes and caches per-board arrow tracks, rest slices, and arrowhead geometry
 * so MainMenu and ArrowBoard reuse precomputed vector paths without rebuilding.
 */
export function getBoardArrowGeometry(board: PuzzleBoard): BoardArrowGeometry {
  const cached = boardGeometryCache.get(board);
  if (cached) return cached;

  const { cellSize } = getBoardViewBox(board.cols, board.rows);
  const arrowheadPath = getArrowheadPath(cellSize);
  const tracksById = new Map<string, ArrowTrack>();
  const restSlices = new Map<string, RestSlice>();

  for (const arrow of board.arrows) {
    const track = buildArrowTrack(arrow, board.cols, board.rows);
    tracksById.set(arrow.id, track);
    restSlices.set(arrow.id, sliceArrowAtOffset(track, 0));
  }

  const computed: BoardArrowGeometry = {
    tracksById,
    restSlices,
    arrowheadPath,
    cellSize,
  };
  boardGeometryCache.set(board, computed);
  return computed;
}
