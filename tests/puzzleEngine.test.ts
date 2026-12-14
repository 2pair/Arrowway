import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCellMap,
  computeSolveOrder,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_ORDER,
  findRayCollision,
  generatePuzzle,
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
  getCachedPuzzleArtwork,
  hasCachedPuzzleArtwork,
  hydratePersistedArtCache,
  invertColor,
  isSafeArtworkUrl,
  listUncachedDifficultyLevels,
  PIXEL_FADE_DURATION_MS,
  pruneArtCacheEntries,
  resetArtCacheStateForTest,
  saveCachedEntryForTest,
  selectProviderFromSeed,
  shiftColorForDarkCanvas,
  shiftColorForLightCanvas,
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

