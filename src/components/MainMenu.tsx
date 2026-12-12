import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight, Layers, Play, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  ARROW_INK_COLOR,
  buildArrowTrack,
  getArrowheadPath,
  getBoardViewBox,
  getCellCenter,
  sliceArrowAtOffset,
} from '../engine/geometry';
import { DIFFICULTY_CONFIGS } from '../engine/puzzleGenerator';
import { ActivePuzzleSave, DifficultyId, DifficultyStats, PuzzleBoard } from '../types/game';
import { formatDuration } from './GameModals';

interface MainMenuProps {
  board: PuzzleBoard;
  difficulty: DifficultyId;
  level: number;
  stats: DifficultyStats;
  activeSave: ActivePuzzleSave | null;
  livesEnabled: boolean;
  hideTimer: boolean;
  darkMode?: boolean;
  onStartOrResume: () => void;
  onResetAndPlay: () => void;
  onSelectLevel: (level: number) => void;
  onOpenDifficulty: () => void;
  onOpenOptions: () => void;
}

export const MainMenu: React.FC<MainMenuProps> = ({
  board,
  difficulty,
  level,
  stats,
  activeSave,
  livesEnabled,
  hideTimer,
  darkMode = false,
  onStartOrResume,
  onResetAndPlay,
  onSelectLevel,
  onOpenDifficulty,
  onOpenOptions,
}) => {
  const cfg = DIFFICULTY_CONFIGS[difficulty];
  const maxUnlockedLevel = (stats?.lastCompletedLevel ?? 0) + 1;

  const hasInProgressSave =
    activeSave !== null &&
    activeSave.difficulty === difficulty &&
    activeSave.level === level &&
    activeSave.clearedOrder.length > 0;

  const clearedSet = useMemo(() => {
    if (!hasInProgressSave || !activeSave) return new Set<string>();
    return new Set(activeSave.clearedOrder);
  }, [hasInProgressSave, activeSave]);

  const viewBox = useMemo(() => getBoardViewBox(board.cols, board.rows), [board.cols, board.rows]);

  const previewPaths = useMemo(() => {
    const cellSize = getCellCenter(0, 0, board.cols, board.rows).cellSize;
    const headPath = getArrowheadPath(cellSize);
    const missingItems: { id: string; strokeWidth: number; slice: ReturnType<typeof sliceArrowAtOffset> }[] = [];
    const activeItems: { id: string; strokeWidth: number; slice: ReturnType<typeof sliceArrowAtOffset> }[] = [];

    for (const arrow of board.arrows) {
      const track = buildArrowTrack(arrow, board.cols, board.rows);
      const slice = sliceArrowAtOffset(track, 0);
      const item = { id: arrow.id, strokeWidth: track.strokeWidth, slice };
      if (clearedSet.has(arrow.id)) {
        missingItems.push(item);
      } else {
        activeItems.push(item);
      }
    }

    return { headPath, missingItems, activeItems };
  }, [board, clearedSet]);

  const remainingCount = board.arrows.length - clearedSet.size;
  const missingStroke = darkMode ? '#334155' : '#D1D5DB';
  const activeStroke = darkMode ? '#F1F5F9' : ARROW_INK_COLOR;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 min-h-0 flex-col items-center justify-center overflow-hidden overscroll-none touch-none px-4 py-3 sm:px-6 sm:py-4">
      <div className="max-h-full w-full overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200/90 bg-white p-4 shadow-[0_16px_44px_-16px_rgba(15,23,42,0.10)] dark:border-slate-800 dark:bg-slate-900 dark:shadow-[0_20px_50px_-16px_rgba(0,0,0,0.55)] sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          {/* Miniature live preview of last played puzzle */}
          <div
            style={{ aspectRatio: `${viewBox.width} / ${viewBox.height}` }}
            className="mx-auto h-[28dvh] min-h-[130px] max-h-[250px] w-auto shrink-0 rounded-xl border border-slate-200 bg-[#FAFBFD] p-2 dark:border-slate-800 dark:bg-slate-950 sm:mx-0 sm:h-[54dvh] sm:max-h-[320px] sm:w-auto"
          >
            <svg
              viewBox={`0 0 ${viewBox.width} ${viewBox.height}`}
              className="h-full w-full"
              aria-hidden="true"
            >
              {previewPaths.missingItems.map((item) => (
                <g key={item.id}>
                  <path
                    d={item.slice.pathD}
                    fill="none"
                    stroke={missingStroke}
                    strokeWidth={item.strokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={previewPaths.headPath}
                    fill={missingStroke}
                    transform={`translate(${item.slice.headX.toFixed(2)} ${item.slice.headY.toFixed(2)}) rotate(${item.slice.headAngleDeg.toFixed(2)})`}
                  />
                </g>
              ))}
              {previewPaths.activeItems.map((item) => (
                <g key={item.id}>
                  <path
                    d={item.slice.pathD}
                    fill="none"
                    stroke={activeStroke}
                    strokeWidth={item.strokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={previewPaths.headPath}
                    fill={activeStroke}
                    transform={`translate(${item.slice.headX.toFixed(2)} ${item.slice.headY.toFixed(2)}) rotate(${item.slice.headAngleDeg.toFixed(2)})`}
                  />
                </g>
              ))}
            </svg>
          </div>

          {/* Last Played Puzzle Details & Actions */}
          <div className="flex flex-1 flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-3">
                <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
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
                {hasInProgressSave && !hideTimer && activeSave && (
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
              </div>

              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Click an arrow with a clear straight path to snake it off the screen.
              </p>
            </div>

            <div className="mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={onStartOrResume}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>{hasInProgressSave ? `Continue Level ${level}` : `Play Level ${level}`}</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenDifficulty}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>Difficulty</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenOptions}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Options</span>
                </button>

                {hasInProgressSave && (
                  <button
                    type="button"
                    onClick={onResetAndPlay}
                    title="Start this level fresh"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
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
