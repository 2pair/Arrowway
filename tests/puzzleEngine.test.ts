import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCellMap,
  cacheGeneratedBoard,
  computeSolveOrder,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_ORDER,
  findRayCollision,
  generatePuzzle,
  hasCachedGeneratedBoard,
} from '../src/engine/puzzleGenerator';
import {
  buildArrowTrack,
  getBoardArrowGeometry,
  getBoardViewBox,
  getCellCenter,
  getGridLayout,
  mapClientPointToGridCell,
  sliceArrowAtOffset,
} from '../src/engine/geometry';
import {
  ART_PROVIDERS,
  ArtworkPuzzleData,
  buildArtworkColorsFromPixels,
  buildClevelandImageUrl,
  CachedArtEntry,
  CLEVELAND_ACCESSIONS,
  computeCenterCropRect,
  computeFullArtBounds,
  computeMosaicPixelDelayMs,
  deriveSeedUint32,
  fetchRandomProviderArtwork,
  getCachedPuzzleArtwork,
  hasCachedPuzzleArtwork,
  hydratePersistedArtCache,
  invertColor,
  isArtCacheHydrated,
  isSafeArtworkUrl,
  listUncachedDifficultyLevels,
  loadPuzzleArtwork,
  PIXEL_FADE_DURATION_MS,
  prefetchCurrentLevelsArt,
  prefetchPuzzleArtwork,
  pruneArtCacheEntries,
  resetArtCacheStateForTest,
  saveCachedEntryForTest,
  selectProviderFromSeed,
  shiftColorForDarkCanvas,
  shiftColorForLightCanvas,
} from '../src/utils/artMode';
import {
  createEmptyStats,
  getPuzzleKey,
  loadPreferences,
  savePreferences,
  STORAGE_KEY,
} from '../src/utils/preferences';
import { DifficultyId, SavedPreferences } from '../src/types/game';
import {
  computeMosaicAxisPixelEdges,
  computeMosaicViewportProjection,
  createMosaicCanvasScratch,
  drawMosaicCellsToCanvas,
  drawMosaicGridToCanvas,
} from '../src/utils/mosaicCanvas';
import { SoundEngine } from '../src/utils/sound';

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

test('computeSolveOrder returns a complete collision-free solve order for full and partial boards', () => {
  const board = generatePuzzle('twisted', 3);
  const fullOrder = computeSolveOrder(board.arrows, board.cols, board.rows);
  assert.equal(fullOrder.length, board.arrows.length);
  assert.equal(new Set(fullOrder).size, board.arrows.length);

  // Simulate partial progress (first 10 arrows already cleared) and verify remainder solves cleanly
  const preCleared = new Set(fullOrder.slice(0, 10));
  const remOrder = computeSolveOrder(board.arrows, board.cols, board.rows, preCleared);
  assert.equal(remOrder.length, board.arrows.length - 10);

  let active = board.arrows.filter((a) => !preCleared.has(a.id));
  const byId = new Map(active.map((a) => [a.id, a]));
  for (const id of remOrder) {
    const arrow = byId.get(id);
    assert.ok(arrow, `arrow ${id} should still be active`);
    const cellMap = buildCellMap(active);
    assert.equal(findRayCollision(arrow, cellMap, board.cols, board.rows), null, `arrow ${id} must be free when solved`);
    active = active.filter((a) => a.id !== id);
    byId.delete(id);
  }
  assert.equal(active.length, 0);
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

  // Animated forward & recoil slices should stay valid and advance head position along exit ray
  const midOffset = Math.min(track.bodyLength * 0.5, 40);
  const forwardSlice = sliceArrowAtOffset(track, midOffset);
  assert.ok(forwardSlice.pathD.startsWith('M '));
  assert.notEqual(forwardSlice.pathD, slice.pathD);

  const farSlice = sliceArrowAtOffset(track, track.bodyLength + 50);
  assert.ok(farSlice.pathD.startsWith('M '));
  const farDist = Math.hypot(farSlice.headX - slice.headX, farSlice.headY - slice.headY);
  assert.ok(Math.abs(farDist - (track.bodyLength + 50)) < 0.25);

  const recoilSlice = sliceArrowAtOffset(track, -3.5);
  assert.ok(recoilSlice.pathD.startsWith('M '));

  // Board cache and WeakMap geometry cache should reuse object identities
  const cachedBoard = generatePuzzle('classic', 2);
  assert.equal(cachedBoard, board, 'generatePuzzle should return cached PuzzleBoard instance');

  const geomA = getBoardArrowGeometry(board);
  const geomB = getBoardArrowGeometry(cachedBoard);
  assert.equal(geomA, geomB, 'getBoardArrowGeometry should cache per PuzzleBoard instance');
  assert.equal(geomA.tracksById.size, board.arrows.length);
  assert.equal(geomA.restSlices.size, board.arrows.length);
  const firstArrowId = board.arrows[0].id;
  assert.equal(geomA.restSlices.get(firstArrowId)?.pathD, slice.pathD);
});

