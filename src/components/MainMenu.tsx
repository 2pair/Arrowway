import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight, Layers, Palette, Play, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  ARROW_INK_COLOR,
  getBoardArrowGeometry,
  getBoardViewBox,
  getGridLayout,
  RestSlice,
} from '../engine/geometry';
import { DIFFICULTY_CONFIGS } from '../engine/puzzleGenerator';
import { ActivePuzzleSave, DifficultyId, DifficultyStats, PuzzleBoard } from '../types/game';
import { ArtworkPuzzleData } from '../utils/artMode';
import { drawMosaicCellsToCanvas, MosaicCellDrawEntry } from '../utils/mosaicCanvas';
import { formatDuration } from './GameModals';

interface MainMenuProps {
  board: PuzzleBoard;
  difficulty: DifficultyId;
  level: number;
  stats: DifficultyStats;
  activeSave: ActivePuzzleSave | null;
  puzzleBestTimes: Record<string, { bestTimeOffMs: number | null; bestTimeOnMs: number | null }>;
  livesEnabled: boolean;
  showTimer: boolean;
  darkMode?: boolean;
  artMode: boolean;
  artData?: ArtworkPuzzleData | null;
  artLoading?: boolean;
  onStartOrResume: () => void;
  onResetAndPlay: () => void;
  onSelectLevel: (level: number) => void;
  onOpenDifficulty: () => void;
  onOpenOptions: () => void;
  onToggleArtMode: () => void;
}

