import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ARROW_INK_COLOR,
  ARROW_INK_HOVER,
  ArrowTrack,
  BOARD_PADDING,
  ERROR_COLOR,
  getBoardArrowGeometry,
  getBoardViewBox,
  getCellCenter,
  getGridLayout,
  mapClientPointToGridCell,
  RestSlice,
  sliceArrowAtOffset,
  SvgViewBoxRect,
} from '../engine/geometry';
import { DIR_DELTA } from '../engine/puzzleGenerator';
import { ArrowEntity, GridCoord, PuzzleBoard } from '../types/game';
import {
  ArtworkPuzzleData,
  computeFullArtBounds,
  computeMosaicPixelDelayMs,
  PIXEL_FADE_DURATION_MS,
} from '../utils/artMode';
import {
  createMosaicCanvasScratch,
  drawMosaicGridToCanvas,
  MosaicCanvasScratch,
} from '../utils/mosaicCanvas';

export interface ActiveErrorPulse {
  key: number;
  arrowId: string;
  blockingArrowId: string;
  hitCell: GridCoord;
  distanceCells: number;
  startedAt: number;
}

export interface ActiveExitAnim {
  arrow: ArrowEntity;
  startedAt: number;
}

export interface BoardViewportTransform {
  scale: number;
  panX: number;
  panY: number;
}

export interface ArrowBoardProps {
  board: PuzzleBoard;
  clearedIds: Set<string>;
  exitingAnims: ActiveExitAnim[];
  errorPulse: ActiveErrorPulse | null;
  hintArrowId: string | null;
  disabled: boolean;
  darkMode?: boolean;
  artData?: ArtworkPuzzleData | null;
  showOriginalArt?: boolean;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  transform: BoardViewportTransform;
  onTransformChange: React.Dispatch<React.SetStateAction<BoardViewportTransform>>;
  onLiveTransformChange?: (transform: BoardViewportTransform) => void;
  onMaxZoomChange?: (maxZoom: number) => void;
  onArrowClick: (arrow: ArrowEntity) => void;
  onExitComplete: (arrowId: string) => void;
}

export const MIN_ZOOM = 1;
export const DEFAULT_MAX_ZOOM = 8;
export const MAX_ZOOM_CAP = 32;
export const TARGET_MAX_CELL_PX = 68;

export function getMaxZoom(
  boardCols: number,
  boardRows: number,
  containerWidth: number,
  containerHeight: number
): number {
  if (containerWidth <= 0 || containerHeight <= 0) return DEFAULT_MAX_ZOOM;
  const vb = getBoardViewBox(boardCols, boardRows);
  const baseFitScale = Math.min(containerWidth / vb.width, containerHeight / vb.height);
  const baseCellPx = vb.cellSize * baseFitScale;
  if (baseCellPx <= 0) return DEFAULT_MAX_ZOOM;
  return Math.min(MAX_ZOOM_CAP, Math.max(DEFAULT_MAX_ZOOM, TARGET_MAX_CELL_PX / baseCellPx));
}

export function clampTransform(
  scale: number,
  panX: number,
  panY: number,
  width: number,
  height: number,
  maxScale = DEFAULT_MAX_ZOOM,
  puzzleViewBox?: { width: number; height: number }
): BoardViewportTransform {
  const clampedScale = Math.min(maxScale, Math.max(MIN_ZOOM, scale));
  if (clampedScale <= 1.001 || width <= 0 || height <= 0) {
    return { scale: 1, panX: 0, panY: 0 };
  }

  if (!puzzleViewBox || puzzleViewBox.width <= 0 || puzzleViewBox.height <= 0) {
    const minX = width * (1 - clampedScale);
    const minY = height * (1 - clampedScale);
    return {
      scale: clampedScale,
      panX: Math.min(0, Math.max(minX, panX)),
      panY: Math.min(0, Math.max(minY, panY)),
    };
  }

  const baseFitScale = Math.min(width / puzzleViewBox.width, height / puzzleViewBox.height);
  const puzzleW = puzzleViewBox.width * baseFitScale;
  const puzzleH = puzzleViewBox.height * baseFitScale;
  const pLeft = (width - puzzleW) / 2;
  const pRight = pLeft + puzzleW;
  const pTop = (height - puzzleH) / 2;
  const pBottom = pTop + puzzleH;

  const clampedPanX =
    puzzleW * clampedScale <= width
      ? (width * (1 - clampedScale)) / 2
      : Math.min(-pLeft * clampedScale, Math.max(width - pRight * clampedScale, panX));

  const clampedPanY =
    puzzleH * clampedScale <= height
      ? (height * (1 - clampedScale)) / 2
      : Math.min(-pTop * clampedScale, Math.max(height - pBottom * clampedScale, panY));

  return {
    scale: clampedScale,
    panX: clampedPanX,
    panY: clampedPanY,
  };
}

function computeViewBoxRect(
  transform: BoardViewportTransform,
  width: number,
  height: number,
  baseWidth: number,
  baseHeight: number
): SvgViewBoxRect {
  if (width <= 0 || height <= 0) {
    return { x: 0, y: 0, w: baseWidth, h: baseHeight };
  }
  const baseFitScale = Math.min(width / baseWidth, height / baseHeight);
  const fitW = width / baseFitScale;
  const fitH = height / baseFitScale;
  const originX = (baseWidth - fitW) / 2;
  const originY = (baseHeight - fitH) / 2;
  return {
    x: originX + (-transform.panX / transform.scale) / baseFitScale,
    y: originY + (-transform.panY / transform.scale) / baseFitScale,
    w: fitW / transform.scale,
    h: fitH / transform.scale,
  };
}

function easeOutSnake(t: number): number {
  return 0.42 * t + 0.58 * t * t;
}

function computeErrorOffset(t: number, maxLunge: number): { along: number; perp: number } {
  if (t < 0.20) {
    const p = t / 0.20;
    const eased = 1 - (1 - p) * (1 - p);
    return { along: eased * maxLunge, perp: 0 };
  }
  const u = (t - 0.20) / 0.80;
  const decay = Math.exp(-4.6 * u);
  const along = maxLunge * decay * Math.cos(u * Math.PI * 3.5);
  const perp = u < 0.45 ? Math.sin(u * Math.PI * 8) * 3.0 * (1 - u / 0.45) : 0;
  return { along, perp };
}

interface ActiveArrowProps {
  arrow: ArrowEntity;
  track: ArrowTrack;
  rest: RestSlice;
  arrowheadPath: string;
  isHinted: boolean;
  isBlockingFlash: boolean;
  errorEvent: ActiveErrorPulse | null;
  inkColor: string;
  errorColor: string;
  blockingColor: string;
  hintGreen: string;
}