test('artMode derives 32-bit seeded provider/index pairs without mod-3 aliasing and crops/colors accurately', () => {
  const seenProviders = new Set<string>();
  const seenMod3RemaindersForArtic = new Set<number>();

  for (let lvl = 1; lvl <= 60; lvl++) {
    const seedKey = `classic:level:${lvl}`;
    const s = deriveSeedUint32(seedKey);
    assert.ok(Number.isInteger(s) && s >= 0 && s <= 0xffffffff, 'seed must be unsigned 32-bit int');

    const pickA = selectProviderFromSeed(seedKey);
    const pickB = selectProviderFromSeed(seedKey);
    assert.deepEqual(pickA, pickB);
    assert.equal(pickA.provider, ART_PROVIDERS[pickA.providerSeed % 3]);
    seenProviders.add(pickA.provider);

    if (pickA.provider === 'artic') {
      seenMod3RemaindersForArtic.add((pickA.imageSeed % 120) % 3);
    }
  }

  assert.equal(seenProviders.size, 3, 'all 3 museum providers should be selected across levels');
  assert.equal(
    seenMod3RemaindersForArtic.size,
    3,
    'imageSeed % 120 should reach all mod-3 residues even though 120 is divisible by 3'
  );

  assert.equal(isSafeArtworkUrl('https://www.artic.edu/artworks/123'), true);
  assert.equal(isSafeArtworkUrl('https://www.clevelandart.org/art/1958.31'), true);
  assert.equal(isSafeArtworkUrl('https://www.metmuseum.org/art/collection/search/436535'), true);
  assert.equal(isSafeArtworkUrl('javascript:alert(1)'), false);
  assert.equal(isSafeArtworkUrl('https://evil.example.com/art'), false);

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

test('invertColor cleanly inverts hex and rgb strings for art mode hint animations', () => {
  assert.equal(invertColor('#000000'), 'rgb(255, 255, 255)');
  assert.equal(invertColor('#ffffff'), 'rgb(0, 0, 0)');
  assert.equal(invertColor('#ff0000'), 'rgb(0, 255, 255)');
  assert.equal(invertColor('rgb(255, 0, 100)'), 'rgb(0, 255, 155)');
  assert.equal(invertColor('rgb(10, 20, 30)'), 'rgb(245, 235, 225)');
});

test('mosaic arrow colors shift luminance to offset surrounding background', () => {
  // Light canvas: colors shifted darker to stand out against white background
  const darkShiftFromWhite = shiftColorForLightCanvas(240, 240, 240);
  const darkMatch = darkShiftFromWhite.match(/\d+/g)?.map(Number) ?? [];
  const lightShiftLum = 0.2126 * darkMatch[0] + 0.7152 * darkMatch[1] + 0.0722 * darkMatch[2];
  assert.ok(lightShiftLum < 200, 'light canvas color must be darker than white background');

  // Dark canvas: colors shifted brighter to stand out against dark background
  const brightShiftFromDark = shiftColorForDarkCanvas(20, 20, 20);
  const brightMatch = brightShiftFromDark.match(/\d+/g)?.map(Number) ?? [];
  const darkShiftLum = 0.2126 * brightMatch[0] + 0.7152 * brightMatch[1] + 0.0722 * brightMatch[2];
  assert.ok(darkShiftLum > 25, 'dark canvas color must be brighter than black background');
});

test('buildArtworkColorsFromPixels preserves salient focal colors on boundary-crossing arrows', () => {
  const cols = 4;
  const rows = 4;
  const rgba = new Uint8ClampedArray(cols * rows * 4);
  // Neutral beige/gray background across the whole image
  for (let i = 0; i < cols * rows; i++) {
    rgba[i * 4] = 150;
    rgba[i * 4 + 1] = 148;
    rgba[i * 4 + 2] = 145;
    rgba[i * 4 + 3] = 255;
  }
  // Place a vivid crimson focal accent on the first 2 cells of a 4-cell arrow
  for (const idx of [0, 1]) {
    rgba[idx * 4] = 215;
    rgba[idx * 4 + 1] = 25;
    rgba[idx * 4 + 2] = 35;
  }

  const arrow = {
    id: '3,0',
    dir: 'right' as const,
    colorIndex: 0,
    cells: [
      { c: 0, r: 0 },
      { c: 1, r: 0 },
      { c: 2, r: 0 },
      { c: 3, r: 0 },
    ],
  };

  const { arrowColorsLight, arrowColorsDark } = buildArtworkColorsFromPixels(
    rgba,
    [arrow],
    cols,
    rows
  );

  const lightRgb = arrowColorsLight['3,0'].match(/\d+/g)?.map(Number) ?? [0, 0, 0];
  const darkRgb = arrowColorsDark['3,0'].match(/\d+/g)?.map(Number) ?? [0, 0, 0];
  assert.ok(lightRgb[0] - lightRgb[1] > 80, 'light mode arrow preserves red focal accent over neutral background');
  assert.ok(darkRgb[0] - darkRgb[1] > 80, 'dark mode arrow preserves red focal accent over neutral background');
});

test('computeFullArtBounds centers full uncropped artwork around center-cropped mosaic grid', () => {
  // Rectangular grid: origin (18, 18), size 200 x 300 (aspect 2:3)
  // Landscape image (aspect 16:9) extends horizontally while matching grid height
  const landscape = computeFullArtBounds(18, 18, 200, 300, 16 / 9);
  assert.equal(landscape.y, 18);
  assert.equal(landscape.height, 300);
  assert.ok(Math.abs(landscape.width - 300 * (16 / 9)) < 1e-6);
  assert.ok(Math.abs((landscape.x + landscape.width / 2) - (18 + 100)) < 1e-6);

  // Ultra-tall portrait image (aspect 1:3) extends vertically while matching grid width
  const portrait = computeFullArtBounds(18, 18, 200, 300, 1 / 3);
  assert.equal(portrait.x, 18);
  assert.equal(portrait.width, 200);
  assert.ok(Math.abs(portrait.height - 600) < 1e-6);
  assert.ok(Math.abs((portrait.y + portrait.height / 2) - (18 + 150)) < 1e-6);
});

test('pruneArtCacheEntries caps cached images while prioritizing in-progress boards', () => {
  const dummyArt = (id: number): ArtworkPuzzleData => ({
    id,
    title: `Art ${id}`,
    artistDisplay: 'Artist',
    dateDisplay: '2020',
    artworkUrl: `https://example.com/${id}`,
    imageUrl: `https://example.com/${id}.jpg`,
    imageAspect: 1,
    cols: 14,
    rows: 24,
    cellColors: [],
    arrowColorsLight: {},
    arrowColorsDark: {},
  });

  const entries: CachedArtEntry[] = [
    { cacheKey: 'k1', puzzleKey: 'classic:1', lastAccessedAt: 100, data: dummyArt(1) },
    { cacheKey: 'k2', puzzleKey: 'classic:2', lastAccessedAt: 500, data: dummyArt(2) },
    { cacheKey: 'k3', puzzleKey: 'twisted:1', lastAccessedAt: 200, data: dummyArt(3) },
    { cacheKey: 'k4', puzzleKey: 'classic:3', lastAccessedAt: 600, data: dummyArt(4) },
  ];

  // classic:1 and twisted:1 are in-progress (older timestamps, must still be kept over newer completed/prefetched)
  const inProgress = new Set(['classic:1', 'twisted:1']);
  const pruned = pruneArtCacheEntries(entries, inProgress, 3);

  assert.equal(pruned.length, 3);
  const keptKeys = pruned.map((e) => e.puzzleKey);
  assert.ok(keptKeys.includes('classic:1'), 'older in-progress board kept');
  assert.ok(keptKeys.includes('twisted:1'), 'in-progress board kept');
  assert.ok(keptKeys.includes('classic:3'), 'most recent non-in-progress board kept');
  assert.ok(!keptKeys.includes('classic:2'), 'older non-in-progress board evicted');
});

test('listUncachedDifficultyLevels and hasCachedPuzzleArtwork sweep cache cheaply without API calls', () => {
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const dummyEntry = (difficulty: string, level: number): CachedArtEntry => ({
    cacheKey: `${difficulty}-L${level}-v2:14x24`,
    puzzleKey: `${difficulty}:${level}`,
    lastAccessedAt: Date.now(),
    data: {
      id: level,
      title: `Art ${difficulty} ${level}`,
      artistDisplay: 'Artist',
      dateDisplay: '2020',
      artworkUrl: 'https://www.artic.edu/artworks/1',
      imageUrl: 'https://www.artic.edu/iiif/2/id/full/843,/0/default.jpg',
      imageAspect: 1,
      cols: 14,
      rows: 24,
      cellColors: [],
      arrowColorsLight: {},
      arrowColorsDark: {},
    },
  });

  const store = new Map<string, string>();
  store.set(
    'arrowway_art_cache_v1',
    JSON.stringify([dummyEntry('classic', 3), dummyEntry('twisted', 2)])
  );

  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  try {
    resetArtCacheStateForTest();
    assert.equal(hasCachedPuzzleArtwork('classic', 3), true);
    assert.equal(hasCachedPuzzleArtwork('twisted', 2), true);
    assert.equal(hasCachedPuzzleArtwork('intricate', 1), false);

    const missing = listUncachedDifficultyLevels({
      classic: 3,
      twisted: 2,
      intricate: 1,
      master: 4,
      apex: 1,
    });

    assert.deepEqual(missing, [
      { difficulty: 'intricate', level: 1 },
      { difficulty: 'master', level: 4 },
      { difficulty: 'apex', level: 1 },
    ]);
  } finally {
    resetArtCacheStateForTest();
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    }
  }
});

test('art cache persists durably in IndexedDB across full memory resets and cleans bloated legacy storage', async () => {
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const originalIndexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;

  const lsMap = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return lsMap.size;
    },
    clear: () => lsMap.clear(),
    getItem: (k: string) => lsMap.get(k) ?? null,
    key: (i: number) => Array.from(lsMap.keys())[i] ?? null,
    removeItem: (k: string) => {
      lsMap.delete(k);
    },
    setItem: (k: string, v: string) => {
      lsMap.set(k, v);
    },
  };

  // Minimal in-memory mock of IndexedDB IDBFactory to verify IDB reads/writes/deletes across reload
  const idbRows = new Map<string, CachedArtEntry>();
  const makeRequest = <T>(exec: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      req.result = exec();
      req.onsuccess?.();
    });
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    transaction: (_storeName: string, _mode: string) => {
      const tx: {
        oncomplete?: () => void;
        onerror?: () => void;
        onabort?: () => void;
        objectStore: () => unknown;
      } = {
        objectStore: () => ({
          getAll: () => makeRequest(() => Array.from(idbRows.values())),
          getAllKeys: () => makeRequest(() => Array.from(idbRows.keys())),
          put: (val: CachedArtEntry) => {
            idbRows.set(val.cacheKey, val);
          },
          delete: (k: string) => {
            idbRows.delete(k);
          },
        }),
      };
      queueMicrotask(() => {
        // Defer one extra tick after getAllKeys microtask completes puts/deletes
        queueMicrotask(() => tx.oncomplete?.());
      });
      return tx;
    },
  };
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = {
    open: () => {
      const openReq: {
        result?: unknown;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
        onblocked?: () => void;
      } = {};
      queueMicrotask(() => {
        openReq.result = fakeDb;
        openReq.onsuccess?.();
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  try {
    resetArtCacheStateForTest();
    const board = generatePuzzle('classic', 1);
    const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
    await saveCachedEntryForTest({
      cacheKey,
      puzzleKey: 'classic:1',
      lastAccessedAt: 1000,
      data: {
        id: 42,
        provider: 'cleveland',
        imageId: '42',
        title: 'Durable Painting',
        artistDisplay: 'Artist',
        dateDisplay: '1890',
        artworkUrl: 'https://www.clevelandart.org/art/42',
        imageUrl: 'https://openaccess-cdn.clevelandart.org/42_web.jpg',
        imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        imageAspect: 1.5,
        cols: board.cols,
        rows: board.rows,
        cellColors: ['rgb(10, 20, 30)'],
        arrowColorsLight: {},
        arrowColorsDark: {},
      },
    });

    assert.ok(idbRows.has(cacheKey), 'entry written to durable IndexedDB store');
    assert.ok(lsMap.has('arrowway_art_index_v1'), 'lightweight index written to localStorage');
    assert.equal(lsMap.has('arrowway_art_cache_v1'), false, 'bloated localStorage art payload not duplicated');

    // Simulate full browser reload (all JS memory wiped)
    resetArtCacheStateForTest();
    await hydratePersistedArtCache();

    const restored = getCachedPuzzleArtwork(board);
    assert.ok(restored, 'entry restored from IndexedDB after memory wipe');
    assert.equal(restored?.title, 'Durable Painting');
    assert.equal(restored?.imageDataUrl, 'data:image/jpeg;base64,/9j/4AAQ');
    assert.equal(hasCachedPuzzleArtwork('classic', 1), true);
  } finally {
    resetArtCacheStateForTest();
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    }
    if (originalIndexedDB === undefined) {
      delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    } else {
      (globalThis as { indexedDB?: IDBFactory }).indexedDB = originalIndexedDB;
    }
  }
});

test('bundled Cleveland accession numbers array builds valid openaccess CDN URLs', () => {
  assert.ok(CLEVELAND_ACCESSIONS.length >= 400, 'expected bundled on-view Cleveland accession list');
  for (const acc of CLEVELAND_ACCESSIONS) {
    assert.match(acc, /^[A-Za-z0-9._-]+$/);
  }
  assert.equal(
    buildClevelandImageUrl('1960.81'),
    'https://openaccess-cdn.clevelandart.org/1960.81/1960.81_web.jpg'
  );
  assert.equal(
    buildClevelandImageUrl('1998.78.14'),
    'https://openaccess-cdn.clevelandart.org/1998.78.14/1998.78.14_web.jpg'
  );
});

test('mapClientPointToGridCell treats entire grid cell (including inside corners) as hitbox across zoom/pan', () => {
  const cols = 10;
  const rows = 14;
  const vb = getBoardViewBox(cols, rows);
  const layout = getGridLayout(cols, rows);
  const svgRect = { left: 20, top: 60, width: vb.width, height: vb.height };

  // Check corners and edges inside cell (3, 5) at 1x zoom (viewBox matches svgRect 1:1)
  const fullVb = { x: 0, y: 0, w: vb.width, h: vb.height };
  const cellLeft = svgRect.left + layout.originX + 3 * layout.cellSize;
  const cellTop = svgRect.top + layout.originY + 5 * layout.cellSize;

  // Top-left inside corner (far from rounded L-turn stroke), center, and bottom-right corner
  assert.deepEqual(
    mapClientPointToGridCell(cellLeft + 0.05, cellTop + 0.05, svgRect, fullVb, layout.originX, layout.originY, layout.cellSize, cols, rows),
    { c: 3, r: 5 }
  );
  assert.deepEqual(
    mapClientPointToGridCell(cellLeft + layout.cellSize * 0.5, cellTop + layout.cellSize * 0.5, svgRect, fullVb, layout.originX, layout.originY, layout.cellSize, cols, rows),
    { c: 3, r: 5 }
  );
  assert.deepEqual(
    mapClientPointToGridCell(cellLeft + layout.cellSize - 0.05, cellTop + layout.cellSize - 0.05, svgRect, fullVb, layout.originX, layout.originY, layout.cellSize, cols, rows),
    { c: 3, r: 5 }
  );

  // Outer margin padding outside the grid returns null
  assert.equal(
    mapClientPointToGridCell(svgRect.left + 2, svgRect.top + 2, svgRect, fullVb, layout.originX, layout.originY, layout.cellSize, cols, rows),
    null
  );

  // Zoomed & panned viewBox (4x magnification centered around cell (7, 9))
  const zoomedVb = {
    x: layout.originX + 7 * layout.cellSize,
    y: layout.originY + 9 * layout.cellSize,
    w: vb.width / 4,
    h: vb.height / 4,
  };
  const zoomedScale = Math.min(svgRect.width / zoomedVb.w, svgRect.height / zoomedVb.h);
  const renderedW = zoomedVb.w * zoomedScale;
  const renderedH = zoomedVb.h * zoomedScale;
  const renderedLeft = svgRect.left + (svgRect.width - renderedW) / 2;
  const renderedTop = svgRect.top + (svgRect.height - renderedH) / 2;
  // Click near bottom-right corner of cell (7, 9) in zoomed viewport
  const zoomedX = renderedLeft + layout.cellSize * 0.96 * zoomedScale;
  const zoomedY = renderedTop + layout.cellSize * 0.96 * zoomedScale;
  assert.deepEqual(
    mapClientPointToGridCell(zoomedX, zoomedY, svgRect, zoomedVb, layout.originX, layout.originY, layout.cellSize, cols, rows),
    { c: 7, r: 9 }
  );
});

test('rapid sequential taps clear in-flight arrows without blocking or losing state', () => {
  const board = generatePuzzle('classic', 1);
  const solveOrder = computeSolveOrder(board.arrows, board.cols, board.rows);
  assert.ok(solveOrder.length === board.arrows.length, 'Solve order should contain all arrows');

  // Simulate fast sequential user input where taps arrive while previous arrows are in flight
  const clearedIds = new Set<string>();
  const clearedOrder: string[] = [];
  let cellMap = buildCellMap(board.arrows);

  for (const arrowId of solveOrder) {
    const arrow = board.arrows.find((a) => a.id === arrowId);
    assert.ok(arrow, `Arrow ${arrowId} must exist`);

    // Prior arrow is still "in-flight" (animating), but cellMap is updated synchronously
    const collision = findRayCollision(arrow, cellMap, board.cols, board.rows);
    assert.equal(collision, null, `Arrow ${arrowId} must not be blocked by in-flight arrows`);

    clearedIds.add(arrow.id);
    clearedOrder.push(arrow.id);
    cellMap = buildCellMap(board.arrows.filter((a) => !clearedIds.has(a.id)));
  }

  assert.equal(clearedOrder.length, board.arrows.length);
  assert.deepEqual(clearedOrder, solveOrder);
});

test('RNG stability locks canonical puzzle layouts and art seeds/colors across difficulties and levels', () => {
  const CANONICAL_SEEDS: ReadonlyArray<{
    difficulty: DifficultyId;
    level: number;
    cols: number;
    rows: number;
    arrowCount: number;
    initialFreeCount: number;
    cascadeDepth: number;
    firstArrowId: string;
    lastArrowId: string;
    layoutHash: string;
    solveHash: string;
    artSeed: number;
    provider: 'artic' | 'cleveland' | 'met';
    providerIndex: number;
    imageSeed: number;
    clevelandAccession: string | null;
    artColorsHash: string;
  }> = [
    {
      difficulty: 'classic',
      level: 1,
      cols: 14,
      rows: 24,
      arrowCount: 92,
      initialFreeCount: 31,
      cascadeDepth: 26,
      firstArrowId: '1,13',
      lastArrowId: '0,3',
      layoutHash: '67885ac6f829b4babd4213aef7817d4f17dac430f7780daf824ec47a7c3fba26',
      solveHash: '8c0b66fc9a831986cf671ea28b626fd8fdd3f31d276f56e438ebff06afaa999f',
      artSeed: 1802210007,
      provider: 'artic',
      providerIndex: 0,
      imageSeed: 2449600941,
      clevelandAccession: null,
      artColorsHash: '119a672084b5687f46c4cbd01c20858907fde6f8cd0677a598dfeeb416ca2b52',
    },
    {
      difficulty: 'classic',
      level: 7,
      cols: 14,
      rows: 24,
      arrowCount: 91,
      initialFreeCount: 28,
      cascadeDepth: 20,
      firstArrowId: '12,5',
      lastArrowId: '0,5',
      layoutHash: 'e71dffa7fe0807120a5e98b6847de10c2886a6346a10d46de7cacfa79495be9c',
      solveHash: '65e46e1fcbb1acf0696b2f0a08b324ac866c9b2985fdf66617d66988c02180b9',
      artSeed: 3312280314,
      provider: 'artic',
      providerIndex: 0,
      imageSeed: 940047418,
      clevelandAccession: null,
      artColorsHash: '178ad522ec182926eca2026ec59bdf16c815cf6fbfa44bf2207b37a4cf237bd4',
    },
    {
      difficulty: 'twisted',
      level: 2,
      cols: 20,
      rows: 34,
      arrowCount: 179,
      initialFreeCount: 39,
      cascadeDepth: 25,
      firstArrowId: '5,23',
      lastArrowId: '13,33',
      layoutHash: 'b80e25120eea36b4dba86c37f5299584e4a4301a13d6f16b7fecb7132e1c901e',
      solveHash: '4f16c8b9fb7961a88ad4c1a4f02c12e591fad6eba58b6bb12fda71f9d96d4aa6',
      artSeed: 3278050861,
      provider: 'cleveland',
      providerIndex: 1,
      imageSeed: 2829739521,
      clevelandAccession: '1980.238',
      artColorsHash: '08e6443a364757475e6dca6a0b7e1ed8375925ebc26f8b50c24a2942cd8c236d',
    },
    {
      difficulty: 'twisted',
      level: 9,
      cols: 20,
      rows: 34,
      arrowCount: 176,
      initialFreeCount: 36,
      cascadeDepth: 48,
      firstArrowId: '19,15',
      lastArrowId: '3,29',
      layoutHash: '52d4ac1acbd158d329b4bdc45a3a9beada019bcd9b6df353d4fb082c6d034b1d',
      solveHash: '88173a59c4c08ce6abca1b33bfc479b220eddc33ad95c11ae4cd83b27a967acb',
      artSeed: 55189225,
      provider: 'cleveland',
      providerIndex: 1,
      imageSeed: 4017136787,
      clevelandAccession: '1960.108',
      artColorsHash: '3c55b06e3e295ca60c2198fcc6a092c91e6a8263c121d5f6de5678bf08a7b834',
    },
    {
      difficulty: 'intricate',
      level: 3,
      cols: 28,
      rows: 48,
      arrowCount: 339,
      initialFreeCount: 69,
      cascadeDepth: 65,
      firstArrowId: '18,35',
      lastArrowId: '25,39',
      layoutHash: '1a9fdfa9ca2366ca8bd6f005696cbfaba106d4eea5dbe8f69b0a78b66734b24a',
      solveHash: 'a2e3d02ef578f7273c351adf88f9852abf1a52b2d1827a0719a7e7012950fabf',
      artSeed: 2448199977,
      provider: 'artic',
      providerIndex: 0,
      imageSeed: 531365928,
      clevelandAccession: null,
      artColorsHash: '880681f87066eb9e337b6792f85c61253f1141ab6bdc690ad47dbaa6abeb49a1',
    },
    {
      difficulty: 'master',
      level: 4,
      cols: 40,
      rows: 68,
      arrowCount: 616,
      initialFreeCount: 97,
      cascadeDepth: 144,
      firstArrowId: '35,9',
      lastArrowId: '35,67',
      layoutHash: 'e30d836cec35da5c9f00f518bee4914cf44decfd337fa7349034ae610f301494',
      solveHash: 'a080c4b037e66d030789fbf7ed32c003841e0ccc08dc1ee26bf9e1ee4f92d09e',
      artSeed: 3725386671,
      provider: 'artic',
      providerIndex: 0,
      imageSeed: 362961815,
      clevelandAccession: null,
      artColorsHash: '72a13b667bc3375c0f1cf3ffc2668e8c089ee0e13e83ceb1abfe4e25ceb15b60',
    },
    {
      difficulty: 'apex',
      level: 1,
      cols: 56,
      rows: 96,
      arrowCount: 1264,
      initialFreeCount: 151,
      cascadeDepth: 213,
      firstArrowId: '53,58',
      lastArrowId: '46,45',
      layoutHash: 'cf0b8e23a992cb79060f888270ec67e80e95c13090045c410e923fa2243a1772',
      solveHash: '38d5e1c777c45a47da1e0e57a9e7650ea6e9ccd71de028d5d752dce9a47359a2',
      artSeed: 3513942491,
      provider: 'met',
      providerIndex: 2,
      imageSeed: 287922026,
      clevelandAccession: null,
      artColorsHash: '0b1a9a3e08d187d796b8dd8ca9976972961c92e301fc3a88b09e3772d3a3b6f5',
    },
  ];

  for (const expected of CANONICAL_SEEDS) {
    const label = `${expected.difficulty}:${expected.level}`;
    const board = generatePuzzle(expected.difficulty, expected.level);

    assert.equal(board.id, `${expected.difficulty}-level-${expected.level}`, `${label} id`);
    assert.equal(board.cols, expected.cols, `${label} cols`);
    assert.equal(board.rows, expected.rows, `${label} rows`);
    assert.equal(board.arrows.length, expected.arrowCount, `${label} arrowCount`);
    assert.equal(board.initialFreeCount, expected.initialFreeCount, `${label} initialFreeCount`);
    assert.equal(board.cascadeDepth, expected.cascadeDepth, `${label} cascadeDepth`);
    assert.equal(board.arrows[0]?.id, expected.firstArrowId, `${label} firstArrowId`);
    assert.equal(
      board.arrows[board.arrows.length - 1]?.id,
      expected.lastArrowId,
      `${label} lastArrowId`
    );

    const canonicalLayout = board.arrows
      .map((a) => `${a.id}:${a.dir}:${a.cells.map((c) => `${c.c},${c.r}`).join(';')}`)
      .join('|');
    const layoutHash = createHash('sha256').update(canonicalLayout).digest('hex');
    assert.equal(layoutHash, expected.layoutHash, `${label} canonical layout hash must not drift`);

    const solveOrder = computeSolveOrder(board.arrows, board.cols, board.rows);
    const solveHash = createHash('sha256').update(solveOrder.join('|')).digest('hex');
    assert.equal(solveHash, expected.solveHash, `${label} canonical solve order hash must not drift`);

    // Canonical art provider & seed derivation + color mapping
    const seedKey = `${expected.difficulty}:level:${expected.level}`;
    assert.equal(deriveSeedUint32(seedKey), expected.artSeed, `${label} art seed`);

    const artPick = selectProviderFromSeed(seedKey);
    assert.equal(artPick.provider, expected.provider, `${label} art provider`);
    assert.equal(artPick.providerIndex, expected.providerIndex, `${label} art providerIndex`);
    assert.equal(artPick.providerSeed, expected.artSeed, `${label} art providerSeed`);
    assert.equal(artPick.imageSeed, expected.imageSeed, `${label} art imageSeed`);

    if (expected.clevelandAccession !== null) {
      const accession = CLEVELAND_ACCESSIONS[artPick.imageSeed % CLEVELAND_ACCESSIONS.length];
      assert.equal(accession, expected.clevelandAccession, `${label} Cleveland accession`);
      assert.equal(
        buildClevelandImageUrl(accession),
        `https://openaccess-cdn.clevelandart.org/${expected.clevelandAccession}/${expected.clevelandAccession}_web.jpg`
      );
    }

    const rgba = new Uint8ClampedArray(board.cols * board.rows * 4);
    for (let i = 0; i < board.cols * board.rows; i++) {
      rgba[i * 4] = (i * 37 + expected.level * 19) % 256;
      rgba[i * 4 + 1] = (i * 73 + expected.level * 41) % 256;
      rgba[i * 4 + 2] = (i * 113 + expected.level * 67) % 256;
      rgba[i * 4 + 3] = 255;
    }
    const colors = buildArtworkColorsFromPixels(rgba, board.arrows, board.cols, board.rows);
    const colorCanonical = JSON.stringify({
      cellSample: [
        colors.cellColors[0],
        colors.cellColors[Math.floor(colors.cellColors.length / 2)],
        colors.cellColors[colors.cellColors.length - 1],
      ],
      light: board.arrows.map((a) => `${a.id}=${colors.arrowColorsLight[a.id]}`),
      dark: board.arrows.map((a) => `${a.id}=${colors.arrowColorsDark[a.id]}`),
    });
    const artColorsHash = createHash('sha256').update(colorCanonical).digest('hex');
    assert.equal(artColorsHash, expected.artColorsHash, `${label} canonical art colors hash must not drift`);
  }
});

test('settings and progress migrate cleanly from legacy versions and persist across saves', () => {
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();

  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  try {
    // 1. Legacy v1 payload migration (hideTimer/hideErrors/darkMode, legacy bestTimeMs, activeSave, savesByDifficulty)
    const legacyPayload = {
      difficulty: 'twisted',
      livesEnabled: false,
      hideTimer: true,
      hideErrors: false,
      soundEnabled: false,
      darkMode: true,
      artMode: true,
      streak: 6,
      statsByDifficulty: {
        classic: {
          lastCompletedLevel: 4,
          solvedCount: 4,
          bestTimeMs: 42150,
          perfectCount: 2,
        },
        twisted: {
          lastCompletedLevel: 2,
          solvedCount: 2,
          bestTimeMs: 91200,
          perfectCount: 1,
        },
      },
      savesByDifficulty: {
        intricate: {
          difficulty: 'intricate',
          level: 2,
          clearedOrder: ['4,5', '8,9'],
          mistakes: 1,
          hintsUsed: 0,
          livesRemaining: 2,
          elapsedMs: 18400,
        },
      },
      activeSave: {
        difficulty: 'twisted',
        level: 3,
        clearedOrder: ['1,2', '3,4', '5,6'],
        mistakes: 0,
        hintsUsed: 1,
        livesRemaining: 3,
        elapsedMs: 25300,
      },
    };
    store.set(STORAGE_KEY, JSON.stringify(legacyPayload));

    const migrated = loadPreferences();
    assert.equal(migrated.difficulty, 'twisted');
    assert.equal(migrated.showTimer, false);
    assert.equal(migrated.showErrors, true);
    assert.equal(migrated.soundEnabled, false);
    assert.equal(migrated.themeMode, 'dark');
    assert.equal(migrated.artMode, true);
    assert.equal(migrated.streak, 6);

    // Legacy bestTimeMs migrates into bestTimeLivesOffMs while keeping bestTimeLivesOnMs null
    assert.equal(migrated.statsByDifficulty.classic.lastCompletedLevel, 4);
    assert.equal(migrated.statsByDifficulty.classic.bestTimeLivesOffMs, 42150);
    assert.equal(migrated.statsByDifficulty.classic.bestTimeLivesOnMs, null);
    assert.equal(migrated.statsByDifficulty.twisted.bestTimeLivesOffMs, 91200);

    // Legacy activeSave + savesByDifficulty migrate into savesByPuzzle and currentLevelByDifficulty
    assert.equal(migrated.currentLevelByDifficulty.classic, 5);
    assert.equal(migrated.currentLevelByDifficulty.twisted, 3);
    assert.equal(migrated.currentLevelByDifficulty.intricate, 2);
    assert.deepEqual(migrated.savesByPuzzle[getPuzzleKey('twisted', 3)]?.clearedOrder, ['1,2', '3,4', '5,6']);
    assert.deepEqual(migrated.savesByPuzzle[getPuzzleKey('intricate', 2)]?.clearedOrder, ['4,5', '8,9']);

    // Idempotent round-trip save -> reload preserves migrated state
    assert.equal(savePreferences(migrated), true);
    const reloadedMigrated = loadPreferences();
    assert.deepEqual(reloadedMigrated, migrated);

    // 2. Current v2 round-trip with differentiated Lives-Off/On best times, puzzleBestTimes, and Lives-On-only isolation
    const stats = createEmptyStats();
    stats.classic = {
      lastCompletedLevel: 5,
      solvedCount: 6,
      bestTimeMs: 31200,
      bestTimeLivesOffMs: 31200,
      bestTimeLivesOnMs: 38900,
      perfectCount: 3,
    };
    stats.master = {
      lastCompletedLevel: 1,
      solvedCount: 1,
      bestTimeMs: 145000,
      bestTimeLivesOffMs: null,
      bestTimeLivesOnMs: 145000,
      perfectCount: 1,
    };

    const v2Prefs: SavedPreferences = {
      difficulty: 'master',
      livesEnabled: true,
      showTimer: true,
      showErrors: false,
      soundEnabled: true,
      themeMode: 'light',
      artMode: true,
      streak: 11,
      statsByDifficulty: stats,
      currentLevelByDifficulty: {
        classic: 6,
        twisted: 1,
        intricate: 1,
        master: 2,
        apex: 1,
      },
      savesByPuzzle: {
        'classic:6': {
          difficulty: 'classic',
          level: 6,
          clearedOrder: ['2,2'],
          mistakes: 0,
          hintsUsed: 0,
          livesRemaining: 3,
          elapsedMs: 4100,
        },
      },
      puzzleBestTimes: {
        'classic:1': { bestTimeOffMs: 31200, bestTimeOnMs: 38900 },
        'master:1': { bestTimeOffMs: null, bestTimeOnMs: 145000 },
      },
    };

    assert.equal(savePreferences(v2Prefs), true);
    const reloadedV2 = loadPreferences();
    assert.deepEqual(reloadedV2, v2Prefs);
    assert.equal(
      reloadedV2.statsByDifficulty.master.bestTimeLivesOffMs,
      null,
      'Lives-On best time must not leak into bestTimeLivesOffMs across reload'
    );
    assert.equal(reloadedV2.statsByDifficulty.master.bestTimeLivesOnMs, 145000);

    // 3. Corrupt JSON fallback safety
    store.set(STORAGE_KEY, '{corrupt json');
    const fallback = loadPreferences();
    assert.equal(fallback.difficulty, 'classic');
    assert.equal(fallback.streak, 0);
    assert.deepEqual(fallback.savesByPuzzle, {});
  } finally {
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
    }
  }
});

