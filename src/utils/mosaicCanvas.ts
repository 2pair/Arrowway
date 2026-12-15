import { SvgViewBoxRect } from '../engine/geometry';

export interface MosaicViewportProjection {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Computes the SVG-to-canvas-buffer affine projection matching SVG `preserveAspectRatio="xMidYMid meet"`.
 */
export function computeMosaicViewportProjection(
  canvasWidth: number,
  canvasHeight: number,
  cssWidth: number,
  cssHeight: number,
  viewBox: SvgViewBoxRect
): MosaicViewportProjection | null {
  if (
    canvasWidth <= 0 ||
    canvasHeight <= 0 ||
    cssWidth <= 0 ||
    cssHeight <= 0 ||
    viewBox.w <= 0 ||
    viewBox.h <= 0
  ) {
    return null;
  }

  const fitCssScale = Math.min(cssWidth / viewBox.w, cssHeight / viewBox.h);
  if (fitCssScale <= 0) return null;

  const renderedCssW = viewBox.w * fitCssScale;
  const renderedCssH = viewBox.h * fitCssScale;
  const offCssX = (cssWidth - renderedCssW) / 2;
  const offCssY = (cssHeight - renderedCssH) / 2;

  const bufPerCssX = canvasWidth / cssWidth;
  const bufPerCssY = canvasHeight / cssHeight;

  return {
    scaleX: fitCssScale * bufPerCssX,
    scaleY: fitCssScale * bufPerCssY,
    offsetX: offCssX * bufPerCssX,
    offsetY: offCssY * bufPerCssY,
  };
}

export interface MosaicCanvasScratch {
  colEdges: Int32Array;
  rowEdges: Int32Array;
}

export function createMosaicCanvasScratch(cols: number, rows: number): MosaicCanvasScratch {
  return {
    colEdges: new Int32Array(Math.max(0, Math.floor(cols)) + 1),
    rowEdges: new Int32Array(Math.max(0, Math.floor(rows)) + 1),
  };
}

function fillMosaicAxisPixelEdges(
  out: Int32Array,
  gridOrigin: number,
  cellSize: number,
  count: number,
  viewBoxStart: number,
  scale: number,
  offset: number
): void {
  for (let i = 0; i <= count; i++) {
    const svgCoord = gridOrigin + i * cellSize;
    out[i] = Math.round((svgCoord - viewBoxStart) * scale + offset);
  }
}

/**
 * Computes contiguous integer device-pixel boundary coordinates [0..count] along one axis.
 * Because cell i ends at edges[i + 1] and cell i + 1 starts at edges[i + 1], adjacent tiles
 * share identical integer pixel boundaries with zero gaps, zero overlaps, and zero moiré.
 */
export function computeMosaicAxisPixelEdges(
  gridOrigin: number,
  cellSize: number,
  count: number,
  viewBoxStart: number,
  scale: number,
  offset: number
): Int32Array {
  const safeCount = Math.max(0, Math.floor(count));
  const edges = new Int32Array(safeCount + 1);
  fillMosaicAxisPixelEdges(edges, gridOrigin, cellSize, safeCount, viewBoxStart, scale, offset);
  return edges;
}

export interface MosaicCellDrawEntry {
  c: number;
  r: number;
  fill: string;
  alpha: number;
}

/**
 * Draws a contiguous grid of mosaic cells onto a 2D canvas using pre-snapped integer edges.
 */
export function drawMosaicCellsToCanvas(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  cssWidth: number,
  cssHeight: number,
  viewBox: SvgViewBoxRect,
  gridOriginX: number,
  gridOriginY: number,
  cellSize: number,
  cols: number,
  rows: number,
  cells: Iterable<MosaicCellDrawEntry>
): void {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  const proj = computeMosaicViewportProjection(
    canvasWidth,
    canvasHeight,
    cssWidth,
    cssHeight,
    viewBox
  );
  if (!proj) return;

  const colEdges = computeMosaicAxisPixelEdges(
    gridOriginX,
    cellSize,
    cols,
    viewBox.x,
    proj.scaleX,
    proj.offsetX
  );
  const rowEdges = computeMosaicAxisPixelEdges(
    gridOriginY,
    cellSize,
    rows,
    viewBox.y,
    proj.scaleY,
    proj.offsetY
  );

  let lastFill = '';
  let lastAlpha = -1;

  for (const cell of cells) {
    if (cell.alpha <= 0) continue;
    if (cell.c < 0 || cell.c >= cols || cell.r < 0 || cell.r >= rows) continue;

    const x0 = colEdges[cell.c];
    const x1 = colEdges[cell.c + 1];
    const y0 = rowEdges[cell.r];
    const y1 = rowEdges[cell.r + 1];
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) continue;
    if (x1 <= 0 || x0 >= canvasWidth || y1 <= 0 || y0 >= canvasHeight) continue;

    const clampedAlpha = cell.alpha >= 0.999 ? 1 : cell.alpha;
    if (clampedAlpha !== lastAlpha) {
      ctx.globalAlpha = clampedAlpha;
      lastAlpha = clampedAlpha;
    }
    if (cell.fill !== lastFill) {
      ctx.fillStyle = cell.fill;
      lastFill = cell.fill;
    }
    ctx.fillRect(x0, y0, w, h);
  }

