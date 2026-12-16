import React from 'react';
import { RotateCcw, ArrowRight, CheckCircle2, HeartCrack, ExternalLink } from 'lucide-react';
import { DIFFICULTY_CONFIGS } from '../engine/puzzleGenerator';
import { DifficultyId, GameStatus } from '../types/game';
import { ArtworkMetadata, isSafeArtworkUrl } from '../utils/artMode';
import { ModalFrame } from './ModalFrame';

interface GameModalsProps {
  status: GameStatus;
  difficulty: DifficultyId;
  level: number;
  elapsedMs: number;
  showTimer: boolean;
  showErrors: boolean;
  mistakes: number;
  hintsUsed: number;
  livesEnabled: boolean;
  livesRemaining: number;
  clearedArrows?: number;
  totalArrows: number;
  artwork?: ArtworkMetadata | null;
  isNewBest?: boolean;
  onNextLevel: () => void;
  onRetrySame: () => void;
  onMainMenu: () => void;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const GameModals: React.FC<GameModalsProps> = ({
  status,
  difficulty,
  level,
  elapsedMs,
  showTimer,
  showErrors,
  mistakes,
  hintsUsed,
  livesEnabled,
  livesRemaining,
  clearedArrows = 0,
  totalArrows,
  artwork = null,
  isNewBest = false,
  onNextLevel,
  onRetrySame,
  onMainMenu,
}) => {
  const isOpen = status === 'VICTORY' || status === 'GAME_OVER';
  const isVictory = status === 'VICTORY';
  const isPerfect = isVictory && mistakes === 0 && hintsUsed === 0;
  const diffLabel = DIFFICULTY_CONFIGS[difficulty].label;

  return (
    <ModalFrame
      open={isOpen}
      labelledBy="game-modal-title"
      backdropClassName="bg-slate-900/35 dark:bg-black/65"
      panelClassName="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200 bg-white p-7 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] dark:border-slate-800 dark:bg-slate-900"
    >
        <div className="flex items-start gap-3.5">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
              isVictory
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                : 'bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400'
            }`}
          >
            {isVictory ? <CheckCircle2 className="h-6 w-6" /> : <HeartCrack className="h-6 w-6" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="game-modal-title" className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {isVictory ? (isPerfect ? `Level ${level} · Clean Sweep` : `Level ${level} Cleared`) : 'Out of Lives'}
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {isVictory
                ? `All ${totalArrows} arrows escaped on ${diffLabel}.`
                : `You ran out of lives on ${diffLabel} Level ${level}.`}
            </p>
            {isVictory && artwork && (
              <div className="mt-2 text-xs leading-normal">
                <div className="truncate font-semibold text-slate-800 dark:text-slate-200">
                  {isSafeArtworkUrl(artwork.artworkUrl) ? (
                    <a
                      href={artwork.artworkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-1 text-slate-800 underline decoration-slate-300 underline-offset-2 transition-colors hover:text-blue-600 hover:decoration-blue-500 dark:text-slate-200 dark:decoration-slate-600 dark:hover:text-blue-400"
                      title={artwork.title}
                    >
                      <span className="truncate">{artwork.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    </a>
                  ) : (
                    <span title={artwork.title}>{artwork.title}</span>
                  )}
                </div>
                <div
                  className="mt-0.5 truncate text-slate-500 dark:text-slate-400"
                  title={`${artwork.artistDisplay}${artwork.dateDisplay ? ` · ${artwork.dateDisplay}` : ''}`}
                >
                  {artwork.artistDisplay}
                  {artwork.dateDisplay ? ` · ${artwork.dateDisplay}` : ''}
                </div>
              </div>
            )}
          </div>
        </div>

        {isVictory ? (
          <div className="mt-6 grid grid-cols-3 gap-4 border-y border-slate-100 py-4 dark:border-slate-800">
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {showTimer ? 'Time' : 'Arrows'}
              </div>
              <div
                className={`font-mono-tabular mt-1 text-lg font-semibold ${
                  isNewBest
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
                title={isNewBest ? 'New Best Time!' : undefined}
              >
                {showTimer ? formatDuration(elapsedMs) : totalArrows}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {showErrors ? 'Errors' : livesEnabled ? 'Hints' : 'Mode'}
              </div>
              <div className="font-mono-tabular mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                {showErrors ? mistakes : livesEnabled ? hintsUsed : diffLabel}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {livesEnabled ? 'Lives Left' : 'Hints'}
              </div>
              <div className="font-mono-tabular mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                {livesEnabled ? `${livesRemaining} / 3` : hintsUsed}
              </div>
            </div>
          </div>
        ) : (
          <div
            className={`mt-6 grid gap-4 border-y border-slate-100 py-4 dark:border-slate-800 ${
              showTimer ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {showTimer && (
              <div>
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Time
                </div>
                <div className="font-mono-tabular mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {formatDuration(elapsedMs)}
                </div>
              </div>
            )}
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Hints
              </div>
              <div className="font-mono-tabular mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                {hintsUsed}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Arrows Cleared
              </div>
              <div className="font-mono-tabular mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                {clearedArrows} / {totalArrows}
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onMainMenu}
            className="text-xs font-semibold text-slate-500 transition-colors hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap shrink-0"
          >
            Main Menu
          </button>

          <div className="flex items-center gap-3">
            {isVictory ? (
              <>
                <button
                  type="button"
                  onClick={onRetrySame}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Replay</span>
                </button>
                <button
                  type="button"
                  onClick={onNextLevel}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Level {level + 1}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onRetrySame}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Retry Level {level}</span>
              </button>
            )}
          </div>
        </div>
    </ModalFrame>
  );
};