test('mosaic canvas snaps adjacent cell edges contiguously with zero gaps or overlaps at all zoom levels', () => {
  const cols = 56;
  const rows = 96;
  const vb = getBoardViewBox(cols, rows);
  const layout = getGridLayout(cols, rows);
  const cssW = 358.33;
  const cssH = 612.75;
  const dpr = 3;
  const canvasW = Math.round(cssW * dpr);
  const canvasH = Math.round(cssH * dpr);

  const zoomScales = [0.27, 1.0, 1.4, 2.5, 3.3, 8.0, 32.0];
  for (const zoom of zoomScales) {
    const viewBox = {
      x: 42.17 / zoom,
      y: 78.93 / zoom,
      w: vb.width / zoom,
      h: vb.height / zoom,
    };
    const proj = computeMosaicViewportProjection(canvasW, canvasH, cssW, cssH, viewBox);
    assert.ok(proj, `projection valid at ${zoom}x`);

    const colEdges = computeMosaicAxisPixelEdges(
      layout.originX,
      layout.cellSize,
      cols,
      viewBox.x,
      proj.scaleX,
      proj.offsetX
    );
    const rowEdges = computeMosaicAxisPixelEdges(
      layout.originY,
      layout.cellSize,
      rows,
      viewBox.y,
      proj.scaleY,
      proj.offsetY
    );

    assert.equal(colEdges.length, cols + 1);
    assert.equal(rowEdges.length, rows + 1);

    let totalW = 0;
    for (let c = 0; c < cols; c++) {
      const w = colEdges[c + 1] - colEdges[c];
      assert.ok(w > 0, `col ${c} width must be > 0 at ${zoom}x`);
      assert.equal(colEdges[c] + w, colEdges[c + 1], 'no gap or overlap between adjacent columns');
      totalW += w;
    }
    assert.equal(totalW, colEdges[cols] - colEdges[0]);

    let totalH = 0;
    for (let r = 0; r < rows; r++) {
      const h = rowEdges[r + 1] - rowEdges[r];
      assert.ok(h > 0, `row ${r} height must be > 0 at ${zoom}x`);
      assert.equal(rowEdges[r] + h, rowEdges[r + 1], 'no gap or overlap between adjacent rows');
      totalH += h;
    }
    assert.equal(totalH, rowEdges[rows] - rowEdges[0]);
  }
});

