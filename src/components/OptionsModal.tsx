import React, { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  Eye,
  EyeOff,
  Heart,
  Loader2,
  Monitor,
  Moon,
  Play,
  Shuffle,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ThemeMode } from '../types/game';
import {
  ART_PROVIDER_LABELS,
  ART_PROVIDERS,
  ArtProviderId,
  fetchRandomProviderArtwork,
  isSafeArtworkUrl,
  SecretArtworkResult,
} from '../utils/artMode';
import { ModalFrame } from './ModalFrame';
import { PWAInstallButton } from './PWAInstallButton';

declare const __APP_VERSION__: string;

interface OptionsModalProps {
  open: boolean;
  livesEnabled: boolean;
  showTimer: boolean;
  showErrors: boolean;
  soundEnabled: boolean;
  themeMode: ThemeMode;
  autoSolveEnabled?: boolean;
  onToggleLives: () => void;
  onToggleShowTimer: () => void;
  onToggleShowErrors: () => void;
  onToggleSound: () => void;
  onChangeThemeMode: (mode: ThemeMode) => void;
  onToggleAutoSolve?: () => void;
  onClose: () => void;
}

const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const SECRET_CLICK_THRESHOLD = 10;

export const OptionsModal: React.FC<OptionsModalProps> = ({
  open,
  livesEnabled,
  showTimer,
  showErrors,
  soundEnabled,
  themeMode,
  autoSolveEnabled = false,
  onToggleLives,
  onToggleShowTimer,
  onToggleShowErrors,
  onToggleSound,
  onChangeThemeMode,
  onToggleAutoSolve,
  onClose,
}) => {
  const [titleClickStreak, setTitleClickStreak] = useState<number>(0);
  const [secretUnlocked, setSecretUnlocked] = useState<boolean>(false);
  const [selectedProvider, setSelectedProvider] = useState<ArtProviderId>('artic');
  const [secretLoading, setSecretLoading] = useState<boolean>(false);
  const [secretError, setSecretError] = useState<string | null>(null);
  const [secretResult, setSecretResult] = useState<SecretArtworkResult | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      setTitleClickStreak(0);
      setSecretUnlocked(false);
      setSecretLoading(false);
      setSecretError(null);
      setSecretResult(null);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, []);

  const resetStreak = () => {
    if (titleClickStreak > 0) {
      setTitleClickStreak(0);
    }
  };

  const handleSecretWordClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (secretUnlocked) return;
    const next = titleClickStreak + 1;
    if (next >= SECRET_CLICK_THRESHOLD) {
      setTitleClickStreak(0);
      setSecretUnlocked(true);
    } else {
      setTitleClickStreak(next);
    }
  };

  const handleFetchRandomArtwork = async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    setSecretLoading(true);
    setSecretError(null);

    try {
      const result = await fetchRandomProviderArtwork(selectedProvider, controller.signal);
      if (!controller.signal.aborted) {
        setSecretResult(result);
        setSecretLoading(false);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setSecretError(err instanceof Error ? err.message : 'Unable to fetch artwork');
        setSecretLoading(false);
      }
    }
  };

  return (
    <ModalFrame
      open={open}
      labelledBy="options-modal-title"
      onBackdropClick={onClose}
      onPanelClick={resetStreak}
      containerClassName="px-4 py-6"
      panelClassName="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] dark:border-slate-800 dark:bg-slate-900 sm:p-7"
    >
        <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div>
            <h2
              id="options-modal-title"
              className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100"
            >
              <span
                onClick={handleSecretWordClick}
                className="select-none cursor-default"
              >
                Options
              </span>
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
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-3">
              {themeMode === 'dark' ? (
                <Moon className="h-4 w-4 shrink-0 text-slate-100" />
              ) : themeMode === 'light' ? (
                <Sun className="h-4 w-4 shrink-0 text-slate-500" />
              ) : (
                <Monitor className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-300" />
              )}
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Dark Mode</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Follow system, or force light or dark</div>
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label="Dark mode preference"
              className="inline-flex shrink-0 rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 dark:border-slate-700 dark:bg-slate-800"
            >
              {THEME_OPTIONS.map((opt) => {
                const selected = themeMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => onChangeThemeMode(opt.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                      selected
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                        : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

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
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Lives</div>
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
            aria-checked={showTimer}
            onClick={onToggleShowTimer}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              {showTimer ? (
                <Eye className="h-4 w-4 text-slate-900 dark:text-slate-100" />
              ) : (
                <EyeOff className="h-4 w-4 text-slate-400 dark:text-slate-500" />
              )}
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Timer</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Display a live clock while playing</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                showTimer ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {showTimer ? 'On' : 'Off'}
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={showErrors}
            onClick={onToggleShowErrors}
            className="flex items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <div className="flex items-center gap-3">
              {showErrors ? (
                <Eye className="h-4 w-4 text-slate-900 dark:text-slate-100" />
              ) : (
                <EyeOff className="h-4 w-4 text-slate-400 dark:text-slate-500" />
              )}
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Error Count</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Display the mistake counter while playing</div>
              </div>
            </div>
            <span
              className={`font-mono-tabular text-xs font-semibold ${
                showErrors ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {showErrors ? 'On' : 'Off'}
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

        {secretUnlocked && (
          <section
            aria-label="Secret art source inspector"
            className="mt-5 rounded-xl border border-slate-200 bg-slate-50/80 p-4 dark:border-slate-700 dark:bg-slate-800/50"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Secret Art Mode
              </span>
              <button
                type="button"
                onClick={() => setSecretUnlocked(false)}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
              >
                Hide
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div
                role="radiogroup"
                aria-label="Art API provider"
                className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900"
              >
                {ART_PROVIDERS.map((providerId) => {
                  const selected = selectedProvider === providerId;
                  return (
                    <button
                      key={providerId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSelectedProvider(providerId)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      }`}
                    >
                      {ART_PROVIDER_LABELS[providerId]}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleFetchRandomArtwork}
                disabled={secretLoading}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white cursor-pointer"
              >
                {secretLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Shuffle className="h-3.5 w-3.5" />
                )}
                <span>Random Image</span>
              </button>
            </div>

            {secretError && (
              <p className="mt-3 text-xs font-medium text-red-600 dark:text-red-400">{secretError}</p>
            )}

            {secretResult && (
              <div className="mt-3 space-y-3 border-t border-slate-200/80 pt-3 dark:border-slate-700/80">
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-slate-700 dark:bg-slate-900">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Total Images
                    </div>
                    <div className="font-mono-tabular mt-0.5 font-semibold text-slate-900 dark:text-slate-100">
                      {secretResult.totalAvailable.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-slate-700 dark:bg-slate-900">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Random #
                    </div>
                    <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-slate-100" title={`${secretResult.randomNumber} (index ${secretResult.index})`}>
                      {secretResult.randomNumber}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-slate-700 dark:bg-slate-900">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Image ID
                    </div>
                    <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-slate-100" title={secretResult.imageId}>
                      {secretResult.imageId}
                    </div>
                  </div>
                </div>

                <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                  <img
                    src={secretResult.imageUrl}
                    alt={secretResult.title}
                    referrerPolicy="no-referrer"
                    crossOrigin="anonymous"
                    onError={(e) => {
                      const target = e.currentTarget;
                      if (secretResult.corsImageUrl && target.src !== secretResult.corsImageUrl) {
                        target.src = secretResult.corsImageUrl;
                      }
                    }}
                    className="max-h-52 w-full bg-slate-100 object-contain dark:bg-slate-950"
                  />
                  <div className="px-3 py-2 text-xs">
                    {isSafeArtworkUrl(secretResult.artworkUrl) ? (
                      <a
                        href={secretResult.artworkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex max-w-full items-center gap-1 font-semibold text-slate-800 underline decoration-slate-300 underline-offset-2 hover:text-blue-600 dark:text-slate-100 dark:decoration-slate-600 dark:hover:text-blue-400"
                        title={secretResult.title}
                      >
                        <span className="truncate">{secretResult.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <div className="truncate font-semibold text-slate-800 dark:text-slate-100" title={secretResult.title}>
                        {secretResult.title}
                      </div>
                    )}
                    <div
                      className="mt-0.5 truncate text-slate-500 dark:text-slate-400"
                      title={`${secretResult.artistDisplay}${secretResult.dateDisplay ? ` · ${secretResult.dateDisplay}` : ''}`}
                    >
                      {secretResult.artistDisplay}
                      {secretResult.dateDisplay ? ` · ${secretResult.dateDisplay}` : ''}
                    </div>
                  </div>
                </div>
              </div>
            )}
            {onToggleAutoSolve && (
              <div className="mt-3 border-t border-slate-200/80 pt-3 dark:border-slate-700/80">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoSolveEnabled}
                  onClick={onToggleAutoSolve}
                  className="flex w-full items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-left transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800/70 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  <div className="flex items-center gap-2.5">
                    <Play
                      className={`h-4 w-4 ${
                        autoSolveEnabled
                          ? 'fill-slate-900 text-slate-900 dark:fill-slate-100 dark:text-slate-100'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    />
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Auto Solve
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Automatically clear boards when started
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono-tabular text-xs font-semibold ${
                      autoSolveEnabled
                        ? 'text-slate-900 dark:text-slate-100'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {autoSolveEnabled ? 'On' : 'Off'}
                  </span>
                </button>
              </div>
            )}
          </section>
        )}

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
            href="https://github.com/2pair/Saetas"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-slate-700 underline decoration-slate-300 underline-offset-2 transition-colors hover:text-slate-900 hover:decoration-slate-900 dark:text-slate-300 dark:decoration-slate-600 dark:hover:text-white dark:hover:decoration-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            <span>github.com/2pair/Saetas</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        <div className="mt-2 font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
          version: {typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'}
        </div>
    </ModalFrame>
  );
};
