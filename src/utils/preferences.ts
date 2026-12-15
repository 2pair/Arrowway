import { DIFFICULTY_ORDER } from '../engine/puzzleGenerator';
import {
  ActivePuzzleSave,
  DifficultyId,
  DifficultyStats,
  PuzzleBestTimes,
  SavedPreferences,
  ThemeMode,
} from '../types/game';

export const STORAGE_KEY = 'arrowway_preferences_v2';
export const MAX_LIVES = 3;

export function getPuzzleKey(difficulty: DifficultyId, level: number): string {
  return `${difficulty}:${level}`;
}

export function createEmptyStats(): Record<DifficultyId, DifficultyStats> {
  return {
    classic: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, bestTimeLivesOffMs: null, bestTimeLivesOnMs: null, perfectCount: 0 },
    twisted: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, bestTimeLivesOffMs: null, bestTimeLivesOnMs: null, perfectCount: 0 },
    intricate: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, bestTimeLivesOffMs: null, bestTimeLivesOnMs: null, perfectCount: 0 },
    master: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, bestTimeLivesOffMs: null, bestTimeLivesOnMs: null, perfectCount: 0 },
    apex: { lastCompletedLevel: 0, solvedCount: 0, bestTimeMs: null, bestTimeLivesOffMs: null, bestTimeLivesOnMs: null, perfectCount: 0 },
  };
}

export function createDefaultLevels(
  stats: Record<DifficultyId, DifficultyStats>
): Record<DifficultyId, number> {
  return {
    classic: (stats.classic?.lastCompletedLevel ?? 0) + 1,
    twisted: (stats.twisted?.lastCompletedLevel ?? 0) + 1,
    intricate: (stats.intricate?.lastCompletedLevel ?? 0) + 1,
    master: (stats.master?.lastCompletedLevel ?? 0) + 1,
    apex: (stats.apex?.lastCompletedLevel ?? 0) + 1,
  };
}

