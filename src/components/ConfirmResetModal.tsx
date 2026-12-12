import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { DIFFICULTY_CONFIGS } from '../engine/puzzleGenerator';
import { DifficultyId } from '../types/game';

interface ConfirmResetModalProps {
  open: boolean;
  difficulty: DifficultyId;
  level: number;
  clearedCount: number;
  totalArrows: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmResetModal: React.FC<ConfirmResetModalProps> = ({
  open,
  difficulty,
  level,
  clearedCount,
  totalArrows,
  onConfirm,
  onCancel,
}) => {
  if (!open) return null;

  const diffLabel = DIFFICULTY_CONFIGS[difficulty].label;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-reset-title"
      onClick={onCancel}
    >
      <div
        className="animate-modal-enter w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2
              id="confirm-reset-title"
              className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100"
            >
              Reset {diffLabel} · Level {level}?
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {clearedCount > 0
                ? `This will clear your saved progress (${clearedCount} of ${totalArrows} arrows cleared) and restart the level from the beginning.`
                : 'This will reset your timer, mistakes, and current attempt and restart the level from the beginning.'}
            </p>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Level</span>
          </button>
        </div>
      </div>
    </div>
  );
};