const ActiveArrow = React.memo<ActiveArrowProps>(({
  arrow,
  track,
  rest,
  arrowheadPath,
  isHinted,
  isBlockingFlash,
  errorEvent,
  inkColor,
  errorColor,
  blockingColor,
  hintGreen,
}) => {
  const groupRef = useRef<SVGGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const headRef = useRef<SVGPathElement | null>(null);

  const color = isBlockingFlash ? blockingColor : isHinted ? hintGreen : inkColor;
  const restTransform = `translate(${rest.headX.toFixed(2)} ${rest.headY.toFixed(2)}) rotate(${rest.headAngleDeg.toFixed(2)})`;
  const strokeWidthStr = track.strokeWidth.toFixed(2);

  // Dynamic grow-and-shrink animation when hinted
  useEffect(() => {
    if (!isHinted || errorEvent || isBlockingFlash) return;

    const pathEl = pathRef.current;
    const headEl = headRef.current;
    if (!pathEl || !headEl) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const strokeSmall = track.strokeWidth;
    const strokeLarge = track.strokeWidth * 2.325;
    const scaleSmall = 1.0;
    const scaleLarge = 1.95;

    if (prefersReducedMotion) {
      pathEl.setAttribute('stroke-width', (track.strokeWidth * 1.6).toFixed(2));
      headEl.setAttribute(
        'transform',
        `${restTransform} scale(1.3)`
      );
      return () => {
        pathEl.setAttribute('stroke-width', strokeWidthStr);
        headEl.setAttribute('transform', restTransform);
      };
    }

    let rafId = 0;
    const periodMs = 850;

    const tick = (now: number) => {
      const phase = (now % periodMs) / periodMs;
      const pulse = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
      const curStroke = strokeSmall + (strokeLarge - strokeSmall) * pulse;
      const curScale = scaleSmall + (scaleLarge - scaleSmall) * pulse;

      pathEl.setAttribute('stroke-width', curStroke.toFixed(2));
      headEl.setAttribute(
        'transform',
        `${restTransform} scale(${curScale.toFixed(3)})`
      );

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      pathEl.setAttribute('stroke-width', strokeWidthStr);
      headEl.setAttribute('transform', restTransform);
    };
  }, [isHinted, errorEvent, isBlockingFlash, track.strokeWidth, strokeWidthStr, restTransform]);

  useEffect(() => {
    if (!errorEvent) return;

    const pathEl = pathRef.current;
    const headEl = headRef.current;
    const grpEl = groupRef.current;
    if (!pathEl || !headEl || !grpEl) return;

    const duration = 460;
    const { dc, dr } = DIR_DELTA[arrow.dir];
    const perpX = -dr;
    const perpY = dc;
    const maxLunge = Math.min(
      track.cellSize * 0.92,
      Math.max(track.cellSize * 0.44, (errorEvent.distanceCells - 0.45) * track.cellSize * 0.8)
    );

    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - errorEvent.startedAt;
      const t = Math.min(1, Math.max(0, elapsed / duration));

      const { along, perp } = computeErrorOffset(t, maxLunge);
      const sliced = sliceArrowAtOffset(track, along);

      pathEl.setAttribute('d', sliced.pathD);
      headEl.setAttribute(
        'transform',
        `translate(${sliced.headX.toFixed(2)} ${sliced.headY.toFixed(2)}) rotate(${sliced.headAngleDeg.toFixed(2)})`
      );
      grpEl.setAttribute(
        'transform',
        `translate(${(perpX * perp).toFixed(2)} ${(perpY * perp).toFixed(2)})`
      );

      const inFlash = t < 0.78;
      const strokeColor = inFlash ? errorColor : isHinted ? hintGreen : inkColor;
      pathEl.setAttribute('stroke', strokeColor);
      headEl.setAttribute('fill', strokeColor);

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        pathEl.setAttribute('d', rest.pathD);
        pathEl.setAttribute('stroke', isHinted ? hintGreen : inkColor);
        pathEl.setAttribute('stroke-width', strokeWidthStr);
        headEl.setAttribute('transform', restTransform);
        headEl.setAttribute('fill', isHinted ? hintGreen : inkColor);
        grpEl.removeAttribute('transform');
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      pathEl.setAttribute('d', rest.pathD);
      pathEl.setAttribute('stroke', isHinted ? hintGreen : inkColor);
      pathEl.setAttribute('stroke-width', strokeWidthStr);
      headEl.setAttribute('transform', restTransform);
      headEl.setAttribute('fill', isHinted ? hintGreen : inkColor);
      grpEl.removeAttribute('transform');
    };
  }, [errorEvent, arrow.dir, track, rest, restTransform, strokeWidthStr, errorColor, inkColor, isHinted, hintGreen]);

  return (
    <g ref={groupRef}>
      <path
        ref={pathRef}
        d={rest.pathD}
        stroke={color}
        strokeWidth={strokeWidthStr}
      />
      <path
        ref={headRef}
        d={arrowheadPath}
        fill={color}
        stroke="none"
        transform={restTransform}
      />
    </g>
  );
});

interface ExitingArrowProps {
  arrow: ArrowEntity;
  track: ArrowTrack;
  rest: RestSlice;
  arrowheadPath: string;
  startedAt: number;
  inkColor: string;
  onComplete: (arrowId: string) => void;
}