function isValidTimeMs(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

export function parseActiveSave(
  raw: unknown,
  expectedDiff?: DifficultyId
): ActivePuzzleSave | null {
  if (
    raw &&
    typeof raw === 'object' &&
    'difficulty' in raw &&
    'level' in raw &&
    'clearedOrder' in raw &&
    DIFFICULTY_ORDER.includes((raw as ActivePuzzleSave).difficulty) &&
    typeof (raw as ActivePuzzleSave).level === 'number' &&
    Number.isFinite((raw as ActivePuzzleSave).level) &&
    Array.isArray((raw as ActivePuzzleSave).clearedOrder)
  ) {
    const save = raw as ActivePuzzleSave;
    if (expectedDiff && save.difficulty !== expectedDiff) return null;
    return {
      difficulty: save.difficulty,
      level: Math.max(1, Math.floor(save.level)),
      clearedOrder: save.clearedOrder.filter((id): id is string => typeof id === 'string'),
      mistakes:
        typeof save.mistakes === 'number' && Number.isFinite(save.mistakes) && save.mistakes >= 0
          ? Math.floor(save.mistakes)
          : 0,
      hintsUsed:
        typeof save.hintsUsed === 'number' && Number.isFinite(save.hintsUsed) && save.hintsUsed >= 0
          ? Math.floor(save.hintsUsed)
          : 0,
      livesRemaining:
        typeof save.livesRemaining === 'number' && Number.isFinite(save.livesRemaining)
          ? save.livesRemaining
          : MAX_LIVES,
      elapsedMs:
        typeof save.elapsedMs === 'number' && Number.isFinite(save.elapsedMs) && save.elapsedMs >= 0
          ? save.elapsedMs
          : 0,
    };
  }
  return null;
}

export function isThemeMode(val: unknown): val is ThemeMode {
  return val === 'system' || val === 'light' || val === 'dark';
}

export function createDefaultPreferences(): SavedPreferences {
  const emptyStats = createEmptyStats();
  return {
    difficulty: 'classic',
    livesEnabled: false,
    showTimer: true,
    showErrors: true,
    soundEnabled: true,
    themeMode: 'system',
    artMode: false,
    streak: 0,
    statsByDifficulty: emptyStats,
    currentLevelByDifficulty: createDefaultLevels(emptyStats),
    savesByPuzzle: {},
    puzzleBestTimes: {},
  };
}

export function loadPreferences(): SavedPreferences {
  const emptyStats = createEmptyStats();
  const defaults = createDefaultPreferences();

  if (typeof localStorage === 'undefined') return defaults;

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedPreferences>;
    if (!parsed || typeof parsed !== 'object') return defaults;

    const mergedStats = { ...emptyStats };
    for (const diff of DIFFICULTY_ORDER) {
      const saved = parsed.statsByDifficulty?.[diff];
      if (saved && typeof saved === 'object') {
        const legacyBest = isValidTimeMs(saved.bestTimeMs) ? saved.bestTimeMs : null;
        const onMs = isValidTimeMs(saved.bestTimeLivesOnMs) ? saved.bestTimeLivesOnMs : null;
        const hasExplicitLivesOff = 'bestTimeLivesOffMs' in saved;
        const offMs = hasExplicitLivesOff
          ? isValidTimeMs(saved.bestTimeLivesOffMs)
            ? saved.bestTimeLivesOffMs
            : null
          : legacyBest;
        mergedStats[diff] = {
          lastCompletedLevel:
            typeof saved.lastCompletedLevel === 'number' &&
            Number.isFinite(saved.lastCompletedLevel) &&
            saved.lastCompletedLevel >= 0
              ? Math.floor(saved.lastCompletedLevel)
              : 0,
          solvedCount:
            typeof saved.solvedCount === 'number' &&
            Number.isFinite(saved.solvedCount) &&
            saved.solvedCount >= 0
              ? Math.floor(saved.solvedCount)
              : 0,
          bestTimeMs: legacyBest,
          bestTimeLivesOffMs: offMs,
          bestTimeLivesOnMs: onMs,
          perfectCount:
            typeof saved.perfectCount === 'number' &&
            Number.isFinite(saved.perfectCount) &&
            saved.perfectCount >= 0
              ? Math.floor(saved.perfectCount)
              : 0,
        };
      }
    }

    const puzzleBestTimes: Record<string, PuzzleBestTimes> = {};
    if (parsed.puzzleBestTimes && typeof parsed.puzzleBestTimes === 'object') {
      for (const [key, val] of Object.entries(parsed.puzzleBestTimes)) {
        if (val && typeof val === 'object') {
          const rec = val as { bestTimeOffMs?: unknown; bestTimeOnMs?: unknown };
          puzzleBestTimes[key] = {
            bestTimeOffMs: isValidTimeMs(rec.bestTimeOffMs) ? rec.bestTimeOffMs : null,
            bestTimeOnMs: isValidTimeMs(rec.bestTimeOnMs) ? rec.bestTimeOnMs : null,
          };
        }
      }
    }

    const savesByPuzzle: Record<string, ActivePuzzleSave> = {};
    if (parsed.savesByPuzzle && typeof parsed.savesByPuzzle === 'object') {
      for (const rawSave of Object.values(parsed.savesByPuzzle)) {
        const valid = parseActiveSave(rawSave);
        if (valid) {
          savesByPuzzle[getPuzzleKey(valid.difficulty, valid.level)] = valid;
        }
      }
    }

    const defaultLevels = createDefaultLevels(mergedStats);
    const currentLevelByDifficulty: Record<DifficultyId, number> = { ...defaultLevels };

    // Migrate legacy savesByDifficulty
    if (parsed.savesByDifficulty && typeof parsed.savesByDifficulty === 'object') {
      for (const diff of DIFFICULTY_ORDER) {
        const valid = parseActiveSave(parsed.savesByDifficulty[diff], diff);
        if (valid) {
          const key = getPuzzleKey(valid.difficulty, valid.level);
          if (!savesByPuzzle[key] && valid.clearedOrder.length > 0) {
            savesByPuzzle[key] = valid;
          }
          currentLevelByDifficulty[diff] = valid.level;
        }
      }
    }

    // Migrate legacy activeSave
    if (parsed.activeSave) {
      const legacySave = parseActiveSave(parsed.activeSave);
      if (legacySave) {
        const key = getPuzzleKey(legacySave.difficulty, legacySave.level);
        if (!savesByPuzzle[key] && legacySave.clearedOrder.length > 0) {
          savesByPuzzle[key] = legacySave;
        }
        currentLevelByDifficulty[legacySave.difficulty] = legacySave.level;
      }
    }

    if (parsed.currentLevelByDifficulty && typeof parsed.currentLevelByDifficulty === 'object') {
      for (const diff of DIFFICULTY_ORDER) {
        const lvl = parsed.currentLevelByDifficulty[diff];
        if (typeof lvl === 'number' && Number.isFinite(lvl) && lvl >= 1) {
          currentLevelByDifficulty[diff] = Math.floor(lvl);
        }
      }
    }

    const difficulty =
      parsed.difficulty && DIFFICULTY_ORDER.includes(parsed.difficulty)
        ? parsed.difficulty
        : defaults.difficulty;

    const themeMode: ThemeMode = isThemeMode(parsed.themeMode)
      ? parsed.themeMode
      : parsed.darkMode === true
        ? 'dark'
        : 'system';

    return {
      difficulty,
      livesEnabled: typeof parsed.livesEnabled === 'boolean' ? parsed.livesEnabled : defaults.livesEnabled,
      showTimer:
        typeof parsed.showTimer === 'boolean'
          ? parsed.showTimer
          : typeof parsed.hideTimer === 'boolean'
            ? !parsed.hideTimer
            : defaults.showTimer,
      showErrors:
        typeof parsed.showErrors === 'boolean'
          ? parsed.showErrors
          : typeof parsed.hideErrors === 'boolean'
            ? !parsed.hideErrors
            : defaults.showErrors,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : defaults.soundEnabled,
      themeMode,
      artMode: typeof parsed.artMode === 'boolean' ? parsed.artMode : defaults.artMode,
      streak:
        typeof parsed.streak === 'number' && Number.isFinite(parsed.streak) && parsed.streak >= 0
          ? Math.floor(parsed.streak)
          : 0,
      statsByDifficulty: mergedStats,
      currentLevelByDifficulty,
      savesByPuzzle,
      puzzleBestTimes,
    };
  } catch {
    return defaults;
  }
}

export function savePreferences(prefs: SavedPreferences): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}
