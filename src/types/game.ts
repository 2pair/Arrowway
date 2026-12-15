export type Direction = 'up' | 'down' | 'left' | 'right';

export type DifficultyId = 'classic' | 'twisted' | 'intricate' | 'master' | 'apex';

export interface DifficultyConfig {
  id: DifficultyId;
  label: string;
  cols: number;
  rows: number;
  minLen: number;
  maxLen: number;
  straightBias: number;
  description: string;
}

export interface GridCoord {
  c: number;
  r: number;
}

export interface ArrowEntity {
  id: string; // Head coordinate ID, e.g. "c,r"
  cells: GridCoord[]; // [tail, ..., neck, head]
  dir: Direction;
  colorIndex: number;
}

export interface PuzzleBoard {
  id: string;
  difficulty: DifficultyId;
  level: number;
  cols: number;
  rows: number;
  arrows: ArrowEntity[];
  initialFreeCount: number;
  cascadeDepth: number;
}

export type GameStatus = 'MENU' | 'PLAYING' | 'VICTORY' | 'GAME_OVER';

export interface DifficultyStats {
  lastCompletedLevel: number;
  solvedCount: number;
  bestTimeMs: number | null; // legacy fallback
  bestTimeLivesOffMs: number | null;
  bestTimeLivesOnMs: number | null;
  perfectCount: number;
}

export type ThemeMode = 'system' | 'light' | 'dark';

export interface ActivePuzzleSave {
  difficulty: DifficultyId;
  level: number;
  clearedOrder: string[]; // Ordered list of cleared arrow head coordinate IDs
  mistakes: number;
  hintsUsed: number;
  livesRemaining: number;
  elapsedMs: number;
}

export interface PuzzleBestTimes {
  bestTimeOffMs: number | null;
  bestTimeOnMs: number | null;
}

export interface SavedPreferences {
  difficulty: DifficultyId;
  livesEnabled: boolean;
  showTimer: boolean;
  showErrors: boolean;
  hideTimer?: boolean;
  hideErrors?: boolean;
  soundEnabled: boolean;
  themeMode: ThemeMode;
  darkMode?: boolean;
  artMode: boolean;
  streak: number;
  statsByDifficulty: Record<DifficultyId, DifficultyStats>;
  currentLevelByDifficulty: Record<DifficultyId, number>;
  savesByPuzzle: Record<string, ActivePuzzleSave>;
  puzzleBestTimes?: Record<string, PuzzleBestTimes>; // key: "difficulty:level"
  activeSave?: ActivePuzzleSave | null;
  savesByDifficulty?: Record<DifficultyId, ActivePuzzleSave | null>;
}
