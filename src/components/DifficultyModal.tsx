import React from 'react';
import { Check, X } from 'lucide-react';
import { DIFFICULTY_CONFIGS, DIFFICULTY_ORDER } from '../engine/puzzleGenerator';
import { DifficultyId, DifficultyStats } from '../types/game';
import { formatDuration } from './GameModals';
import { ModalFrame } from './ModalFrame';

interface DifficultyModalProps {
  open: boolean;
  difficulty: DifficultyId;
  statsByDifficulty: Record<DifficultyId, DifficultyStats>;
  onSelectDifficulty: (diff: DifficultyId) => void;
  onClose: () => void;
}

export const DifficultyModal: React.FC<DifficultyModalProps> = ({
  open,
  difficulty,
  statsByDifficulty,
  onSelectDifficulty,
  onClose,
}) => {
  return (
    <ModalFrame
      open={open}
      labelledBy="difficulty-modal-title"
      onBackdropClick={onClose}
      containerClassName="px-4 py-6"
      panelClassName="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] dark:border-slate-800 dark:bg-slate-900 sm:p-7"
    >
        <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div>
            <h2
              id="difficulty-modal-title"
              className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100"
            >
              Difficulty
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Choose a puzzle density to load.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close difficulty menu"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col gap-2">
          {DIFFICULTY_ORDER.map((diffId) => {
            const cfg = DIFFICULTY_CONFIGS[diffId];
            const stats = statsByDifficulty[diffId];
            const isActive = difficulty === diffId;

            const bestOff = stats?.bestTimeLivesOffMs ?? null;
            const bestOn = stats?.bestTimeLivesOnMs ?? null;

            return (
              <button
                key={diffId}
                type="button"
                onClick={() => {
                  onSelectDifficulty(diffId);
                  onClose();
                }}
                className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                  isActive
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-950'
                    : 'border-slate-200 bg-white text-slate-900 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800/80'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{cfg.label}</span>
                  </div>
                  <div
                    className={`font-mono-tabular mt-0.5 text-xs ${
                      isActive ? 'text-slate-300 dark:text-slate-600' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {cfg.description}
                  </div>
                  <div
                    className={`font-mono-tabular mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] ${
                      isActive ? 'text-slate-300 dark:text-slate-600' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span>Level {(stats?.lastCompletedLevel ?? 0) + 1}</span>
                    {bestOff !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Best {formatDuration(bestOff)}</span>
                      </>
                    )}
                    {bestOn !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-0.5">
                          <span>{bestOff === null ? 'Best ' : ''}{formatDuration(bestOn)}</span>
                          <span className="inline-flex items-center" title="Lives enabled">♥</span>
                        </span>
                      </>
                    )}
                  </div>
                </div>
                {isActive && <Check className="h-4 w-4 shrink-0 text-white dark:text-slate-950" />}
              </button>
            );
          })}
        </div>
    </ModalFrame>
  );
};