export const MainMenu: React.FC<MainMenuProps> = ({
  board,
  difficulty,
  level,
  stats,
  activeSave,
  puzzleBestTimes,
  livesEnabled,
  showTimer,
  darkMode = false,
  artMode,
  artData = null,
  artLoading = false,
  onStartOrResume,
  onResetAndPlay,
  onSelectLevel,
  onOpenDifficulty,
  onOpenOptions,
  onToggleArtMode,
}) => {
  const cfg = DIFFICULTY_CONFIGS[difficulty];
  const maxUnlockedLevel = (stats?.lastCompletedLevel ?? 0) + 1;
  const puzzleKey = `${difficulty}:${level}`;
  const curPuzzleBest = puzzleBestTimes[puzzleKey];
  const bestOff = curPuzzleBest?.bestTimeOffMs ?? null;
  const bestOn = curPuzzleBest?.bestTimeOnMs ?? null;

  const hasInProgressSave =
    activeSave !== null &&
    activeSave.difficulty === difficulty &&
    activeSave.level === level &&
    activeSave.clearedOrder.length > 0 &&
    activeSave.clearedOrder.length < board.arrows.length;

  const clearedSet = useMemo(() => {
    if (!hasInProgressSave || !activeSave) return new Set<string>();
    return new Set(activeSave.clearedOrder);
  }, [hasInProgressSave, activeSave]);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewBox = useMemo(() => getBoardViewBox(board.cols, board.rows), [board.cols, board.rows]);
  const gridLayout = useMemo(() => getGridLayout(board.cols, board.rows), [board.cols, board.rows]);
  const boardGeom = useMemo(() => getBoardArrowGeometry(board), [board]);

  const previewPaths = useMemo(() => {
    const { tracksById, restSlices, arrowheadPath, cellSize } = boardGeom;
    const missingItems: { id: string; strokeWidth: number; slice: RestSlice }[] = [];
    const activeItems: { id: string; strokeWidth: number; slice: RestSlice; color?: string }[] = [];
    const revealedCells: MosaicCellDrawEntry[] = [];
    const activeArt = artMode && artData && artData.cols === board.cols && artData.rows === board.rows ? artData : null;
    const arrowPalette = activeArt
      ? darkMode
        ? activeArt.arrowColorsDark
        : activeArt.arrowColorsLight
      : null;

    for (const arrow of board.arrows) {
      const track = tracksById.get(arrow.id);
      const slice = restSlices.get(arrow.id);
      if (!track || !slice) continue;
      const item = { id: arrow.id, strokeWidth: track.strokeWidth, slice };
      if (clearedSet.has(arrow.id)) {
        if (activeArt) {
          for (const cell of arrow.cells) {
            const fill = activeArt.cellColors[cell.r * board.cols + cell.c];
            if (fill) {
              revealedCells.push({
                c: cell.c,
                r: cell.r,
                fill,
                alpha: 1,
              });
            }
          }
        } else {
          missingItems.push(item);
        }
      } else {
        activeItems.push({ ...item, color: arrowPalette?.[arrow.id] });
      }
    }

    return { headPath: arrowheadPath, missingItems, activeItems, revealedCells, cellSize };
  }, [board, boardGeom, clearedSet, artMode, artData, darkMode]);

  useLayoutEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;

    const draw = (measuredW?: number, measuredH?: number) => {
      let cssW = measuredW ?? 0;
      let cssH = measuredH ?? 0;
      if (cssW <= 0 || cssH <= 0) {
        const rect = canvas.getBoundingClientRect();
        cssW = rect.width;
        cssH = rect.height;
      }
      if (cssW <= 0 || cssH <= 0) return;

      const dpr =
        typeof window !== 'undefined'
          ? Math.min(4, Math.max(1, window.devicePixelRatio || 1))
          : 1;
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (previewPaths.revealedCells.length === 0) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      drawMosaicCellsToCanvas(
        ctx,
        canvas.width,
        canvas.height,
        cssW,
        cssH,
        { x: 0, y: 0, w: viewBox.width, h: viewBox.height },
        gridLayout.originX,
        gridLayout.originY,
        gridLayout.cellSize,
        board.cols,
        board.rows,
        previewPaths.revealedCells
      );
    };

    draw();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        draw(entry.contentRect.width, entry.contentRect.height);
      } else {
        draw();
      }
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [
    previewPaths.revealedCells,
    viewBox.width,
    viewBox.height,
    gridLayout.originX,
    gridLayout.originY,
    gridLayout.cellSize,
    board.cols,
    board.rows,
  ]);

  const remainingCount = board.arrows.length - clearedSet.size;
  const missingStroke = darkMode ? '#334155' : '#D1D5DB';
  const activeStroke = darkMode ? '#F1F5F9' : ARROW_INK_COLOR;

  return (
    <main
      style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
      className="mx-auto flex w-full max-w-2xl flex-1 min-h-0 flex-col items-center justify-center overflow-hidden overscroll-none touch-none px-4 pt-3 sm:px-6 sm:pt-4"
    >
      <div className="max-h-full w-full overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_16px_44px_-16px_rgba(15,23,42,0.10)] dark:border-slate-800 dark:bg-slate-900 dark:shadow-[0_20px_50px_-16px_rgba(0,0,0,0.55)] sm:p-6">
        <div className="flex w-full min-w-0 flex-col gap-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          {/* Miniature live preview of last played puzzle */}
          <div
            style={{ aspectRatio: `${viewBox.width} / ${viewBox.height}` }}
            className="mx-auto h-[26dvh] min-h-[120px] max-h-[240px] w-auto shrink-0 rounded-xl border border-slate-200 bg-[#FAFBFD] p-2 dark:border-slate-800 dark:bg-slate-950 sm:mx-0 sm:h-[46dvh] sm:max-h-[300px] sm:w-auto"
          >
            <div className="relative h-full w-full">
              <canvas
                ref={previewCanvasRef}
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
              />
              <svg
                viewBox={`0 0 ${viewBox.width} ${viewBox.height}`}
                className="relative h-full w-full"
                aria-hidden="true"
              >
                {previewPaths.missingItems.length > 0 && (
                  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                    {previewPaths.missingItems.map((item) => (
                      <React.Fragment key={item.id}>
                        <path
                          d={item.slice.pathD}
                          stroke={missingStroke}
                          strokeWidth={item.strokeWidth}
                        />
                        <path
                          d={previewPaths.headPath}
                          fill={missingStroke}
                          transform={`translate(${item.slice.headX.toFixed(2)} ${item.slice.headY.toFixed(2)}) rotate(${item.slice.headAngleDeg.toFixed(2)})`}
                        />
                      </React.Fragment>
                    ))}
                  </g>
                )}
                {previewPaths.activeItems.length > 0 && (
                  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                    {previewPaths.activeItems.map((item) => {
                      const stroke = item.color ?? activeStroke;
                      return (
                        <React.Fragment key={item.id}>
                          <path
                            d={item.slice.pathD}
                            stroke={stroke}
                            strokeWidth={item.strokeWidth}
                          />
                          <path
                            d={previewPaths.headPath}
                            fill={stroke}
                            transform={`translate(${item.slice.headX.toFixed(2)} ${item.slice.headY.toFixed(2)}) rotate(${item.slice.headAngleDeg.toFixed(2)})`}
                          />
                        </React.Fragment>
                      );
                    })}
                  </g>
                )}
              </svg>
            </div>
          </div>

          {/* Last Played Puzzle Details & Actions */}
          <div className="flex flex-1 min-w-0 flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-3">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                  {cfg.label} · Level {level}
                </h1>
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => onSelectLevel(level - 1)}
                    disabled={level <= 1}
                    aria-label="Previous level"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-l-lg text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectLevel(level + 1)}
                    disabled={level >= maxUnlockedLevel}
                    aria-label="Next unlocked level"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-r-lg text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="font-mono-tabular mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>{cfg.cols}×{cfg.rows} grid</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                <span>
                  {hasInProgressSave
                    ? `${remainingCount} / ${board.arrows.length} left`
                    : `${board.arrows.length} arrows`}
                </span>
                {hasInProgressSave && showTimer && activeSave && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>{formatDuration(activeSave.elapsedMs)}</span>
                  </>
                )}
                {livesEnabled && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      {hasInProgressSave && activeSave ? `${activeSave.livesRemaining}/3 lives` : '3 lives'}
                    </span>
                  </>
                )}
                {showTimer && bestOff !== null && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>Best {formatDuration(bestOff)}</span>
                  </>
                )}
                {showTimer && bestOn !== null && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="inline-flex items-center gap-0.5">
                      <span>{bestOff === null ? 'Best ' : ''}{formatDuration(bestOn)}</span>
                      <span title="Lives enabled">♥</span>
                    </span>
                  </>
                )}
              </div>

              <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Click an arrow with a clear straight path to snake it off the screen.
              </p>

              <button
                type="button"
                role="switch"
                aria-checked={artMode}
                onClick={onToggleArtMode}
                className={`mt-3 flex w-full min-w-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-left transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  artMode
                    ? 'border-slate-900/20 bg-slate-100/90 text-slate-900 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Palette
                    className={`h-4 w-4 shrink-0 ${
                      artMode ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Art Mode</div>
                    <div
                      className="truncate text-[11px] text-slate-500 dark:text-slate-400"
                      title={
                        artMode && artData
                          ? `${artData.title} — ${artData.artistDisplay}${artData.dateDisplay ? ` · ${artData.dateDisplay}` : ''}`
                          : undefined
                      }
                    >
                      {artMode
                        ? artLoading
                          ? 'Loading artwork…'
                          : artData
                            ? `${artData.title} — ${artData.artistDisplay}${artData.dateDisplay ? ` · ${artData.dateDisplay}` : ''}`
                            : 'Reveal artwork as arrows clear'
                        : 'Reveal museum artwork as you clear'}
                    </div>
                  </div>
                </div>
                <span
                  className={`font-mono-tabular shrink-0 pl-1.5 text-xs font-semibold ${
                    artMode ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {artMode ? 'On' : 'Off'}
                </span>
              </button>
            </div>

            <div className="mt-4 flex flex-col gap-2.5 shrink-0">
              <button
                type="button"
                onClick={onStartOrResume}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>{hasInProgressSave ? `Continue Level ${level}` : `Play Level ${level}`}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenDifficulty}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>Difficulty</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenOptions}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Options</span>
                </button>

                {hasInProgressSave && (
                  <button
                    type="button"
                    onClick={onResetAndPlay}
                    title="Start this level fresh"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
};
