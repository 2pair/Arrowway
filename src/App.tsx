import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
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
  DifficultyStats,
  GameStatus,
  PuzzleBoard,
  SavedPreferences,
} from './types/game';
import { ArtworkPuzzleData, loadPuzzleArtwork } from './utils/artMode';
import { soundEngine } from './utils/sound';

const STORAGE_KEY = 'arrowway_preferences_v2';
const MAX_LIVES = 3;

function createEmptyStats(): Record<DifficultyId, DifficultyStats> {
  return {
    classic: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, perfectCount: 0 },
    twisted: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, perfectCount: 0 },
    intricate: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, perfectCount: 0 },
    master: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, perfectCount: 0 },
    apex: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, perfectCount: 0 },
  };
}

function loadPreferences(): SavedPreferences {
  const defaults: SavedPreferences = {
    difficulty: 'classic',
    livesEnabled: false,
    hideTimer: false,
    hideErrors: false,
    soundEnabled: true,
    darkMode: false,
    artMode: false,
    streak: 0,
    statsByDifficulty: createEmptyStats(),
    activeSave: null,
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedPreferences>;
    const empty = createEmptyStats();
    const mergedStats = { ...empty };
    for (const diff of DIFFICULTY_ORDER) {
      const saved = parsed.statsByDifficulty?.[diff];
      if (saved) {
        mergedStats[diff] = {
          lastCompletedLevel:
            typeof saved.lastCompletedLevel === 'number' && saved.lastCompletedLevel >= 0
              ? Math.floor(saved.lastCompletedLevel)
              : 0,
          solvedCount: typeof saved.solvedCount === 'number' ? saved.solvedCount : 0,
          bestTimeMs: typeof saved.bestTimeMs === 'number' ? saved.bestTimeMs : null,
          perfectCount: typeof saved.perfectCount === 'number' ? saved.perfectCount : 0,
        };
      }
    }

    let validActiveSave: ActivePuzzleSave | null = null;
    if (
      parsed.activeSave &&
      DIFFICULTY_ORDER.includes(parsed.activeSave.difficulty) &&
      typeof parsed.activeSave.level === 'number' &&
      Array.isArray(parsed.activeSave.clearedOrder)
    ) {
      validActiveSave = {
        difficulty: parsed.activeSave.difficulty,
        level: Math.max(1, Math.floor(parsed.activeSave.level)),
        clearedOrder: parsed.activeSave.clearedOrder.filter((id): id is string => typeof id === 'string'),
        mistakes: typeof parsed.activeSave.mistakes === 'number' ? parsed.activeSave.mistakes : 0,
        hintsUsed: typeof parsed.activeSave.hintsUsed === 'number' ? parsed.activeSave.hintsUsed : 0,
        livesRemaining:
          typeof parsed.activeSave.livesRemaining === 'number'
            ? parsed.activeSave.livesRemaining
            : MAX_LIVES,
        elapsedMs: typeof parsed.activeSave.elapsedMs === 'number' ? parsed.activeSave.elapsedMs : 0,
      };
    }

    const difficulty =
      validActiveSave?.difficulty ??
      (parsed.difficulty && DIFFICULTY_ORDER.includes(parsed.difficulty)
        ? parsed.difficulty
        : defaults.difficulty);

    return {
      difficulty,
      livesEnabled: typeof parsed.livesEnabled === 'boolean' ? parsed.livesEnabled : defaults.livesEnabled,
      hideTimer: typeof parsed.hideTimer === 'boolean' ? parsed.hideTimer : defaults.hideTimer,
      hideErrors: typeof parsed.hideErrors === 'boolean' ? parsed.hideErrors : defaults.hideErrors,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : defaults.soundEnabled,
      darkMode: typeof parsed.darkMode === 'boolean' ? parsed.darkMode : defaults.darkMode,
      artMode: typeof parsed.artMode === 'boolean' ? parsed.artMode : defaults.artMode,
      streak: typeof parsed.streak === 'number' ? parsed.streak : 0,
      statsByDifficulty: mergedStats,
      activeSave: validActiveSave,
    };
  } catch {
    return defaults;
  }
}