const ExitingArrow = React.memo<ExitingArrowProps>(({
  arrow,
  track,
  rest,
  arrowheadPath,
  startedAt,
  inkColor,
  onComplete,
}) => {
  const pathRef = useRef<SVGPathElement | null>(null);
  const headRef = useRef<SVGPathElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useLayoutEffect(() => {
    if (pathRef.current) {
      pathRef.current.setAttribute('d', rest.pathD);
    }
    if (headRef.current) {
      headRef.current.setAttribute(
        'transform',
        `translate(${rest.headX.toFixed(2)} ${rest.headY.toFixed(2)}) rotate(${rest.headAngleDeg.toFixed(2)})`
      );
    }
  }, [rest]);

  useEffect(() => {
    const pathEl = pathRef.current;
    const headEl = headRef.current;
    if (!pathEl || !headEl) return;

    const duration = 640;
    const maxTravel = track.bodyLength + 2400;
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const t = Math.min(1, Math.max(0, elapsed / duration));
      const offset = easeOutSnake(t) * maxTravel;
      const sliced = sliceArrowAtOffset(track, offset);

      pathEl.setAttribute('d', sliced.pathD);
      headEl.setAttribute(
        'transform',
        `translate(${sliced.headX.toFixed(2)} ${sliced.headY.toFixed(2)}) rotate(${sliced.headAngleDeg.toFixed(2)})`
      );

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        onCompleteRef.current(arrow.id);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [arrow.id, track, startedAt]);

  return (
    <g className="pointer-events-none">
      <path
        ref={pathRef}
        fill="none"
        stroke={inkColor}
        strokeWidth={track.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path ref={headRef} d={arrowheadPath} fill={inkColor} />
    </g>
  );
});

interface CollisionSparkProps {
  headX: number;
  headY: number;
  impactX: number;
  impactY: number;
  cellSize: number;
  startedAt: number;
  errorColor: string;
}

const CollisionSpark = React.memo<CollisionSparkProps>(({
  headX,
  headY,
  impactX,
  impactY,
  cellSize,
  startedAt,
  errorColor,
}) => {
  const grpRef = useRef<SVGGElement | null>(null);
  const ringRef = useRef<SVGCircleElement | null>(null);

  useEffect(() => {
    const grpEl = grpRef.current;
    const ringEl = ringRef.current;
    if (!grpEl || !ringEl) return;

    const duration = 420;
    const baseR = Math.max(4, cellSize * 0.14);
    const expandR = Math.max(9, cellSize * 0.34);
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
      const opacity = t < 0.18 ? t / 0.18 : Math.max(0, 1 - (t - 0.18) / 0.82);
      const r = baseR + (expandR - baseR) * (1 - Math.pow(1 - t, 2));
      grpEl.setAttribute('opacity', opacity.toFixed(3));
      ringEl.setAttribute('r', r.toFixed(2));
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [cellSize, startedAt]);

  return (
    <g ref={grpRef} opacity={0} className="pointer-events-none">
      <line
        x1={headX}
        y1={headY}
        x2={impactX}
        y2={impactY}
        stroke={errorColor}
        strokeWidth={Math.max(1.4, cellSize * 0.05)}
        strokeDasharray="4 4"
        strokeLinecap="round"
        opacity={0.75}
      />
      <circle
        ref={ringRef}
        cx={impactX}
        cy={impactY}
        r={Math.max(5, cellSize * 0.18)}
        fill="none"
        stroke={errorColor}
        strokeWidth={2}
      />
      <circle
        cx={impactX}
        cy={impactY}
        r={Math.max(2, cellSize * 0.075)}
        fill={errorColor}
      />
    </g>
  );
});

export const ArrowBoard: React.FC<ArrowBoardProps> = ({
  board,
  clearedIds,
  exitingAnims,
  errorPulse,
  hintArrowId,
  disabled,
  darkMode = false,
  artData = null,
  showOriginalArt = false,
  containerRef: externalContainerRef,
  transform,
  onTransformChange,
  onLiveTransformChange,
  onMaxZoomChange,
  onArrowClick,
  onExitComplete,
}) => {
  const internalContainerRef = useRef<HTMLDivElement | null>(null);
  const containerRef = externalContainerRef ?? internalContainerRef;
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const containerSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  containerSizeRef.current = containerSize;

  interface ActivePointerRecord {
    id: number;
    pointerType: string;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    prevX: number;
    prevY: number;
    startTime: number;
    isDragOrPinch: boolean;
  }

  const activePointersRef = useRef<Map<number, ActivePointerRecord>>(new Map());
  const pinchStateRef = useRef<{
    startDist: number;
    startScale: number;
    lastMidX: number;
    lastMidY: number;
    isPinching: boolean;
  } | null>(null);
  const lastHandledTapTimeRef = useRef<number>(0);
  const clearedIdsRef = useRef<Set<string>>(clearedIds);
  clearedIdsRef.current = clearedIds;

  // Live gesture transform state decoupled from React commit rate for 60/120fps pan & zoom
  const liveTransformRef = useRef<BoardViewportTransform>(transform);
  const lastPropTransformRef = useRef<BoardViewportTransform>(transform);
  const gestureDirtyRef = useRef<boolean>(false);
  const gestureRafRef = useRef<number | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const cachedBoardRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  const showOriginalArtRef = useRef(showOriginalArt);
  showOriginalArtRef.current = showOriginalArt;
  const [hoveredArrowId, setHoveredArrowId] = useState<string | null>(null);

  const bgSvgRef = useRef<SVGSVGElement | null>(null);
  const mosaicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const layer2ContainerRef = useRef<HTMLDivElement | null>(null);
  const layer2SvgRef = useRef<SVGSVGElement | null>(null);
  const gridDotsRectRef = useRef<SVGRectElement | null>(null);
  const artClipRectRef = useRef<SVGRectElement | null>(null);
  const artImageRef = useRef<SVGImageElement | null>(null);
  const revealCompleteRef = useRef<boolean>(false);

  const viewBox = useMemo(() => getBoardViewBox(board.cols, board.rows), [board.cols, board.rows]);
  const maxZoom = useMemo(
    () => getMaxZoom(board.cols, board.rows, containerSize.width, containerSize.height),
    [board.cols, board.rows, containerSize.width, containerSize.height]
  );

  useEffect(() => {
    onMaxZoomChange?.(maxZoom);
  }, [maxZoom, onMaxZoomChange]);

  const refreshBoardRect = useCallback((): { left: number; top: number; width: number; height: number } | null => {
    const el = svgRef.current ?? containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      cachedBoardRectRef.current = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }
    return cachedBoardRectRef.current;
  }, [containerRef]);

  const { tracksById, restSlices, arrowheadPath } = useMemo(
    () => getBoardArrowGeometry(board),
    [board]
  );

  const gridLayout = useMemo(
    () => getGridLayout(board.cols, board.rows),
    [board.cols, board.rows]
  );

  const arrowById = useMemo(() => {
    const map = new Map<string, ArrowEntity>();
    for (const arrow of board.arrows) {
      map.set(arrow.id, arrow);
    }
    return map;
  }, [board.arrows]);

  const staticArrowByCell = useMemo(() => {
    const map = new Map<number, ArrowEntity>();
    for (const arrow of board.arrows) {
      for (const cell of arrow.cells) {
        map.set(cell.r * board.cols + cell.c, arrow);
      }
    }
    return map;
  }, [board]);

  const sampleCellSize = gridLayout.cellSize;

  const collisionVisual = useMemo(() => {
    if (!errorPulse) return null;
    const arrow = arrowById.get(errorPulse.arrowId);
    if (!arrow) return null;
    const head = arrow.cells[arrow.cells.length - 1];
    const headPt = getCellCenter(head.c, head.r, board.cols, board.rows);
    const hitPt = getCellCenter(errorPulse.hitCell.c, errorPulse.hitCell.r, board.cols, board.rows);
    const { dc, dr } = DIR_DELTA[arrow.dir];
    const impactX = hitPt.x - dc * (sampleCellSize * 0.18);
    const impactY = hitPt.y - dr * (sampleCellSize * 0.18);
    return {
      headX: headPt.x + dc * (sampleCellSize * 0.36),
      headY: headPt.y + dr * (sampleCellSize * 0.36),
      impactX,
      impactY,
    };
  }, [errorPulse, arrowById, board.cols, board.rows, sampleCellSize]);

  const inkColor = darkMode ? '#F1F5F9' : ARROW_INK_COLOR;
  const hoverColor = darkMode ? '#FFFFFF' : ARROW_INK_HOVER;
  const errorColor = darkMode ? '#F87171' : ERROR_COLOR;
  const blockingColor = darkMode ? '#FBBF24' : '#B45309';
  const dotColor = darkMode ? '#243145' : '#E2E8F0';
  const hintGreen = darkMode ? '#34D399' : '#059669';

  const activeArrows = useMemo(
    () => board.arrows.filter((a) => !clearedIds.has(a.id)),
    [board.arrows, clearedIds]
  );

  useEffect(() => {
    if (disabled || showOriginalArt || (hoveredArrowId !== null && clearedIds.has(hoveredArrowId))) {
      setHoveredArrowId(null);
    }
  }, [disabled, showOriginalArt, hoveredArrowId, clearedIds]);

  const matchingArt =
    artData && artData.cols === board.cols && artData.rows === board.rows ? artData : null;
  const arrowColors = matchingArt
    ? darkMode
      ? matchingArt.arrowColorsDark
      : matchingArt.arrowColorsLight
    : null;

  // Incremental zero-churn revealed grid & fade buffers
  const lastBoardIdRef = useRef<string>(board.id);
  const lastArtRef = useRef<ArtworkPuzzleData | null>(matchingArt);
  const revealedFillsRef = useRef<(string | null)[]>([]);
  const cellAlphasRef = useRef<Float32Array>(new Float32Array(0));
  const syncedRevealedIdsRef = useRef<Set<string>>(new Set());
  const revealedCountRef = useRef<number>(0);
  const canvasScratchRef = useRef<MosaicCanvasScratch | null>(null);
  const activePixelFadesRef = useRef<Map<string, { startedAt: number; arrow: ArrowEntity }>>(
    new Map()
  );
  const completedPixelFadesRef = useRef<Set<string>>(new Set());

  const totalCells = board.cols * board.rows;
  if (
    lastBoardIdRef.current !== board.id ||
    lastArtRef.current !== matchingArt ||
    revealedFillsRef.current.length !== totalCells
  ) {
    lastBoardIdRef.current = board.id;
    lastArtRef.current = matchingArt;
    revealedFillsRef.current = new Array<string | null>(totalCells).fill(null);
    cellAlphasRef.current = new Float32Array(totalCells).fill(1);
    syncedRevealedIdsRef.current.clear();
    revealedCountRef.current = 0;
    canvasScratchRef.current = createMosaicCanvasScratch(board.cols, board.rows);
    activePixelFadesRef.current.clear();
    completedPixelFadesRef.current.clear();
  } else if (clearedIds.size === 0 && syncedRevealedIdsRef.current.size > 0) {
    revealedFillsRef.current.fill(null);
    cellAlphasRef.current.fill(1);
    syncedRevealedIdsRef.current.clear();
    revealedCountRef.current = 0;
    activePixelFadesRef.current.clear();
    completedPixelFadesRef.current.clear();
  }

  if (matchingArt) {
    if (clearedIds.size < syncedRevealedIdsRef.current.size) {
      revealedFillsRef.current.fill(null);
      syncedRevealedIdsRef.current.clear();
      revealedCountRef.current = 0;
    }

    if (clearedIds.size !== syncedRevealedIdsRef.current.size) {
      for (const id of clearedIds) {
        if (syncedRevealedIdsRef.current.has(id)) continue;
        syncedRevealedIdsRef.current.add(id);
        const arrow = arrowById.get(id);
        if (!arrow) continue;
        for (let idx = 0; idx < arrow.cells.length; idx++) {
          const cell = arrow.cells[idx];
          const cellIdx = cell.r * board.cols + cell.c;
          const fill = matchingArt.cellColors[cellIdx];
          if (fill) {
            revealedFillsRef.current[cellIdx] = fill;
            revealedCountRef.current += 1;
          }
        }
      }
    }

    for (const anim of exitingAnims) {
      if (
        !activePixelFadesRef.current.has(anim.arrow.id) &&
        !completedPixelFadesRef.current.has(anim.arrow.id)
      ) {
        activePixelFadesRef.current.set(anim.arrow.id, {
          startedAt: anim.startedAt,
          arrow: anim.arrow,
        });
      }
    }
  }

  const shouldMountOriginalImage =
    matchingArt !== null && (showOriginalArt || activeArrows.length <= 6);

  const fullArtBounds = useMemo(() => {
    if (!matchingArt) return null;
    return computeFullArtBounds(
      gridLayout.originX,
      gridLayout.originY,
      gridLayout.width,
      gridLayout.height,
      matchingArt.imageAspect
    );
  }, [matchingArt, gridLayout.originX, gridLayout.originY, gridLayout.width, gridLayout.height]);

  const fullArtViewBoxVals = useMemo(() => {
    if (!fullArtBounds) {
      return { x: 0, y: 0, w: viewBox.width, h: viewBox.height };
    }
    const targetW = fullArtBounds.width + BOARD_PADDING * 2;
    const targetH = fullArtBounds.height + BOARD_PADDING * 2;
    const targetOriginX = fullArtBounds.x - BOARD_PADDING;
    const targetOriginY = fullArtBounds.y - BOARD_PADDING;
    const { width: w, height: h } = containerSize;
    if (w <= 0 || h <= 0) {
      return { x: targetOriginX, y: targetOriginY, w: targetW, h: targetH };
    }
    const fitScale = Math.min(w / targetW, h / targetH);
    const fitW = w / fitScale;
    const fitH = h / fitScale;
    return {
      x: targetOriginX + (targetW - fitW) / 2,
      y: targetOriginY + (targetH - fitH) / 2,
      w: fitW,
      h: fitH,
    };
  }, [fullArtBounds, viewBox.width, viewBox.height, containerSize]);

  const initialViewBoxVals = useMemo(
    () =>
      computeViewBoxRect(
        liveTransformRef.current,
        containerSize.width,
        containerSize.height,
        viewBox.width,
        viewBox.height
      ),
    [containerSize.width, containerSize.height, viewBox.width, viewBox.height]
  );

  const currentViewBoxValsRef = useRef<SvgViewBoxRect>(initialViewBoxVals);
  const fullArtViewBoxValsRef = useRef<SvgViewBoxRect>(fullArtViewBoxVals);
  fullArtViewBoxValsRef.current = fullArtViewBoxVals;

  const fullArtViewBoxStr = useMemo(
    () =>
      `${fullArtViewBoxVals.x.toFixed(3)} ${fullArtViewBoxVals.y.toFixed(3)} ${fullArtViewBoxVals.w.toFixed(3)} ${fullArtViewBoxVals.h.toFixed(3)}`,
    [fullArtViewBoxVals]
  );

  const drawMosaicFrame = useCallback(
    (vb: SvgViewBoxRect, now: number): boolean => {
      const canvas = mosaicCanvasRef.current;
      if (!canvas) return false;

      let cssW = containerSizeRef.current.width;
      let cssH = containerSizeRef.current.height;
      if (cssW <= 0 || cssH <= 0) {
        const rect = canvas.getBoundingClientRect();
        cssW = rect.width;
        cssH = rect.height;
      }
      if (cssW <= 0 || cssH <= 0) return false;

      const dpr =
        typeof window !== 'undefined'
          ? Math.min(4, Math.max(1, window.devicePixelRatio || 1))
          : 1;
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;

      const ctx = canvas.getContext('2d');
      if (!ctx) return false;

      if (!matchingArt || revealedCountRef.current === 0) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return false;
      }

      const cellAlphas = cellAlphasRef.current;
      let hasAnyFading = false;
      if (activePixelFadesRef.current.size > 0) {
        activePixelFadesRef.current.forEach((fade, arrowId) => {
          const cells = fade.arrow.cells;
          const cellCount = cells.length;
          let allDone = true;

          for (let idx = 0; idx < cellCount; idx++) {
            const cell = cells[idx];
            const cellIdx = cell.r * board.cols + cell.c;
            const delay = computeMosaicPixelDelayMs(idx, cellCount);
            const raw = (now - fade.startedAt - delay) / PIXEL_FADE_DURATION_MS;
            const progress = Math.min(1, Math.max(0, raw));
            if (progress < 1) {
              allDone = false;
              hasAnyFading = true;
              cellAlphas[cellIdx] = 1 - Math.pow(1 - progress, 2);
            } else {
              cellAlphas[cellIdx] = 1;
            }
          }

          if (allDone) {
            activePixelFadesRef.current.delete(arrowId);
            completedPixelFadesRef.current.add(arrowId);
          }
        });
      }

      drawMosaicGridToCanvas(
        ctx,
        canvas.width,
        canvas.height,
        cssW,
        cssH,
        vb,
        gridLayout.originX,
        gridLayout.originY,
        gridLayout.cellSize,
        board.cols,
        board.rows,
        revealedFillsRef.current,
        cellAlphas,
        hasAnyFading,
        canvasScratchRef.current ?? undefined
      );

      return activePixelFadesRef.current.size > 0;
    },
    [
      matchingArt,
      board.cols,
      board.rows,
      gridLayout.originX,
      gridLayout.originY,
      gridLayout.cellSize,
    ]
  );

  const drawMosaicFrameRef = useRef(drawMosaicFrame);
  drawMosaicFrameRef.current = drawMosaicFrame;

  const fadeRafRef = useRef<number | null>(null);

  const ensureFadeLoop = useCallback(() => {
    if (fadeRafRef.current !== null || activePixelFadesRef.current.size === 0) return;
    const tick = (now: number) => {
      const vb = showOriginalArtRef.current
        ? fullArtViewBoxValsRef.current
        : currentViewBoxValsRef.current;
      if (drawMosaicFrameRef.current(vb, now)) {
        fadeRafRef.current = requestAnimationFrame(tick);
      } else {
        fadeRafRef.current = null;
      }
    };
    fadeRafRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    return () => {
      if (fadeRafRef.current !== null) {
        cancelAnimationFrame(fadeRafRef.current);
        fadeRafRef.current = null;
      }
    };
  }, []);

  const applyTransformToDom = useCallback(
    (nextTransform: BoardViewportTransform, redrawMosaic = true) => {
      liveTransformRef.current = nextTransform;
      const { width: w, height: h } = containerSizeRef.current;
      const vb = computeViewBoxRect(nextTransform, w, h, viewBox.width, viewBox.height);
      currentViewBoxValsRef.current = vb;

      if (!showOriginalArtRef.current) {
        const vbStr = `${vb.x.toFixed(3)} ${vb.y.toFixed(3)} ${vb.w.toFixed(3)} ${vb.h.toFixed(3)}`;
        if (bgSvgRef.current) bgSvgRef.current.setAttribute('viewBox', vbStr);
        if (svgRef.current) svgRef.current.setAttribute('viewBox', vbStr);
        if (layer2SvgRef.current) layer2SvgRef.current.setAttribute('viewBox', vbStr);
      }

      if (layer2ContainerRef.current) {
        const isZoomed = nextTransform.scale > 1.001;
        layer2ContainerRef.current.classList.toggle('overflow-hidden', isZoomed);
        layer2ContainerRef.current.classList.toggle('rounded-xl', isZoomed);
        layer2ContainerRef.current.classList.toggle('sm:rounded-2xl', isZoomed);
        layer2ContainerRef.current.classList.toggle('overflow-visible', !isZoomed);
      }

      if (redrawMosaic) {
        const activeVb = showOriginalArtRef.current && revealCompleteRef.current
          ? fullArtViewBoxValsRef.current
          : vb;
        drawMosaicFrameRef.current(activeVb, performance.now());
      }
    },
    [viewBox.width, viewBox.height]
  );

  // Sync external transform prop updates (buttons, level switch, victory zoom reset)
  useLayoutEffect(() => {
    const isExternalPropChange = lastPropTransformRef.current !== transform;
    lastPropTransformRef.current = transform;
    if (isExternalPropChange) {
      if (wheelCommitTimerRef.current !== null && transform !== liveTransformRef.current) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
      gestureDirtyRef.current = false;
      applyTransformToDom(transform, true);
    } else {
      applyTransformToDom(liveTransformRef.current, true);
    }
  }, [transform, applyTransformToDom, containerSize.width, containerSize.height]);

  // Redraw mosaic when cleared cells / art / board change, and ensure persistent fade loop if needed
  useLayoutEffect(() => {
    const activeVb = showOriginalArt && revealCompleteRef.current
      ? fullArtViewBoxValsRef.current
      : currentViewBoxValsRef.current;
    const stillFading = drawMosaicFrame(activeVb, performance.now());
    if (stillFading) {
      ensureFadeLoop();
    }
  }, [drawMosaicFrame, showOriginalArt, clearedIds, exitingAnims, ensureFadeLoop]);

  const scheduleGestureDomFlush = useCallback(() => {
    if (gestureRafRef.current !== null) return;
    gestureRafRef.current = requestAnimationFrame(() => {
      gestureRafRef.current = null;
      applyTransformToDom(liveTransformRef.current, true);
    });
  }, [applyTransformToDom]);

  const commitLiveTransformToState = useCallback(() => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    gestureDirtyRef.current = false;
    const latest = liveTransformRef.current;
    onTransformChange((prev) =>
      Math.abs(prev.scale - latest.scale) < 1e-4 &&
      Math.abs(prev.panX - latest.panX) < 0.05 &&
      Math.abs(prev.panY - latest.panY) < 0.05
        ? prev
        : latest
    );
  }, [onTransformChange]);

  const applyGestureTransform = useCallback(
    (nextTransform: BoardViewportTransform, immediateStateCommit = false) => {
      liveTransformRef.current = nextTransform;
      if (!immediateStateCommit) {
        gestureDirtyRef.current = true;
      }
      onLiveTransformChange?.(nextTransform);
      scheduleGestureDomFlush();
      if (immediateStateCommit) {
        commitLiveTransformToState();
      }
    },
    [onLiveTransformChange, scheduleGestureDomFlush, commitLiveTransformToState]
  );

  useEffect(() => {
    return () => {
      if (gestureRafRef.current !== null) {
        cancelAnimationFrame(gestureRafRef.current);
        gestureRafRef.current = null;
      }
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
    };
  }, []);

  // Attach non-passive wheel listener for trackpad pinch (ctrlKey) & scroll zoom around cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (showOriginalArtRef.current) return;
      const size = containerSizeRef.current;
      let width = size.width;
      let height = size.height;
      let rectLeft = cachedBoardRectRef.current?.left;
      let rectTop = cachedBoardRectRef.current?.top;
      if (width <= 0 || height <= 0 || rectLeft === undefined || rectTop === undefined) {
        const rect = el.getBoundingClientRect();
        width = rect.width;
        height = rect.height;
        rectLeft = rect.left;
        rectTop = rect.top;
        cachedBoardRectRef.current = { left: rectLeft, top: rectTop, width, height };
      }
      if (width <= 0 || height <= 0) return;

      const curMaxZoom = getMaxZoom(board.cols, board.rows, width, height);
      const cursorX = e.clientX - rectLeft;
      const cursorY = e.clientY - rectTop;
      const sensitivity = e.ctrlKey ? 0.012 : 0.0022;
      const factor = Math.exp(-e.deltaY * sensitivity);

      const prev = liveTransformRef.current;
      const nextScale = Math.min(curMaxZoom, Math.max(MIN_ZOOM, prev.scale * factor));
      const bx = (cursorX - prev.panX) / prev.scale;
      const by = (cursorY - prev.panY) / prev.scale;
      const nextPanX = cursorX - bx * nextScale;
      const nextPanY = cursorY - by * nextScale;
      const clamped = clampTransform(nextScale, nextPanX, nextPanY, width, height, curMaxZoom, viewBox);

      applyGestureTransform(clamped, false);

      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
      }
      wheelCommitTimerRef.current = window.setTimeout(() => {
        wheelCommitTimerRef.current = null;
        commitLiveTransformToState();
      }, 120);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [containerRef, board.cols, board.rows, viewBox, applyGestureTransform, commitLiveTransformToState]);

  // Measure container and keep pan offsets validly clamped when viewport resizes or rotates
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const rect = el.getBoundingClientRect();
      cachedBoardRectRef.current = {
        left: rect.left,
        top: rect.top,
        width: rect.width > 0 ? rect.width : width,
        height: rect.height > 0 ? rect.height : height,
      };
      setContainerSize((prev) =>
        Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
          ? prev
          : { width, height }
      );
      if (liveTransformRef.current.scale > 1.001) {
        const curMaxZoom = getMaxZoom(board.cols, board.rows, width, height);
        const cur = liveTransformRef.current;
        const clamped = clampTransform(cur.scale, cur.panX, cur.panY, width, height, curMaxZoom, viewBox);
        liveTransformRef.current = clamped;
        onLiveTransformChange?.(clamped);
        onTransformChange((prev) =>
          clampTransform(prev.scale, prev.panX, prev.panY, width, height, curMaxZoom, viewBox)
        );
      }
    };

    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, onTransformChange, onLiveTransformChange, board.cols, board.rows, viewBox]);

  const getArrowAtClientPoint = useCallback(
    (clientX: number, clientY: number): ArrowEntity | null => {
      const svgRect = cachedBoardRectRef.current ?? refreshBoardRect();
      if (!svgRect) return null;
      const cell = mapClientPointToGridCell(
        clientX,
        clientY,
        svgRect,
        currentViewBoxValsRef.current,
        gridLayout.originX,
        gridLayout.originY,
        gridLayout.cellSize,
        board.cols,
        board.rows
      );
      if (!cell) return null;
      const hit = staticArrowByCell.get(cell.r * board.cols + cell.c) ?? null;
      if (!hit || clearedIdsRef.current.has(hit.id)) return null;
      return hit;
    },
    [refreshBoardRect, staticArrowByCell, board.cols, board.rows, gridLayout.originX, gridLayout.originY, gridLayout.cellSize]
  );

  const handlePointerEnter = () => {
    refreshBoardRect();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (showOriginalArtRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = refreshBoardRect();
    if (!rect) return;

    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures
    }

    activePointersRef.current.set(e.pointerId, {
      id: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      prevX: e.clientX,
      prevY: e.clientY,
      startTime: performance.now(),
      isDragOrPinch: false,
    });

    const pts = Array.from(activePointersRef.current.values());
    if (pts.length === 2) {
      const dist = Math.hypot(pts[1].lastX - pts[0].lastX, pts[1].lastY - pts[0].lastY);
      const midX = (pts[0].lastX + pts[1].lastX) / 2 - rect.left;
      const midY = (pts[0].lastY + pts[1].lastY) / 2 - rect.top;
      pinchStateRef.current = {
        startDist: Math.max(10, dist),
        startScale: liveTransformRef.current.scale,
        lastMidX: midX,
        lastMidY: midY,
        isPinching: false,
      };
    } else if (pts.length !== 2) {
      pinchStateRef.current = null;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (showOriginalArtRef.current) {
      if (hoveredArrowId !== null) setHoveredArrowId(null);
      return;
    }

    if (e.pointerType === 'mouse' && activePointersRef.current.size === 0) {
      if (disabled) {
        if (hoveredArrowId !== null) setHoveredArrowId(null);
      } else {
        const hit = getArrowAtClientPoint(e.clientX, e.clientY);
        const nextId = hit ? hit.id : null;
        if (hoveredArrowId !== nextId) {
          setHoveredArrowId(nextId);
        }
      }
    }

    const currentPtr = activePointersRef.current.get(e.pointerId);
    if (!currentPtr) return;
    currentPtr.lastX = e.clientX;
    currentPtr.lastY = e.clientY;

    const rect = cachedBoardRectRef.current ?? refreshBoardRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const curMaxZoom = getMaxZoom(board.cols, board.rows, rect.width, rect.height);

    if (activePointersRef.current.size >= 2 && pinchStateRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const ps = pinchStateRef.current;
      const dist = Math.hypot(pts[1].lastX - pts[0].lastX, pts[1].lastY - pts[0].lastY);
      const midX = (pts[0].lastX + pts[1].lastX) / 2 - rect.left;
      const midY = (pts[0].lastY + pts[1].lastY) / 2 - rect.top;

      const distDelta = Math.abs(dist - ps.startDist);
      const midDelta = Math.hypot(midX - ps.lastMidX, midY - ps.lastMidY);

      if (ps.isPinching || distDelta > 12 || midDelta > 14) {
        ps.isPinching = true;
        pts[0].isDragOrPinch = true;
        pts[1].isDragOrPinch = true;

        const targetScale = ps.startScale * (dist / ps.startDist);
        const prevMidX = ps.lastMidX;
        const prevMidY = ps.lastMidY;
        ps.lastMidX = midX;
        ps.lastMidY = midY;

        const prev = liveTransformRef.current;
        const nextScale = Math.min(curMaxZoom, Math.max(MIN_ZOOM, targetScale));
        const bx = (prevMidX - prev.panX) / prev.scale;
        const by = (prevMidY - prev.panY) / prev.scale;
        const nextPanX = midX - bx * nextScale;
        const nextPanY = midY - by * nextScale;
        applyGestureTransform(
          clampTransform(nextScale, nextPanX, nextPanY, rect.width, rect.height, curMaxZoom, viewBox),
          false
        );
      }
    } else if (activePointersRef.current.size === 1) {
      const ptr = currentPtr;
      const totalDist = Math.hypot(ptr.lastX - ptr.startX, ptr.lastY - ptr.startY);
      const isMouse = ptr.pointerType === 'mouse';
      const curTransform = liveTransformRef.current;
      const dragThreshold = isMouse ? 6 : (curTransform.scale > 1.001 ? 16 : 22);

      if (curTransform.scale > 1.001) {
        if (ptr.isDragOrPinch || totalDist > dragThreshold) {
          ptr.isDragOrPinch = true;
          const dx = ptr.lastX - ptr.prevX;
          const dy = ptr.lastY - ptr.prevY;
          if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
            applyGestureTransform(
              clampTransform(
                curTransform.scale,
                curTransform.panX + dx,
                curTransform.panY + dy,
                rect.width,
                rect.height,
                curMaxZoom,
                viewBox
              ),
              false
            );
          }
        }
      } else if (totalDist > dragThreshold) {
        ptr.isDragOrPinch = true;
      }
    }

    currentPtr.prevX = currentPtr.lastX;
    currentPtr.prevY = currentPtr.lastY;
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const ptr = activePointersRef.current.get(e.pointerId);
    activePointersRef.current.delete(e.pointerId);

    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }

    if ((ptr?.isDragOrPinch || gestureDirtyRef.current) && activePointersRef.current.size === 0) {
      commitLiveTransformToState();
    }

    if (e.type === 'pointercancel' || !ptr) {
      return;
    }

    // Direct, instant tap registration on pointer lift (0ms latency, zero synthetic click drops)
    if (!ptr.isDragOrPinch && !disabled && !showOriginalArtRef.current) {
      const arrow =
        getArrowAtClientPoint(ptr.startX, ptr.startY) ??
        getArrowAtClientPoint(ptr.lastX, ptr.lastY);

      if (arrow) {
        lastHandledTapTimeRef.current = performance.now();
        onArrowClick(arrow);
      }
    }
  };

  const handlePointerLeave = () => {
    if (hoveredArrowId !== null) setHoveredArrowId(null);
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (performance.now() - lastHandledTapTimeRef.current < 450) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const handleBoardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (performance.now() - lastHandledTapTimeRef.current < 450) {
      return;
    }
    if (disabled || showOriginalArtRef.current) return;
    const arrow = getArrowAtClientPoint(e.clientX, e.clientY);
    if (arrow) {
      lastHandledTapTimeRef.current = performance.now();
      onArrowClick(arrow);
    }
  };

  // Reveal full uncropped artwork while simultaneously zooming the viewport to fit it cleanly
  useLayoutEffect(() => {
    const bgSvgEl = bgSvgRef.current;
    const svgEl = svgRef.current;
    const layer2El = layer2SvgRef.current;
    const clipRectEl = artClipRectRef.current;
    const imgEl = artImageRef.current;
    const dotsEl = gridDotsRectRef.current;

    if (!showOriginalArt || !matchingArt || !fullArtBounds) {
      revealCompleteRef.current = false;
      if (clipRectEl) {
        clipRectEl.setAttribute('x', gridLayout.originX.toFixed(3));
        clipRectEl.setAttribute('y', gridLayout.originY.toFixed(3));
        clipRectEl.setAttribute('width', gridLayout.width.toFixed(3));
        clipRectEl.setAttribute('height', gridLayout.height.toFixed(3));
      }
      if (imgEl) {
        imgEl.setAttribute('opacity', '0');
      }
      if (dotsEl) {
        dotsEl.setAttribute('opacity', '1');
      }
      return;
    }

    revealCompleteRef.current = false;
    const startVb = currentViewBoxValsRef.current;
    const endVb = fullArtViewBoxValsRef.current;
    const startClip = {
      x: gridLayout.originX,
      y: gridLayout.originY,
      w: gridLayout.width,
      h: gridLayout.height,
    };
    const endClip = {
      x: fullArtBounds.x,
      y: fullArtBounds.y,
      w: fullArtBounds.width,
      h: fullArtBounds.height,
    };

    const applyProgress = (eased: number, now: number) => {
      const vx = startVb.x + (endVb.x - startVb.x) * eased;
      const vy = startVb.y + (endVb.y - startVb.y) * eased;
      const vw = startVb.w + (endVb.w - startVb.w) * eased;
      const vh = startVb.h + (endVb.h - startVb.h) * eased;
      const vbStr = `${vx.toFixed(3)} ${vy.toFixed(3)} ${vw.toFixed(3)} ${vh.toFixed(3)}`;
      if (bgSvgEl) bgSvgEl.setAttribute('viewBox', vbStr);
      if (svgEl) svgEl.setAttribute('viewBox', vbStr);
      if (layer2El) layer2El.setAttribute('viewBox', vbStr);
      drawMosaicFrameRef.current({ x: vx, y: vy, w: vw, h: vh }, now);

      if (clipRectEl) {
        const cx = startClip.x + (endClip.x - startClip.x) * eased;
        const cy = startClip.y + (endClip.y - startClip.y) * eased;
        const cw = startClip.w + (endClip.w - startClip.w) * eased;
        const ch = startClip.h + (endClip.h - startClip.h) * eased;
        clipRectEl.setAttribute('x', cx.toFixed(3));
        clipRectEl.setAttribute('y', cy.toFixed(3));
        clipRectEl.setAttribute('width', cw.toFixed(3));
        clipRectEl.setAttribute('height', ch.toFixed(3));
      }

      if (imgEl) {
        imgEl.setAttribute('opacity', eased.toFixed(3));
      }
      if (dotsEl) {
        dotsEl.setAttribute('opacity', (1 - eased).toFixed(3));
      }
    };

    applyProgress(0, performance.now());
    const duration = 900;
    let startedAt: number | null = null;
    let rafId = 0;

    const tick = (now: number) => {
      if (startedAt === null) {
        startedAt = now;
      }
      const t = Math.min(1, Math.max(0, (now - startedAt) / duration));
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      applyProgress(eased, now);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        revealCompleteRef.current = true;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [showOriginalArt, matchingArt, fullArtBounds, gridLayout]);

  // Keep viewBox fitted on container resize after reveal finishes
  useLayoutEffect(() => {
    if (showOriginalArt && revealCompleteRef.current && fullArtBounds) {
      if (bgSvgRef.current) bgSvgRef.current.setAttribute('viewBox', fullArtViewBoxStr);
      if (svgRef.current) svgRef.current.setAttribute('viewBox', fullArtViewBoxStr);
      if (layer2SvgRef.current) layer2SvgRef.current.setAttribute('viewBox', fullArtViewBoxStr);
      drawMosaicFrameRef.current(fullArtViewBoxValsRef.current, performance.now());
    }
  }, [showOriginalArt, fullArtBounds, fullArtViewBoxStr]);

  const initialVbStr = `${initialViewBoxVals.x.toFixed(3)} ${initialViewBoxVals.y.toFixed(3)} ${initialViewBoxVals.w.toFixed(3)} ${initialViewBoxVals.h.toFixed(3)}`;
  const hoveredTrack = hoveredArrowId ? tracksById.get(hoveredArrowId) : undefined;
  const hoveredRest = hoveredArrowId ? restSlices.get(hoveredArrowId) : undefined;

  return (
    <div
      ref={containerRef}
      style={{ touchAction: 'none' }}
      onPointerEnter={handlePointerEnter}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onPointerLeave={handlePointerLeave}
      onClickCapture={handleClickCapture}
      onClick={handleBoardClick}
      className={`relative z-20 h-full w-full rounded-xl border border-slate-200/90 bg-white shadow-[0_16px_44px_-16px_rgba(15,23,42,0.12)] transition-colors dark:border-slate-800 dark:bg-slate-900 dark:shadow-[0_20px_50px_-16px_rgba(0,0,0,0.55)] select-none sm:rounded-2xl ${
        !disabled && !showOriginalArt && hoveredArrowId !== null ? 'cursor-pointer' : 'cursor-default'
      }`}
    >
      {/* Layer 1: Background dots, seamless integer-snapped mosaic canvas, and sharp SVG arrows */}
      <div className="absolute inset-0 overflow-hidden rounded-xl sm:rounded-2xl">
        <svg
          ref={bgSvgRef}
          viewBox={showOriginalArt && fullArtBounds ? fullArtViewBoxStr : initialVbStr}
          preserveAspectRatio="xMidYMid meet"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          <defs>
            <pattern
              id="arrowway-grid-dots"
              x={gridLayout.originX}
              y={gridLayout.originY}
              width={gridLayout.cellSize}
              height={gridLayout.cellSize}
              patternUnits="userSpaceOnUse"
            >
              <circle
                cx={gridLayout.cellSize * 0.5}
                cy={gridLayout.cellSize * 0.5}
                r={gridLayout.dotR}
                fill={dotColor}
              />
            </pattern>
          </defs>
          <rect
            ref={gridDotsRectRef}
            x={gridLayout.originX}
            y={gridLayout.originY}
            width={gridLayout.width}
            height={gridLayout.height}
            fill="url(#arrowway-grid-dots)"
          />
        </svg>

        <canvas
          ref={mosaicCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        />

        <svg
          ref={svgRef}
          viewBox={showOriginalArt && fullArtBounds ? fullArtViewBoxStr : initialVbStr}
          preserveAspectRatio="xMidYMid meet"
          className="pointer-events-none relative h-full w-full"
          role="img"
          aria-label={`Arrow maze board with ${activeArrows.length} arrows remaining`}
        >
          <defs>
            <clipPath id="arrowway-art-clip">
              <rect
                ref={artClipRectRef}
                x={gridLayout.originX}
                y={gridLayout.originY}
                width={gridLayout.width}
                height={gridLayout.height}
              />
            </clipPath>
          </defs>

          {shouldMountOriginalImage && matchingArt && fullArtBounds && (
            <image
              ref={artImageRef}
              href={matchingArt.imageDataUrl ?? matchingArt.imageUrl}
              x={fullArtBounds.x}
              y={fullArtBounds.y}
              width={fullArtBounds.width}
              height={fullArtBounds.height}
              preserveAspectRatio="none"
              clipPath="url(#arrowway-art-clip)"
              opacity={0}
              className="pointer-events-none"
            />
          )}

          {hoveredRest && hoveredTrack && !showOriginalArt && !disabled && (
            <path
              d={hoveredRest.pathD}
              fill="none"
              stroke={hoverColor}
              strokeWidth={hoveredTrack.strokeWidth + Math.max(4, hoveredTrack.cellSize * 0.2)}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.09}
              className="pointer-events-none"
            />
          )}

          <g
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="pointer-events-none"
          >
            {activeArrows.map((arrow) => {
              const track = tracksById.get(arrow.id);
              const rest = restSlices.get(arrow.id);
              if (!track || !rest) return null;

              const arrowInk = arrowColors?.[arrow.id] ?? inkColor;

              return (
                <ActiveArrow
                  key={arrow.id}
                  arrow={arrow}
                  track={track}
                  rest={rest}
                  arrowheadPath={arrowheadPath}
                  isHinted={hintArrowId === arrow.id}
                  isBlockingFlash={errorPulse?.blockingArrowId === arrow.id}
                  errorEvent={errorPulse?.arrowId === arrow.id ? errorPulse : null}
                  inkColor={arrowInk}
                  errorColor={errorColor}
                  blockingColor={blockingColor}
                  hintGreen={hintGreen}
                />
              );
            })}
          </g>

          {collisionVisual && errorPulse && (
            <CollisionSpark
              key={errorPulse.key}
              headX={collisionVisual.headX}
              headY={collisionVisual.headY}
              impactX={collisionVisual.impactX}
              impactY={collisionVisual.impactY}
              cellSize={sampleCellSize}
              startedAt={errorPulse.startedAt}
              errorColor={errorColor}
            />
          )}
        </svg>
      </div>

      {/* Layer 2: Exiting arrows clipped to board vertically when zoomed so tails never bleed onto status bars */}
      <div
        ref={layer2ContainerRef}
        className={`pointer-events-none absolute inset-0 ${
          liveTransformRef.current.scale > 1.001 ? 'overflow-hidden rounded-xl sm:rounded-2xl' : 'overflow-visible'
        }`}
      >
        <svg
          ref={layer2SvgRef}
          viewBox={showOriginalArt && fullArtBounds ? fullArtViewBoxStr : initialVbStr}
          preserveAspectRatio="none"
          overflow="visible"
          className="h-full w-full overflow-visible"
        >
          {exitingAnims.map((anim) => {
            const track = tracksById.get(anim.arrow.id);
            const rest = restSlices.get(anim.arrow.id);
            if (!track || !rest) return null;

            return (
              <ExitingArrow
                key={`exit-${anim.arrow.id}`}
                arrow={anim.arrow}
                track={track}
                rest={rest}
                arrowheadPath={arrowheadPath}
                startedAt={anim.startedAt}
                inkColor={arrowColors?.[anim.arrow.id] ?? inkColor}
                onComplete={onExitComplete}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
};
