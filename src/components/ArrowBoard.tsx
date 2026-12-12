import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ARROW_INK_COLOR,
  ARROW_INK_HOVER,
  ArrowTrack,
  buildArrowTrack,
  ERROR_COLOR,
  getArrowheadPath,
  getBoardViewBox,
  getCellCenter,
  sliceArrowAtOffset,
} from '../engine/geometry';
import { DIR_DELTA } from '../engine/puzzleGenerator';
import { ArrowEntity, GridCoord, PuzzleBoard } from '../types/game';
import {
  ArtworkPuzzleData,
  computeMosaicPixelDelayMs,
  PIXEL_FADE_DURATION_MS,
} from '../utils/artMode';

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
  onMaxZoomChange?: (maxZoom: number) => void;
  onArrowClick: (arrow: ArrowEntity) => void;
  onExitComplete: (arrowId: string) => void;
}

interface RestSlice {
  pathD: string;
  headX: number;
  headY: number;
  headAngleDeg: number;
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
  disabled: boolean;
  inkColor: string;
  hoverColor: string;
  errorColor: string;
  blockingColor: string;
  hintColor: string;
  onClick: (arrow: ArrowEntity) => void;
}

const ActiveArrow = React.memo<ActiveArrowProps>(({
  arrow,
  track,
  rest,
  arrowheadPath,
  isHinted,
  isBlockingFlash,
  errorEvent,
  disabled,
  inkColor,
  hoverColor,
  errorColor,
  blockingColor,
  hintColor,
  onClick,
}) => {
  const groupRef = useRef<SVGGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const headRef = useRef<SVGPathElement | null>(null);
  const hitRef = useRef<SVGPathElement | null>(null);

  useLayoutEffect(() => {
    const color = isBlockingFlash ? blockingColor : inkColor;
    if (pathRef.current) {
      pathRef.current.setAttribute('d', rest.pathD);
      pathRef.current.setAttribute('stroke', color);
    }
    if (headRef.current) {
      headRef.current.setAttribute(
        'transform',
        `translate(${rest.headX.toFixed(2)} ${rest.headY.toFixed(2)}) rotate(${rest.headAngleDeg.toFixed(2)})`
      );
      headRef.current.setAttribute('fill', color);
    }
    if (hitRef.current) {
      hitRef.current.setAttribute('d', rest.pathD);
    }
    if (groupRef.current) {
      groupRef.current.removeAttribute('transform');
    }
  }, [rest, isBlockingFlash, blockingColor, inkColor]);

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
      const strokeColor = inFlash ? errorColor : inkColor;
      pathEl.setAttribute('stroke', strokeColor);
      headEl.setAttribute('fill', strokeColor);

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        pathEl.setAttribute('d', rest.pathD);
        pathEl.setAttribute('stroke', inkColor);
        headEl.setAttribute(
          'transform',
          `translate(${rest.headX.toFixed(2)} ${rest.headY.toFixed(2)}) rotate(${rest.headAngleDeg.toFixed(2)})`
        );
        headEl.setAttribute('fill', inkColor);
        grpEl.removeAttribute('transform');
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      pathEl.setAttribute('d', rest.pathD);
      pathEl.setAttribute('stroke', inkColor);
      headEl.setAttribute(
        'transform',
        `translate(${rest.headX.toFixed(2)} ${rest.headY.toFixed(2)}) rotate(${rest.headAngleDeg.toFixed(2)})`
      );
      headEl.setAttribute('fill', inkColor);
      grpEl.removeAttribute('transform');
    };
  }, [errorEvent, arrow.dir, track, rest, errorColor, inkColor]);

  return (
    <g
      ref={groupRef}
      className={disabled ? 'cursor-default' : 'group cursor-pointer'}
      onClick={() => !disabled && onClick(arrow)}
    >
      <path
        d={rest.pathD}
        fill="none"
        stroke={isHinted ? hintColor : hoverColor}
        strokeWidth={track.strokeWidth + Math.max(4, track.cellSize * 0.2)}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`pointer-events-none transition-opacity duration-150 ${
          isHinted ? 'opacity-25' : 'opacity-0 group-hover:opacity-[0.09]'
        }`}
      />

      <path
        ref={pathRef}
        fill="none"
        strokeWidth={track.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <path ref={headRef} d={arrowheadPath} />

      <path
        ref={hitRef}
        fill="none"
        stroke="transparent"
        strokeWidth={Math.min(24, Math.max(9, track.cellSize * 0.92))}
        strokeLinecap="round"
        strokeLinejoin="round"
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
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    pinchStartDist: number;
    pinchStartScale: number;
    lastMidX: number;
    lastMidY: number;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const viewBox = useMemo(() => getBoardViewBox(board.cols, board.rows), [board.cols, board.rows]);
  const maxZoom = useMemo(
    () => getMaxZoom(board.cols, board.rows, containerSize.width, containerSize.height),
    [board.cols, board.rows, containerSize.width, containerSize.height]
  );

  useEffect(() => {
    onMaxZoomChange?.(maxZoom);
  }, [maxZoom, onMaxZoomChange]);

  // Attach non-passive wheel listener for trackpad pinch (ctrlKey) & scroll zoom around cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const curMaxZoom = getMaxZoom(board.cols, board.rows, rect.width, rect.height);
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const sensitivity = e.ctrlKey ? 0.012 : 0.0022;
      const factor = Math.exp(-e.deltaY * sensitivity);

      onTransformChange((prev) => {
        const nextScale = Math.min(curMaxZoom, Math.max(MIN_ZOOM, prev.scale * factor));
        const bx = (cursorX - prev.panX) / prev.scale;
        const by = (cursorY - prev.panY) / prev.scale;
        const nextPanX = cursorX - bx * nextScale;
        const nextPanY = cursorY - by * nextScale;
        return clampTransform(nextScale, nextPanX, nextPanY, rect.width, rect.height, curMaxZoom, viewBox);
      });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [containerRef, onTransformChange, board.cols, board.rows, viewBox]);

  // Measure container and keep pan offsets validly clamped when viewport resizes or rotates
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setContainerSize((prev) =>
        Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
          ? prev
          : { width, height }
      );
      if (transformRef.current.scale > 1.001) {
        const curMaxZoom = getMaxZoom(board.cols, board.rows, width, height);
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
  }, [containerRef, onTransformChange, board.cols, board.rows, viewBox]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;

    if (pointersRef.current.size === 0) {
      suppressNextClickRef.current = false;
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pts = Array.from(pointersRef.current.values()) as { x: number; y: number }[];
    if (pts.length === 1) {
      dragStateRef.current = {
        startX: pts[0].x,
        startY: pts[0].y,
        lastX: pts[0].x,
        lastY: pts[0].y,
        pinchStartDist: 0,
        pinchStartScale: transformRef.current.scale,
        lastMidX: pts[0].x,
        lastMidY: pts[0].y,
      };
    } else if (pts.length === 2) {
      suppressNextClickRef.current = true;
      const rect = el.getBoundingClientRect();
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      dragStateRef.current = {
        startX: midX,
        startY: midY,
        lastX: midX,
        lastY: midY,
        pinchStartDist: Math.max(10, dist),
        pinchStartScale: transformRef.current.scale,
        lastMidX: midX,
        lastMidY: midY,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const el = containerRef.current;
    const ds = dragStateRef.current;
    if (!el || !ds) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const pts = Array.from(pointersRef.current.values()) as { x: number; y: number }[];

    const curMaxZoom = getMaxZoom(board.cols, board.rows, rect.width, rect.height);

    if (pts.length >= 2) {
      suppressNextClickRef.current = true;
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      const targetScale = ds.pinchStartScale * (dist / ds.pinchStartDist);
      const prevMidX = ds.lastMidX;
      const prevMidY = ds.lastMidY;
      ds.lastMidX = midX;
      ds.lastMidY = midY;

      onTransformChange((prev) => {
        const nextScale = Math.min(curMaxZoom, Math.max(MIN_ZOOM, targetScale));
        const bx = (prevMidX - prev.panX) / prev.scale;
        const by = (prevMidY - prev.panY) / prev.scale;
        const nextPanX = midX - bx * nextScale;
        const nextPanY = midY - by * nextScale;
        return clampTransform(nextScale, nextPanX, nextPanY, rect.width, rect.height, curMaxZoom, viewBox);
      });
    } else if (pts.length === 1 && transformRef.current.scale > 1.001) {
      const dx = pts[0].x - ds.lastX;
      const dy = pts[0].y - ds.lastY;
      const totalDist = Math.hypot(pts[0].x - ds.startX, pts[0].y - ds.startY);
      ds.lastX = pts[0].x;
      ds.lastY = pts[0].y;

      if (totalDist > 6) {
        suppressNextClickRef.current = true;
        onTransformChange((prev) =>
          clampTransform(prev.scale, prev.panX + dx, prev.panY + dy, rect.width, rect.height, curMaxZoom, viewBox)
        );
      }
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    const pts = Array.from(pointersRef.current.values()) as { x: number; y: number }[];

    if (pts.length === 1) {
      dragStateRef.current = {
        startX: pts[0].x,
        startY: pts[0].y,
        lastX: pts[0].x,
        lastY: pts[0].y,
        pinchStartDist: 0,
        pinchStartScale: transformRef.current.scale,
        lastMidX: pts[0].x,
        lastMidY: pts[0].y,
      };
    } else if (pts.length === 0) {
      dragStateRef.current = null;
      if (suppressNextClickRef.current) {
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 60);
      }
    }
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      e.stopPropagation();
      e.preventDefault();
      suppressNextClickRef.current = false;
    }
  };

  const tracksById = useMemo(() => {
    const map = new Map<string, ArrowTrack>();
    for (const arrow of board.arrows) {
      map.set(arrow.id, buildArrowTrack(arrow, board.cols, board.rows));
    }
    return map;
  }, [board]);

  const restSlices = useMemo(() => {
    const map = new Map<string, RestSlice>();
    tracksById.forEach((track, id) => {
      map.set(id, sliceArrowAtOffset(track, 0));
    });
    return map;
  }, [tracksById]);

  const gridLayout = useMemo(() => {
    const topLeft = getCellCenter(0, 0, board.cols, board.rows);
    const cellSize = topLeft.cellSize;
    return {
      cellSize,
      originX: topLeft.x - cellSize * 0.5,
      originY: topLeft.y - cellSize * 0.5,
      width: cellSize * board.cols,
      height: cellSize * board.rows,
      dotR: Math.max(0.55, Math.min(1.2, cellSize * 0.032)),
    };
  }, [board.cols, board.rows]);

  const sampleCellSize = gridLayout.cellSize;
  const arrowheadPath = useMemo(() => getArrowheadPath(sampleCellSize), [sampleCellSize]);

  const hintGuide = useMemo(() => {
    if (hintArrowId === null || clearedIds.has(hintArrowId)) return null;
    const arrow = board.arrows.find((a) => a.id === hintArrowId);
    if (!arrow) return null;
    const head = arrow.cells[arrow.cells.length - 1];
    const start = getCellCenter(head.c, head.r, board.cols, board.rows);
    const { dc, dr } = DIR_DELTA[arrow.dir];
    const endX = dc === 1 ? viewBox.width - 8 : dc === -1 ? 8 : start.x;
    const endY = dr === 1 ? viewBox.height - 8 : dr === -1 ? 8 : start.y;
    return { x1: start.x, y1: start.y, x2: endX, y2: endY };
  }, [hintArrowId, clearedIds, board, viewBox.width, viewBox.height]);

  const collisionVisual = useMemo(() => {
    if (!errorPulse) return null;
    const arrow = board.arrows.find((a) => a.id === errorPulse.arrowId);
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
  }, [errorPulse, board, sampleCellSize]);

  const inkColor = darkMode ? '#F1F5F9' : ARROW_INK_COLOR;
  const hoverColor = darkMode ? '#FFFFFF' : ARROW_INK_HOVER;
  const errorColor = darkMode ? '#F87171' : ERROR_COLOR;
  const blockingColor = darkMode ? '#FBBF24' : '#B45309';
  const hintColor = darkMode ? '#60A5FA' : '#2563EB';
  const dotColor = darkMode ? '#243145' : '#E2E8F0';

  const activeArrows = useMemo(
    () => board.arrows.filter((a) => !clearedIds.has(a.id)),
    [board.arrows, clearedIds]
  );

  const matchingArt =
    artData && artData.cols === board.cols && artData.rows === board.rows ? artData : null;
  const arrowColors = matchingArt
    ? darkMode
      ? matchingArt.arrowColorsDark
      : matchingArt.arrowColorsLight
    : null;

  const lastBoardIdRef = useRef<string>(board.id);
  const activePixelFadesRef = useRef<Map<string, { startedAt: number; arrow: ArrowEntity }>>(
    new Map()
  );
  const completedPixelFadesRef = useRef<Set<string>>(new Set());
  const pixelRectRefs = useRef<Map<string, SVGRectElement>>(new Map());

  if (lastBoardIdRef.current !== board.id || clearedIds.size === 0 || !matchingArt) {
    lastBoardIdRef.current = board.id;
    activePixelFadesRef.current.clear();
    completedPixelFadesRef.current.clear();
  }

  if (matchingArt) {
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

  const revealedPixels = useMemo(() => {
    if (!matchingArt) return [];
    const items: { key: string; x: number; y: number; fill: string }[] = [];
    for (const arrow of board.arrows) {
      if (!clearedIds.has(arrow.id)) continue;
      for (let idx = 0; idx < arrow.cells.length; idx++) {
        const cell = arrow.cells[idx];
        const fill = matchingArt.cellColors[cell.r * board.cols + cell.c];
        if (fill) {
          items.push({
            key: `${cell.c},${cell.r}`,
            x: gridLayout.originX + cell.c * gridLayout.cellSize,
            y: gridLayout.originY + cell.r * gridLayout.cellSize,
            fill,
          });
        }
      }
    }
    return items;
  }, [matchingArt, board.arrows, board.cols, clearedIds, gridLayout.originX, gridLayout.originY, gridLayout.cellSize]);

  useLayoutEffect(() => {
    if (!matchingArt || activePixelFadesRef.current.size === 0) return;

    let rafId = 0;

    const applyFrame = (now: number) => {
      activePixelFadesRef.current.forEach((fade, arrowId) => {
        const cells = fade.arrow.cells;
        const cellCount = cells.length;
        let allDone = true;

        for (let idx = 0; idx < cellCount; idx++) {
          const cell = cells[idx];
          const el = pixelRectRefs.current.get(`${cell.c},${cell.r}`);
          const delay = computeMosaicPixelDelayMs(idx, cellCount);
          const raw = (now - fade.startedAt - delay) / PIXEL_FADE_DURATION_MS;
          const progress = Math.min(1, Math.max(0, raw));
          if (progress < 1) {
            allDone = false;
          }
          if (el) {
            const eased = 1 - Math.pow(1 - progress, 2);
            el.setAttribute('opacity', eased.toFixed(3));
          }
        }

        if (allDone) {
          activePixelFadesRef.current.delete(arrowId);
          completedPixelFadesRef.current.add(arrowId);
        }
      });

      if (activePixelFadesRef.current.size > 0) {
        rafId = requestAnimationFrame(applyFrame);
      }
    };

    applyFrame(performance.now());
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [matchingArt, revealedPixels, exitingAnims]);

  const shouldMountOriginalImage =
    matchingArt !== null && (showOriginalArt || activeArrows.length <= 6);

  const activeViewBox = useMemo(() => {
    const { width: w, height: h } = containerSize;
    if (w <= 0 || h <= 0) {
      return `0 0 ${viewBox.width} ${viewBox.height}`;
    }
    const baseFitScale = Math.min(w / viewBox.width, h / viewBox.height);
    const fitW = w / baseFitScale;
    const fitH = h / baseFitScale;
    const originX = (viewBox.width - fitW) / 2;
    const originY = (viewBox.height - fitH) / 2;
    const vx = originX + (-transform.panX / transform.scale) / baseFitScale;
    const vy = originY + (-transform.panY / transform.scale) / baseFitScale;
    const vw = fitW / transform.scale;
    const vh = fitH / transform.scale;
    return `${vx.toFixed(3)} ${vy.toFixed(3)} ${vw.toFixed(3)} ${vh.toFixed(3)}`;
  }, [containerSize, viewBox.width, viewBox.height, transform.panX, transform.panY, transform.scale]);

  return (
    <div
      ref={containerRef}
      style={{ touchAction: 'none' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onClickCapture={handleClickCapture}
      className="relative z-20 h-full w-full rounded-xl border border-slate-200/90 bg-white shadow-[0_16px_44px_-16px_rgba(15,23,42,0.12)] transition-colors dark:border-slate-800 dark:bg-slate-900 dark:shadow-[0_20px_50px_-16px_rgba(0,0,0,0.55)] select-none sm:rounded-2xl"
    >
      {/* Layer 1: Native SVG viewBox zoom so vector paths stay sharp at any magnification */}
      <div className="absolute inset-0 overflow-hidden rounded-xl sm:rounded-2xl">
        <svg
          viewBox={activeViewBox}
          preserveAspectRatio="xMidYMid meet"
          className="h-full w-full"
          role="img"
          aria-label={`Arrow maze board with ${activeArrows.length} arrows remaining`}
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
              x={gridLayout.originX}
              y={gridLayout.originY}
              width={gridLayout.width}
              height={gridLayout.height}
              fill="url(#arrowway-grid-dots)"
              aria-hidden="true"
            />

            {revealedPixels.length > 0 && (
              <g aria-hidden="true" className="pointer-events-none">
                {revealedPixels.map((px) => (
                  <rect
                    key={px.key}
                    ref={(el) => {
                      if (el) {
                        pixelRectRefs.current.set(px.key, el);
                      } else {
                        pixelRectRefs.current.delete(px.key);
                      }
                    }}
                    x={px.x}
                    y={px.y}
                    width={gridLayout.cellSize + 0.08}
                    height={gridLayout.cellSize + 0.08}
                    fill={px.fill}
                  />
                ))}
              </g>
            )}

            {shouldMountOriginalImage && matchingArt && (
              <image
                href={matchingArt.imageUrl}
                x={gridLayout.originX}
                y={gridLayout.originY}
                width={gridLayout.width}
                height={gridLayout.height}
                preserveAspectRatio="xMidYMid slice"
                className="pointer-events-none transition-opacity duration-700 ease-out"
                style={{ opacity: showOriginalArt ? 1 : 0 }}
              />
            )}

            {hintGuide && (
              <line
                x1={hintGuide.x1}
                y1={hintGuide.y1}
                x2={hintGuide.x2}
                y2={hintGuide.y2}
                stroke={hintColor}
                strokeWidth={Math.max(1.4, sampleCellSize * 0.05)}
                strokeDasharray="4 4"
                strokeLinecap="round"
                opacity={0.65}
                className="pointer-events-none"
              />
            )}

            {activeArrows.map((arrow) => {
              const track = tracksById.get(arrow.id);
              const rest = restSlices.get(arrow.id);
              if (!track || !rest) return null;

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
                  disabled={disabled}
                  inkColor={arrowColors?.[arrow.id] ?? inkColor}
                  hoverColor={hoverColor}
                  errorColor={errorColor}
                  blockingColor={blockingColor}
                  hintColor={hintColor}
                  onClick={onArrowClick}
                />
              );
            })}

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
        className={`pointer-events-none absolute inset-0 ${
          transform.scale > 1.001 ? 'overflow-hidden rounded-xl sm:rounded-2xl' : 'overflow-visible'
        }`}
      >
        <svg
          viewBox={activeViewBox}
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