export default function App() {
  const [prefs, setPrefs] = useState<SavedPreferences>(() => loadPreferences());
  const [currentLevel, setCurrentLevel] = useState<number>(() => {
    if (prefs.activeSave && prefs.activeSave.difficulty === prefs.difficulty) {
      return prefs.activeSave.level;
    }
    return (prefs.statsByDifficulty[prefs.difficulty]?.lastCompletedLevel ?? 0) + 1;
  });
  const [board, setBoard] = useState<PuzzleBoard>(() =>
    generatePuzzle(
      prefs.difficulty,
      prefs.activeSave && prefs.activeSave.difficulty === prefs.difficulty
        ? prefs.activeSave.level
        : (prefs.statsByDifficulty[prefs.difficulty]?.lastCompletedLevel ?? 0) + 1
    )
  );

  const [status, setStatus] = useState<GameStatus>('MENU');
  const [difficultyModalOpen, setDifficultyModalOpen] = useState<boolean>(false);
  const [optionsModalOpen, setOptionsModalOpen] = useState<boolean>(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);
  const [isReplaying, setIsReplaying] = useState<boolean>(false);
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
  const [showOriginalArt, setShowOriginalArt] = useState<boolean>(false);

  const pendingOutcomeTimer = useRef<number | null>(null);
  const revealOriginalTimer = useRef<number | null>(null);
  const replayTimerRef = useRef<number | null>(null);
  const replayFullOrderRef = useRef<string[] | null>(null);
  const errorKeyCounter = useRef<number>(1);
  const boardContainerRef = useRef<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState<number | null>(() =>
    typeof window !== 'undefined'
      ? Math.round(window.visualViewport?.height ?? window.innerHeight)
      : null
  );

  const clearedIds = useMemo(() => new Set(clearedOrder), [clearedOrder]);

  const cancelTimersAndReplay = useCallback(() => {
    if (pendingOutcomeTimer.current !== null) {
      window.clearTimeout(pendingOutcomeTimer.current);
      pendingOutcomeTimer.current = null;
    }
    if (revealOriginalTimer.current !== null) {
      window.clearTimeout(revealOriginalTimer.current);
      revealOriginalTimer.current = null;
    }
    if (replayTimerRef.current !== null) {
      window.clearTimeout(replayTimerRef.current);
      replayTimerRef.current = null;
    }
    replayFullOrderRef.current = null;
    setIsReplaying(false);
  }, []);

  // Persist preferences, stats, theme class, and active save
  useEffect(() => {
    soundEngine.setEnabled(prefs.soundEnabled);
    document.documentElement.classList.toggle('dark', prefs.darkMode);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', prefs.darkMode ? '#020617' : '#EEF1F5');
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }, [prefs]);

  // Load Art Institute artwork seeded by puzzle when Art Mode is active
  useEffect(() => {
    if (!prefs.artMode) {
      setArtData(null);
      setArtLoading(false);
      setShowOriginalArt(false);
      return;
    }

    const controller = new AbortController();
    setArtLoading(true);
    setArtData(null);

    loadPuzzleArtwork(board, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setArtData(data);
          setArtLoading(false);
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setArtData(null);
          setArtLoading(false);
        }
      });

    return () => controller.abort();
  }, [prefs.artMode, board]);

  // Reset any stale activeSave that already cleared all arrows on the current board
  useEffect(() => {
    const save = prefs.activeSave;
    if (
      save &&
      save.difficulty === board.difficulty &&
      save.level === board.level &&
      save.clearedOrder.length >= board.arrows.length
    ) {
      setPrefs((prev) => {
        if (!prev.activeSave || prev.activeSave.clearedOrder.length < board.arrows.length) {
          return prev;
        }
        return {
          ...prev,
          activeSave: {
            difficulty: board.difficulty,
            level: board.level,
            clearedOrder: [],
            mistakes: 0,
            hintsUsed: 0,
            livesRemaining: MAX_LIVES,
            elapsedMs: 0,
          },
        };
      });
    }
  }, [prefs.activeSave, board]);

  // Live timer while actively playing (paused during fast replay)
  useEffect(() => {
    if (status !== 'PLAYING' || isReplaying || startedAt === null) return;
    const interval = window.setInterval(() => {
      setElapsedMs(accumulatedMs + (Date.now() - startedAt));
    }, 250);
    return () => window.clearInterval(interval);
  }, [status, isReplaying, startedAt, accumulatedMs]);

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
    return () => cancelTimersAndReplay();
  }, [cancelTimersAndReplay]);

  const getCurrentElapsed = useCallback(() => {
    if (startedAt === null) return accumulatedMs;
    return accumulatedMs + (Date.now() - startedAt);
  }, [accumulatedMs, startedAt]);

  const saveInProgressSnapshot = useCallback(
    (
      nextBoard: PuzzleBoard,
      nextOrder: string[],
      nextMistakes: number,
      nextHints: number,
      nextLives: number,
      nextElapsedMs: number
    ) => {
      setPrefs((prev) => ({
        ...prev,
        difficulty: nextBoard.difficulty,
        activeSave: {
          difficulty: nextBoard.difficulty,
          level: nextBoard.level,
          clearedOrder: nextOrder,
          mistakes: nextMistakes,
          hintsUsed: nextHints,
          livesRemaining: nextLives,
          elapsedMs: nextElapsedMs,
        },
      }));
    },
    []
  );

  const resetBoardProgress = useCallback(
    (nextBoard?: PuzzleBoard, nextStatus: GameStatus = 'PLAYING') => {
      cancelTimersAndReplay();
      const targetBoard = nextBoard ?? board;
      if (nextBoard) {
        setBoard(nextBoard);
      }
      setClearedOrder([]);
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
      setLivesRemaining(MAX_LIVES);
      setMistakes(0);
      setHintsUsed(0);
      setComboStreak(0);
      setAccumulatedMs(0);
      setStartedAt(null);
      setElapsedMs(0);

      setPrefs((prev) => ({
        ...prev,
        difficulty: targetBoard.difficulty,
        activeSave: {
          difficulty: targetBoard.difficulty,
          level: targetBoard.level,
          clearedOrder: [],
          mistakes: 0,
          hintsUsed: 0,
          livesRemaining: MAX_LIVES,
          elapsedMs: 0,
        },
      }));
    },
    [board, cancelTimersAndReplay]
  );

  /**
   * Starts or resumes the currently selected puzzle.
   * If an in-progress save exists with cleared arrows, seeds the board fresh
   * and rapidly plays back every removed arrow in recorded order.
   */
  const handleStartOrResume = useCallback(() => {
    setCanResumeFromMenuBtn(false);
    const save = prefs.activeSave;
    const matchesCurrent =
      save !== null && save.difficulty === board.difficulty && save.level === board.level;

    if (!matchesCurrent || save.clearedOrder.length >= board.arrows.length) {
      resetBoardProgress(board, 'PLAYING');
      return;
    }

    if (save.clearedOrder.length === 0) {
      cancelTimersAndReplay();
      setClearedOrder([]);
      setExitingAnims([]);
      setErrorPulse(null);
      setHintArrowId(null);
      setBoardTransform({ scale: 1, panX: 0, panY: 0 });
      setShowOriginalArt(false);
      setLivesRemaining(Math.max(1, save.livesRemaining));
      setMistakes(save.mistakes);
      setHintsUsed(save.hintsUsed);
      setComboStreak(0);
      setAccumulatedMs(save.elapsedMs);
      setElapsedMs(save.elapsedMs);
      setStartedAt(save.elapsedMs > 0 ? Date.now() : null);
      setStatus('PLAYING');
      return;
    }

    const arrowById = new Map<string, ArrowEntity>();
    for (const arrow of board.arrows) {
      arrowById.set(arrow.id, arrow);
    }
    const validReplayOrder = save.clearedOrder.filter((id) => arrowById.has(id));

    if (validReplayOrder.length === 0) {
      resetBoardProgress(board, 'PLAYING');
      return;
    }

    // Greedy wave search: group all cleared arrows that can leave simultaneously in each wave
    const toReplay = new Set<string>(validReplayOrder);
    let simRemaining = [...board.arrows];
    const waves: ArrowEntity[][] = [];

    while (toReplay.size > 0) {
      const cellMap = buildCellMap(simRemaining);
      const wave = simRemaining.filter(
        (a) => toReplay.has(a.id) && !findRayCollision(a, cellMap, board.cols, board.rows)
      );
      if (wave.length === 0) {
        const leftover = simRemaining.filter((a) => toReplay.has(a.id));
        if (leftover.length > 0) waves.push(leftover);
        break;
      }
      waves.push(wave);
      const waveSet = new Set(wave.map((a) => a.id));
      for (const id of waveSet) toReplay.delete(id);
      simRemaining = simRemaining.filter((a) => !waveSet.has(a.id));
    }

    if (waves.length === 0) {
      resetBoardProgress(board, 'PLAYING');
      return;
    }

    cancelTimersAndReplay();
    setClearedOrder([]);
    setExitingAnims([]);
    setErrorPulse(null);
    setHintArrowId(null);
    setBoardTransform({ scale: 1, panX: 0, panY: 0 });
    setShowOriginalArt(false);
    setLivesRemaining(Math.max(1, save.livesRemaining));
    setMistakes(save.mistakes);
    setHintsUsed(save.hintsUsed);
    setComboStreak(0);
    setAccumulatedMs(save.elapsedMs);
    setElapsedMs(save.elapsedMs);
    setStartedAt(null);
    setStatus('PLAYING');
    setIsReplaying(true);

    replayFullOrderRef.current = validReplayOrder;

    const WAVE_CADENCE_MS = 250;
    let waveIdx = 0;

    const launchNextWave = () => {
      const wave = waves[waveIdx];
      const now = performance.now();
      const waveIds = wave.map((a) => a.id);
      const waveAnims: ActiveExitAnim[] = wave.map((arrow) => ({ arrow, startedAt: now }));

      setClearedOrder((prev) => [...prev, ...waveIds]);
      setExitingAnims((prev) => [...prev, ...waveAnims]);

      waveIdx += 1;
      if (waveIdx < waves.length) {
        replayTimerRef.current = window.setTimeout(launchNextWave, WAVE_CADENCE_MS);
      } else {
        replayTimerRef.current = window.setTimeout(() => {
          replayTimerRef.current = null;
          replayFullOrderRef.current = null;
          setIsReplaying(false);
          setStartedAt(Date.now());
        }, WAVE_CADENCE_MS);
      }
    };

    launchNextWave();
  }, [prefs.activeSave, board, resetBoardProgress, cancelTimersAndReplay]);

  const handleSkipReplay = useCallback(() => {
    const fullOrder = replayFullOrderRef.current;
    if (replayTimerRef.current !== null) {
      window.clearTimeout(replayTimerRef.current);
      replayTimerRef.current = null;
    }
    replayFullOrderRef.current = null;
    if (fullOrder) {
      setClearedOrder(fullOrder);
    }
    setExitingAnims([]);
    setIsReplaying(false);
    setStartedAt(Date.now());
  }, []);

  const handleReturnToMenu = useCallback(() => {
    const fullOrder = replayFullOrderRef.current ?? clearedOrder;
    cancelTimersAndReplay();
    setExitingAnims([]);
    setShowOriginalArt(false);
    if (status === 'PLAYING') {
      const currentElapsed = getCurrentElapsed();
      if (fullOrder.length >= board.arrows.length) {
        const curStats = prefs.statsByDifficulty[board.difficulty];
        const isPerfect = mistakes === 0 && hintsUsed === 0;
        const nextBest =
          curStats.bestTimeMs === null
            ? currentElapsed
            : Math.min(curStats.bestTimeMs, currentElapsed);
        const nextLevel = board.level + 1;
        setCanResumeFromMenuBtn(false);
        setCurrentLevel(nextLevel);
        const nextBoard = generatePuzzle(board.difficulty, nextLevel);
        setBoard(nextBoard);
        setClearedOrder([]);
        setLivesRemaining(MAX_LIVES);
        setMistakes(0);
        setHintsUsed(0);
        setComboStreak(0);
        setAccumulatedMs(0);
        setStartedAt(null);
        setElapsedMs(0);
        setPrefs((prev) => ({
          ...prev,
          streak: prev.streak + 1,
          statsByDifficulty: {
            ...prev.statsByDifficulty,
            [board.difficulty]: {
              lastCompletedLevel: Math.max(curStats.lastCompletedLevel, board.level),
              solvedCount: curStats.solvedCount + 1,
              bestTimeMs: nextBest,
              perfectCount: curStats.perfectCount + (isPerfect ? 1 : 0),
            },
          },
          activeSave: {
            difficulty: board.difficulty,
            level: nextLevel,
            clearedOrder: [],
            mistakes: 0,
            hintsUsed: 0,
            livesRemaining: MAX_LIVES,
            elapsedMs: 0,
          },
        }));
      } else {
        setClearedOrder(fullOrder);
        setElapsedMs(currentElapsed);
        setAccumulatedMs(currentElapsed);
        setStartedAt(null);
        setCanResumeFromMenuBtn(true);
        saveInProgressSnapshot(
          board,
          fullOrder,
          mistakes,
          hintsUsed,
          livesRemaining,
          currentElapsed
        );
      }
    } else {
      setCanResumeFromMenuBtn(false);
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
    prefs.statsByDifficulty,
  ]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      const rect = boardContainerRef.current?.getBoundingClientRect();
      const boardW = rect && rect.width > 0 ? rect.width : window.innerWidth - 24;
      const boardH = rect && rect.height > 0 ? rect.height : Math.max(240, window.innerHeight - 170);
      const vb = getBoardViewBox(board.cols, board.rows);
      const curMaxZoom = getMaxZoom(board.cols, board.rows, boardW, boardH);
      setBoardTransform((prev) => {
        const nextScale = prev.scale * factor;
        const cx = boardW / 2;
        const cy = boardH / 2;
        const bx = (cx - prev.panX) / prev.scale;
        const by = (cy - prev.panY) / prev.scale;
        return clampTransform(
          nextScale,
          cx - bx * nextScale,
          cy - by * nextScale,
          boardW,
          boardH,
          curMaxZoom,
          vb
        );
      });
    },
    [board.cols, board.rows]
  );

  const goToLevel = useCallback(
    (targetDifficulty: DifficultyId, targetLevel: number, stayInMenu = false) => {
      const safeLevel = Math.max(1, Math.floor(targetLevel));
      setCurrentLevel(safeLevel);
      const seededBoard = generatePuzzle(targetDifficulty, safeLevel);
      resetBoardProgress(seededBoard, stayInMenu ? 'MENU' : 'PLAYING');
    },
    [resetBoardProgress]
  );

  const handleNextLevel = useCallback(() => {
    goToLevel(board.difficulty, board.level + 1, false);
  }, [goToLevel, board.difficulty, board.level]);

  const handleSelectDifficulty = useCallback(
    (diff: DifficultyId) => {
      if (diff === prefs.difficulty) {
        return;
      }
      const nextLevel = (prefs.statsByDifficulty[diff]?.lastCompletedLevel ?? 0) + 1;
      const stayInMenu = status === 'MENU';
      setPrefs((prev) => ({ ...prev, difficulty: diff }));
      goToLevel(diff, nextLevel, stayInMenu);
    },
    [prefs.difficulty, prefs.statsByDifficulty, status, goToLevel]
  );

  const handleToggleLives = useCallback(() => {
    setPrefs((prev) => ({ ...prev, livesEnabled: !prev.livesEnabled }));
    if (status === 'GAME_OVER') {
      resetBoardProgress(undefined, 'PLAYING');
    } else {
      setLivesRemaining(MAX_LIVES);
    }
  }, [status, resetBoardProgress]);

  const handleToggleHideTimer = useCallback(() => {
    setPrefs((prev) => ({ ...prev, hideTimer: !prev.hideTimer }));
  }, []);

  const handleToggleHideErrors = useCallback(() => {
    setPrefs((prev) => ({ ...prev, hideErrors: !prev.hideErrors }));
  }, []);

  const handleToggleSound = useCallback(() => {
    setPrefs((prev) => ({ ...prev, soundEnabled: !prev.soundEnabled }));
  }, []);

  const handleToggleDarkMode = useCallback(() => {
    setPrefs((prev) => ({ ...prev, darkMode: !prev.darkMode }));
  }, []);

  const handleToggleArtMode = useCallback(() => {
    setPrefs((prev) => ({ ...prev, artMode: !prev.artMode }));
  }, []);

  const handleExitComplete = useCallback((arrowId: string) => {
    setExitingAnims((prev) => prev.filter((item) => item.arrow.id !== arrowId));
  }, []);

  const handleArrowClick = useCallback(
    (arrow: ArrowEntity) => {
      if (status !== 'PLAYING' || isReplaying || clearedIds.has(arrow.id)) return;

      const clickNow = Date.now();
      const effectiveStart = startedAt ?? clickNow;
      if (startedAt === null) {
        setStartedAt(clickNow);
      }
      const currentElapsed = accumulatedMs + (clickNow - effectiveStart);

      setHintArrowId(null);

      const remainingArrows = board.arrows.filter((a) => !clearedIds.has(a.id));
      const activeCellMap = buildCellMap(remainingArrows);
      const collision = findRayCollision(arrow, activeCellMap, board.cols, board.rows);

      if (!collision) {
        const nextOrder = [...clearedOrder, arrow.id];
        setClearedOrder(nextOrder);
        setExitingAnims((prev) => [
          ...prev.filter((a) => a.arrow.id !== arrow.id),
          { arrow, startedAt: performance.now() },
        ]);
        soundEngine.playEscape(comboStreak);
        setComboStreak((c) => c + 1);

        if (nextOrder.length === board.arrows.length) {
          setElapsedMs(currentElapsed);
          cancelTimersAndReplay();
          const hasArtReveal =
            prefs.artMode &&
            artData !== null &&
            artData.cols === board.cols &&
            artData.rows === board.rows;

          if (hasArtReveal) {
            revealOriginalTimer.current = window.setTimeout(() => {
              revealOriginalTimer.current = null;
              setShowOriginalArt(true);
            }, 840);
          }

          pendingOutcomeTimer.current = window.setTimeout(() => {
            pendingOutcomeTimer.current = null;
            soundEngine.playVictory();
            setStatus('VICTORY');
            setPrefs((prev) => {
              const curStats = prev.statsByDifficulty[board.difficulty];
              const isPerfect = mistakes === 0 && hintsUsed === 0;
              const nextBest =
                curStats.bestTimeMs === null
                  ? currentElapsed
                  : Math.min(curStats.bestTimeMs, currentElapsed);
              return {
                ...prev,
                streak: prev.streak + 1,
                statsByDifficulty: {
                  ...prev.statsByDifficulty,
                  [board.difficulty]: {
                    lastCompletedLevel: Math.max(curStats.lastCompletedLevel, board.level),
                    solvedCount: curStats.solvedCount + 1,
                    bestTimeMs: nextBest,
                    perfectCount: curStats.perfectCount + (isPerfect ? 1 : 0),
                  },
                },
                activeSave: {
                  difficulty: board.difficulty,
                  level: board.level + 1,
                  clearedOrder: [],
                  mistakes: 0,
                  hintsUsed: 0,
                  livesRemaining: MAX_LIVES,
                  elapsedMs: 0,
                },
              };
            });
          }, hasArtReveal ? 3700 : 680);
        } else {
          saveInProgressSnapshot(
            board,
            nextOrder,
            mistakes,
            hintsUsed,
            livesRemaining,
            currentElapsed
          );
        }
      } else {
        soundEngine.playBlockedError();
        setComboStreak(0);
        const nextMistakes = mistakes + 1;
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
          const nextLives = Math.max(0, livesRemaining - 1);
          setLivesRemaining(nextLives);
          setHeartShakeKey((k) => k + 1);

          if (nextLives === 0) {
            setElapsedMs(currentElapsed);
            cancelTimersAndReplay();
            pendingOutcomeTimer.current = window.setTimeout(() => {
              soundEngine.playGameOver();
              setStatus('GAME_OVER');
              setPrefs((prev) => ({
                ...prev,
                streak: 0,
                activeSave: {
                  difficulty: board.difficulty,
                  level: board.level,
                  clearedOrder: [],
                  mistakes: 0,
                  hintsUsed: 0,
                  livesRemaining: MAX_LIVES,
                  elapsedMs: 0,
                },
              }));
            }, 420);
          } else {
            saveInProgressSnapshot(
              board,
              clearedOrder,
              nextMistakes,
              hintsUsed,
              nextLives,
              currentElapsed
            );
          }
        } else {
          saveInProgressSnapshot(
            board,
            clearedOrder,
            nextMistakes,
            hintsUsed,
            livesRemaining,
            currentElapsed
          );
        }
      }
    },
    [
      status,
      isReplaying,
      clearedIds,
      clearedOrder,
      startedAt,
      accumulatedMs,
      board,
      comboStreak,
      mistakes,
      hintsUsed,
      prefs.livesEnabled,
      prefs.artMode,
      artData,
      livesRemaining,
      cancelTimersAndReplay,
      saveInProgressSnapshot,
    ]
  );

  const handleHint = useCallback(() => {
    if (status !== 'PLAYING' || isReplaying) return;
    const remaining = board.arrows.filter((a) => !clearedIds.has(a.id));
    if (remaining.length === 0) return;

    const freeIds = getFreeArrowIds(remaining, board.cols, board.rows);
    if (freeIds.length === 0) return;

    const candidate = freeIds.find((id) => id !== hintArrowId) ?? freeIds[0];
    setHintArrowId(candidate);
    const nextHints = hintsUsed + 1;
    setHintsUsed(nextHints);
    saveInProgressSnapshot(
      board,
      clearedOrder,
      mistakes,
      nextHints,
      livesRemaining,
      getCurrentElapsed()
    );
  }, [
    status,
    isReplaying,
    board,
    clearedIds,
    clearedOrder,
    hintArrowId,
    hintsUsed,
    mistakes,
    livesRemaining,
    getCurrentElapsed,
    saveInProgressSnapshot,
  ]);

  const remainingCount = board.arrows.length - clearedIds.size;
  const currentConfig = DIFFICULTY_CONFIGS[prefs.difficulty];
  const currentStats = prefs.statsByDifficulty[prefs.difficulty];

  const progressPct = useMemo(() => {
    if (board.arrows.length === 0) return 0;
    return Math.round((clearedIds.size / board.arrows.length) * 100);
  }, [clearedIds.size, board.arrows.length]);

  const hasSavedProgress =
    prefs.activeSave !== null &&
    prefs.activeSave.difficulty === board.difficulty &&
    prefs.activeSave.level === board.level &&
    prefs.activeSave.clearedOrder.length > 0 &&
    prefs.activeSave.clearedOrder.length < board.arrows.length;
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
      style={{
        height: viewportHeight ? `${viewportHeight}px` : '100%',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
      className="fixed inset-x-0 top-0 flex flex-col overflow-hidden overscroll-none touch-none bg-[#EEF1F5] text-slate-900 transition-colors duration-150 dark:bg-slate-950 dark:text-slate-100"
    >
      {/* Clean 3-zone Top Bar */}
      <header className="relative z-30 shrink-0 border-b border-slate-200/80 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
        <div className="flex w-full items-center justify-between gap-6 px-3 py-2 sm:px-6 sm:py-2.5">
          <span className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            Arrowway
          </span>

          <div className="font-mono-tabular hidden items-center gap-2 text-xs text-slate-500 dark:text-slate-400 sm:flex">
            <span>{currentConfig.label}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span>Level {currentLevel}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
            <span>{currentConfig.cols}×{currentConfig.rows}</span>
          </div>

          <div className="flex h-9 w-9 shrink-0 items-center justify-end">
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

      {status === 'MENU' ? (
        <MainMenu
          board={board}
          difficulty={prefs.difficulty}
          level={currentLevel}
          stats={currentStats}
          activeSave={prefs.activeSave}
          livesEnabled={prefs.livesEnabled}
          hideTimer={prefs.hideTimer}
          darkMode={prefs.darkMode}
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
        <main className="flex w-full flex-1 min-h-0 flex-col overflow-hidden px-2.5 pb-2.5 pt-1.5 sm:px-4 sm:pb-3.5 sm:pt-2">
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
              {!prefs.hideTimer && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="font-mono-tabular text-slate-700 dark:text-slate-300">{formatDuration(elapsedMs)}</span>
                </>
              )}
              {!prefs.hideErrors && (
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

              {isReplaying && (
                <button
                  type="button"
                  onClick={handleSkipReplay}
                  className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Skip
                </button>
              )}

              <button
                type="button"
                onClick={handleHint}
                disabled={status !== 'PLAYING' || isReplaying || remainingCount === 0}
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

          {prefs.artMode && (artData || artLoading) && (
            <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2 px-0.5 text-[11px] leading-tight sm:mb-2 sm:text-xs">
              {artLoading && !artData ? (
                <span className="truncate font-medium text-slate-500 dark:text-slate-400">
                  Loading artwork…
                </span>
              ) : artData ? (
                <span
                  className="truncate font-medium text-slate-600 dark:text-slate-300"
                  title={`${artData.title} — ${artData.artistDisplay}${artData.dateDisplay ? ` · ${artData.dateDisplay}` : ''}`}
                >
                  {showOriginalArt ? (
                    <a
                      href={artData.artworkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-slate-800 underline decoration-slate-300 underline-offset-2 transition-colors hover:text-blue-600 dark:text-slate-100 dark:decoration-slate-600 dark:hover:text-blue-400"
                    >
                      {artData.title}
                    </a>
                  ) : (
                    <span>{artData.title}</span>
                  )}
                  <span>
                    {' '}— {artData.artistDisplay}
                    {artData.dateDisplay ? ` · ${artData.dateDisplay}` : ''}
                  </span>
                </span>
              ) : null}
            </div>
          )}

          {/* Viewport-filling Arrow Maze Canvas + Compact Progress & Zoom Footer */}
          <div className="relative flex w-full flex-1 min-h-0 flex-col">
            <div className="relative w-full flex-1 min-h-0">
              <ArrowBoard
                board={board}
                clearedIds={clearedIds}
                exitingAnims={exitingAnims}
                errorPulse={errorPulse}
                hintArrowId={hintArrowId}
                disabled={status !== 'PLAYING' || isReplaying || remainingCount === 0}
                darkMode={prefs.darkMode}
                artData={prefs.artMode ? artData : null}
                showOriginalArt={showOriginalArt}
                containerRef={boardContainerRef}
                transform={boardTransform}
                onTransformChange={setBoardTransform}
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
                  type="button"
                  onClick={() => handleZoomStep(1 / 1.35)}
                  disabled={boardTransform.scale <= 1.01}
                  aria-label="Zoom out"
                  title="Zoom out"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span
                  aria-live="polite"
                  className="font-mono-tabular select-none px-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                >
                  {boardTransform.scale.toFixed(1)}×
                </span>
                <button
                  type="button"
                  onClick={() => handleZoomStep(1.35)}
                  disabled={boardTransform.scale >= maxZoom - 0.05}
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
        hideTimer={prefs.hideTimer}
        hideErrors={prefs.hideErrors}
        soundEnabled={prefs.soundEnabled}
        darkMode={prefs.darkMode}
        onToggleLives={handleToggleLives}
        onToggleHideTimer={handleToggleHideTimer}
        onToggleHideErrors={handleToggleHideErrors}
        onToggleSound={handleToggleSound}
        onToggleDarkMode={handleToggleDarkMode}
        onClose={() => setOptionsModalOpen(false)}
      />

      {/* Victory / Game Over Modal */}
      <GameModals
        status={status}
        difficulty={board.difficulty}
        level={board.level}
        elapsedMs={elapsedMs}
        hideTimer={prefs.hideTimer}
        hideErrors={prefs.hideErrors}
        mistakes={mistakes}
        hintsUsed={hintsUsed}
        livesEnabled={prefs.livesEnabled}
        livesRemaining={livesRemaining}
        totalArrows={board.arrows.length}
        artwork={prefs.artMode ? artData : null}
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
          prefs.activeSave &&
          prefs.activeSave.difficulty === board.difficulty &&
          prefs.activeSave.level === board.level
            ? prefs.activeSave.clearedOrder.length
            : clearedOrder.length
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
