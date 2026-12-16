import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FastForward,
  Heart,
  Lightbulb,
  Menu,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  ActiveErrorPulse,
  ActiveExitAnim,
  ArrowBoard,
  BoardViewportTransform,
  clampTransform,
  DEFAULT_MAX_ZOOM,
  getMaxZoom,
} from './components/ArrowBoard';
import { ConfirmResetModal } from './components/ConfirmResetModal';
import { DifficultyModal } from './components/DifficultyModal';
import { formatDuration, GameModals } from './components/GameModals';
import { MainMenu } from './components/MainMenu';
import { OptionsModal } from './components/OptionsModal';
import { getBoardViewBox } from './engine/geometry';
import {
  buildCellMap,
  computeSolveOrder,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_ORDER,
  findRayCollision,
  generatePuzzle,
  getFreeArrowIds,
} from './engine/puzzleGenerator';
import {
  ActivePuzzleSave,
  ArrowEntity,
  DifficultyId,
  GameStatus,
  PuzzleBoard,
  SavedPreferences,
  ThemeMode,
} from './types/game';
import {
  ArtworkPuzzleData,
  getCachedPuzzleArtwork,
  hydratePersistedArtCache,
  isArtCacheHydrated,
  loadPuzzleArtwork,
  prefetchCurrentLevelsArt,
  prefetchPuzzleArtwork,
  prefetchUpcomingBoards,
  syncInProgressArtPriority,
} from './utils/artMode';
import {
  getPuzzleKey,
  loadPreferences,
  MAX_LIVES,
  savePreferences,
} from './utils/preferences';
import { soundEngine } from './utils/sound';

const LiveElapsedTimer: React.FC<{
  isRunning: boolean;
  startedAt: number | null;
  accumulatedMs: number;
}> = React.memo(({ isRunning, startedAt, accumulatedMs }) => {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isRunning || startedAt === null) return;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNow(Date.now());
    };
    tick();
    const interval = window.setInterval(tick, 250);
    const onVisibility = () => {
      if (!document.hidden) setNow(Date.now());
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isRunning, startedAt]);

  const ms = startedAt === null ? accumulatedMs : accumulatedMs + Math.max(0, now - startedAt);
  return <span className="font-mono-tabular text-slate-700 dark:text-slate-300">{formatDuration(ms)}</span>;
});