  if (lastAlpha !== 1) {
    ctx.globalAlpha = 1;
  }
}

/**
 * Zero-allocation mosaic grid renderer that culls strictly to visible viewport rows/columns
 * before iterating cells, coalescing horizontally adjacent identical tiles with shared integer edges.
 */
export function drawMosaicGridToCanvas(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  cssWidth: number,
  cssHeight: number,
  viewBox: SvgViewBoxRect,
  gridOriginX: number,
  gridOriginY: number,
  cellSize: number,
  cols: number,
  rows: number,
  revealedFills: ArrayLike<string | null>,
  cellAlphas: Float32Array | null,
  hasAnyFading: boolean,
  scratch?: MosaicCanvasScratch
): void {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  const proj = computeMosaicViewportProjection(
    canvasWidth,
    canvasHeight,
    cssWidth,
    cssHeight,
    viewBox
  );
  if (!proj || cols <= 0 || rows <= 0) return;

  const colEdges =
    scratch && scratch.colEdges.length >= cols + 1
      ? scratch.colEdges
      : new Int32Array(cols + 1);
  const rowEdges =
    scratch && scratch.rowEdges.length >= rows + 1
      ? scratch.rowEdges
      : new Int32Array(rows + 1);

  fillMosaicAxisPixelEdges(colEdges, gridOriginX, cellSize, cols, viewBox.x, proj.scaleX, proj.offsetX);
  fillMosaicAxisPixelEdges(rowEdges, gridOriginY, cellSize, rows, viewBox.y, proj.scaleY, proj.offsetY);

  // Clamp strictly to visible [minCol..maxCol] x [minRow..maxRow]
  let minCol = 0;
  while (minCol < cols && colEdges[minCol + 1] <= 0) minCol++;
  let maxCol = cols - 1;
  while (maxCol >= minCol && colEdges[maxCol] >= canvasWidth) maxCol--;
  if (minCol > maxCol) return;

  let minRow = 0;
  while (minRow < rows && rowEdges[minRow + 1] <= 0) minRow++;
  let maxRow = rows - 1;
  while (maxRow >= minRow && rowEdges[maxRow] >= canvasHeight) maxRow--;
  if (minRow > maxRow) return;

  let lastFill = '';
  let lastAlpha = -1;

  for (let r = minRow; r <= maxRow; r++) {
    const y0 = rowEdges[r];
    const h = rowEdges[r + 1] - y0;
    if (h <= 0) continue;

    const rowBase = r * cols;
    let c = minCol;
    while (c <= maxCol) {
      const idx = rowBase + c;
      const fill = revealedFills[idx];
      if (!fill) {
        c++;
        continue;
      }

      const rawAlpha = hasAnyFading && cellAlphas ? cellAlphas[idx] : 1;
      if (rawAlpha <= 0) {
        c++;
        continue;
      }

      const x0 = colEdges[c];
      let x1 = colEdges[c + 1];
      const clampedAlpha = rawAlpha >= 0.999 ? 1 : rawAlpha;

      // Coalesce contiguous columns with identical fill and alpha into one integer rect
      let nextC = c + 1;
      while (nextC <= maxCol) {
        const nextIdx = rowBase + nextC;
        if (revealedFills[nextIdx] !== fill) break;
        const nextRawAlpha = hasAnyFading && cellAlphas ? cellAlphas[nextIdx] : 1;
        const nextClampedAlpha = nextRawAlpha >= 0.999 ? 1 : nextRawAlpha;
        if (nextClampedAlpha !== clampedAlpha) break;
        x1 = colEdges[nextC + 1];
        nextC++;
      }

      const w = x1 - x0;
      if (w > 0) {
        if (clampedAlpha !== lastAlpha) {
          ctx.globalAlpha = clampedAlpha;
          lastAlpha = clampedAlpha;
        }
        if (fill !== lastFill) {
          ctx.fillStyle = fill;
          lastFill = fill;
        }
        ctx.fillRect(x0, y0, w, h);
      }

      c = nextC;
    }
  }

  if (lastAlpha !== 1) {
    ctx.globalAlpha = 1;
  }
}
