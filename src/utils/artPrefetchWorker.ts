import { generatePuzzle } from '../engine/puzzleGenerator';
import { DifficultyId, PuzzleBoard } from '../types/game';
import { buildArtworkColorsFromPixels } from './artColorMath';

export interface ArtPrefetchWorkerRequest {
  id: number;
  type?: 'art' | 'puzzle';
  difficulty: DifficultyId;
  level: number;
  rgbaBuffer?: ArrayBuffer;
  cols?: number;
  rows?: number;
}

export interface ArtPrefetchWorkerResponse {
  id: number;
  ok: boolean;
  board?: PuzzleBoard;
  cellColors?: string[];
  arrowColorsLight?: Record<string, string>;
  arrowColorsDark?: Record<string, string>;
  error?: string;
}

self.onmessage = (event: MessageEvent<ArtPrefetchWorkerRequest>) => {
  const { id, type = 'art', difficulty, level, rgbaBuffer, cols, rows } = event.data;
  try {
    const board = generatePuzzle(difficulty, level);
    if (type === 'puzzle' || !rgbaBuffer || cols === undefined || rows === undefined) {
      const msg: ArtPrefetchWorkerResponse = {
        id,
        ok: true,
        board,
      };
      self.postMessage(msg);
      return;
    }

    const rgba = new Uint8ClampedArray(rgbaBuffer);
    const colors = buildArtworkColorsFromPixels(rgba, board.arrows, cols, rows);
    const msg: ArtPrefetchWorkerResponse = {
      id,
      ok: true,
      board,
      cellColors: colors.cellColors,
      arrowColorsLight: colors.arrowColorsLight,
      arrowColorsDark: colors.arrowColorsDark,
    };
    self.postMessage(msg);
  } catch (err) {
    const msg: ArtPrefetchWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker art generation failed',
    };
    self.postMessage(msg);
  }
};
