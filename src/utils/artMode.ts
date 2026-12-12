import { ArrowEntity, PuzzleBoard } from '../types/game';

export interface ArtworkMetadata {
  id: number;
  title: string;
  artistDisplay: string;
  dateDisplay: string;
  artworkUrl: string;
  imageUrl: string;
}

export interface ArtworkPuzzleData extends ArtworkMetadata {
  cols: number;
  rows: number;
  /** CSS rgb(...) strings indexed as r * cols + c */
  cellColors: string[];
  /** Arrow ink colors keyed by arrow.id, tuned for light and dark canvas contrast */
  arrowColorsLight: Record<string, string>;
  arrowColorsDark: Record<string, string>;
}

const ARTIC_API_BASE = 'https://api.artic.edu/api/v1';
const DEFAULT_IIIF_BASE = 'https://www.artic.edu/iiif/2';
const DEFAULT_WEBSITE_BASE = 'https://www.artic.edu';
const TOTAL_CACHE_KEY = 'arrowway_artic_total_v1';

let cachedTotalItems: number | null = null;
const artworkDataCache = new Map<string, ArtworkPuzzleData>();
const inFlightRequests = new Map<string, Promise<ArtworkPuzzleData>>();

function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function deriveArtSeedIds(seedKey: string, totalItems: number, count: number): number[] {
  const safeTotal = Math.max(1, Math.floor(totalItems));
  const rng = createRng(hashString(`art:${seedKey}`));
  const ids: number[] = [];
  const seen = new Set<number>();
  let guard = 0;
  while (ids.length < count && guard < count * 6) {
    guard++;
    const candidate = 1 + Math.floor(rng() * safeTotal);
    if (!seen.has(candidate)) {
      seen.add(candidate);
      ids.push(candidate);
    }
  }
  return ids;
}

export function computeCenterCropRect(
  imgWidth: number,
  imgHeight: number,
  cols: number,
  rows: number
): { sx: number; sy: number; sw: number; sh: number } {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const targetAspect = Math.max(0.05, cols / Math.max(1, rows));
  const imgAspect = safeW / safeH;

  if (imgAspect > targetAspect) {
    const sh = safeH;
    const sw = safeH * targetAspect;
    return {
      sx: (safeW - sw) / 2,
      sy: 0,
      sw,
      sh,
    };
  }

  const sw = safeW;
  const sh = safeW / targetAspect;
  return {
    sx: 0,
    sy: (safeH - sh) / 2,
    sw,
    sh,
  };
}

function adjustRgbForLightCanvas(r: number, g: number, b: number): string {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum > 186 && lum > 0) {
    const scale = 186 / lum;
    return `rgb(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${Math.round(b * scale)})`;
  }
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

function adjustRgbForDarkCanvas(r: number, g: number, b: number): string {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum < 86 && lum < 255) {
    const lift = (86 - lum) / (255 - lum);
    return `rgb(${Math.round(r + (255 - r) * lift)}, ${Math.round(g + (255 - g) * lift)}, ${Math.round(b + (255 - b) * lift)})`;
  }
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

export function buildArtworkColorsFromPixels(
  rgba: Uint8ClampedArray,
  arrows: ArrowEntity[],
  cols: number,
  rows: number
): {
  cellColors: string[];
  arrowColorsLight: Record<string, string>;
  arrowColorsDark: Record<string, string>;
} {
  const total = cols * rows;
  const cellColors = new Array<string>(total);

  for (let i = 0; i < total; i++) {
    const off = i * 4;
    const r = rgba[off] ?? 240;
    const g = rgba[off + 1] ?? 240;
    const b = rgba[off + 2] ?? 240;
    cellColors[i] = `rgb(${r}, ${g}, ${b})`;
  }

  const arrowColorsLight: Record<string, string> = {};
  const arrowColorsDark: Record<string, string> = {};

  for (const arrow of arrows) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (const cell of arrow.cells) {
      if (cell.c < 0 || cell.c >= cols || cell.r < 0 || cell.r >= rows) continue;
      const off = (cell.r * cols + cell.c) * 4;
      sumR += rgba[off] ?? 128;
      sumG += rgba[off + 1] ?? 128;
      sumB += rgba[off + 2] ?? 128;
      count += 1;
    }

    const avgR = count > 0 ? sumR / count : 128;
    const avgG = count > 0 ? sumG / count : 128;
    const avgB = count > 0 ? sumB / count : 128;

    arrowColorsLight[arrow.id] = adjustRgbForLightCanvas(avgR, avgG, avgB);
    arrowColorsDark[arrow.id] = adjustRgbForDarkCanvas(avgR, avgG, avgB);
  }

  return {
    cellColors,
    arrowColorsLight,
    arrowColorsDark,
  };
}

