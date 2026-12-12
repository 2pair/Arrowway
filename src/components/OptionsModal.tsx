import React from 'react';
import { ExternalLink, EyeOff, Heart, Moon, Sun, Volume2, VolumeX, X } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

interface OptionsModalProps {
  open: boolean;
  livesEnabled: boolean;
  hideTimer: boolean;
  hideErrors: boolean;
  soundEnabled: boolean;
  darkMode: boolean;
  onToggleLives: () => void;
  onToggleHideTimer: () => void;
  onToggleHideErrors: () => void;
  onToggleSound: () => void;
  onToggleDarkMode: () => void;
  onClose: () => void;
}

export const OptionsModal: React.FC<OptionsModalProps> = ({
  open,
  livesEnabled,
  hideTimer,
  hideErrors,
  soundEnabled,
  darkMode,
  onToggleLives,
  onToggleHideTimer,
  onToggleHideErrors,
  onToggleSound,
  onToggleDarkMode,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 py-6 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="options-modal-title"
      onClick={onClose}
    >
      <div
        className="animate-modal-enter max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] dark:border-slate-800 dark:bg-slate-900 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div>
            <h2
              id="options-modal-title"
              className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100"
            >
              Options
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Adjust gameplay rules and preferences.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close options menu"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-col divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
          <button
            type="button"
            role="switch"
            aria-checked={darkMode}
            onClick={onToggleDarkMode}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              {darkMode ? (
                <Moon className="h-4 w-4 text-slate-100" />
              ) : (
                <Sun className="h-4 w-4 text-slate-500" />
              )}
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Dark Mode</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Switch to a dark canvas and crisp light arrows</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                darkMode ? 'text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {darkMode ? 'On' : 'Off'}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={livesEnabled}
            onClick={onToggleLives}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              <Heart className={`h-4 w-4 ${livesEnabled ? 'fill-red-600 text-red-600 dark:fill-red-500 dark:text-red-500' : 'text-slate-400 dark:text-slate-500'}`} />
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Lives (3 Hearts)</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Limit mistakes to 3 per level</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                livesEnabled ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {livesEnabled ? 'On' : 'Off'}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={hideTimer}
            onClick={onToggleHideTimer}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              <EyeOff className={`h-4 w-4 ${hideTimer ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'}`} />
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Hide Timer</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Play without a visible clock</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                hideTimer ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {hideTimer ? 'On' : 'Off'}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={hideErrors}
            onClick={onToggleHideErrors}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              <EyeOff className={`h-4 w-4 ${hideErrors ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'}`} />
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Hide Error Count</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Play without a visible error counter</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                hideErrors ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {hideErrors ? 'On' : 'Off'}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={soundEnabled}
            onClick={onToggleSound}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              {soundEnabled ? (
                <Volume2 className="h-4 w-4 text-slate-900 dark:text-slate-100" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-400 dark:text-slate-500" />
              )}
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sound Effects</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Audio feedback on escape and impact</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                soundEnabled ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {soundEnabled ? 'On' : 'Off'}
            </span>
          </button>

          <PWAInstallButton variant="menu" />
        </div>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0"
          >
            Done
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <span>Open source · GNU AGPL-3.0</span>
          <a
            href="https://github.com/2pair/Arrowway"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-slate-700 underline decoration-slate-300 underline-offset-2 transition-colors hover:text-slate-900 hover:decoration-slate-900 dark:text-slate-300 dark:decoration-slate-600 dark:hover:text-white dark:hover:decoration-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <span>github.com/2pair/Arrowway</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
};