test('drawMosaicCellsToCanvas emits integer rects, respects alpha, and culls offscreen cells', () => {
  const filled: Array<{ x: number; y: number; w: number; h: number; fill: string; alpha: number }> = [];
  let cleared = false;
  const mockCtx = {
    globalAlpha: 1,
    fillStyle: '#000000',
    clearRect: () => {
      cleared = true;
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      filled.push({
        x,
        y,
        w,
        h,
        fill: String(mockCtx.fillStyle),
        alpha: mockCtx.globalAlpha,
      });
    },
  } as unknown as CanvasRenderingContext2D;

  const cols = 14;
  const rows = 24;
  const vb = getBoardViewBox(cols, rows);
  const layout = getGridLayout(cols, rows);

  // Zoomed into top-left corner so bottom-right cell is offscreen
  const zoomedVb = { x: 0, y: 0, w: vb.width / 3, h: vb.height / 3 };

  drawMosaicCellsToCanvas(
    mockCtx,
    900,
    1500,
    300,
    500,
    zoomedVb,
    layout.originX,
    layout.originY,
    layout.cellSize,
    cols,
    rows,
    [
      { c: 0, r: 0, fill: 'rgb(100, 50, 25)', alpha: 1 },
      { c: 1, r: 0, fill: 'rgb(110, 55, 30)', alpha: 0.5 },
      { c: 2, r: 0, fill: 'rgb(120, 60, 35)', alpha: 0 },
      { c: 13, r: 23, fill: 'rgb(200, 10, 10)', alpha: 1 },
    ]
  );

  assert.equal(cleared, true);
  assert.equal(filled.length, 2, 'zero-alpha and offscreen cells should be skipped');
  assert.equal(filled[0].x + filled[0].w, filled[1].x, 'adjacent drawn cells share exact edge');
  assert.equal(filled[0].alpha, 1);
  assert.equal(filled[1].alpha, 0.5);
  assert.equal(mockCtx.globalAlpha, 1, 'globalAlpha resets to 1 after drawing');
  for (const rect of filled) {
    assert.ok(Number.isInteger(rect.x) && Number.isInteger(rect.y));
    assert.ok(Number.isInteger(rect.w) && Number.isInteger(rect.h));
  }
});

