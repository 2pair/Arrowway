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

function buildArrowTrackWithLayout(
  arrow: ArrowEntity,
  cellSize: number,
  offsetX: number,
  offsetY: number
): ArrowTrack {
  const cells = arrow.cells;
  const cellCount = cells.length;
  const { dc, dr } = DIR_DELTA[arrow.dir];

  const lastCell = cells[cellCount - 1];
  const neckLeadDist = cellSize * 0.25;
  const baseX = offsetX + (lastCell.c + 0.5) * cellSize + dc * neckLeadDist;
  const baseY = offsetY + (lastCell.r + 0.5) * cellSize + dr * neckLeadDist;

  // Extend straight exit ray 3600 SVG units past the head so it clears any screen edge
  const exitDist = 3600;
  const exitX = baseX + dc * exitDist;
  const exitY = baseY + dr * exitDist;

  const wpCount = cellCount + 1;
  const wpX = new Float64Array(wpCount);
  const wpY = new Float64Array(wpCount);
  for (let i = 0; i < cellCount; i++) {
    wpX[i] = offsetX + (cells[i].c + 0.5) * cellSize;
    wpY[i] = offsetY + (cells[i].r + 0.5) * cellSize;
  }
  wpX[cellCount] = baseX;
  wpY[cellCount] = baseY;

  const bodyX: number[] = [wpX[0]];
  const bodyY: number[] = [wpY[0]];
  const cornerRadius = cellSize * 0.28;
  const curveSteps = 6;

  for (let i = 1; i < wpCount - 1; i++) {
    const prevX = wpX[i - 1];
    const prevY = wpY[i - 1];
    const currX = wpX[i];
    const currY = wpY[i];
    const nextX = wpX[i + 1];
    const nextY = wpY[i + 1];

    const d1 = dist(prevX, prevY, currX, currY);
    const d2 = dist(currX, currY, nextX, nextY);
    if (d1 < 0.001 || d2 < 0.001) continue;

    const u1x = (currX - prevX) / d1;
    const u1y = (currY - prevY) / d1;
    const u2x = (nextX - currX) / d2;
    const u2y = (nextY - currY) / d2;

    if (u1x * u2x + u1y * u2y > 0.995) continue;

    const r = Math.min(cornerRadius, d1 * 0.45, d2 * 0.45);
    const pStartX = currX - u1x * r;
    const pStartY = currY - u1y * r;
    const pEndX = currX + u2x * r;
    const pEndY = currY + u2y * r;

    for (let step = 0; step <= curveSteps; step++) {
      const t = step / curveSteps;
      const omt = 1 - t;
      bodyX.push(omt * omt * pStartX + 2 * omt * t * currX + t * t * pEndX);
      bodyY.push(omt * omt * pStartY + 2 * omt * t * currY + t * t * pEndY);
    }
  }

  bodyX.push(baseX);
  bodyY.push(baseY);

  // Build deduplicated cumulative arc-length samples with pre-formatted coordinates
  const dedupX: number[] = [];
  const dedupY: number[] = [];
  const dedupS: number[] = [];
  let s = 0;
  for (let i = 0; i < bodyX.length; i++) {
    const px = bodyX[i];
    const py = bodyY[i];
    if (dedupX.length > 0) {
      const prevIdx = dedupX.length - 1;
      const seg = dist(dedupX[prevIdx], dedupY[prevIdx], px, py);
      if (seg < 0.001) continue;
      s += seg;
    }
    dedupX.push(px);
    dedupY.push(py);
    dedupS.push(s);
  }

  const exitAngle = dirToAngleDeg(arrow.dir);
  const dedupLen = dedupX.length;
  const samples: TrackSample[] = new Array(dedupLen + 1);
  for (let idx = 0; idx < dedupLen; idx++) {
    const px = dedupX[idx];
    const py = dedupY[idx];
    const hasNext = idx + 1 < dedupLen;
    samples[idx] = {
      x: px,
      y: py,
      s: dedupS[idx],
      angleDeg: hasNext ? angleDeg(px, py, dedupX[idx + 1], dedupY[idx + 1]) : exitAngle,
      coordStr: `${px.toFixed(2)} ${py.toFixed(2)}`,
    };
  }

  const bodyLength = s;
  samples[dedupLen] = {
    x: exitX,
    y: exitY,
    s: bodyLength + exitDist,
    angleDeg: exitAngle,
    coordStr: `${exitX.toFixed(2)} ${exitY.toFixed(2)}`,
  };

  return {
    samples,
    bodyLength,
    totalLength: bodyLength + exitDist,
    cellSize,
    strokeWidth: Math.max(0.95, Math.min(2.8, cellSize * 0.095)),
    headTipOffset: cellSize * 0.19,
  };
}

/**
 * Builds a smooth rounded-corner polyline sampled by cumulative arc length,
 * extending far beyond the board so valid arrows snake all the way off the screen.
 */
export function buildArrowTrack(arrow: ArrowEntity, cols: number, rows: number): ArrowTrack {
  const { width, height, cellSize } = getBoardViewBox(cols, rows);
  const offsetX = (width - cellSize * cols) / 2;
  const offsetY = (height - cellSize * rows) / 2;
  return buildArrowTrackWithLayout(arrow, cellSize, offsetX, offsetY);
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

  const { width, height, cellSize } = getBoardViewBox(board.cols, board.rows);
  const offsetX = (width - cellSize * board.cols) / 2;
  const offsetY = (height - cellSize * board.rows) / 2;
  const arrowheadPath = getArrowheadPath(cellSize);
  const tracksById = new Map<string, ArrowTrack>();
  const restSlices = new Map<string, RestSlice>();

  for (let i = 0; i < board.arrows.length; i++) {
    const arrow = board.arrows[i];
    const track = buildArrowTrackWithLayout(arrow, cellSize, offsetX, offsetY);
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