export const PIXEL_FADE_DURATION_MS = 260;

export function computeMosaicPixelDelayMs(cellIndex: number, cellCount: number): number {
  if (cellCount <= 1 || cellIndex <= 0) return 0;
  const stepMs = Math.min(65, 520 / (cellCount - 1));
  return Math.round(cellIndex * stepMs);
}

async function fetchTotalArtworksCount(signal?: AbortSignal): Promise<number> {
  if (cachedTotalItems !== null) return cachedTotalItems;

  try {
    const raw = sessionStorage.getItem(TOTAL_CACHE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        cachedTotalItems = parsed;
        return parsed;
      }
    }
  } catch {
    // Ignore storage access errors
  }

  const res = await fetch(`${ARTIC_API_BASE}/artworks/search?limit=0`, { signal });
  if (!res.ok) {
    throw new Error(`Artic search count failed (${res.status})`);
  }
  const json = (await res.json()) as {
    items?: { total?: number };
    pagination?: { total?: number };
  };

  const total = json?.items?.total ?? json?.pagination?.total;
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
    throw new Error('Artic search response missing total count');
  }

  cachedTotalItems = Math.floor(total);
  try {
    sessionStorage.setItem(TOTAL_CACHE_KEY, String(cachedTotalItems));
  } catch {
    // Ignore storage access errors
  }
  return cachedTotalItems;
}

interface ArticArtworkRecord {
  id: number;
  title?: string;
  artist_display?: string;
  date_display?: string;
  image_id?: string | null;
}

interface ArticApiConfig {
  iiif_url?: string;
  website_url?: string;
}

interface ArticSingleResponse {
  data?: ArticArtworkRecord;
  config?: ArticApiConfig;
}

interface ArticBatchResponse {
  data?: ArticArtworkRecord[];
  config?: ArticApiConfig;
}