export default function App() {
  const [prefs, setPrefs] = useState<SavedPreferences>(() => loadPreferences());
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );
  const effectiveDarkMode =
    prefs.themeMode === 'dark' || (prefs.themeMode === 'system' && systemDark);
  const [isStandalonePWA, setIsStandalonePWA] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const matchesDisplayMode = ['standalone', 'fullscreen', 'minimal-ui'].some(
      (mode) => window.matchMedia?.(`(display-mode: ${mode})`)?.matches
    );
    const iosStandalone =
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    return matchesDisplayMode || iosStandalone;
  });

  const [currentLevel, setCurrentLevel] = useState<number>(() => {
    return prefs.currentLevelByDifficulty[prefs.difficulty] ??
      (prefs.statsByDifficulty[prefs.difficulty]?.lastCompletedLevel ?? 0) + 1;
  });
  const [board, setBoard] = useState<PuzzleBoard>(() => {
    const initialLevel =
      prefs.currentLevelByDifficulty[prefs.difficulty] ??
      (prefs.statsByDifficulty[prefs.difficulty]?.lastCompletedLevel ?? 0) + 1;
    return generatePuzzle(prefs.difficulty, initialLevel);
  });

  const [status, setStatus] = useState<GameStatus>('MENU');
  const [difficultyModalOpen, setDifficultyModalOpen] = useState<boolean>(false);
  const [optionsModalOpen, setOptionsModalOpen] = useState<boolean>(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);
  const [canResumeFromMenuBtn, setCanResumeFromMenuBtn] = useState<boolean>(false);

  const [clearedOrder, setClearedOrder] = useState<string[]>([]);
  const [exitingAnims, setExitingAnims] = useState<ActiveExitAnim[]>([]);
  const [errorPulse, setErrorPulse] = useState<ActiveErrorPulse | null>(null);
  const [hintArrowId, setHintArrowId] = useState<string | null>(null);
  const [boardTransform, setBoardTransform] = useState<BoardViewportTransform>({
    scale: 1,
    panX: 0,
    panY: 0,
  });
  const [maxZoom, setMaxZoom] = useState<number>(DEFAULT_MAX_ZOOM);

  const [livesRemaining, setLivesRemaining] = useState<number>(MAX_LIVES);
  const [heartShakeKey, setHeartShakeKey] = useState<number>(0);
  const [mistakes, setMistakes] = useState<number>(0);
  const [hintsUsed, setHintsUsed] = useState<number>(0);
  const [comboStreak, setComboStreak] = useState<number>(0);

  const [accumulatedMs, setAccumulatedMs] = useState<number>(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const [artData, setArtData] = useState<ArtworkPuzzleData | null>(null);
  const [artLoading, setArtLoading] = useState<boolean>(false);
  const [artResolvedBoardId, setArtResolvedBoardId] = useState<string | null>(null);
  const [showOriginalArt, setShowOriginalArt] = useState<boolean>(false);
  const [isReplaying, setIsReplaying] = useState<boolean>(false);
  const [isResumeReplaying, setIsResumeReplaying] = useState<boolean>(false);
  const [autoSolveEnabled, setAutoSolveEnabled] = useState<boolean>(false);
  const [isNewBestTime, setIsNewBestTime] = useState<boolean>(false);

  const prefsRef = useRef<SavedPreferences>(prefs);
  prefsRef.current = prefs;
  const autoSolveEnabledRef = useRef<boolean>(autoSolveEnabled);
  autoSolveEnabledRef.current = autoSolveEnabled;
  const autoSolveUsedRef = useRef<boolean>(false);

  const pendingOutcomeTimer = useRef<number | null>(null);
  const revealOriginalTimer = useRef<number | null>(null);
  const replayRafRef = useRef<number | null>(null);
  const zoomResetRafRef = useRef<number | null>(null);
  const replayTargetOrderRef = useRef<string[] | null>(null);
  const lastOpenedPuzzleKeyRef = useRef<string | null>(null);
  const boardTransformRef = useRef<BoardViewportTransform>(boardTransform);
  const lastCommittedTransformRef = useRef<BoardViewportTransform>(boardTransform);
  if (lastCommittedTransformRef.current !== boardTransform) {
    lastCommittedTransformRef.current = boardTransform;
    boardTransformRef.current = boardTransform;
  }
  const maxZoomRef = useRef<number>(maxZoom);
  maxZoomRef.current = maxZoom;
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const zoomOutBtnRef = useRef<HTMLButtonElement | null>(null);
  const zoomInBtnRef = useRef<HTMLButtonElement | null>(null);
  const isZoomDisabledRef = useRef<boolean>(false);
  const errorKeyCounter = useRef<number>(1);
  const boardContainerRef = useRef<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState<number | null>(() =>
    typeof window !== 'undefined'
      ? Math.round(window.visualViewport?.height ?? window.innerHeight)
      : null
  );

  const clearedIds = useMemo(() => new Set(clearedOrder), [clearedOrder]);

  const arrowById = useMemo(() => {
    const map = new Map<string, ArrowEntity>();
    for (const arrow of board.arrows) {
      map.set(arrow.id, arrow);
    }
    return map;
  }, [board.arrows]);

  const boardRef = useRef<PuzzleBoard>(board);
  boardRef.current = board;
  const clearedOrderRef = useRef<string[]>(clearedOrder);
  const clearedIdsRef = useRef<Set<string>>(clearedIds);
  const activeCellMapRef = useRef<Map<number, string> | null>(null);
  if (activeCellMapRef.current === null) {
    activeCellMapRef.current = buildCellMap(board.arrows);
  }
  const mistakesRef = useRef<number>(mistakes);
  const hintsUsedRef = useRef<number>(hintsUsed);
  const livesRemainingRef = useRef<number>(livesRemaining);
  const comboStreakRef = useRef<number>(comboStreak);
  const startedAtRef = useRef<number | null>(startedAt);
  const accumulatedMsRef = useRef<number>(accumulatedMs);

  const pendingActiveSaveRef = useRef<ActivePuzzleSave | null>(null);
  const saveDebounceTimerRef = useRef<number | null>(null);

  clearedOrderRef.current = clearedOrder;
  clearedIdsRef.current = clearedIds;
  mistakesRef.current = mistakes;
  hintsUsedRef.current = hintsUsed;
  livesRemainingRef.current = livesRemaining;
  comboStreakRef.current = comboStreak;
  startedAtRef.current = startedAt;
  accumulatedMsRef.current = accumulatedMs;

  const cancelTimersAndReplay = useCallback(() => {
    if (pendingOutcomeTimer.current !== null) {
      window.clearTimeout(pendingOutcomeTimer.current);
      pendingOutcomeTimer.current = null;
    }
    if (revealOriginalTimer.current !== null) {
      window.clearTimeout(revealOriginalTimer.current);
      revealOriginalTimer.current = null;
    }
    if (replayRafRef.current !== null) {
      cancelAnimationFrame(replayRafRef.current);
      replayRafRef.current = null;
    }
    if (zoomResetRafRef.current !== null) {
      cancelAnimationFrame(zoomResetRafRef.current);
      zoomResetRafRef.current = null;
    }
    replayTargetOrderRef.current = null;
    setIsReplaying(false);
    setIsResumeReplaying(false);
  }, []);

  // Listen to system dark mode and standalone display-mode changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);

    const standaloneMq = window.matchMedia('(display-mode: standalone)');
    const onStandaloneChange = () => {
      const iosStandalone =
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
      const next = standaloneMq.matches || iosStandalone;
      document.documentElement.classList.toggle('pwa-standalone', next);
      setIsStandalonePWA(next);
    };
    standaloneMq.addEventListener('change', onStandaloneChange);

    return () => {
      mq.removeEventListener('change', onChange);
      standaloneMq.removeEventListener('change', onStandaloneChange);
    };
  }, []);

  const clearPendingSaveTimer = useCallback(() => {
    if (saveDebounceTimerRef.current !== null) {
      window.clearTimeout(saveDebounceTimerRef.current);
      saveDebounceTimerRef.current = null;
    }
  }, []);

  const buildMergedPrefsWithPendingSave = useCallback((basePrefs: SavedPreferences): SavedPreferences => {
    const pending = pendingActiveSaveRef.current;
    if (!pending) return basePrefs;
    const key = getPuzzleKey(pending.difficulty, pending.level);
    return {
      ...basePrefs,
      difficulty: pending.difficulty,
      currentLevelByDifficulty: {
        ...basePrefs.currentLevelByDifficulty,
        [pending.difficulty]: pending.level,
      },
      savesByPuzzle: {
        ...basePrefs.savesByPuzzle,
        [key]: pending,
      },
    };
  }, []);

  const flushPendingSaveToStorageOnly = useCallback(() => {
    clearPendingSaveTimer();
    if (!pendingActiveSaveRef.current) return;
    savePreferences(buildMergedPrefsWithPendingSave(prefsRef.current));
  }, [clearPendingSaveTimer, buildMergedPrefsWithPendingSave]);

  // Persist preferences, stats, theme class, and saves (merging any pending active snapshot)
  useEffect(() => {
    soundEngine.setEnabled(prefs.soundEnabled);
    document.documentElement.classList.toggle('dark', effectiveDarkMode);
    document.documentElement.style.colorScheme = effectiveDarkMode ? 'dark' : 'light';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effectiveDarkMode ? '#0F172A' : '#FFFFFF');
    }
    clearPendingSaveTimer();
    savePreferences(buildMergedPrefsWithPendingSave(prefs));
  }, [prefs, effectiveDarkMode, clearPendingSaveTimer, buildMergedPrefsWithPendingSave]);

  // Flush debounced active puzzle progress synchronously before page hide/unload
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFlush = () => {
      flushPendingSaveToStorageOnly();
    };
    const onVisibilityChange = () => {
      if (document.hidden) flushPendingSaveToStorageOnly();
    };
    window.addEventListener('pagehide', onFlush);
    window.addEventListener('beforeunload', onFlush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onFlush);
      window.removeEventListener('beforeunload', onFlush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushPendingSaveToStorageOnly]);

  // Keep art cache eviction priority synced with in-progress boards and every difficulty's current level
  useEffect(() => {
    const priorityKeys = new Set<string>();
    for (const [key, save] of Object.entries(prefs.savesByPuzzle)) {
      if (save && save.clearedOrder.length > 0) {
        priorityKeys.add(key);
      }
    }
    for (const diff of DIFFICULTY_ORDER) {
      const lvl = prefs.currentLevelByDifficulty[diff] ?? 1;
      priorityKeys.add(getPuzzleKey(diff, lvl));
    }
    priorityKeys.add(getPuzzleKey(board.difficulty, board.level));
    syncInProgressArtPriority(priorityKeys);
  }, [prefs.savesByPuzzle, prefs.currentLevelByDifficulty, board.difficulty, board.level]);

  // Background prefetch Art Mode assets & predictively warm upcoming puzzle boards off-thread on idle
  useEffect(() => {
    if (artLoading || isReplaying) return;
    let idleId: number | null = null;
    const winWithIdle = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    const runWarmup = () => {
      void prefetchCurrentLevelsArt(prefs.currentLevelByDifficulty, board.difficulty);
      const targets: Array<{ difficulty: DifficultyId; level: number }> = [
        { difficulty: board.difficulty, level: board.level + 1 },
      ];
      for (const diff of DIFFICULTY_ORDER) {
        targets.push({
          difficulty: diff,
          level: prefs.currentLevelByDifficulty[diff] ?? 1,
        });
      }
      void prefetchUpcomingBoards(targets);
    };

    const timer = window.setTimeout(() => {
      if (typeof winWithIdle.requestIdleCallback === 'function') {
        idleId = winWithIdle.requestIdleCallback(runWarmup, { timeout: 1500 });
      } else {
        runWarmup();
      }
    }, 600);

    return () => {
      window.clearTimeout(timer);
      if (idleId !== null && typeof winWithIdle.cancelIdleCallback === 'function') {
        winWithIdle.cancelIdleCallback(idleId);
      }
    };
  }, [prefs.currentLevelByDifficulty, board.difficulty, board.level, prefs.artMode, artLoading, isReplaying]);

  // Load museum artwork seeded by puzzle when Art Mode is active, and prefetch next level
  useEffect(() => {
    if (!prefs.artMode) {
      setArtData(null);
      setArtLoading(false);
      setArtResolvedBoardId(null);
      setShowOriginalArt(false);
      return;
    }

    const cached = getCachedPuzzleArtwork(board);
    if (cached) {
      setArtData(cached);
      setArtLoading(false);
      setArtResolvedBoardId(board.id);
      void prefetchPuzzleArtwork(board.difficulty, board.level + 1);
      return;
    }

    const controller = new AbortController();
    setArtData(null);
    setArtResolvedBoardId(null);

    const resolveArtwork = async () => {
      if (!isArtCacheHydrated()) {
        await hydratePersistedArtCache();
        if (controller.signal.aborted) return;

        const hydratedCached = getCachedPuzzleArtwork(board);
        if (hydratedCached) {
          setArtData(hydratedCached);
          setArtLoading(false);
          setArtResolvedBoardId(board.id);
          void prefetchPuzzleArtwork(board.difficulty, board.level + 1);
          return;
        }
      }

      if (controller.signal.aborted) return;
      setArtLoading(true);
      const data = await loadPuzzleArtwork(board, controller.signal);
      if (!controller.signal.aborted) {
        setArtData(data);
        setArtLoading(false);
        setArtResolvedBoardId(board.id);
        void prefetchPuzzleArtwork(board.difficulty, board.level + 1);
      }
    };

    resolveArtwork().catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setArtData(null);
        setArtLoading(false);
        setArtResolvedBoardId(board.id);
      }
    });

    return () => controller.abort();
  }, [prefs.artMode, board]);

  // Clean up any stale save that already cleared all arrows on the current board
  useEffect(() => {
    const key = getPuzzleKey(board.difficulty, board.level);
    const save = prefs.savesByPuzzle[key];
    if (save && save.clearedOrder.length >= board.arrows.length) {
      setPrefs((prev) => {
        const curSave = prev.savesByPuzzle[key];
        if (!curSave || curSave.clearedOrder.length < board.arrows.length) {
          return prev;
        }
        const { [key]: _removed, ...restSaves } = prev.savesByPuzzle;
        return {
          ...prev,
          savesByPuzzle: restSaves,
        };
      });
    }
  }, [prefs.savesByPuzzle, board]);

  // Keep viewport height synced across resize / orientation / virtual keyboard shifts

  useEffect(() => {
    const syncViewport = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      const nextHeight = Math.round(window.visualViewport?.height ?? window.innerHeight);
      if (nextHeight > 0) {
        setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
      }
    };

    let rotateTimer1: number | null = null;
    let rotateTimer2: number | null = null;
    const handleOrientationChange = () => {
      syncViewport();
      if (rotateTimer1 !== null) window.clearTimeout(rotateTimer1);
      if (rotateTimer2 !== null) window.clearTimeout(rotateTimer2);
      rotateTimer1 = window.setTimeout(syncViewport, 160);
      rotateTimer2 = window.setTimeout(syncViewport, 360);
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', handleOrientationChange);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewport);

    return () => {
      if (rotateTimer1 !== null) window.clearTimeout(rotateTimer1);
      if (rotateTimer2 !== null) window.clearTimeout(rotateTimer2);
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', handleOrientationChange);
      vv?.removeEventListener('resize', syncViewport);
    };
  }, []);

  useEffect(() => {
    return () => {
      cancelTimersAndReplay();
      flushPendingSaveToStorageOnly();
    };
  }, [cancelTimersAndReplay, flushPendingSaveToStorageOnly]);

  const getCurrentElapsed = useCallback(() => {
    if (startedAtRef.current === null) return accumulatedMsRef.current;
    return accumulatedMsRef.current + (Date.now() - startedAtRef.current);
  }, []);

  const saveInProgressSnapshot = useCallback(
    (
      nextBoard: PuzzleBoard,
      nextOrder: string[],
      nextMistakes: number,
      nextHints: number,
      nextLives: number,
      nextElapsedMs: number,
      immediate = false
    ) => {
      const nextSave: ActivePuzzleSave = {
        difficulty: nextBoard.difficulty,
        level: nextBoard.level,
        clearedOrder: nextOrder,
        mistakes: nextMistakes,
        hintsUsed: nextHints,
        livesRemaining: nextLives,
        elapsedMs: nextElapsedMs,
      };
      pendingActiveSaveRef.current = nextSave;

      if (immediate) {
        clearPendingSaveTimer();
        const key = getPuzzleKey(nextBoard.difficulty, nextBoard.level);
        pendingActiveSaveRef.current = null;
        setPrefs((prev) => ({
          ...prev,
          difficulty: nextBoard.difficulty,
          currentLevelByDifficulty: {
            ...prev.currentLevelByDifficulty,
            [nextBoard.difficulty]: nextBoard.level,
          },
          savesByPuzzle: {
            ...prev.savesByPuzzle,
            [key]: nextSave,
          },
        }));
        return;
      }

      clearPendingSaveTimer();
      saveDebounceTimerRef.current = window.setTimeout(() => {
        saveDebounceTimerRef.current = null;
        if (!pendingActiveSaveRef.current) return;
        savePreferences(buildMergedPrefsWithPendingSave(prefsRef.current));
      }, 500);
    },
    [clearPendingSaveTimer, buildMergedPrefsWithPendingSave]
  );

  const resetBoardProgress = useCallback(
    (nextBoard?: PuzzleBoard, nextStatus: GameStatus = 'PLAYING') => {
      cancelTimersAndReplay();
      clearPendingSaveTimer();
      pendingActiveSaveRef.current = null;
      const targetBoard = nextBoard ?? board;
      const targetKey = getPuzzleKey(targetBoard.difficulty, targetBoard.level);
      lastOpenedPuzzleKeyRef.current = nextStatus === 'PLAYING' ? targetKey : null;
      if (nextBoard) {
        setBoard(nextBoard);
        boardRef.current = nextBoard;
      }
      setClearedOrder([]);
      clearedOrderRef.current = [];
      clearedIdsRef.current = new Set();
      activeCellMapRef.current = buildCellMap(targetBoard.arrows);
      setExitingAnims([]);
      setErrorPulse(null);
      setHintArrowId(null);
      setBoardTransform({ scale: 1, panX: 0, panY: 0 });
      setShowOriginalArt(false);
      setDifficultyModalOpen(false);
      setOptionsModalOpen(false);
      setConfirmResetOpen(false);
      setStatus(nextStatus);
      setCanResumeFromMenuBtn(false);
      setIsNewBestTime(false);
      autoSolveUsedRef.current = autoSolveEnabledRef.current;
      setLivesRemaining(MAX_LIVES);
      livesRemainingRef.current = MAX_LIVES;
      setMistakes(0);
      mistakesRef.current = 0;
      setHintsUsed(0);
      hintsUsedRef.current = 0;
      setComboStreak(0);
      comboStreakRef.current = 0;
      setAccumulatedMs(0);
      accumulatedMsRef.current = 0;
      setStartedAt(null);
      startedAtRef.current = null;
      setElapsedMs(0);

      setPrefs((prev) => {
        const { [targetKey]: _removed, ...restSaves } = prev.savesByPuzzle;
        return {
          ...prev,
          difficulty: targetBoard.difficulty,
          currentLevelByDifficulty: {
            ...prev.currentLevelByDifficulty,
            [targetBoard.difficulty]: targetBoard.level,
          },
          savesByPuzzle: restSaves,
        };
      });
    },
    [board, cancelTimersAndReplay, clearPendingSaveTimer]
  );

  const startStaggeredReplay = useCallback(
    (
      initialClearedOrder: string[],
      animateIds: string[],
      arrowById: Map<string, ArrowEntity>,
      preserveTargetOnCancel: boolean,
      onComplete: () => void
    ) => {
      setClearedOrder(initialClearedOrder);
      setStartedAt(null);
      setIsReplaying(true);
      setIsResumeReplaying(preserveTargetOnCancel);
      replayTargetOrderRef.current = preserveTargetOnCancel
        ? [...initialClearedOrder, ...animateIds]
        : null;

      const totalCount = animateIds.length;
      if (totalCount === 0) {
        replayTargetOrderRef.current = null;
        setIsReplaying(false);
        setIsResumeReplaying(false);
        onComplete();
        return;
      }

      const totalStaggerMs = Math.min(1300, Math.max(240, totalCount * 55));
      let replayStart: number | null = null;
      let dispatchedIndex = 0;

      const stepReplay = (now: number) => {
        if (replayStart === null) {
          replayStart = now;
          replayRafRef.current = requestAnimationFrame(stepReplay);
          return;
        }

        const elapsed = Math.max(0, now - replayStart);
        const targetCount = Math.min(
          totalCount,
          Math.floor((elapsed / totalStaggerMs) * totalCount) + 1
        );

        if (targetCount > dispatchedIndex) {
          const batchIds = animateIds.slice(dispatchedIndex, targetCount);
          const batchAnims: ActiveExitAnim[] = [];
          for (const id of batchIds) {
            const arrow = arrowById.get(id);
            if (arrow) {
              batchAnims.push({ arrow, startedAt: now });
            }
          }
          setClearedOrder((prev) => [...prev, ...batchIds]);
          if (batchAnims.length > 0) {
            setExitingAnims((prev) => [...prev, ...batchAnims]);
          }
          dispatchedIndex = targetCount;
        }

        if (dispatchedIndex >= totalCount) {
          replayRafRef.current = null;
          replayTargetOrderRef.current = null;
          setIsReplaying(false);
          setIsResumeReplaying(false);
          const finalOrder = [...initialClearedOrder, ...animateIds];
          clearedOrderRef.current = finalOrder;
          clearedIdsRef.current = new Set(finalOrder);
          const activeBoard = boardRef.current;
          activeCellMapRef.current = buildCellMap(
            activeBoard.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
          );
          onComplete();
        } else {
          replayRafRef.current = requestAnimationFrame(stepReplay);
        }
      };

      replayRafRef.current = requestAnimationFrame(stepReplay);
    },
    []
  );

  const completePuzzleSequence = useCallback(
    (
      targetBoard: PuzzleBoard,
      completionElapsedMs: number,
      completionMistakes: number,
      completionHints: number,
      isAutoSolveCall = false
    ) => {
      clearPendingSaveTimer();
      pendingActiveSaveRef.current = null;
      const wasAutoSolve =
        isAutoSolveCall || autoSolveEnabledRef.current || autoSolveUsedRef.current;
      setElapsedMs(completionElapsedMs);
      cancelTimersAndReplay();
      lastOpenedPuzzleKeyRef.current = null;

      // Immediately sweep cache for current level of every difficulty (including next level)
      prefetchCurrentLevelsArt(
        {
          ...prefsRef.current.currentLevelByDifficulty,
          [targetBoard.difficulty]: targetBoard.level + 1,
        },
        targetBoard.difficulty
      );

      // Smoothly return viewport zoom back to 1.0 before revealing full image
      const startTransform = boardTransformRef.current;
      if (
        startTransform.scale > 1.001 ||
        Math.abs(startTransform.panX) > 0.5 ||
        Math.abs(startTransform.panY) > 0.5
      ) {
        const zoomStartAt = performance.now();
        const zoomDuration = 420;
        const stepZoomReset = (now: number) => {
          const t = Math.min(1, Math.max(0, (now - zoomStartAt) / zoomDuration));
          const eased = 1 - Math.pow(1 - t, 3);
          setBoardTransform({
            scale: startTransform.scale + (1 - startTransform.scale) * eased,
            panX: startTransform.panX * (1 - eased),
            panY: startTransform.panY * (1 - eased),
          });
          if (t < 1) {
            zoomResetRafRef.current = requestAnimationFrame(stepZoomReset);
          } else {
            zoomResetRafRef.current = null;
            setBoardTransform({ scale: 1, panX: 0, panY: 0 });
          }
        };
        zoomResetRafRef.current = requestAnimationFrame(stepZoomReset);
      } else {
        setBoardTransform({ scale: 1, panX: 0, panY: 0 });
      }

      const hasArtReveal =
        prefs.artMode &&
        artData !== null &&
        artData.cols === targetBoard.cols &&
        artData.rows === targetBoard.rows;

      if (hasArtReveal) {
        revealOriginalTimer.current = window.setTimeout(() => {
          revealOriginalTimer.current = null;
          setShowOriginalArt(true);
        }, 840);
      }

      pendingOutcomeTimer.current = window.setTimeout(() => {
        pendingOutcomeTimer.current = null;
        soundEngine.playVictory();
        const completedKey = getPuzzleKey(targetBoard.difficulty, targetBoard.level);
        const isAutoFinal =
          wasAutoSolve || autoSolveEnabledRef.current || autoSolveUsedRef.current;
        const latestPrefs = prefsRef.current;
        const existingBeforeSave = latestPrefs.puzzleBestTimes?.[completedKey];
        const prevPuzzleBest = latestPrefs.livesEnabled
          ? (existingBeforeSave?.bestTimeOnMs ?? null)
          : (existingBeforeSave?.bestTimeOffMs ?? null);
        const achievedNewBest =
          !isAutoFinal && (prevPuzzleBest === null || completionElapsedMs < prevPuzzleBest);

        setIsNewBestTime(achievedNewBest);
        setStatus('VICTORY');

        setPrefs((prev) => {
          const curStats = prev.statsByDifficulty[targetBoard.difficulty];
          const isPerfect = completionMistakes === 0 && completionHints === 0;
          const isLives = prev.livesEnabled;

          const existingPuzzleBest = prev.puzzleBestTimes?.[completedKey] ?? {
            bestTimeOffMs: null,
            bestTimeOnMs: null,
          };
          let newBestOff = existingPuzzleBest.bestTimeOffMs;
          let newBestOn = existingPuzzleBest.bestTimeOnMs;

          if (!isAutoFinal) {
            if (!isLives) {
              if (newBestOff === null || completionElapsedMs < newBestOff) {
                newBestOff = completionElapsedMs;
              }
            } else {
              if (newBestOn === null || completionElapsedMs < newBestOn) {
                newBestOn = completionElapsedMs;
              }
            }
          }

          const nextPuzzleBestTimes = {
            ...(prev.puzzleBestTimes ?? {}),
            [completedKey]: { bestTimeOffMs: newBestOff, bestTimeOnMs: newBestOn },
          };

          const curOff = curStats.bestTimeLivesOffMs;
          const curOn = curStats.bestTimeLivesOnMs;

          let nextOff = curOff;
          let nextOn = curOn;

          if (!isAutoFinal) {
            if (!isLives) {
              if (nextOff === null || completionElapsedMs < nextOff) {
                nextOff = completionElapsedMs;
              }
            } else {
              if (nextOn === null || completionElapsedMs < nextOn) {
                nextOn = completionElapsedMs;
              }
            }
          }

          const globalLegacyBest =
            nextOff !== null && nextOn !== null
              ? Math.min(nextOff, nextOn)
              : (nextOff ?? nextOn);

          const { [completedKey]: _removed, ...restSaves } = prev.savesByPuzzle;
          return {
            ...prev,
            streak: prev.streak + 1,
            statsByDifficulty: {
              ...prev.statsByDifficulty,
              [targetBoard.difficulty]: {
                lastCompletedLevel: Math.max(curStats.lastCompletedLevel, targetBoard.level),
                solvedCount: curStats.solvedCount + 1,
                bestTimeMs: globalLegacyBest,
                bestTimeLivesOffMs: nextOff,
                bestTimeLivesOnMs: nextOn,
                perfectCount: curStats.perfectCount + (isPerfect ? 1 : 0),
              },
            },
            currentLevelByDifficulty: {
              ...prev.currentLevelByDifficulty,
              [targetBoard.difficulty]: targetBoard.level + 1,
            },
            puzzleBestTimes: nextPuzzleBestTimes,
            savesByPuzzle: restSaves,
          };
        });
      }, hasArtReveal ? 3800 : 680);
    },
    [prefs.artMode, autoSolveEnabled, artData, cancelTimersAndReplay]
  );

  /**
   * Starts or resumes the currently selected puzzle.
   * Keys off lastOpenedPuzzleKeyRef: skips replay only when resuming the last opened puzzle
   * (i.e. returning from the in-game menu to the same puzzle). Plays replay on fresh boot
   * or whenever opening a different puzzle with saved progress.
   */
  const handleStartOrResume = useCallback(() => {
    const puzzleKey = getPuzzleKey(board.difficulty, board.level);
    const isResumingLastOpenedPuzzle = lastOpenedPuzzleKeyRef.current === puzzleKey;
    lastOpenedPuzzleKeyRef.current = puzzleKey;
    setCanResumeFromMenuBtn(false);

    const save = prefs.savesByPuzzle[puzzleKey] ?? null;
    if (!save || save.clearedOrder.length >= board.arrows.length) {
      resetBoardProgress(board, 'PLAYING');
      return;
    }

    const validClearedOrder = save.clearedOrder.filter((id) => arrowById.has(id));

    cancelTimersAndReplay();
    setExitingAnims([]);
    setErrorPulse(null);
    setHintArrowId(null);
    if (!isResumingLastOpenedPuzzle) {
      setBoardTransform({ scale: 1, panX: 0, panY: 0 });
    }
    setShowOriginalArt(false);
    setLivesRemaining(Math.max(1, save.livesRemaining));
    setMistakes(save.mistakes);
    setHintsUsed(save.hintsUsed);
    setComboStreak(0);
    setAccumulatedMs(save.elapsedMs);
    setElapsedMs(save.elapsedMs);
    setIsNewBestTime(false);
    autoSolveUsedRef.current = autoSolveEnabledRef.current;
    setStatus('PLAYING');

    clearedOrderRef.current = validClearedOrder;
    clearedIdsRef.current = new Set(validClearedOrder);
    activeCellMapRef.current = buildCellMap(
      board.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
    );
    livesRemainingRef.current = Math.max(1, save.livesRemaining);
    mistakesRef.current = save.mistakes;
    hintsUsedRef.current = save.hintsUsed;
    comboStreakRef.current = 0;
    accumulatedMsRef.current = save.elapsedMs;

    if (isResumingLastOpenedPuzzle || validClearedOrder.length === 0 || autoSolveEnabled) {
      setClearedOrder(validClearedOrder);
      const startTimestamp = save.elapsedMs > 0 || validClearedOrder.length > 0 ? Date.now() : null;
      setStartedAt(startTimestamp);
      startedAtRef.current = startTimestamp;
      return;
    }

    // Play staggered cleared-arrows replay animation
    startStaggeredReplay([], validClearedOrder, arrowById, true, () => {
      const now = Date.now();
      setStartedAt(now);
      startedAtRef.current = now;
    });
  }, [
    prefs.savesByPuzzle,
    board,
    arrowById,
    autoSolveEnabled,
    resetBoardProgress,
    cancelTimersAndReplay,
    startStaggeredReplay,
  ]);

  const handleToggleAutoSolve = useCallback(() => {
    setAutoSolveEnabled((prev) => !prev);
  }, []);

  const handleSkipReplay = useCallback(() => {
    if (!isResumeReplaying) return;
    const targetOrder = replayTargetOrderRef.current;
    if (replayRafRef.current !== null) {
      cancelAnimationFrame(replayRafRef.current);
      replayRafRef.current = null;
    }
    replayTargetOrderRef.current = null;
    setIsReplaying(false);
    setIsResumeReplaying(false);
    setExitingAnims([]);
    if (targetOrder && targetOrder.length > 0) {
      clearedOrderRef.current = targetOrder;
      clearedIdsRef.current = new Set(targetOrder);
      activeCellMapRef.current = buildCellMap(
        board.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
      );
      setClearedOrder(targetOrder);
    }
    const now = Date.now();
    setStartedAt(now);
    startedAtRef.current = now;
  }, [board.arrows, isResumeReplaying]);

  // Automatically solve active puzzles using the staggered replay animation when toggle is enabled
  useEffect(() => {
    if (!autoSolveEnabled || status !== 'PLAYING' || isReplaying) return;
    if (pendingOutcomeTimer.current !== null || revealOriginalTimer.current !== null) return;
    if (prefs.artMode && (artLoading || artResolvedBoardId !== board.id)) return;

    const startingClearedOrder = clearedOrder.filter((id) => arrowById.has(id));
    if (startingClearedOrder.length >= board.arrows.length) return;

    autoSolveUsedRef.current = true;
    const remainingSolveOrder = computeSolveOrder(
      board.arrows,
      board.cols,
      board.rows,
      new Set(startingClearedOrder)
    );
    const completionElapsed = getCurrentElapsed();

    startStaggeredReplay(startingClearedOrder, remainingSolveOrder, arrowById, false, () => {
      completePuzzleSequence(board, completionElapsed, mistakes, hintsUsed, true);
    });
  }, [
    autoSolveEnabled,
    status,
    isReplaying,
    prefs.artMode,
    artLoading,
    artResolvedBoardId,
    board,
    arrowById,
    clearedOrder,
    mistakes,
    hintsUsed,
    getCurrentElapsed,
    startStaggeredReplay,
    completePuzzleSequence,
  ]);

  const handleReturnToMenu = useCallback(() => {
    const activeClearedOrder = replayTargetOrderRef.current ?? clearedOrder;
    cancelTimersAndReplay();
    setExitingAnims([]);
    setShowOriginalArt(false);
    const currentKey = getPuzzleKey(board.difficulty, board.level);

    if (status === 'PLAYING') {
      const currentElapsed = getCurrentElapsed();
      if (activeClearedOrder.length >= board.arrows.length) {
        clearPendingSaveTimer();
        pendingActiveSaveRef.current = null;
        const isPerfect = mistakes === 0 && hintsUsed === 0;
        const nextLevel = board.level + 1;
        prefetchCurrentLevelsArt(
          {
            ...prefs.currentLevelByDifficulty,
            [board.difficulty]: nextLevel,
          },
          board.difficulty
        );
        setCanResumeFromMenuBtn(false);
        lastOpenedPuzzleKeyRef.current = null;
        setCurrentLevel(nextLevel);
        const nextBoard = generatePuzzle(board.difficulty, nextLevel);
        setBoard(nextBoard);
        boardRef.current = nextBoard;
        setBoardTransform({ scale: 1, panX: 0, panY: 0 });
        const nextKey = getPuzzleKey(board.difficulty, nextLevel);
        const existingNextSave = prefs.savesByPuzzle[nextKey];
        if (existingNextSave && existingNextSave.clearedOrder.length < nextBoard.arrows.length) {
          clearedOrderRef.current = existingNextSave.clearedOrder;
          clearedIdsRef.current = new Set(existingNextSave.clearedOrder);
          activeCellMapRef.current = buildCellMap(
            nextBoard.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
          );
          setClearedOrder(existingNextSave.clearedOrder);
          setLivesRemaining(Math.max(1, existingNextSave.livesRemaining));
          setMistakes(existingNextSave.mistakes);
          setHintsUsed(existingNextSave.hintsUsed);
          setAccumulatedMs(existingNextSave.elapsedMs);
          setElapsedMs(existingNextSave.elapsedMs);
        } else {
          clearedOrderRef.current = [];
          clearedIdsRef.current = new Set();
          activeCellMapRef.current = buildCellMap(nextBoard.arrows);
          setClearedOrder([]);
          setLivesRemaining(MAX_LIVES);
          setMistakes(0);
          setHintsUsed(0);
          setAccumulatedMs(0);
          setElapsedMs(0);
        }
        setComboStreak(0);
        setStartedAt(null);
        setPrefs((prev) => {
          const curStats = prev.statsByDifficulty[board.difficulty];
          const { [currentKey]: _removed, ...restSaves } = prev.savesByPuzzle;
          const isLives = prev.livesEnabled;
          const isAuto = autoSolveEnabledRef.current || autoSolveUsedRef.current;

          const existingPuzzleBest = prev.puzzleBestTimes?.[currentKey] ?? { bestTimeOffMs: null, bestTimeOnMs: null };
          let newBestOff = existingPuzzleBest.bestTimeOffMs;
          let newBestOn = existingPuzzleBest.bestTimeOnMs;

          if (!isAuto) {
            if (!isLives) {
              if (newBestOff === null || currentElapsed < newBestOff) {
                newBestOff = currentElapsed;
              }
            } else {
              if (newBestOn === null || currentElapsed < newBestOn) {
                newBestOn = currentElapsed;
              }
            }
          }

          const nextPuzzleBestTimes = {
            ...(prev.puzzleBestTimes ?? {}),
            [currentKey]: { bestTimeOffMs: newBestOff, bestTimeOnMs: newBestOn },
          };

          const curOff = curStats.bestTimeLivesOffMs;
          const curOn = curStats.bestTimeLivesOnMs;

          let nextOff = curOff;
          let nextOn = curOn;

          if (!isAuto) {
            if (!isLives) {
              if (nextOff === null || currentElapsed < nextOff) {
                nextOff = currentElapsed;
              }
            } else {
              if (nextOn === null || currentElapsed < nextOn) {
                nextOn = currentElapsed;
              }
            }
          }

          const globalLegacyBest = nextOff !== null && nextOn !== null
            ? Math.min(nextOff, nextOn)
            : (nextOff ?? nextOn);

          return {
            ...prev,
            streak: prev.streak + 1,
            statsByDifficulty: {
              ...prev.statsByDifficulty,
              [board.difficulty]: {
                lastCompletedLevel: Math.max(curStats.lastCompletedLevel, board.level),
                solvedCount: curStats.solvedCount + 1,
                bestTimeMs: globalLegacyBest,
                bestTimeLivesOffMs: nextOff,
                bestTimeLivesOnMs: nextOn,
                perfectCount: curStats.perfectCount + (isPerfect ? 1 : 0),
              },
            },
            currentLevelByDifficulty: {
              ...prev.currentLevelByDifficulty,
              [board.difficulty]: nextLevel,
            },
            puzzleBestTimes: nextPuzzleBestTimes,
            savesByPuzzle: restSaves,
          };
        });
      } else {
        setClearedOrder(activeClearedOrder);
        setElapsedMs(currentElapsed);
        setAccumulatedMs(currentElapsed);
        setStartedAt(null);
        setCanResumeFromMenuBtn(true);
        lastOpenedPuzzleKeyRef.current = currentKey;
        saveInProgressSnapshot(
          board,
          activeClearedOrder,
          mistakes,
          hintsUsed,
          livesRemaining,
          currentElapsed,
          true
        );
      }
    } else {
      setCanResumeFromMenuBtn(false);
      if (status === 'VICTORY' || status === 'GAME_OVER') {
        lastOpenedPuzzleKeyRef.current = null;
      }
      if (status === 'VICTORY') {
        setClearedOrder([]);
        setLivesRemaining(MAX_LIVES);
        setMistakes(0);
        setHintsUsed(0);
        setComboStreak(0);
        setAccumulatedMs(0);
        setStartedAt(null);
        setElapsedMs(0);
      }
    }
    setIsNewBestTime(false);
    setStatus('MENU');
  }, [
    cancelTimersAndReplay,
    status,
    getCurrentElapsed,
    saveInProgressSnapshot,
    board,
    clearedOrder,
    mistakes,
    hintsUsed,
    livesRemaining,
    autoSolveEnabled,
    prefs.statsByDifficulty,
    prefs.currentLevelByDifficulty,
    prefs.savesByPuzzle,
  ]);

  const syncZoomUiDom = useCallback((scale: number) => {
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${scale.toFixed(1)}×`;
    }
    const disabledByState = isZoomDisabledRef.current;
    if (zoomOutBtnRef.current) {
      zoomOutBtnRef.current.disabled = disabledByState || scale <= 1.01;
    }
    if (zoomInBtnRef.current) {
      zoomInBtnRef.current.disabled = disabledByState || scale >= maxZoomRef.current - 0.05;
    }
  }, []);

  const handleLiveTransformChange = useCallback(
    (next: BoardViewportTransform) => {
      boardTransformRef.current = next;
      syncZoomUiDom(next.scale);
    },
    [syncZoomUiDom]
  );

  const handleZoomStep = useCallback(
    (factor: number) => {
      const rect = boardContainerRef.current?.getBoundingClientRect();
      const boardW = rect && rect.width > 0 ? rect.width : window.innerWidth - 24;
      const boardH = rect && rect.height > 0 ? rect.height : Math.max(240, window.innerHeight - 170);
      const vb = getBoardViewBox(board.cols, board.rows);
      const curMaxZoom = getMaxZoom(board.cols, board.rows, boardW, boardH);
      const prev = boardTransformRef.current;
      const nextScale = prev.scale * factor;
      const cx = boardW / 2;
      const cy = boardH / 2;
      const bx = (cx - prev.panX) / prev.scale;
      const by = (cy - prev.panY) / prev.scale;
      const next = clampTransform(
        nextScale,
        cx - bx * nextScale,
        cy - by * nextScale,
        boardW,
        boardH,
        curMaxZoom,
        vb
      );
      boardTransformRef.current = next;
      syncZoomUiDom(next.scale);
      setBoardTransform(next);
    },
    [board.cols, board.rows, syncZoomUiDom]
  );

  const goToLevel = useCallback(
    (targetDifficulty: DifficultyId, targetLevel: number, stayInMenu = false) => {
      const safeLevel = Math.max(1, Math.floor(targetLevel));
      const seededBoard = generatePuzzle(targetDifficulty, safeLevel);
      setCurrentLevel(safeLevel);

      if (!stayInMenu) {
        resetBoardProgress(seededBoard, 'PLAYING');
        return;
      }

      // Browsing levels in the menu preserves every puzzle's saved progress
      cancelTimersAndReplay();
      clearPendingSaveTimer();
      pendingActiveSaveRef.current = null;
      setCanResumeFromMenuBtn(false);
      setBoard(seededBoard);
      boardRef.current = seededBoard;
      setExitingAnims([]);
      setErrorPulse(null);
      setHintArrowId(null);
      setBoardTransform({ scale: 1, panX: 0, panY: 0 });
      setShowOriginalArt(false);
      setComboStreak(0);
      setStartedAt(null);

      const targetKey = getPuzzleKey(targetDifficulty, safeLevel);
      const saved = prefs.savesByPuzzle[targetKey];
      if (saved && saved.clearedOrder.length < seededBoard.arrows.length) {
        clearedOrderRef.current = saved.clearedOrder;
        clearedIdsRef.current = new Set(saved.clearedOrder);
        activeCellMapRef.current = buildCellMap(
          seededBoard.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
        );
        setClearedOrder(saved.clearedOrder);
        setLivesRemaining(Math.max(1, saved.livesRemaining));
        setMistakes(saved.mistakes);
        setHintsUsed(saved.hintsUsed);
        setAccumulatedMs(saved.elapsedMs);
        setElapsedMs(saved.elapsedMs);
      } else {
        clearedOrderRef.current = [];
        clearedIdsRef.current = new Set();
        activeCellMapRef.current = buildCellMap(seededBoard.arrows);
        setClearedOrder([]);
        setLivesRemaining(MAX_LIVES);
        setMistakes(0);
        setHintsUsed(0);
        setAccumulatedMs(0);
        setElapsedMs(0);
      }

      setPrefs((prev) => ({
        ...prev,
        difficulty: targetDifficulty,
        currentLevelByDifficulty: {
          ...prev.currentLevelByDifficulty,
          [targetDifficulty]: safeLevel,
        },
      }));
    },
    [resetBoardProgress, cancelTimersAndReplay, clearPendingSaveTimer, prefs.savesByPuzzle]
  );

  const handleNextLevel = useCallback(() => {
    goToLevel(board.difficulty, board.level + 1, false);
  }, [goToLevel, board.difficulty, board.level]);

  const handleSelectDifficulty = useCallback(
    (diff: DifficultyId) => {
      if (diff === prefs.difficulty) {
        return;
      }

      let currentSaves = prefs.savesByPuzzle;
      let currentLevels = prefs.currentLevelByDifficulty;

      if (status === 'PLAYING') {
        const activeOrder = replayTargetOrderRef.current ?? clearedOrder;
        const curElapsed = getCurrentElapsed();
        const curKey = getPuzzleKey(board.difficulty, board.level);
        if (
          activeOrder.length < board.arrows.length &&
          (activeOrder.length > 0 || mistakes > 0 || hintsUsed > 0 || curElapsed > 0)
        ) {
          currentSaves = {
            ...currentSaves,
            [curKey]: {
              difficulty: board.difficulty,
              level: board.level,
              clearedOrder: activeOrder,
              mistakes,
              hintsUsed,
              livesRemaining,
              elapsedMs: curElapsed,
            },
          };
        }
        currentLevels = {
          ...currentLevels,
          [board.difficulty]: board.level,
        };
      }

      cancelTimersAndReplay();
      clearPendingSaveTimer();
      pendingActiveSaveRef.current = null;
      setExitingAnims([]);
      setShowOriginalArt(false);
      setHintArrowId(null);
      setErrorPulse(null);

      const targetLevel =
        currentLevels[diff] ?? (prefs.statsByDifficulty[diff]?.lastCompletedLevel ?? 0) + 1;
      const newBoard = generatePuzzle(diff, targetLevel);
      setBoard(newBoard);
      boardRef.current = newBoard;
      setCurrentLevel(targetLevel);
      setBoardTransform({ scale: 1, panX: 0, panY: 0 });
      setCanResumeFromMenuBtn(false);

      setPrefs((prev) => ({
        ...prev,
        difficulty: diff,
        currentLevelByDifficulty: currentLevels,
        savesByPuzzle: currentSaves,
      }));

      const targetSave = currentSaves[getPuzzleKey(diff, targetLevel)] ?? null;
      if (
        targetSave &&
        targetSave.clearedOrder.length > 0 &&
        targetSave.clearedOrder.length < newBoard.arrows.length
      ) {
        const nextArrowById = new Map<string, ArrowEntity>();
        for (const arrow of newBoard.arrows) {
          nextArrowById.set(arrow.id, arrow);
        }
        const validOrder = targetSave.clearedOrder.filter((id) => nextArrowById.has(id));
        clearedOrderRef.current = validOrder;
        clearedIdsRef.current = new Set(validOrder);
        activeCellMapRef.current = buildCellMap(
          newBoard.arrows.filter((a) => !clearedIdsRef.current.has(a.id))
        );
        setClearedOrder(validOrder);
        setMistakes(targetSave.mistakes);
        setHintsUsed(targetSave.hintsUsed);
        setLivesRemaining(Math.max(1, targetSave.livesRemaining));
        setAccumulatedMs(targetSave.elapsedMs);
        setElapsedMs(targetSave.elapsedMs);
        setStartedAt(status === 'PLAYING' ? Date.now() : null);
      } else {
        clearedOrderRef.current = [];
        clearedIdsRef.current = new Set();
        activeCellMapRef.current = buildCellMap(newBoard.arrows);
        setClearedOrder([]);
        setMistakes(0);
        setHintsUsed(0);
        setLivesRemaining(MAX_LIVES);
        setAccumulatedMs(0);
        setElapsedMs(0);
        setStartedAt(status === 'PLAYING' ? Date.now() : null);
      }
    },
    [
      prefs.difficulty,
      prefs.savesByPuzzle,
      prefs.currentLevelByDifficulty,
      prefs.statsByDifficulty,
      status,
      board,
      clearedOrder,
      mistakes,
      hintsUsed,
      livesRemaining,
      getCurrentElapsed,
      cancelTimersAndReplay,
    ]
  );

  const handleToggleLives = useCallback(() => {
    setPrefs((prev) => ({ ...prev, livesEnabled: !prev.livesEnabled }));
    if (status === 'GAME_OVER') {
      resetBoardProgress(undefined, 'PLAYING');
    } else {
      setLivesRemaining(MAX_LIVES);
    }
  }, [status, resetBoardProgress]);

  const handleToggleShowTimer = useCallback(() => {
    setPrefs((prev) => ({ ...prev, showTimer: !prev.showTimer }));
  }, []);

  const handleToggleShowErrors = useCallback(() => {
    setPrefs((prev) => ({ ...prev, showErrors: !prev.showErrors }));
  }, []);

  const handleToggleSound = useCallback(() => {
    const nextEnabled = !prefsRef.current.soundEnabled;
    soundEngine.setEnabled(nextEnabled);
    if (nextEnabled) {
      void soundEngine.unlock();
    }
    setPrefs((prev) => ({ ...prev, soundEnabled: !prev.soundEnabled }));
  }, []);

  const handleChangeThemeMode = useCallback((themeMode: ThemeMode) => {
    setPrefs((prev) => ({ ...prev, themeMode }));
  }, []);

  const handleToggleArtMode = useCallback(() => {
    setPrefs((prev) => ({ ...prev, artMode: !prev.artMode }));
  }, []);

  const handleExitComplete = useCallback((arrowId: string) => {
    setExitingAnims((prev) => prev.filter((item) => item.arrow.id !== arrowId));
  }, []);

  const handleArrowClick = useCallback(
    (arrow: ArrowEntity) => {
      if (
        status !== 'PLAYING' ||
        isReplaying ||
        pendingOutcomeTimer.current !== null ||
        (prefs.livesEnabled && livesRemainingRef.current <= 0) ||
        clearedIdsRef.current.has(arrow.id)
      ) {
        return;
      }

      const clickNow = Date.now();
      const effectiveStart = startedAtRef.current ?? clickNow;
      if (startedAtRef.current === null) {
        startedAtRef.current = clickNow;
        setStartedAt(clickNow);
      }
      const currentElapsed = accumulatedMsRef.current + (clickNow - effectiveStart);

      setHintArrowId(null);

      // Ray collision evaluated against real-time cell map (cleared in-flight arrows do not block)
      const cellMap = activeCellMapRef.current ?? buildCellMap(board.arrows);
      activeCellMapRef.current = cellMap;
      const collision = findRayCollision(arrow, cellMap, board.cols, board.rows);

      if (!collision) {
        clearedIdsRef.current.add(arrow.id);
        const nextOrder = [...clearedOrderRef.current, arrow.id];
        clearedOrderRef.current = nextOrder;

        // O(arrow.cells.length) incremental removal so subsequent fast taps clear without Map rebuild stalls
        for (let i = 0; i < arrow.cells.length; i++) {
          const cell = arrow.cells[i];
          cellMap.delete(cell.r * 128 + cell.c);
        }

        const nextCombo = comboStreakRef.current + 1;
        comboStreakRef.current = nextCombo;
        setComboStreak(nextCombo);

        setClearedOrder(nextOrder);
        setExitingAnims((prev) => [
          ...prev.filter((a) => a.arrow.id !== arrow.id),
          { arrow, startedAt: performance.now() },
        ]);
        soundEngine.playEscape(nextCombo - 1);

        if (nextOrder.length === board.arrows.length) {
          setAccumulatedMs(currentElapsed);
          accumulatedMsRef.current = currentElapsed;
          setStartedAt(null);
          startedAtRef.current = null;
          setElapsedMs(currentElapsed);
          completePuzzleSequence(
            board,
            currentElapsed,
            mistakesRef.current,
            hintsUsedRef.current
          );
        } else {
          saveInProgressSnapshot(
            board,
            nextOrder,
            mistakesRef.current,
            hintsUsedRef.current,
            livesRemainingRef.current,
            currentElapsed
          );
        }
      } else {
        soundEngine.playBlockedError();
        comboStreakRef.current = 0;
        setComboStreak(0);
        const nextMistakes = mistakesRef.current + 1;
        mistakesRef.current = nextMistakes;
        setMistakes(nextMistakes);
        setErrorPulse({
          key: errorKeyCounter.current++,
          arrowId: arrow.id,
          blockingArrowId: collision.blockingArrowId,
          hitCell: collision.hitCell,
          distanceCells: collision.distanceCells,
          startedAt: performance.now(),
        });

        if (prefs.livesEnabled) {
          const nextLives = Math.max(0, livesRemainingRef.current - 1);
          livesRemainingRef.current = nextLives;
          setLivesRemaining(nextLives);
          setHeartShakeKey((k) => k + 1);

          if (nextLives === 0) {
            clearPendingSaveTimer();
            pendingActiveSaveRef.current = null;
            setAccumulatedMs(currentElapsed);
            accumulatedMsRef.current = currentElapsed;
            setStartedAt(null);
            startedAtRef.current = null;
            setElapsedMs(currentElapsed);
            cancelTimersAndReplay();
            lastOpenedPuzzleKeyRef.current = null;
            pendingOutcomeTimer.current = window.setTimeout(() => {
              pendingOutcomeTimer.current = null;
              soundEngine.playGameOver();
              setStatus('GAME_OVER');
              const failedKey = getPuzzleKey(board.difficulty, board.level);
              setPrefs((prev) => {
                const { [failedKey]: _removed, ...restSaves } = prev.savesByPuzzle;
                return {
                  ...prev,
                  streak: 0,
                  savesByPuzzle: restSaves,
                };
              });
            }, 420);
          } else {
            saveInProgressSnapshot(
              board,
              clearedOrderRef.current,
              nextMistakes,
              hintsUsedRef.current,
              nextLives,
              currentElapsed
            );
          }
        } else {
          saveInProgressSnapshot(
            board,
            clearedOrderRef.current,
            nextMistakes,
            hintsUsedRef.current,
            livesRemainingRef.current,
            currentElapsed
          );
        }
      }
    },
    [
      status,
      isReplaying,
      board,
      prefs.livesEnabled,
      cancelTimersAndReplay,
      completePuzzleSequence,
      saveInProgressSnapshot,
    ]
  );

  const handleHint = useCallback(() => {
    if (
      status !== 'PLAYING' ||
      isReplaying ||
      pendingOutcomeTimer.current !== null ||
      (prefs.livesEnabled && livesRemainingRef.current <= 0)
    ) {
      return;
    }
    const currentRemaining = board.arrows.filter((a) => !clearedIdsRef.current.has(a.id));
    if (currentRemaining.length === 0) return;

    const freeIds = getFreeArrowIds(
      currentRemaining,
      board.cols,
      board.rows,
      activeCellMapRef.current ?? undefined
    );
    if (freeIds.length === 0) return;

    const candidate = freeIds.find((id) => id !== hintArrowId) ?? freeIds[0];
    setHintArrowId(candidate);
    const nextHints = hintsUsedRef.current + 1;
    hintsUsedRef.current = nextHints;
    setHintsUsed(nextHints);
    saveInProgressSnapshot(
      board,
      clearedOrderRef.current,
      mistakesRef.current,
      nextHints,
      livesRemainingRef.current,
      getCurrentElapsed()
    );
  }, [
    status,
    isReplaying,
    board,
    hintArrowId,
    prefs.livesEnabled,
    getCurrentElapsed,
    saveInProgressSnapshot,
  ]);

  const remainingCount = board.arrows.length - clearedIds.size;
  isZoomDisabledRef.current = remainingCount === 0 || showOriginalArt;

  useLayoutEffect(() => {
    syncZoomUiDom(boardTransformRef.current.scale);
  }, [status, boardTransform, maxZoom, remainingCount, showOriginalArt, syncZoomUiDom]);
  const currentConfig = DIFFICULTY_CONFIGS[prefs.difficulty];
  const currentStats = prefs.statsByDifficulty[prefs.difficulty];
  const currentPuzzleSave =
    prefs.savesByPuzzle[getPuzzleKey(board.difficulty, board.level)] ?? null;

  const progressPct = useMemo(() => {
    if (board.arrows.length === 0) return 0;
    return Math.round((clearedIds.size / board.arrows.length) * 100);
  }, [clearedIds.size, board.arrows.length]);

  const hasSavedProgress =
    currentPuzzleSave !== null &&
    currentPuzzleSave.clearedOrder.length > 0 &&
    currentPuzzleSave.clearedOrder.length < board.arrows.length;
  const canReturnToGame = status === 'MENU' && (hasSavedProgress || canResumeFromMenuBtn);
  const showMenuButton = status !== 'MENU' || canReturnToGame;

  const handleMenuButtonClick = () => {
    if (status === 'MENU') {
      if (canReturnToGame) {
        handleStartOrResume();
      }
      return;
    }
    handleReturnToMenu();
  };

  return (
    <div
      style={
        isStandalonePWA
          ? { height: '100vh' }
          : viewportHeight
            ? { height: `${viewportHeight}px` }
            : undefined
      }
      className={`${
        isStandalonePWA
          ? 'relative w-full'
          : `fixed inset-x-0 top-0 ${!viewportHeight ? 'bottom-0' : ''}`
      } flex flex-col overflow-hidden overscroll-none touch-none bg-[#EEF1F5] text-slate-900 transition-colors duration-150 dark:bg-slate-950 dark:text-slate-100`}
    >
      {/* Clean 3-zone Top Bar absorbing top safe-area / status bar */}
      <header
        style={{
          paddingTop: isStandalonePWA
            ? 'max(env(safe-area-inset-top), 0.5rem)'
            : 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
        className="relative z-30 shrink-0 border-b border-slate-200/80 bg-white/95 text-slate-900 backdrop-blur-sm transition-colors duration-150 dark:border-slate-800 dark:bg-slate-900/95 dark:text-slate-100"
      >
        <div
          className={`flex w-full items-center justify-between gap-6 px-3 sm:px-6 ${
            isStandalonePWA ? 'pt-0 pb-2 sm:pb-2.5' : 'py-2 sm:py-2.5'
          }`}
        >
          <span className="game-header-title whitespace-nowrap shrink-0">
            saetas
          </span>

          <div className="font-mono-tabular hidden items-center gap-2 text-xs text-slate-500 dark:text-slate-400 sm:flex">
            <span>{currentConfig.label}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span>Level {currentLevel}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span>{currentConfig.cols}×{currentConfig.rows}</span>
          </div>

          <div className="flex h-9 shrink-0 items-center justify-end gap-2">
            {isResumeReplaying && (
              <button
                type="button"
                onClick={handleSkipReplay}
                title="Skip animation"
                aria-label="Skip animation"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 shadow-xs transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <FastForward className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
                <span>Skip</span>
              </button>
            )}

            {showMenuButton && (
              <button
                type="button"
                onClick={handleMenuButtonClick}
                title={canReturnToGame ? 'Return to game' : 'Main menu'}
                aria-label={canReturnToGame ? 'Return to game' : 'Main menu'}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:hover:bg-slate-800 dark:hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 shrink-0 cursor-pointer ${
                  canReturnToGame
                    ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                    : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-200'
                }`}
              >
                <Menu className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      <div
        style={{
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
        className="flex flex-1 min-h-0 flex-col"
      >
      {status === 'MENU' ? (
        <MainMenu
          board={board}
          difficulty={prefs.difficulty}
          level={currentLevel}
          stats={currentStats}
          activeSave={currentPuzzleSave}
          puzzleBestTimes={prefs.puzzleBestTimes ?? {}}
          livesEnabled={prefs.livesEnabled}
          showTimer={prefs.showTimer}
          darkMode={effectiveDarkMode}
          artMode={prefs.artMode}
          artData={artData}
          artLoading={artLoading}
          onStartOrResume={handleStartOrResume}
          onResetAndPlay={() => setConfirmResetOpen(true)}
          onSelectLevel={(lvl) => goToLevel(prefs.difficulty, lvl, true)}
          onOpenDifficulty={() => setDifficultyModalOpen(true)}
          onOpenOptions={() => setOptionsModalOpen(true)}
          onToggleArtMode={handleToggleArtMode}
        />
      ) : (
        <main
          style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
          className="flex w-full flex-1 min-h-0 flex-col overflow-hidden px-2.5 pt-1.5 sm:px-4 sm:pt-2"
        >
          {/* Compact Single-Row Workspace Toolbar */}
          <div className="relative z-30 mb-1.5 flex w-full shrink-0 flex-nowrap items-center justify-between gap-2 rounded-xl bg-[#EEF1F5]/95 py-0.5 backdrop-blur-[2px] dark:bg-slate-950/95 sm:mb-2">
            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap sm:gap-2 sm:text-sm">
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                L{currentLevel}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-slate-100">
                {remainingCount}/{board.arrows.length}
              </span>
              {prefs.showTimer && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                  <LiveElapsedTimer
                    isRunning={status === 'PLAYING' && startedAt !== null}
                    startedAt={startedAt}
                    accumulatedMs={accumulatedMs}
                  />
                </>
              )}
              {prefs.showErrors && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="font-mono-tabular text-slate-600 dark:text-slate-400">
                    {mistakes} {mistakes === 1 ? 'err' : 'errs'}
                  </span>
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {prefs.livesEnabled && (
                <div
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50/70 px-2 text-xs font-semibold text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 whitespace-nowrap shrink-0"
                  aria-label={`${livesRemaining} of ${MAX_LIVES} lives remaining`}
                >
                  <span key={heartShakeKey} className="animate-heart-shake inline-flex items-center gap-0.5">
                    {Array.from({ length: MAX_LIVES }).map((_, idx) => {
                      const alive = idx < livesRemaining;
                      return (
                        <Heart
                          key={idx}
                          className={`h-3 w-3 transition-opacity ${
                            alive ? 'fill-red-600 text-red-600 dark:fill-red-400 dark:text-red-400' : 'text-red-300 dark:text-red-900'
                          }`}
                        />
                      );
                    })}
                  </span>
                  <span className="font-mono-tabular">{livesRemaining}/{MAX_LIVES}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleHint}
                disabled={
                  status !== 'PLAYING' ||
                  isReplaying ||
                  remainingCount === 0 ||
                  (prefs.livesEnabled && livesRemaining <= 0)
                }
                title="Highlight an arrow with a clear path"
                aria-label="Hint"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-45 disabled:cursor-not-allowed shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <Lightbulb className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              </button>

              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                title="Restart this level"
                aria-label="Restart this level"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Viewport-filling Arrow Maze Canvas + Compact Progress & Zoom Footer */}
          <div className="relative flex w-full flex-1 min-h-0 flex-col">
            <div className="relative w-full flex-1 min-h-0">
              <ArrowBoard
                board={board}
                clearedIds={clearedIds}
                exitingAnims={exitingAnims}
                errorPulse={errorPulse}
                hintArrowId={hintArrowId}
                disabled={
                  status !== 'PLAYING' ||
                  isReplaying ||
                  remainingCount === 0 ||
                  (prefs.livesEnabled && livesRemaining <= 0)
                }
                darkMode={effectiveDarkMode}
                artData={prefs.artMode ? artData : null}
                showOriginalArt={showOriginalArt}
                containerRef={boardContainerRef}
                transform={boardTransform}
                onTransformChange={setBoardTransform}
                onLiveTransformChange={handleLiveTransformChange}
                onMaxZoomChange={setMaxZoom}
                onArrowClick={handleArrowClick}
                onExitComplete={handleExitComplete}
              />
            </div>

            <div className="relative z-30 mt-1.5 flex w-full shrink-0 items-center gap-3 sm:mt-2.5">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200/90 dark:bg-slate-800">
                <div
                  className="h-full bg-slate-900 transition-transform duration-200 ease-out origin-left dark:bg-slate-100"
                  style={{ transform: `scaleX(${progressPct / 100})` }}
                />
              </div>

              <div className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white/95 px-1 py-0.5 shadow-sm backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
                <button
                  ref={zoomOutBtnRef}
                  type="button"
                  onClick={() => handleZoomStep(1 / 1.35)}
                  disabled={boardTransformRef.current.scale <= 1.01 || remainingCount === 0 || showOriginalArt}
                  aria-label="Zoom out"
                  title="Zoom out"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span
                  ref={zoomLabelRef}
                  aria-live="polite"
                  className="font-mono-tabular select-none px-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                />
                <button
                  ref={zoomInBtnRef}
                  type="button"
                  onClick={() => handleZoomStep(1.35)}
                  disabled={boardTransformRef.current.scale >= maxZoom - 0.05 || remainingCount === 0 || showOriginalArt}
                  aria-label="Zoom in"
                  title="Zoom in (or pinch / scroll)"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </main>
      )}
      </div>

      {/* Difficulty Menu Modal */}
      <DifficultyModal
        open={difficultyModalOpen}
        difficulty={prefs.difficulty}
        statsByDifficulty={prefs.statsByDifficulty}
        onSelectDifficulty={handleSelectDifficulty}
        onClose={() => setDifficultyModalOpen(false)}
      />

      {/* Options Menu Modal */}
      <OptionsModal
        open={optionsModalOpen}
        livesEnabled={prefs.livesEnabled}
        showTimer={prefs.showTimer}
        showErrors={prefs.showErrors}
        soundEnabled={prefs.soundEnabled}
        themeMode={prefs.themeMode}
        autoSolveEnabled={autoSolveEnabled}
        onToggleLives={handleToggleLives}
        onToggleShowTimer={handleToggleShowTimer}
        onToggleShowErrors={handleToggleShowErrors}
        onToggleSound={handleToggleSound}
        onChangeThemeMode={handleChangeThemeMode}
        onToggleAutoSolve={handleToggleAutoSolve}
        onClose={() => setOptionsModalOpen(false)}
      />

      {/* Victory / Game Over Modal */}
      <GameModals
        status={status}
        difficulty={board.difficulty}
        level={board.level}
        elapsedMs={elapsedMs}
        showTimer={prefs.showTimer}
        showErrors={prefs.showErrors}
        mistakes={mistakes}
        hintsUsed={hintsUsed}
        livesEnabled={prefs.livesEnabled}
        livesRemaining={livesRemaining}
        clearedArrows={clearedIds.size}
        totalArrows={board.arrows.length}
        artwork={prefs.artMode ? artData : null}
        isNewBest={isNewBestTime}
        onNextLevel={handleNextLevel}
        onRetrySame={() => resetBoardProgress(undefined, 'PLAYING')}
        onMainMenu={handleReturnToMenu}
      />

      {/* Reset Warning & Confirmation Modal */}
      <ConfirmResetModal
        open={confirmResetOpen}
        difficulty={board.difficulty}
        level={board.level}
        clearedCount={
          status === 'MENU' &&
          currentPuzzleSave &&
          currentPuzzleSave.clearedOrder.length > 0
            ? currentPuzzleSave.clearedOrder.length
            : (replayTargetOrderRef.current?.length ?? clearedOrder.length)
        }
        totalArrows={board.arrows.length}
        onCancel={() => setConfirmResetOpen(false)}
        onConfirm={() => {
          setConfirmResetOpen(false);
          resetBoardProgress(board, 'PLAYING');
        }}
      />
    </div>
  );
}
