import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCellMap,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_ORDER,
  findRayCollision,
  generatePuzzle,
} from '../src/engine/puzzleGenerator';
import {
  buildArrowTrack,
  getBoardViewBox,
  getCellCenter,
  sliceArrowAtOffset,
} from '../src/engine/geometry';
import {
  buildArtworkColorsFromPixels,
  computeCenterCropRect,
  computeMosaicPixelDelayMs,
  deriveArtSeedIds,
  PIXEL_FADE_DURATION_MS,
} from '../src/utils/artMode';

test('all difficulty boards generate valid, contiguous, deterministic, 100%-solvable mazes', () => {
  for (const diff of DIFFICULTY_ORDER) {
    const cfg = DIFFICULTY_CONFIGS[diff];
    const boardA = generatePuzzle(diff, 1);
    const boardB = generatePuzzle(diff, 1);

    assert.equal(boardA.cols, cfg.cols);
    assert.equal(boardA.rows, cfg.rows);
    assert.deepEqual(boardA.arrows, boardB.arrows, `${diff} level 1 must be deterministic`);

    const occupied = new Set<string>();
    const ids = new Set<string>();

    for (const arrow of boardA.arrows) {
      assert.ok(arrow.cells.length >= 2, `${diff} arrow ${arrow.id} should have length >= 2`);
      assert.ok(!ids.has(arrow.id), `${diff} duplicate arrow id ${arrow.id}`);
      ids.add(arrow.id);

      const head = arrow.cells[arrow.cells.length - 1];
      assert.equal(arrow.id, `${head.c},${head.r}`, `${diff} id must match head coordinate`);

      for (let i = 0; i < arrow.cells.length; i++) {
        const cell = arrow.cells[i];
        assert.ok(cell.c >= 0 && cell.c < boardA.cols, 'col in bounds');
        assert.ok(cell.r >= 0 && cell.r < boardA.rows, 'row in bounds');

        const key = `${cell.c},${cell.r}`;
        assert.ok(!occupied.has(key), `${diff} overlapping cell at ${key}`);
        occupied.add(key);

        if (i > 0) {
          const prev = arrow.cells[i - 1];
          const manhattan = Math.abs(cell.c - prev.c) + Math.abs(cell.r - prev.r);
          assert.equal(manhattan, 1, `${diff} arrow ${arrow.id} cells must be contiguous`);
        }
      }
    }

    assert.equal(
      occupied.size,
      cfg.cols * cfg.rows,
      `${diff} should fill 100% of ${cfg.cols}x${cfg.rows} grid`
    );

    // Verify greedy solvability
    let remaining = [...boardA.arrows];
    while (remaining.length > 0) {
      const cellMap = buildCellMap(remaining);
      const next = remaining.filter((a) => findRayCollision(a, cellMap, boardA.cols, boardA.rows) !== null);
      assert.ok(next.length < remaining.length, `${diff} puzzle must have at least one clear arrow per wave`);
      remaining = next;
    }
  }
});

test('geometry keeps cells square on rectangular boards and builds valid arrow tracks', () => {
  const board = generatePuzzle('classic', 2);
  const viewBox = getBoardViewBox(board.cols, board.rows);
  assert.ok(viewBox.height > viewBox.width, '14x24 board viewBox should be taller than wide');

  const c0 = getCellCenter(0, 0, board.cols, board.rows);
  const c1 = getCellCenter(1, 1, board.cols, board.rows);
  assert.ok(Math.abs((c1.x - c0.x) - c0.cellSize) < 1e-6);
  assert.ok(Math.abs((c1.y - c0.y) - c0.cellSize) < 1e-6);

  const track = buildArrowTrack(board.arrows[0], board.cols, board.rows);
  assert.ok(track.bodyLength > 0);
  const slice = sliceArrowAtOffset(track, 0);
  assert.ok(slice.pathD.startsWith('M '));
});

test('artMode derives deterministic bounded seed IDs, center crops to grid aspect, and assigns cell/arrow colors', () => {
  const totalArtworks = 133418;
  const idsA = deriveArtSeedIds('classic:level:3', totalArtworks, 12);
  const idsB = deriveArtSeedIds('classic:level:3', totalArtworks, 12);
  const idsOther = deriveArtSeedIds('classic:level:4', totalArtworks, 12);

  assert.deepEqual(idsA, idsB);
  assert.notDeepEqual(idsA, idsOther);
  assert.equal(idsA.length, 12);
  for (const id of idsA) {
    assert.ok(id >= 1 && id <= totalArtworks, `ID ${id} must be within [1, ${totalArtworks}]`);
  }

  // Wide landscape image cropped to tall 14x24 portrait grid
  const wideCrop = computeCenterCropRect(1600, 900, 14, 24);
  assert.equal(wideCrop.sy, 0);
  assert.equal(wideCrop.sh, 900);
  assert.ok(Math.abs((wideCrop.sw / wideCrop.sh) - (14 / 24)) < 1e-6);
  assert.ok(Math.abs(wideCrop.sx - (1600 - wideCrop.sw) / 2) < 1e-6);

  // Very tall image cropped to 14x24 grid
  const tallCrop = computeCenterCropRect(400, 1200, 14, 24);
  assert.equal(tallCrop.sx, 0);
  assert.equal(tallCrop.sw, 400);
  assert.ok(Math.abs((tallCrop.sw / tallCrop.sh) - (14 / 24)) < 1e-6);

  // Pixel color & per-arrow color assignment
  const board = generatePuzzle('classic', 1);
  const rgba = new Uint8ClampedArray(board.cols * board.rows * 4);
  for (let i = 0; i < board.cols * board.rows; i++) {
    rgba[i * 4] = (i * 17) % 256;
    rgba[i * 4 + 1] = (i * 31) % 256;
    rgba[i * 4 + 2] = (i * 53) % 256;
    rgba[i * 4 + 3] = 255;
  }

  const { cellColors, arrowColorsLight, arrowColorsDark } = buildArtworkColorsFromPixels(
    rgba,
    board.arrows,
    board.cols,
    board.rows
  );

  assert.equal(cellColors.length, board.cols * board.rows);
  assert.equal(cellColors[0], 'rgb(0, 0, 0)');
  assert.equal(cellColors[1], 'rgb(17, 31, 53)');

  for (const arrow of board.arrows) {
    assert.ok(arrowColorsLight[arrow.id]?.startsWith('rgb('));
    assert.ok(arrowColorsDark[arrow.id]?.startsWith('rgb('));
  }

  // Tail-to-head staggered mosaic fade timing with overlapping fades
  assert.equal(computeMosaicPixelDelayMs(0, 5), 0);
  const step01 = computeMosaicPixelDelayMs(1, 5) - computeMosaicPixelDelayMs(0, 5);
  assert.ok(step01 > 0 && step01 < PIXEL_FADE_DURATION_MS, 'adjacent pixels should overlap while fading');
  assert.ok(computeMosaicPixelDelayMs(4, 5) > computeMosaicPixelDelayMs(3, 5));
  assert.ok(computeMosaicPixelDelayMs(24, 25) <= 520);
});