async function fetchArtworkCandidates(
  seedKey: string,
  totalItems: number,
  signal?: AbortSignal
): Promise<{ records: ArticArtworkRecord[]; iiifUrl: string; websiteUrl: string }> {
  const candidates = deriveArtSeedIds(seedKey, totalItems, 36);
  const firstId = candidates[0];
  const fields = 'id,title,artist_display,date_display,image_id';

  // Try the direct seeded artwork endpoint first
  try {
    const firstRes = await fetch(
      `${ARTIC_API_BASE}/artworks/${firstId}?fields=${fields}`,
      { signal }
    );
    if (firstRes.ok) {
      const firstJson = (await firstRes.json()) as ArticSingleResponse;
      if (firstJson.data && firstJson.data.image_id) {
        return {
          records: [firstJson.data],
          iiifUrl: firstJson.config?.iiif_url || DEFAULT_IIIF_BASE,
          websiteUrl: firstJson.config?.website_url || DEFAULT_WEBSITE_BASE,
        };
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  // Deterministic batch probe if the first raw ID was 404 or had no image_id
  const restIds = candidates.slice(1);
  const batchRes = await fetch(
    `${ARTIC_API_BASE}/artworks?ids=${restIds.join(',')}&fields=${fields}`,
    { signal }
  );
  if (!batchRes.ok) {
    throw new Error(`Artic artwork lookup failed (${batchRes.status})`);
  }
  const batchJson = (await batchRes.json()) as ArticBatchResponse;
  const byId = new Map<number, ArticArtworkRecord>();
  for (const rec of batchJson.data ?? []) {
    if (rec && rec.image_id) {
      byId.set(rec.id, rec);
    }
  }

  const orderedValid: ArticArtworkRecord[] = [];
  for (const id of restIds) {
    const found = byId.get(id);
    if (found) orderedValid.push(found);
  }

  return {
    records: orderedValid,
    iiifUrl: batchJson.config?.iiif_url || DEFAULT_IIIF_BASE,
    websiteUrl: batchJson.config?.website_url || DEFAULT_WEBSITE_BASE,
  };
}

function loadCorsImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const onAbort = () => {
      img.src = '';
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    img.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve(img);
    };

    img.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to load image: ${url}`));
    };

    img.src = url;
  });
}

function sampleImageToGridPixels(
  img: HTMLImageElement,
  cols: number,
  rows: number
): Uint8ClampedArray {
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  const crop = computeCenterCropRect(naturalW, naturalH, cols, rows);

  // Two-step downscale when shrinking heavily so cell colors smoothly average image detail
  const interW = Math.min(Math.round(crop.sw), cols * 4);
  const interH = Math.min(Math.round(crop.sh), rows * 4);

  const interCanvas = document.createElement('canvas');
  interCanvas.width = Math.max(cols, interW);
  interCanvas.height = Math.max(rows, interH);
  const interCtx = interCanvas.getContext('2d');
  if (!interCtx) {
    throw new Error('2D canvas context unavailable');
  }
  interCtx.imageSmoothingEnabled = true;
  interCtx.imageSmoothingQuality = 'high';
  interCtx.drawImage(
    img,
    crop.sx,
    crop.sy,
    crop.sw,
    crop.sh,
    0,
    0,
    interCanvas.width,
    interCanvas.height
  );

  const outCanvas = document.createElement('canvas');
  outCanvas.width = cols;
  outCanvas.height = rows;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('2D canvas context unavailable');
  }
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(interCanvas, 0, 0, interCanvas.width, interCanvas.height, 0, 0, cols, rows);

  return outCtx.getImageData(0, 0, cols, rows).data;
}

export async function loadPuzzleArtwork(
  board: PuzzleBoard,
  signal?: AbortSignal
): Promise<ArtworkPuzzleData> {
  const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
  const cached = artworkDataCache.get(cacheKey);
  if (cached) return cached;

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) return existingPromise;

  const promise = (async (): Promise<ArtworkPuzzleData> => {
    const total = await fetchTotalArtworksCount(signal);
    const seedKey = `${board.difficulty}:level:${board.level}`;
    const { records, iiifUrl, websiteUrl } = await fetchArtworkCandidates(seedKey, total, signal);

    if (records.length === 0) {
      throw new Error('No artwork with image found for seed');
    }

    const cleanWebsiteBase = websiteUrl.replace(/\/+$/, '');
    let lastError: unknown = null;
    for (const rec of records) {
      if (!rec.image_id) continue;
      const base = iiifUrl.replace(/\/+$/, '');
      const candidateUrls = [
        `${base}/${rec.image_id}/full/843,/0/default.jpg`,
        `${base}/${rec.image_id}/full/600,/0/default.jpg`,
      ];

      for (const imageUrl of candidateUrls) {
        try {
          const img = await loadCorsImage(imageUrl, signal);
          const rgba = sampleImageToGridPixels(img, board.cols, board.rows);
          const { cellColors, arrowColorsLight, arrowColorsDark } = buildArtworkColorsFromPixels(
            rgba,
            board.arrows,
            board.cols,
            board.rows
          );

          const result: ArtworkPuzzleData = {
            id: rec.id,
            title: rec.title?.trim() || `Artwork #${rec.id}`,
            artistDisplay: rec.artist_display?.split('\n')[0]?.trim() || 'Art Institute of Chicago',
            dateDisplay: rec.date_display?.trim() || '',
            artworkUrl: `${cleanWebsiteBase}/artworks/${rec.id}`,
            imageUrl,
            cols: board.cols,
            rows: board.rows,
            cellColors,
            arrowColorsLight,
            arrowColorsDark,
          };
          artworkDataCache.set(cacheKey, result);
          return result;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') throw err;
          lastError = err;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Unable to load artwork image');
  })();

  inFlightRequests.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inFlightRequests.delete(cacheKey);
  }
}