function installArtFetchAndDomMocks(options?: {
  failClevelandImages?: boolean;
  failArticRequests?: boolean;
  idbDelayMs?: number;
  onImageLoadUrl?: (url: string) => void;
}) {
  const globals = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
    localStorage?: Storage;
    indexedDB?: IDBFactory;
    Image?: unknown;
    fetch?: typeof fetch;
  };
  const originals = {
    window: globals.window,
    document: globals.document,
    localStorage: globals.localStorage,
    indexedDB: globals.indexedDB,
    Image: globals.Image,
    fetch: globals.fetch,
  };

  const lsMap = new Map<string, string>();
  const idbRows = new Map<string, CachedArtEntry>();
  const fetchLog: string[] = [];
  const idbDelayMs = options?.idbDelayMs ?? 0;

  const schedule = (fn: () => void) => {
    if (idbDelayMs > 0) {
      setTimeout(fn, idbDelayMs);
    } else {
      queueMicrotask(fn);
    }
  };

  globals.window = globalThis;
  globals.localStorage = {
    get length() {
      return lsMap.size;
    },
    clear: () => lsMap.clear(),
    getItem: (k: string) => lsMap.get(k) ?? null,
    key: (i: number) => Array.from(lsMap.keys())[i] ?? null,
    removeItem: (k: string) => {
      lsMap.delete(k);
    },
    setItem: (k: string, v: string) => {
      lsMap.set(k, v);
    },
  };

  const makeRequest = <T>(exec: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    schedule(() => {
      req.result = exec();
      req.onsuccess?.();
    });
    return req;
  };

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    transaction: () => {
      const tx: {
        oncomplete?: () => void;
        onerror?: () => void;
        onabort?: () => void;
        objectStore: () => unknown;
      } = {
        objectStore: () => ({
          getAll: () => makeRequest(() => Array.from(idbRows.values())),
          getAllKeys: () => makeRequest(() => Array.from(idbRows.keys())),
          put: (val: CachedArtEntry) => {
            idbRows.set(val.cacheKey, val);
          },
          delete: (k: string) => {
            idbRows.delete(k);
          },
        }),
      };
      schedule(() => {
        schedule(() => tx.oncomplete?.());
      });
      return tx;
    },
  };

  globals.indexedDB = {
    open: () => {
      const openReq: {
        result?: unknown;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
        onblocked?: () => void;
      } = {};
      schedule(() => {
        openReq.result = fakeDb;
        openReq.onsuccess?.();
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  globals.document = {
    createElement: (tag: string) => {
      assert.equal(tag, 'canvas');
      let width = 100;
      let height = 100;
      return {
        get width() {
          return width;
        },
        set width(v: number) {
          width = v;
        },
        get height() {
          return height;
        },
        set height(v: number) {
          height = v;
        },
        getContext: () => ({
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
          drawImage: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let i = 0; i < w * h; i++) {
              data[i * 4] = (i * 19 + 40) % 256;
              data[i * 4 + 1] = (i * 43 + 70) % 256;
              data[i * 4 + 2] = (i * 89 + 110) % 256;
              data[i * 4 + 3] = 255;
            }
            return { data };
          },
        }),
        toDataURL: () => 'data:image/jpeg;base64,/9j/mockedArtPayload',
      };
    },
  };

  globals.Image = class MockImage {
    crossOrigin = '';
    referrerPolicy = '';
    decoding = '';
    naturalWidth = 800;
    naturalHeight = 1000;
    width = 800;
    height = 1000;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private _src = '';

    get src() {
      return this._src;
    }

    set src(url: string) {
      this._src = url;
      if (!url) return;
      options?.onImageLoadUrl?.(url);
      queueMicrotask(() => {
        if (options?.failClevelandImages && url.includes('openaccess-cdn.clevelandart.org')) {
          this.onerror?.();
          return;
        }
        this.onload?.();
      });
    }
  };

  globals.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    fetchLog.push(url);

    if (url.includes('api.artic.edu')) {
      if (options?.failArticRequests) {
        return new Response(JSON.stringify({ error: 'Artic unavailable' }), { status: 500 });
      }
      const parsed = new URL(url);
      const page = Number(parsed.searchParams.get('page') ?? '1');
      return new Response(
        JSON.stringify({
          pagination: { total: 500 },
          data: [
            {
              id: 1000 + page,
              title: `Artic Painting ${page}`,
              artist_display: 'Artic Painter',
              date_display: '1888',
              image_id: `artic-img-${page}`,
            },
          ],
          config: {
            iiif_url: 'https://www.artic.edu/iiif/2',
            website_url: 'https://www.artic.edu',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('openaccess-api.clevelandart.org')) {
      return new Response(
        JSON.stringify({
          data: {
            id: 5500,
            title: 'Cleveland Work',
            creators: [{ description: 'Cleveland Painter' }],
            creation_date: '1895',
            url: 'https://www.clevelandart.org/art/5500',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('collectionapi.metmuseum.org/public/collection/v1.1/search')) {
      return new Response(
        JSON.stringify({
          total: 200,
          objectIDs: Array.from({ length: 200 }, (_, i) => 430000 + i),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.includes('collectionapi.metmuseum.org/public/collection/v1/objects/')) {
      const id = Number(url.split('/').pop() ?? '430001');
      return new Response(
        JSON.stringify({
          objectID: id,
          isPublicDomain: true,
          title: `Met Painting ${id}`,
          artistDisplayName: 'Met Painter',
          objectDate: '1902',
          objectURL: `https://www.metmuseum.org/art/collection/search/${id}`,
          primaryImageSmall: `https://images.metmuseum.org/CRDImages/ep/web-large/${id}.jpg`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  return {
    lsMap,
    idbRows,
    fetchLog,
    restore: () => {
      resetArtCacheStateForTest();
      const entries = Object.entries(originals) as Array<[keyof typeof originals, unknown]>;
      for (const [key, val] of entries) {
        if (val === undefined) {
          delete globals[key];
        } else {
          (globals as Record<string, unknown>)[key] = val;
        }
      }
    },
  };
}

test('prefetchCurrentLevelsArt downloads all 5 difficulties with provider fallback and restores durably from IndexedDB', async () => {
  resetArtCacheStateForTest();
  // Seeded provider for master:1 is cleveland; failing Cleveland CDN CORS exercises real-world fallback to met.
  const env = installArtFetchAndDomMocks({ failClevelandImages: true });

  try {
    const levels = { classic: 1, twisted: 1, intricate: 1, master: 1, apex: 1 };
    await prefetchCurrentLevelsArt(levels, 'classic');

    for (const diff of DIFFICULTY_ORDER) {
      const board = generatePuzzle(diff, 1);
      const art = getCachedPuzzleArtwork(board);
      assert.ok(art, `expected ${diff} level 1 artwork to be prefetched in cache`);
      assert.equal(art.cols, board.cols);
      assert.equal(art.rows, board.rows);
      assert.equal(art.cellColors.length, board.cols * board.rows);
      assert.equal(hasCachedPuzzleArtwork(diff, 1), true);
    }

    const masterArt = getCachedPuzzleArtwork(generatePuzzle('master', 1));
    assert.equal(masterArt?.provider, 'met', 'master:1 should fall back to Met when Cleveland CDN fails CORS');
    assert.deepEqual(listUncachedDifficultyLevels(levels), []);
    assert.equal(env.idbRows.size, 5, 'all 5 difficulty artworks saved in IndexedDB');

    // Simulate full app reload: clear memory caches, hydrate asynchronously, verify 0 network calls on switch
    const fetchesBeforeReload = env.fetchLog.length;
    resetArtCacheStateForTest();
    assert.equal(isArtCacheHydrated(), false);

    await hydratePersistedArtCache();
    assert.equal(isArtCacheHydrated(), true);
    assert.deepEqual(listUncachedDifficultyLevels(levels), []);

    for (const diff of DIFFICULTY_ORDER) {
      const board = generatePuzzle(diff, 1);
      assert.ok(getCachedPuzzleArtwork(board), `${diff}:1 restored synchronously after IndexedDB hydration`);
    }

    await prefetchCurrentLevelsArt(levels, 'master');
    assert.equal(env.fetchLog.length, fetchesBeforeReload, 're-running prefetch when cached issues zero fetches');
  } finally {
    env.restore();
  }
});

test('concurrent background prefetch and foreground art loads do not overwrite cached IndexedDB entries', async () => {
  resetArtCacheStateForTest();
  const env = installArtFetchAndDomMocks({ failClevelandImages: true, idbDelayMs: 8 });

  try {
    const levels = { classic: 1, twisted: 1, intricate: 1, master: 1, apex: 1 };
    const classic1 = generatePuzzle('classic', 1);

    await Promise.all([
      loadPuzzleArtwork(classic1),
      prefetchPuzzleArtwork('classic', 2),
      prefetchCurrentLevelsArt(levels, 'classic'),
    ]);

    for (const diff of DIFFICULTY_ORDER) {
      const board = generatePuzzle(diff, 1);
      assert.ok(getCachedPuzzleArtwork(board), `${diff}:1 survived concurrent cache writes`);
    }
    assert.ok(getCachedPuzzleArtwork(generatePuzzle('classic', 2)), 'classic:2 survived concurrent cache writes');
    assert.equal(env.idbRows.size, 6, 'all 6 concurrent artworks persisted in IndexedDB without overwrites');

    resetArtCacheStateForTest();
    await hydratePersistedArtCache();
    for (const diff of DIFFICULTY_ORDER) {
      assert.ok(getCachedPuzzleArtwork(generatePuzzle(diff, 1)), `${diff}:1 persisted across reload`);
    }
    assert.ok(getCachedPuzzleArtwork(generatePuzzle('classic', 2)), 'classic:2 persisted across reload');
  } finally {
    env.restore();
  }
});

test('loadPuzzleArtwork recovers from failed primary provider HTTP errors by falling back to the next museum', async () => {
  resetArtCacheStateForTest();
  // classic:1 selects artic as primary; fail Artic HTTP requests so it falls back to Cleveland
  const env = installArtFetchAndDomMocks({ failArticRequests: true, failClevelandImages: false });

  try {
    const classic1 = generatePuzzle('classic', 1);
    const art = await loadPuzzleArtwork(classic1);
    assert.equal(art.provider, 'cleveland');
    assert.ok(getCachedPuzzleArtwork(classic1), 'fallback artwork is cached cleanly');
  } finally {
    env.restore();
  }
});

test('background prefetch waits for active foreground artwork load and cache-busts Met CORS URLs', async () => {
  resetArtCacheStateForTest();
  const loadedImageUrls: string[] = [];
  const env = installArtFetchAndDomMocks({
    failClevelandImages: true,
    onImageLoadUrl: (url) => loadedImageUrls.push(url),
  });
  const globals = globalThis as unknown as {
    fetch: typeof fetch;
  };
  const baseFetch = globals.fetch;

  let releaseForegroundFetch!: () => void;
  const foregroundHold = new Promise<void>((resolve) => {
    releaseForegroundFetch = resolve;
  });
  let foregroundHeld = false;

  globals.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('api.artic.edu') && !foregroundHeld) {
      foregroundHeld = true;
      await foregroundHold;
    }
    return baseFetch(input, init);
  }) as typeof fetch;

  try {
    const classic1 = generatePuzzle('classic', 1);
    const fgPromise = loadPuzzleArtwork(classic1);
    const bgPromise = prefetchCurrentLevelsArt(
      { classic: 1, twisted: 1, intricate: 1, master: 1, apex: 1 },
      'classic'
    );

    // Give microtasks/timers time to verify background sweep yields to active foreground load
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      loadedImageUrls.some((u) => u.includes('metmuseum.org')),
      false,
      'background Met prefetch must wait until foreground artwork request completes'
    );

    releaseForegroundFetch();
    await Promise.all([fgPromise, bgPromise]);

    const metImageUrls = loadedImageUrls.filter((u) => u.includes('images.metmuseum.org'));
    assert.ok(metImageUrls.length >= 1, 'expected Met images to load for twisted/master/apex');
    for (const url of metImageUrls) {
      const corsParam = new URL(url).searchParams.get('cors');
      assert.ok(corsParam && corsParam !== '1', `expected cache-busted Met ?cors= token, got ${url}`);
    }
  } finally {
    env.restore();
  }
});

test('drawMosaicGridToCanvas culls offscreen cells, coalesces contiguous runs, and matches cell-by-cell output', () => {
  const cols = 14;
  const rows = 24;
  const vb = getBoardViewBox(cols, rows);
  const layout = getGridLayout(cols, rows);
  const fills: (string | null)[] = new Array(cols * rows).fill(null);
  const alphas = new Float32Array(cols * rows).fill(1);
  const entries: { c: number; r: number; fill: string; alpha: number }[] = [];

  for (let c = 0; c <= 3; c++) {
    fills[1 * cols + c] = 'rgb(40, 80, 120)';
    entries.push({ c, r: 1, fill: 'rgb(40, 80, 120)', alpha: 1 });
  }
  fills[2 * cols + 0] = 'rgb(200, 100, 50)';
  alphas[2 * cols + 0] = 0.5;
  entries.push({ c: 0, r: 2, fill: 'rgb(200, 100, 50)', alpha: 0.5 });

  fills[23 * cols + 13] = 'rgb(255, 0, 0)';
  entries.push({ c: 13, r: 23, fill: 'rgb(255, 0, 0)', alpha: 1 });

  const captureDraw = (useGrid: boolean, curVb: { x: number; y: number; w: number; h: number }) => {
    const rects: Array<{ x: number; y: number; w: number; h: number; fill: string; alpha: number }> = [];
    const ctx = {
      globalAlpha: 1,
      fillStyle: '#000',
      clearRect: () => {},
      fillRect: (x: number, y: number, w: number, h: number) => {
        rects.push({ x, y, w, h, fill: String(ctx.fillStyle), alpha: ctx.globalAlpha });
      },
    } as unknown as CanvasRenderingContext2D;
    if (useGrid) {
      drawMosaicGridToCanvas(
        ctx,
        900,
        1500,
        300,
        500,
        curVb,
        layout.originX,
        layout.originY,
        layout.cellSize,
        cols,
        rows,
        fills,
        alphas,
        true,
        createMosaicCanvasScratch(cols, rows)
      );
    } else {
      drawMosaicCellsToCanvas(
        ctx,
        900,
        1500,
        300,
        500,
        curVb,
        layout.originX,
        layout.originY,
        layout.cellSize,
        cols,
        rows,
        entries
      );
    }
    return rects;
  };

  const zoomedVb = { x: 0, y: 0, w: vb.width / 2.5, h: vb.height / 2.5 };
  const gridRects = captureDraw(true, zoomedVb);
  const cellRects = captureDraw(false, zoomedVb);

  assert.equal(gridRects.length, 2, 'coalesces 4 identical contiguous horizontal cells + 1 fading cell');
  assert.equal(gridRects[0].x, cellRects[0].x);
  assert.equal(gridRects[0].x + gridRects[0].w, cellRects[3].x + cellRects[3].w);
  assert.equal(gridRects[0].y, cellRects[0].y);
  assert.equal(gridRects[0].h, cellRects[0].h);
  assert.equal(gridRects[1].fill, 'rgb(200, 100, 50)');
  assert.equal(gridRects[1].alpha, 0.5);
});

test('incremental cellMap deletion matches full buildCellMap across full Apex solve sequence', () => {
  const board = generatePuzzle('apex', 1);
  assert.equal(hasCachedGeneratedBoard('apex', 1), true);
  cacheGeneratedBoard(board);
  assert.equal(hasCachedGeneratedBoard('apex', 1), true);

  const solveOrder = computeSolveOrder(board.arrows, board.cols, board.rows);
  const byId = new Map(board.arrows.map((a) => [a.id, a]));
  const incrementalMap = buildCellMap(board.arrows);
  const cleared = new Set<string>();

  for (let i = 0; i < solveOrder.length; i++) {
    const id = solveOrder[i];
    const arrow = byId.get(id)!;
    assert.equal(findRayCollision(arrow, incrementalMap, board.cols, board.rows), null);
    cleared.add(id);
    for (const cell of arrow.cells) {
      incrementalMap.delete(cell.r * 128 + cell.c);
    }
    if (i % 200 === 0 || i === solveOrder.length - 1) {
      const rebuilt = buildCellMap(board.arrows.filter((a) => !cleared.has(a.id)));
      assert.equal(incrementalMap.size, rebuilt.size);
    }
  }
  assert.equal(incrementalMap.size, 0);
});

test('Chicago artwork loads for secret debug menu and puzzles with durable cache and image candidates', async () => {
  resetArtCacheStateForTest();
  const loadedImageUrls: string[] = [];
  const env = installArtFetchAndDomMocks({
    onImageLoadUrl: (url) => loadedImageUrls.push(url),
  });

  try {
    // 1. Secret debug menu: random Chicago artwork fetch
    const secretResult = await fetchRandomProviderArtwork('artic');
    assert.equal(secretResult.provider, 'artic');
    assert.ok(secretResult.totalAvailable > 0);
    assert.ok(secretResult.imageId.length > 0);
    assert.ok(secretResult.imageUrl.includes('www.artic.edu/iiif/2/'));
    assert.ok(secretResult.corsImageUrl.includes('www.artic.edu/iiif/2/'));
    assert.ok(secretResult.title.length > 0);
    assert.ok(isSafeArtworkUrl(secretResult.artworkUrl));

    // 2. Puzzle loading: classic:1 (Nice Level 1) selects Chicago canonically
    const classic1 = generatePuzzle('classic', 1);
    const art = await loadPuzzleArtwork(classic1);
    assert.equal(art.provider, 'artic');
    assert.equal(art.cols, 14);
    assert.equal(art.rows, 24);
    assert.equal(art.cellColors.length, 14 * 24);
    assert.ok(art.imageUrl.includes('www.artic.edu/iiif/2/'));
    assert.ok(Object.keys(art.arrowColorsLight).length > 0);
    assert.ok(Object.keys(art.arrowColorsDark).length > 0);

    // Verify image was loaded with anonymous CORS and cached in IndexedDB
    assert.ok(loadedImageUrls.some((u) => u.includes('artic.edu/iiif/2')));
    assert.ok(getCachedPuzzleArtwork(classic1), 'Chicago artwork should be in memory cache');
    assert.ok(env.idbRows.size >= 1, 'Chicago artwork should be in IndexedDB');
  } finally {
    env.restore();
  }
});

test('Chicago pagination heals stale legacy totals (>650) and out-of-bounds page requests', async () => {
  resetArtCacheStateForTest();
  const env = installArtFetchAndDomMocks();

  try {
    // Simulate legacy storage containing stale total 1945 from prior version
    env.lsMap.set('arrowway_art_totals_v4', JSON.stringify({ artic: 1945, cleveland: 486, met: 76 }));
    env.lsMap.set('arrowway_art_totals_v5', JSON.stringify({ artic: 1945, cleveland: 486, met: 76 }));

    // Calling fetchRandomProviderArtwork should not throw or fail; it should sanitize the total and succeed
    const res = await fetchRandomProviderArtwork('artic');
    assert.equal(res.provider, 'artic');
    assert.ok(res.totalAvailable <= 650, 'total count should be refreshed from live API, ignoring >650 legacy value');
    assert.ok(res.imageId.length > 0);

    // Puzzle classic:1 (Nice Level 1) also loads cleanly despite legacy storage
    const classic1 = generatePuzzle('classic', 1);
    const art = await loadPuzzleArtwork(classic1);
    assert.equal(art.provider, 'artic');
    assert.ok(art.cellColors.length === 14 * 24);
  } finally {
    env.restore();
  }
});

test('per-level seed, PRNG, and artwork selection are deterministic across private and cached browser sessions', async () => {
  const origRandom = Math.random;
  const origDateNow = Date.now;
  let tick = 0;

  try {
    // Scramble Math.random and Date.now to verify zero hidden dependence in seeds or PRNG
    Math.random = () => {
      tick = (tick + 1) % 97;
      return (tick + 0.37) / 100;
    };
    Date.now = () => 1700000000000 + (++tick) * 12345;

    const baselineSeeds = new Map<string, ReturnType<typeof selectProviderFromSeed>>();
    for (const diff of DIFFICULTY_ORDER) {
      for (let lvl = 1; lvl <= 10; lvl++) {
        const key = `${diff}:level:${lvl}`;
        baselineSeeds.set(key, selectProviderFromSeed(key));
      }
    }

    // Recompute under different scrambled Math.random/Date.now states and reversed order
    for (const diff of [...DIFFICULTY_ORDER].reverse()) {
      for (let lvl = 10; lvl >= 1; lvl--) {
        const key = `${diff}:level:${lvl}`;
        assert.deepEqual(selectProviderFromSeed(key), baselineSeeds.get(key));
      }
    }

    // Compare private session (empty localStorage) vs existing browser with stale localStorage totals
    resetArtCacheStateForTest();
    const privateEnv = installArtFetchAndDomMocks({ failClevelandImages: true });
    const privateArtIds: Record<string, string> = {};
    try {
      for (const diff of DIFFICULTY_ORDER) {
        const art = await loadPuzzleArtwork(generatePuzzle(diff, 1));
        privateArtIds[diff] = `${art.provider}:${art.id}`;
      }
    } finally {
      privateEnv.restore();
    }

    resetArtCacheStateForTest();
    const cachedEnv = installArtFetchAndDomMocks({ failClevelandImages: true });
    try {
      // Seed stale totals (e.g., artic: 417 instead of mock live 500, met dept1/dept11 stale)
      cachedEnv.lsMap.set('arrowway_art_totals_v5', JSON.stringify({ artic: 417, cleveland: 486, met: 150 }));
      cachedEnv.lsMap.set(
        'arrowway_met_dept_totals_v1',
        JSON.stringify({ total: 150, dept1Total: 50, dept11Total: 100 })
      );

      for (const diff of DIFFICULTY_ORDER) {
        const art = await loadPuzzleArtwork(generatePuzzle(diff, 1));
        assert.equal(
          `${art.provider}:${art.id}`,
          privateArtIds[diff],
          `${diff}:1 must select identical artwork regardless of stale localStorage totals`
        );
      }
    } finally {
      cachedEnv.restore();
    }
  } finally {
    Math.random = origRandom;
    Date.now = origDateNow;
  }
});

test('SoundEngine recovers cleanly from PWA interrupted, wedged, and closed AudioContexts', async () => {
  const globals = globalThis as unknown as {
    window?: {
      AudioContext?: unknown;
      addEventListener?: (...args: unknown[]) => void;
    };
  };
  const origWindow = globals.window;

  const createdContexts: Array<{
    state: string;
    oscStarts: number;
    resumeCalls: number;
    closed: boolean;
    failResume?: boolean;
    onstatechange: (() => void) | null;
  }> = [];

  let nextContextShouldFailResume = false;

  class FakeAudioContext {
    state: string = 'suspended';
    currentTime = 1.0;
    destination = {};
    onstatechange: (() => void) | null = null;
    oscStarts = 0;
    resumeCalls = 0;
    closed = false;
    failResume = nextContextShouldFailResume;

    constructor() {
      createdContexts.push(this);
    }

    async resume() {
      this.resumeCalls++;
      if (this.failResume) {
        return;
      }
      this.state = 'running';
      this.onstatechange?.();
    }

    async close() {
      this.closed = true;
      this.state = 'closed';
      this.onstatechange?.();
    }

    createBuffer() {
      return {};
    }

    createBufferSource() {
      return {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {},
      };
    }

    createOscillator() {
      const ctxRef = this;
      return {
        type: 'sine',
        onended: null as (() => void) | null,
        frequency: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
        start() {
          if (ctxRef.state === 'closed') {
            throw new Error('Cannot start on closed AudioContext');
          }
          ctxRef.oscStarts++;
        },
        stop() {},
      };
    }

    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
      };
    }
  }

  globals.window = {
    AudioContext: FakeAudioContext,
    addEventListener: () => {},
  };

  try {
    const engine = new SoundEngine();
    engine.setEnabled(true);

    // 1. First tap resumes suspended context and plays oscillator
    engine.playEscape(0);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(createdContexts.length, 1);
    assert.equal(createdContexts[0].resumeCalls, 1);
    assert.equal(createdContexts[0].oscStarts, 1);

    // 2. Simulate iOS PWA backgrounding setting AudioContext.state to 'interrupted'
    createdContexts[0].state = 'interrupted';
    createdContexts[0].onstatechange?.();
    engine.playBlockedError();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(createdContexts[0].resumeCalls, 2, 'must resume interrupted AudioContext');
    assert.equal(createdContexts[0].oscStarts, 3, 'both blocked error oscillators should play once resumed');

    // 3. Simulate wedged AudioContext in 'interrupted' where resume() fails to transition to running
    createdContexts[0].state = 'interrupted';
    createdContexts[0].failResume = true;
    nextContextShouldFailResume = false;
    engine.playEscape(1);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(createdContexts.length, 2, 'should discard wedged context and create a fresh AudioContext');
    assert.equal(createdContexts[0].closed, true);
    assert.equal(createdContexts[1].state, 'running');
    assert.equal(createdContexts[1].oscStarts, 1);

    // 4. Simulate OS closing AudioContext completely
    createdContexts[1].state = 'closed';
    createdContexts[1].onstatechange?.();
    engine.playVictory();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(createdContexts.length, 3, 'should recreate AudioContext after OS closes previous one');
    assert.equal(createdContexts[2].oscStarts, 4, 'all 4 victory notes should play on fresh context');
  } finally {
    if (origWindow === undefined) {
      delete globals.window;
    } else {
      globals.window = origWindow;
    }
  }
});

