import clevelandAccessionsJson from '../data/clevelandAccessions.json';
import {
  cacheGeneratedBoard,
  DIFFICULTY_CONFIGS,
  DIFFICULTY_ORDER,
  generatePuzzle,
  hasCachedGeneratedBoard,
} from '../engine/puzzleGenerator';
import { DifficultyId, PuzzleBoard } from '../types/game';
import {
  buildArtworkColorsFromPixels,
  invertColor,
  shiftColorForDarkCanvas,
  shiftColorForLightCanvas,
} from './artColorMath';
import type { ArtPrefetchWorkerRequest, ArtPrefetchWorkerResponse } from './artPrefetchWorker';

export {
  buildArtworkColorsFromPixels,
  invertColor,
  shiftColorForDarkCanvas,
  shiftColorForLightCanvas,
};

export type ArtProviderId = 'artic' | 'cleveland' | 'met';

export const ART_PROVIDERS: readonly ArtProviderId[] = ['artic', 'cleveland', 'met'] as const;

export const ART_PROVIDER_LABELS: Record<ArtProviderId, string> = {
  artic: 'Chicago',
  cleveland: 'Cleveland',
  met: 'The Met',
};

export interface ArtworkMetadata {
  id: number;
  provider?: ArtProviderId;
  imageId?: string;
  title: string;
  artistDisplay: string;
  dateDisplay: string;
  artworkUrl: string;
  imageUrl: string;
  imageDataUrl?: string;
  imageAspect: number;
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

export interface CachedArtEntry {
  cacheKey: string;
  puzzleKey: string;
  lastAccessedAt: number;
  data: ArtworkPuzzleData;
}

export interface SecretArtworkResult {
  provider: ArtProviderId;
  totalAvailable: number;
  randomNumber: number;
  index: number;
  imageId: string;
  title: string;
  artistDisplay: string;
  dateDisplay: string;
  artworkUrl: string;
  imageUrl: string;
  corsImageUrl: string;
}

const ARTIC_API_BASE = 'https://api.artic.edu/api/v1';
const DEFAULT_IIIF_BASE = 'https://www.artic.edu/iiif/2';
const DEFAULT_WEBSITE_BASE = 'https://www.artic.edu';

const PROVIDER_TOTALS_STORAGE_KEY = 'arrowway_art_totals_v5';
const MET_DEPT_TOTALS_STORAGE_KEY = 'arrowway_met_dept_totals_v1';
const ART_DB_NAME = 'arrowway_art_db';
const ART_DB_VERSION = 2;
const ART_DB_STORE = 'artworks';
const ART_INDEX_STORAGE_KEY = 'arrowway_art_index_v1';
const LEGACY_ART_CACHE_STORAGE_KEY = 'arrowway_art_cache_v1';
const PREFS_STORAGE_KEY = 'arrowway_preferences_v2';
export const MAX_CACHED_ART_COUNT = 12;

export const CLEVELAND_ACCESSIONS: readonly string[] = Array.isArray(clevelandAccessionsJson)
  ? clevelandAccessionsJson.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  : [];

export function buildClevelandImageUrl(accessionNumber: string): string {
  const clean = accessionNumber.trim();
  return `https://openaccess-cdn.clevelandart.org/${clean}/${clean}_web.jpg`;
}

interface ArtIndexItem {
  cacheKey: string;
  puzzleKey: string;
  lastAccessedAt: number;
}

const SAFE_ARTWORK_HOSTS = [
  'artic.edu',
  'www.artic.edu',
  'clevelandart.org',
  'www.clevelandart.org',
  'metmuseum.org',
  'www.metmuseum.org',
];

interface MetDeptTotals {
  total: number;
  dept1Total: number;
  dept11Total: number;
}

const cachedProviderTotals: Partial<Record<ArtProviderId, number>> = {};
let cachedMetDeptTotals: MetDeptTotals | null = null;
const artworkDataCache = new Map<string, ArtworkPuzzleData>();
const cachedPuzzleKeys = new Set<string>();
const inFlightRequests = new Map<string, Promise<ArtworkPuzzleData>>();
const inFlightPuzzleKeys = new Set<string>();
const inFlightBoardPrefetches = new Map<string, Promise<PuzzleBoard | null>>();
let prioritizedPuzzleKeys = new Set<string>();
let persistedCacheLoaded = false;
let hydrationCompleted = false;
let persistedCacheEntries: CachedArtEntry[] = [];
let hydrationPromise: Promise<void> | null = null;
let idbAvailable = typeof indexedDB !== 'undefined';
let persistQueue: Promise<void> = Promise.resolve();
const TOUCH_THROTTLE_MS = 10_000;
const ART_FETCH_TIMEOUT_MS = 12_000;
const ART_IMAGE_TIMEOUT_MS = 15_000;
const IDB_TIMEOUT_MS = 2_000;
const activeForegroundPromises = new Set<Promise<unknown>>();

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

let prefetchWorker: Worker | null = null;
let prefetchWorkerDisabled = false;
let prefetchWorkerReqId = 0;
const prefetchWorkerPending = new Map<
  number,
  { resolve: (res: ArtPrefetchWorkerResponse) => void; reject: (err: Error) => void }
>();

function getPrefetchWorker(): Worker | null {
  if (prefetchWorkerDisabled || typeof Worker === 'undefined') return null;
  if (prefetchWorker) return prefetchWorker;
  try {
    const worker = new Worker(new URL('./artPrefetchWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<ArtPrefetchWorkerResponse>) => {
      const data = event.data;
      const pending = prefetchWorkerPending.get(data.id);
      if (!pending) return;
      prefetchWorkerPending.delete(data.id);
      pending.resolve(data);
    };
    worker.onerror = () => {
      prefetchWorkerDisabled = true;
      for (const [, pending] of prefetchWorkerPending) {
        pending.reject(new Error('Background art worker failed'));
      }
      prefetchWorkerPending.clear();
      try {
        worker.terminate();
      } catch {
        // Ignore termination failure
      }
      prefetchWorker = null;
    };
    prefetchWorker = worker;
    return worker;
  } catch {
    prefetchWorkerDisabled = true;
    return null;
  }
}

async function computeBackgroundBoardAndColors(
  difficulty: DifficultyId,
  level: number,
  rgba: Uint8ClampedArray,
  cols: number,
  rows: number
): Promise<{
  board: PuzzleBoard;
  cellColors: string[];
  arrowColorsLight: Record<string, string>;
  arrowColorsDark: Record<string, string>;
}> {
  const worker = getPrefetchWorker();
  if (worker) {
    try {
      const id = ++prefetchWorkerReqId;
      const copy = new Uint8ClampedArray(rgba);
      const res = await new Promise<ArtPrefetchWorkerResponse>((resolve, reject) => {
        prefetchWorkerPending.set(id, { resolve, reject });
        const msg: ArtPrefetchWorkerRequest = {
          id,
          difficulty,
          level,
          rgbaBuffer: copy.buffer,
          cols,
          rows,
        };
        worker.postMessage(msg, [copy.buffer]);
      });
      if (res.ok && res.board && res.cellColors && res.arrowColorsLight && res.arrowColorsDark) {
        cacheGeneratedBoard(res.board);
        return {
          board: res.board,
          cellColors: res.cellColors,
          arrowColorsLight: res.arrowColorsLight,
          arrowColorsDark: res.arrowColorsDark,
        };
      }
    } catch {
      // Fall back to main-thread calculation if worker unavailable
    }
  }

  await yieldToMain();
  const board = generatePuzzle(difficulty, level);
  await yieldToMain();
  const colors = buildArtworkColorsFromPixels(rgba, board.arrows, cols, rows);
  return {
    board,
    ...colors,
  };
}

function enqueueCacheWrite(task: () => Promise<void>): Promise<void> {
  const run = persistQueue.then(task, task);
  persistQueue = run.catch(() => {});
  return run;
}

async function fetchArticWithTimeout(
  url: string,
  callerSignal?: AbortSignal,
  timeoutMs = ART_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (callerSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    return await fetch(url, {
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new Error(`Request timed out: ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

async function fetchWithTimeout(
  url: string,
  callerSignal?: AbortSignal,
  timeoutMs = ART_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (callerSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    return await fetch(url, {
      signal: controller.signal,
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'application/json, image/*, */*',
      },
    });
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new Error(`Request timed out: ${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export function isSafeArtworkUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return SAFE_ARTWORK_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

function hashString32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function stepSeedUint32(seed: number): number {
  let state = (seed >>> 0) + 0x6d2b79f5;
  state = state | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}

/**
 * Produces a deterministic 32-bit unsigned integer from a puzzle seed string.
 */
export function deriveSeedUint32(seedKey: string): number {
  const h = hashString32(`art:${seedKey}`);
  return stepSeedUint32(h);
}

/**
 * Selects provider via (seed32 % 3) and derives a second independent 32-bit integer
 * for (imageSeed32 % total) so modulo-3 totals (e.g. 63, 120) can reach every index.
 */
export function selectProviderFromSeed(seedKey: string): {
  provider: ArtProviderId;
  providerIndex: number;
  providerSeed: number;
  imageSeed: number;
} {
  const providerSeed = deriveSeedUint32(seedKey);
  const providerIndex = providerSeed % ART_PROVIDERS.length;
  const provider = ART_PROVIDERS[providerIndex];
  const imageSeed = stepSeedUint32(providerSeed);
  return { provider, providerIndex, providerSeed, imageSeed };
}

export function generateRandomUint32(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] >>> 0;
  }
  return Math.floor(Math.random() * 4294967296) >>> 0;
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

export function computeFullArtBounds(
  gridOriginX: number,
  gridOriginY: number,
  gridWidth: number,
  gridHeight: number,
  imageAspect: number
): { x: number; y: number; width: number; height: number } {
  const safeGridW = Math.max(1, gridWidth);
  const safeGridH = Math.max(1, gridHeight);
  const gridAspect = safeGridW / safeGridH;
  const safeImgAspect = imageAspect > 0 && Number.isFinite(imageAspect) ? imageAspect : gridAspect;

  if (safeImgAspect > gridAspect) {
    const height = safeGridH;
    const width = safeGridH * safeImgAspect;
    return {
      x: gridOriginX - (width - safeGridW) / 2,
      y: gridOriginY,
      width,
      height,
    };
  }

  const width = safeGridW;
  const height = safeGridW / safeImgAspect;
  return {
    x: gridOriginX,
    y: gridOriginY - (height - safeGridH) / 2,
    width,
    height,
  };
}

export const PIXEL_FADE_DURATION_MS = 260;

export function computeMosaicPixelDelayMs(cellIndex: number, cellCount: number): number {
  if (cellCount <= 1 || cellIndex <= 0) return 0;
  const stepMs = Math.min(65, 520 / (cellCount - 1));
  return Math.round(cellIndex * stepMs);
}

function readStoredProviderTotals(): Partial<Record<ArtProviderId, number>> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw =
      localStorage.getItem(PROVIDER_TOTALS_STORAGE_KEY) ||
      localStorage.getItem('arrowway_art_totals_v4');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Partial<Record<ArtProviderId, number>> = {};
    for (const id of ART_PROVIDERS) {
      const val = (parsed as Record<string, unknown>)[id];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        // Sanitize Artic count: currently ~513 on-view public-domain paintings; discard stale legacy values > 650
        if (id === 'artic' && val > 650) {
          continue;
        }
        result[id] = Math.floor(val);
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function getSavedProviderTotal(provider: ArtProviderId): number | null {
  const mem = cachedProviderTotals[provider];
  if (typeof mem === 'number' && mem > 0) {
    if (provider === 'artic' && mem > 650) {
      delete cachedProviderTotals.artic;
    } else {
      return mem;
    }
  }

  const stored = readStoredProviderTotals();
  const val = stored[provider];
  if (typeof val === 'number' && val > 0) {
    if (provider === 'artic' && val > 650) {
      return null;
    }
    cachedProviderTotals[provider] = val;
    return val;
  }
  return null;
}

export function saveProviderTotal(provider: ArtProviderId, total: number): number {
  const safeTotal = Math.max(1, Math.floor(total));
  cachedProviderTotals[provider] = safeTotal;
  if (typeof localStorage !== 'undefined') {
    try {
      const current = readStoredProviderTotals();
      current[provider] = safeTotal;
      localStorage.setItem(PROVIDER_TOTALS_STORAGE_KEY, JSON.stringify(current));
    } catch {
      // Ignore storage access errors
    }
  }
  return safeTotal;
}

function buildArticSearchUrl(page: number, sortOrder: 'asc' | 'desc' = 'asc'): string {
  const safePage = Math.min(1000, Math.max(1, Math.floor(page)));
  const params = new URLSearchParams();
  params.set('query[bool][must][0][term][is_public_domain]', 'true');
  params.set('query[bool][must][1][term][classification_titles.keyword]', 'painting');
  params.set('query[bool][must][2][exists][field]', 'image_id');
  params.set('query[bool][must][3][term][is_on_view]', 'true');
  params.set('sort[id]', sortOrder);
  params.set('fields', 'id,title,artist_display,date_display,image_id');
  params.set('limit', '1');
  params.set('page', String(safePage));
  return `${ARTIC_API_BASE}/artworks/search?${params.toString()}`;
}

function buildMetDeptSearchUrl(departmentId: 1 | 11, offset: number): string {
  const params = new URLSearchParams();
  params.set('isPublicDomain', 'true');
  params.set('hasImages', 'true');
  params.set('isOnView', 'true');
  params.set('departmentId', String(departmentId));
  params.set('medium', 'Canvas');
  params.set('q', '*');
  params.set('offset', String(Math.max(0, Math.floor(offset))));
  params.set('limit', '1');
  return `https://collectionapi.metmuseum.org/public/collection/v1.1/search?${params.toString()}`;
}

function withCorsQuery(rawUrl: string, cacheBust = false): string {
  try {
    const parsed = new URL(rawUrl);
    if (cacheBust) {
      const token = `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
      parsed.searchParams.set('cors', token);
    } else if (!parsed.searchParams.has('cors')) {
      parsed.searchParams.set('cors', '1');
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function getSavedMetDeptTotals(): MetDeptTotals | null {
  if (cachedMetDeptTotals) return cachedMetDeptTotals;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(MET_DEPT_TOTALS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MetDeptTotals>;
    if (
      typeof parsed.dept1Total === 'number' &&
      parsed.dept1Total > 0 &&
      typeof parsed.dept11Total === 'number' &&
      parsed.dept11Total > 0
    ) {
      const dept1Total = Math.floor(parsed.dept1Total);
      const dept11Total = Math.floor(parsed.dept11Total);
      cachedMetDeptTotals = {
        total: dept1Total + dept11Total,
        dept1Total,
        dept11Total,
      };
      return cachedMetDeptTotals;
    }
    return null;
  } catch {
    return null;
  }
}

function saveMetDeptTotals(dept1Total: number, dept11Total: number): MetDeptTotals {
  const safe1 = Math.max(1, Math.floor(dept1Total));
  const safe11 = Math.max(1, Math.floor(dept11Total));
  const totals: MetDeptTotals = {
    total: safe1 + safe11,
    dept1Total: safe1,
    dept11Total: safe11,
  };
  cachedMetDeptTotals = totals;
  saveProviderTotal('met', totals.total);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(MET_DEPT_TOTALS_STORAGE_KEY, JSON.stringify(totals));
    } catch {
      // Ignore storage access errors
    }
  }
  return totals;
}

interface ArticArtworkRecord {
  id: number;
  title?: string;
  artist_display?: string;
  date_display?: string;
  image_id?: string | null;
}

interface ArticSearchResponse {
  pagination?: { total?: number };
  data?: ArticArtworkRecord[];
  config?: { iiif_url?: string; website_url?: string };
}

interface ClevelandCreator {
  description?: string;
}

interface ClevelandSingleResponse {
  data?: {
    id?: number;
    title?: string;
    creation_date?: string;
    url?: string;
    creators?: ClevelandCreator[];
  };
}

interface MetSearchResponse {
  total?: number;
  objectIDs?: number[] | null;
}

interface MetObjectResponse {
  objectID?: number;
  isPublicDomain?: boolean;
  primaryImageSmall?: string;
  title?: string;
  artistDisplayName?: string;
  objectDate?: string;
  objectURL?: string;
}

interface FetchedProviderRecord {
  id: number;
  provider: ArtProviderId;
  imageId: string;
  title: string;
  artistDisplay: string;
  dateDisplay: string;
  artworkUrl: string;
  imageUrl: string;
  corsCandidateUrls: string[];
}

async function fetchMetDeptTotals(signal?: AbortSignal): Promise<MetDeptTotals> {
  if (cachedMetDeptTotals) return cachedMetDeptTotals;

  try {
    const r1 = await fetchWithTimeout(buildMetDeptSearchUrl(1, 0), signal);
    if (!r1.ok) {
      throw new Error(`Met dept 1 count failed (${r1.status})`);
    }
    const j1 = (await r1.json()) as MetSearchResponse;
    const dept1Total = j1.total;
    if (typeof dept1Total !== 'number' || !Number.isFinite(dept1Total) || dept1Total <= 0) {
      throw new Error('Met dept 1 response missing total count');
    }

    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 100);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

    const r11 = await fetchWithTimeout(buildMetDeptSearchUrl(11, 0), signal);
    if (!r11.ok) {
      throw new Error(`Met dept 11 count failed (${r11.status})`);
    }
    const j11 = (await r11.json()) as MetSearchResponse;
    const dept11Total = j11.total;
    if (typeof dept11Total !== 'number' || !Number.isFinite(dept11Total) || dept11Total <= 0) {
      throw new Error('Met dept 11 response missing total count');
    }

    return saveMetDeptTotals(dept1Total, dept11Total);
  } catch (err) {
    if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const fallback = getSavedMetDeptTotals();
    if (fallback) return fallback;
    throw err;
  }
}

async function fetchTotalForProvider(
  provider: ArtProviderId,
  signal?: AbortSignal
): Promise<number> {
  if (provider === 'cleveland') {
    if (CLEVELAND_ACCESSIONS.length <= 0) {
      throw new Error('Cleveland artwork index is empty');
    }
    return CLEVELAND_ACCESSIONS.length;
  }

  if (provider === 'artic') {
    const sessionCached = cachedProviderTotals.artic;
    if (typeof sessionCached === 'number' && sessionCached > 0 && sessionCached <= 650) {
      return sessionCached;
    }
    try {
      const res = await fetchArticWithTimeout(buildArticSearchUrl(1), signal);
      if (!res.ok) {
        throw new Error(`Artic count request failed (${res.status})`);
      }
      const json = (await res.json()) as ArticSearchResponse;
      const total = json.pagination?.total;
      if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
        throw new Error('Artic response missing total count');
      }
      return saveProviderTotal('artic', total);
    } catch (err) {
      if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      const fallback = getSavedProviderTotal('artic');
      if (fallback !== null && fallback <= 650) {
        return fallback;
      }
      throw err;
    }
  }

  const totals = await fetchMetDeptTotals(signal);
  return totals.total;
}

async function fetchClevelandOptionalMetadata(
  accessionNumber: string,
  signal?: AbortSignal
): Promise<{
  id: number;
  title: string;
  artistDisplay: string;
  dateDisplay: string;
  artworkUrl: string;
}> {
  const fallback = {
    id: deriveSeedUint32(`cleveland:${accessionNumber}`),
    title: `Painting ${accessionNumber}`,
    artistDisplay: 'Cleveland Museum of Art',
    dateDisplay: '',
    artworkUrl: `https://www.clevelandart.org/art/${encodeURIComponent(accessionNumber)}`,
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2500);
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    const res = await fetch(
      `https://openaccess-api.clevelandart.org/api/artworks/${encodeURIComponent(accessionNumber)}?cors=1`,
      { signal: controller.signal }
    );
    if (!res.ok) return fallback;
    const json = (await res.json()) as ClevelandSingleResponse;
    const rec = json.data;
    if (!rec) return fallback;
    const creator =
      rec.creators
        ?.map((c) => c?.description?.trim())
        .filter((d): d is string => Boolean(d))
        .join(', ') || fallback.artistDisplay;
    const rawLink = rec.url?.trim();
    return {
      id: typeof rec.id === 'number' && Number.isFinite(rec.id) ? rec.id : fallback.id,
      title: rec.title?.trim() || fallback.title,
      artistDisplay: creator,
      dateDisplay: rec.creation_date?.trim() || '',
      artworkUrl: isSafeArtworkUrl(rawLink) ? rawLink! : fallback.artworkUrl,
    };
  } catch (err) {
    if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return fallback;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

async function fetchRecordAtIndex(
  provider: ArtProviderId,
  index: number,
  signal?: AbortSignal,
  knownTotal?: number
): Promise<FetchedProviderRecord | null> {
  if (provider === 'artic') {
    let effectiveTotal = knownTotal ?? getSavedProviderTotal('artic') ?? 513;
    if (effectiveTotal > 650) {
      effectiveTotal = 513;
    }
    const safeIndex = Math.max(0, Math.floor(index)) % effectiveTotal;
    let sortOrder: 'asc' | 'desc' = 'asc';
    let page = safeIndex + 1;
    if (safeIndex >= 1000) {
      sortOrder = 'desc';
      const reversePage = Math.max(1, effectiveTotal - safeIndex);
      page = reversePage <= 1000 ? reversePage : ((reversePage - 1) % 1000) + 1;
    }

    const res = await fetchArticWithTimeout(buildArticSearchUrl(page, sortOrder), signal);
    if (!res.ok) {
      throw new Error(`Artic search failed (${res.status})`);
    }
    const json = (await res.json()) as ArticSearchResponse;
    const liveTotal = json.pagination?.total;
    if (typeof liveTotal === 'number' && liveTotal > 0) {
      saveProviderTotal('artic', liveTotal);
      effectiveTotal = liveTotal;
    }
    let rec = json.data?.[0];
    if ((!rec || !rec.image_id) && typeof liveTotal === 'number' && liveTotal > 0 && page > liveTotal) {
      const wrappedPage = (safeIndex % liveTotal) + 1;
      const retryRes = await fetchArticWithTimeout(buildArticSearchUrl(wrappedPage, 'asc'), signal);
      if (retryRes.ok) {
        const retryJson = (await retryRes.json()) as ArticSearchResponse;
        rec = retryJson.data?.[0];
      }
    }
    if (!rec || !rec.image_id) return null;
    const iiifBase = (json.config?.iiif_url || DEFAULT_IIIF_BASE).replace(/\/+$/, '');
    const websiteBase = (json.config?.website_url || DEFAULT_WEBSITE_BASE).replace(/\/+$/, '');
    const url843 = `${iiifBase}/${rec.image_id}/full/843,/0/default.jpg`;
    const url600 = `${iiifBase}/${rec.image_id}/full/600,/0/default.jpg`;
    const url400 = `${iiifBase}/${rec.image_id}/full/400,/0/default.jpg`;
    const artworkUrl = `${websiteBase}/artworks/${rec.id}`;
    return {
      id: rec.id,
      provider: 'artic',
      imageId: rec.image_id,
      title: rec.title?.trim() || `Artwork #${rec.id}`,
      artistDisplay: rec.artist_display?.split('\n')[0]?.trim() || 'Art Institute of Chicago',
      dateDisplay: rec.date_display?.trim() || '',
      artworkUrl: isSafeArtworkUrl(artworkUrl) ? artworkUrl : 'https://www.artic.edu',
      imageUrl: url843,
      corsCandidateUrls: [url843, url600, url400],
    };
  }

  if (provider === 'cleveland') {
    if (CLEVELAND_ACCESSIONS.length === 0) return null;
    const safeIndex = Math.max(0, Math.floor(index)) % CLEVELAND_ACCESSIONS.length;
    const accessionNumber = CLEVELAND_ACCESSIONS[safeIndex];
    const webUrl = buildClevelandImageUrl(accessionNumber);
    const meta = await fetchClevelandOptionalMetadata(accessionNumber, signal);
    return {
      id: meta.id,
      provider: 'cleveland',
      imageId: accessionNumber,
      title: meta.title,
      artistDisplay: meta.artistDisplay,
      dateDisplay: meta.dateDisplay,
      artworkUrl: meta.artworkUrl,
      imageUrl: webUrl,
      corsCandidateUrls: [webUrl],
    };
  }

  // The Met (direct client-side calls to dept 1 & dept 11 on-view canvas paintings)
  const totals = await fetchMetDeptTotals(signal);
  const safeIdx = Math.max(0, Math.floor(index)) % totals.total;
  const dept: 1 | 11 = safeIdx < totals.dept1Total ? 1 : 11;
  const offset = dept === 1 ? safeIdx : safeIdx - totals.dept1Total;

  const searchRes = await fetchWithTimeout(buildMetDeptSearchUrl(dept, offset), signal);
  if (!searchRes.ok) {
    if (searchRes.status === 404 || searchRes.status === 400) return null;
    throw new Error(`Met search failed (${searchRes.status})`);
  }
  const searchJson = (await searchRes.json()) as MetSearchResponse;
  const objectID = searchJson.objectIDs?.[0];
  if (typeof objectID !== 'number' || !Number.isFinite(objectID)) return null;

  const objRes = await fetchWithTimeout(
    `https://collectionapi.metmuseum.org/public/collection/v1/objects/${objectID}`,
    signal
  );
  if (!objRes.ok) {
    if (objRes.status === 404) return null;
    throw new Error(`Met object lookup failed (${objRes.status})`);
  }
  const obj = (await objRes.json()) as MetObjectResponse;
  if (!obj || !obj.isPublicDomain) return null;

  const screenImageUrl = obj.primaryImageSmall?.trim();
  if (!screenImageUrl) return null;

  const rawLink = obj.objectURL?.trim();
  const artworkUrl = isSafeArtworkUrl(rawLink) ? rawLink! : 'https://www.metmuseum.org';
  return {
    id: obj.objectID ?? objectID,
    provider: 'met',
    imageId: String(obj.objectID ?? objectID),
    title: obj.title?.trim() || `Artwork #${objectID}`,
    artistDisplay: obj.artistDisplayName?.trim() || 'The Metropolitan Museum of Art',
    dateDisplay: obj.objectDate?.trim() || '',
    artworkUrl,
    imageUrl: screenImageUrl,
    corsCandidateUrls: [withCorsQuery(screenImageUrl, true), screenImageUrl],
  };
}

function loadCorsImage(
  url: string,
  signal?: AbortSignal,
  timeoutMs = ART_IMAGE_TIMEOUT_MS
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      img.src = '';
      reject(new Error(`Image load timed out: ${url}`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      img.src = '';
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    img.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(img);
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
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

function getInProgressKeysFromStorage(): Set<string> {
  const keys = new Set<string>(prioritizedPuzzleKeys);
  if (typeof localStorage === 'undefined') return keys;
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return keys;
    const parsed = JSON.parse(raw) as {
      savesByPuzzle?: Record<string, { clearedOrder?: unknown[] }>;
      currentLevelByDifficulty?: Record<string, unknown>;
    };
    if (parsed?.savesByPuzzle && typeof parsed.savesByPuzzle === 'object') {
      for (const [key, save] of Object.entries(parsed.savesByPuzzle)) {
        if (save && Array.isArray(save.clearedOrder) && save.clearedOrder.length > 0) {
          keys.add(key);
        }
      }
    }
    if (parsed?.currentLevelByDifficulty && typeof parsed.currentLevelByDifficulty === 'object') {
      for (const [diff, lvl] of Object.entries(parsed.currentLevelByDifficulty)) {
        if (typeof lvl === 'number' && Number.isFinite(lvl) && lvl >= 1) {
          keys.add(`${diff}:${Math.floor(lvl)}`);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return keys;
}

function rebuildInMemoryCaches(entries: CachedArtEntry[]): void {
  persistedCacheEntries = entries;
  artworkDataCache.clear();
  cachedPuzzleKeys.clear();
  for (const entry of entries) {
    if (entry && typeof entry.cacheKey === 'string' && entry.data) {
      artworkDataCache.set(entry.cacheKey, entry.data);
      if (typeof entry.puzzleKey === 'string') {
        cachedPuzzleKeys.add(entry.puzzleKey);
      }
    }
  }
}

function writeLightweightIndex(entries: ArtIndexItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const compact: ArtIndexItem[] = entries.map((e) => ({
      cacheKey: e.cacheKey,
      puzzleKey: e.puzzleKey,
      lastAccessedAt: e.lastAccessedAt,
    }));
    localStorage.setItem(ART_INDEX_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage access errors
  }
}

function readLightweightIndex(): ArtIndexItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ART_INDEX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ArtIndexItem =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ArtIndexItem).cacheKey === 'string' &&
        typeof (item as ArtIndexItem).puzzleKey === 'string' &&
        typeof (item as ArtIndexItem).lastAccessedAt === 'number'
    );
  } catch {
    return [];
  }
}

function parseStoredArtEntries(raw: string | null): CachedArtEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: CachedArtEntry[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as CachedArtEntry).cacheKey === 'string' &&
        typeof (item as CachedArtEntry).puzzleKey === 'string' &&
        typeof (item as CachedArtEntry).lastAccessedAt === 'number' &&
        (item as CachedArtEntry).data &&
        Array.isArray((item as CachedArtEntry).data.cellColors)
      ) {
        valid.push(item as CachedArtEntry);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

function openArtDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    idbAvailable = false;
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null, available: boolean) => {
      if (settled) {
        if (db) {
          try {
            db.close();
          } catch {
            // Ignore late close errors
          }
        }
        return;
      }
      settled = true;
      clearTimeout(timer);
      idbAvailable = available;
      resolve(db);
    };

    const timer = setTimeout(() => {
      finish(null, false);
    }, IDB_TIMEOUT_MS);

    try {
      const req = indexedDB.open(ART_DB_NAME, ART_DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ART_DB_STORE)) {
          db.createObjectStore(ART_DB_STORE, { keyPath: 'cacheKey' });
        } else if (event.oldVersion < 2 && req.transaction) {
          req.transaction.objectStore(ART_DB_STORE).clear();
        }
      };
      req.onsuccess = () => {
        finish(req.result, true);
      };
      req.onerror = () => {
        finish(null, false);
      };
      req.onblocked = () => {
        finish(null, idbAvailable);
      };
    } catch {
      finish(null, false);
    }
  });
}

function readAllEntriesFromIdb(db: IDBDatabase): Promise<CachedArtEntry[]> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (rows: CachedArtEntry[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(rows);
    };
    const timer = setTimeout(() => finish([]), IDB_TIMEOUT_MS);

    try {
      const tx = db.transaction(ART_DB_STORE, 'readonly');
      const store = tx.objectStore(ART_DB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        const valid: CachedArtEntry[] = [];
        for (const item of rows) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as CachedArtEntry).cacheKey === 'string' &&
            typeof (item as CachedArtEntry).puzzleKey === 'string' &&
            typeof (item as CachedArtEntry).lastAccessedAt === 'number' &&
            (item as CachedArtEntry).data &&
            Array.isArray((item as CachedArtEntry).data.cellColors)
          ) {
            valid.push(item as CachedArtEntry);
          }
        }
        finish(valid);
      };
      req.onerror = () => finish([]);
      tx.onerror = () => finish([]);
      tx.onabort = () => finish([]);
    } catch {
      finish([]);
    }
  });
}

function syncEntriesToIdb(db: IDBDatabase, entries: CachedArtEntry[]): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), IDB_TIMEOUT_MS);

    try {
      const tx = db.transaction(ART_DB_STORE, 'readwrite');
      const store = tx.objectStore(ART_DB_STORE);
      const keepKeys = new Set(entries.map((e) => e.cacheKey));
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const existingKeys = Array.isArray(keysReq.result) ? keysReq.result : [];
        for (const k of existingKeys) {
          if (typeof k === 'string' && !keepKeys.has(k)) {
            store.delete(k);
          }
        }
        for (const entry of entries) {
          store.put(entry);
        }
      };
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

function putSingleEntryToIdb(db: IDBDatabase, entry: CachedArtEntry): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), IDB_TIMEOUT_MS);

    try {
      const tx = db.transaction(ART_DB_STORE, 'readwrite');
      tx.objectStore(ART_DB_STORE).put(entry);
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

export function syncInProgressArtPriority(puzzleKeys: Iterable<string>): void {
  prioritizedPuzzleKeys = new Set(puzzleKeys);
  if (typeof window === 'undefined') return;
  if (hydrationCompleted && persistedCacheEntries.length <= MAX_CACHED_ART_COUNT) {
    return;
  }
  void enqueueCacheWrite(async () => {
    await hydratePersistedArtCache();
    if (persistedCacheEntries.length > MAX_CACHED_ART_COUNT) {
      const pruned = pruneArtCacheEntries(
        persistedCacheEntries,
        getInProgressKeysFromStorage(),
        MAX_CACHED_ART_COUNT
      );
      await persistArtEntriesLocked(pruned);
    }
  });
}

export function pruneArtCacheEntries(
  entries: CachedArtEntry[],
  inProgressPuzzleKeys: Set<string>,
  maxCount = MAX_CACHED_ART_COUNT
): CachedArtEntry[] {
  const safeMax = Math.max(0, Math.floor(maxCount));
  const deduped = new Map<string, CachedArtEntry>();
  for (const entry of entries) {
    if (!entry || typeof entry.cacheKey !== 'string' || !entry.data) continue;
    const existing = deduped.get(entry.cacheKey);
    if (!existing || entry.lastAccessedAt > existing.lastAccessedAt) {
      deduped.set(entry.cacheKey, entry);
    }
  }

  const list = Array.from(deduped.values());
  if (list.length <= safeMax) return list;

  // Keep in-progress boards & current difficulty levels first; within each tier keep most recently accessed first
  list.sort((a, b) => {
    const aInProgress = inProgressPuzzleKeys.has(a.puzzleKey) ? 1 : 0;
    const bInProgress = inProgressPuzzleKeys.has(b.puzzleKey) ? 1 : 0;
    if (aInProgress !== bInProgress) {
      return bInProgress - aInProgress;
    }
    return b.lastAccessedAt - a.lastAccessedAt;
  });

  return list.slice(0, safeMax);
}

function loadPersistedEntries(): CachedArtEntry[] {
  if (persistedCacheLoaded) return persistedCacheEntries;
  persistedCacheLoaded = true;

  if (typeof localStorage === 'undefined') {
    persistedCacheEntries = [];
    return persistedCacheEntries;
  }

  // Synchronous warm-up from lightweight index (or legacy localStorage cache if IDB hasn't migrated yet)
  const indexItems = readLightweightIndex();
  for (const item of indexItems) {
    cachedPuzzleKeys.add(item.puzzleKey);
  }

  const legacy = parseStoredArtEntries(localStorage.getItem(LEGACY_ART_CACHE_STORAGE_KEY));
  if (legacy.length > 0) {
    rebuildInMemoryCaches(legacy);
  } else {
    persistedCacheEntries = [];
  }

  return persistedCacheEntries;
}

export function hydratePersistedArtCache(): Promise<void> {
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    loadPersistedEntries();
    const db = await openArtDatabase();
    if (!db) {
      // Fallback: localStorage-only mode when IndexedDB is unavailable
      if (typeof localStorage !== 'undefined') {
        const legacy = parseStoredArtEntries(localStorage.getItem(LEGACY_ART_CACHE_STORAGE_KEY));
        rebuildInMemoryCaches(legacy);
        writeLightweightIndex(legacy);
      }
      return;
    }

    try {
      const idbEntries = await readAllEntriesFromIdb(db);
      const legacyEntries =
        typeof localStorage !== 'undefined'
          ? parseStoredArtEntries(localStorage.getItem(LEGACY_ART_CACHE_STORAGE_KEY))
          : [];

      let merged = idbEntries;
      if (legacyEntries.length > 0) {
        merged = pruneArtCacheEntries(
          [...legacyEntries, ...idbEntries],
          getInProgressKeysFromStorage(),
          MAX_CACHED_ART_COUNT
        );
        const migrated = await syncEntriesToIdb(db, merged);
        if (migrated && typeof localStorage !== 'undefined') {
          try {
            localStorage.removeItem(LEGACY_ART_CACHE_STORAGE_KEY);
          } catch {
            // Ignore cleanup errors
          }
        }
      }

      persistedCacheLoaded = true;
      hydrationCompleted = true;
      rebuildInMemoryCaches(merged);
      writeLightweightIndex(merged);
    } finally {
      db.close();
    }
  })().finally(() => {
    hydrationCompleted = true;
  });

  return hydrationPromise;
}

async function persistArtEntriesLocked(entries: CachedArtEntry[]): Promise<void> {
  const priorityKeys = getInProgressKeysFromStorage();
  let candidate = pruneArtCacheEntries(entries, priorityKeys, MAX_CACHED_ART_COUNT);

  if (idbAvailable) {
    const db = await openArtDatabase();
    if (db) {
      try {
        const ok = await syncEntriesToIdb(db, candidate);
        if (ok) {
          persistedCacheLoaded = true;
          rebuildInMemoryCaches(candidate);
          writeLightweightIndex(candidate);
          return;
        }
      } finally {
        db.close();
      }
    }
  }

  // Fallback to localStorage when IndexedDB is unavailable
  if (typeof localStorage === 'undefined') {
    rebuildInMemoryCaches(candidate);
    return;
  }

  while (candidate.length >= 0) {
    try {
      localStorage.setItem(LEGACY_ART_CACHE_STORAGE_KEY, JSON.stringify(candidate));
      persistedCacheLoaded = true;
      rebuildInMemoryCaches(candidate);
      writeLightweightIndex(candidate);
      return;
    } catch {
      if (candidate.length === 0) {
        rebuildInMemoryCaches([]);
        writeLightweightIndex([]);
        return;
      }
      candidate = candidate.slice(0, candidate.length - 1);
    }
  }
}

async function saveArtToPersistentCache(
  cacheKey: string,
  puzzleKey: string,
  data: ArtworkPuzzleData
): Promise<void> {
  // Immediately expose in memory so synchronous cache hits work without waiting for IDB commit
  artworkDataCache.set(cacheKey, data);
  cachedPuzzleKeys.add(puzzleKey);

  await enqueueCacheWrite(async () => {
    await hydratePersistedArtCache();
    const current = persistedCacheEntries;
    const next: CachedArtEntry[] = [
      ...current.filter((e) => e.cacheKey !== cacheKey),
      {
        cacheKey,
        puzzleKey,
        lastAccessedAt: Date.now(),
        data,
      },
    ];
    await persistArtEntriesLocked(next);
  });
}

async function persistSingleTouchedEntryLocked(
  updatedEntry: CachedArtEntry,
  allEntries: CachedArtEntry[]
): Promise<void> {
  if (idbAvailable) {
    const db = await openArtDatabase();
    if (db) {
      try {
        const ok = await putSingleEntryToIdb(db, updatedEntry);
        if (ok) return;
      } finally {
        db.close();
      }
    }
  }
  await persistArtEntriesLocked(allEntries);
}

function touchPersistedEntry(cacheKey: string): void {
  const current = loadPersistedEntries();
  const idx = current.findIndex((e) => e.cacheKey === cacheKey);
  if (idx === -1) return;
  const now = Date.now();
  const existing = current[idx];
  if (now - existing.lastAccessedAt < TOUCH_THROTTLE_MS) return;

  const updatedEntry: CachedArtEntry = { ...existing, lastAccessedAt: now };
  const updated = current.slice();
  updated[idx] = updatedEntry;
  persistedCacheEntries = updated;
  writeLightweightIndex(updated);
  void enqueueCacheWrite(() => persistSingleTouchedEntryLocked(updatedEntry, updated));
}

function encodeImageDataUrl(img: HTMLImageElement): string | undefined {
  try {
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (naturalW <= 0 || naturalH <= 0) return undefined;
    const maxDim = 720;
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
    const w = Math.max(1, Math.round(naturalW * scale));
    const h = Math.max(1, Math.round(naturalH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    return dataUrl.startsWith('data:image/') ? dataUrl : undefined;
  } catch {
    return undefined;
  }
}

async function fetchAndProcessPuzzleArtwork(
  difficulty: DifficultyId,
  level: number,
  cols: number,
  rows: number,
  cacheKey: string,
  puzzleKey: string,
  signal: AbortSignal | undefined,
  knownBoard: PuzzleBoard | null
): Promise<ArtworkPuzzleData> {
  const safeLevel = Math.max(1, Math.floor(level));
  const seedKey = `${difficulty}:level:${safeLevel}`;
  const { provider, providerIndex, imageSeed } = selectProviderFromSeed(seedKey);

  let lastError: unknown = null;
  for (let providerOffset = 0; providerOffset < ART_PROVIDERS.length; providerOffset++) {
    const currentProvider = ART_PROVIDERS[(providerIndex + providerOffset) % ART_PROVIDERS.length];
    try {
      const total = await fetchTotalForProvider(currentProvider, signal);
      const startIndex = imageSeed % total;
      const maxAttempts =
        currentProvider === 'cleveland'
          ? 1
          : currentProvider === 'met'
            ? Math.min(6, total)
            : Math.min(12, total);
      const stride = total <= 139 ? 1 : total % 137 === 0 ? 139 : 137;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidateIndex = (startIndex + attempt * stride) % total;
        const record = await fetchRecordAtIndex(currentProvider, candidateIndex, signal, total);
        if (!record) continue;

        for (const candidateImgUrl of record.corsCandidateUrls) {
          try {
            const img = await loadCorsImage(candidateImgUrl, signal);
            if (!knownBoard) {
              await yieldToMain();
            }
            const rgba = sampleImageToGridPixels(img, cols, rows);

            let cellColors: string[];
            let arrowColorsLight: Record<string, string>;
            let arrowColorsDark: Record<string, string>;

            if (knownBoard) {
              const colors = buildArtworkColorsFromPixels(rgba, knownBoard.arrows, cols, rows);
              cellColors = colors.cellColors;
              arrowColorsLight = colors.arrowColorsLight;
              arrowColorsDark = colors.arrowColorsDark;
            } else {
              const computed = await computeBackgroundBoardAndColors(difficulty, level, rgba, cols, rows);
              cellColors = computed.cellColors;
              arrowColorsLight = computed.arrowColorsLight;
              arrowColorsDark = computed.arrowColorsDark;
            }

            const naturalW = img.naturalWidth || img.width || cols;
            const naturalH = img.naturalHeight || img.height || rows;
            const imageAspect = Math.max(0.05, naturalW / Math.max(1, naturalH));
            if (!knownBoard) {
              await yieldToMain();
            }
            const imageDataUrl = encodeImageDataUrl(img);

            const result: ArtworkPuzzleData = {
              id: record.id,
              provider: record.provider,
              imageId: record.imageId,
              title: record.title,
              artistDisplay: record.artistDisplay,
              dateDisplay: record.dateDisplay,
              artworkUrl: record.artworkUrl,
              imageUrl: record.imageUrl,
              imageDataUrl,
              imageAspect,
              cols,
              rows,
              cellColors,
              arrowColorsLight,
              arrowColorsDark,
            };
            await saveArtToPersistentCache(cacheKey, puzzleKey, result);
            return result;
          } catch (err) {
            if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') {
              throw err;
            }
            lastError = err;
          }
        }
      }
    } catch (err) {
      if (signal?.aborted && err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      lastError = err;
      if (providerOffset === 0 && currentProvider === provider) {
        // Fall through to next provider only if primary fails completely
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Unable to load artwork image');
}

export async function loadPuzzleArtwork(
  board: PuzzleBoard,
  signal?: AbortSignal
): Promise<ArtworkPuzzleData> {
  let trackedPromise: Promise<ArtworkPuzzleData> | null = null;
  const runPromise = (async (): Promise<ArtworkPuzzleData> => {
    await hydratePersistedArtCache();
    const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
    const puzzleKey = `${board.difficulty}:${board.level}`;
    const cached = getCachedPuzzleArtwork(board);
    if (cached) return cached;

    const existingPromise = inFlightRequests.get(cacheKey);
    if (existingPromise) return existingPromise;

    const workPromise = fetchAndProcessPuzzleArtwork(
      board.difficulty,
      board.level,
      board.cols,
      board.rows,
      cacheKey,
      puzzleKey,
      signal,
      board
    );

    inFlightRequests.set(cacheKey, workPromise);
    inFlightPuzzleKeys.add(puzzleKey);
    try {
      return await workPromise;
    } finally {
      inFlightRequests.delete(cacheKey);
      inFlightPuzzleKeys.delete(puzzleKey);
    }
  })();

  trackedPromise = runPromise;
  activeForegroundPromises.add(trackedPromise);
  try {
    return await trackedPromise;
  } finally {
    if (trackedPromise) {
      activeForegroundPromises.delete(trackedPromise);
    }
  }
}

export async function fetchRandomProviderArtwork(
  provider: ArtProviderId,
  signal?: AbortSignal
): Promise<SecretArtworkResult> {
  const totalAvailable = await fetchTotalForProvider(provider, signal);
  const randomNumber = generateRandomUint32();
  const baseIndex = randomNumber % totalAvailable;
  const maxAttempts = Math.min(12, totalAvailable);
  const stride = totalAvailable <= 139 ? 1 : totalAvailable % 137 === 0 ? 139 : 137;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const idx = (baseIndex + attempt * stride) % totalAvailable;
    const record = await fetchRecordAtIndex(provider, idx, signal, totalAvailable);
    if (!record) continue;
    return {
      provider,
      totalAvailable,
      randomNumber,
      index: idx,
      imageId: record.imageId,
      title: record.title,
      artistDisplay: record.artistDisplay,
      dateDisplay: record.dateDisplay,
      artworkUrl: record.artworkUrl,
      imageUrl: record.imageUrl,
      corsImageUrl: record.corsCandidateUrls[0] ?? record.imageUrl,
    };
  }

  throw new Error(`No matching public-domain painting found on ${ART_PROVIDER_LABELS[provider]}`);
}

export function getCachedPuzzleArtwork(board: PuzzleBoard): ArtworkPuzzleData | null {
  const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
  loadPersistedEntries();
  const mem = artworkDataCache.get(cacheKey);
  if (mem) {
    touchPersistedEntry(cacheKey);
    return mem;
  }
  return null;
}

/**
 * O(1) cache check by difficulty and level without sending API requests
 * or generating puzzle boards.
 */
export function hasCachedPuzzleArtwork(difficulty: DifficultyId, level: number): boolean {
  if (level < 1) return false;
  loadPersistedEntries();
  return cachedPuzzleKeys.has(`${difficulty}:${Math.floor(level)}`);
}

export function listUncachedDifficultyLevels(
  levelsByDifficulty: Partial<Record<DifficultyId, number>>
): Array<{ difficulty: DifficultyId; level: number }> {
  loadPersistedEntries();
  const missing: Array<{ difficulty: DifficultyId; level: number }> = [];
  for (const difficulty of DIFFICULTY_ORDER) {
    const rawLevel = levelsByDifficulty[difficulty] ?? 1;
    const level = Math.max(1, Math.floor(rawLevel));
    if (!hasCachedPuzzleArtwork(difficulty, level)) {
      missing.push({ difficulty, level });
    }
  }
  return missing;
}

export function isArtCacheHydrated(): boolean {
  return hydrationCompleted;
}

export async function prefetchPuzzleArtwork(difficulty: DifficultyId, level: number): Promise<void> {
  if (typeof window === 'undefined' || level < 1) return;
  await hydratePersistedArtCache();
  const safeLevel = Math.floor(level);
  const puzzleKey = `${difficulty}:${safeLevel}`;
  if (hasCachedPuzzleArtwork(difficulty, safeLevel) || inFlightPuzzleKeys.has(puzzleKey)) {
    return;
  }

  const cfg = DIFFICULTY_CONFIGS[difficulty];
  const cacheKey = `${difficulty}-level-${safeLevel}:${cfg.cols}x${cfg.rows}`;
  if (artworkDataCache.has(cacheKey) || inFlightRequests.has(cacheKey)) {
    return;
  }

  const workPromise = fetchAndProcessPuzzleArtwork(
    difficulty,
    safeLevel,
    cfg.cols,
    cfg.rows,
    cacheKey,
    puzzleKey,
    undefined,
    null
  );

  inFlightRequests.set(cacheKey, workPromise);
  inFlightPuzzleKeys.add(puzzleKey);
  try {
    await workPromise;
  } catch {
    // Silent background prefetch
  } finally {
    inFlightRequests.delete(cacheKey);
    inFlightPuzzleKeys.delete(puzzleKey);
  }
}

let activeSweepToken = 0;
let activeSweepTargetsKey: string | null = null;
let activeSweepPromise: Promise<void> | null = null;
const PREFETCH_CONCURRENCY = 1;

/**
 * Hydrates durable storage (IndexedDB + index), cheaply sweeps the cache for the current level
 * of every difficulty (zero API requests when cached), and fetches/caches any missing entries
 * sequentially on a background worker thread once any active foreground artwork request settles.
 */
export function prefetchCurrentLevelsArt(
  levelsByDifficulty: Partial<Record<DifficultyId, number>>,
  activeDifficulty?: DifficultyId
): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();

  const targetsKey = `${activeDifficulty ?? ''}|${DIFFICULTY_ORDER.map(
    (d) => `${d}:${Math.max(1, Math.floor(levelsByDifficulty[d] ?? 1))}`
  ).join(',')}`;
  if (activeSweepPromise && activeSweepTargetsKey === targetsKey) {
    return activeSweepPromise;
  }

  const token = ++activeSweepToken;
  activeSweepTargetsKey = targetsKey;

  const sweepPromise = (async () => {
    try {
      await hydratePersistedArtCache();
      if (token !== activeSweepToken) return;

      const missing = listUncachedDifficultyLevels(levelsByDifficulty);
      if (missing.length === 0) return;

      if (activeDifficulty) {
        missing.sort((a, b) => {
          if (a.difficulty === activeDifficulty) return -1;
          if (b.difficulty === activeDifficulty) return 1;
          return 0;
        });
      }

      let cursor = 0;
      const workerCount = Math.min(PREFETCH_CONCURRENCY, missing.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (token === activeSweepToken) {
          while (token === activeSweepToken && activeForegroundPromises.size > 0) {
            await Promise.allSettled(Array.from(activeForegroundPromises));
          }
          if (token !== activeSweepToken) return;

          const idx = cursor++;
          if (idx >= missing.length) return;
          const item = missing[idx];
          await prefetchPuzzleArtwork(item.difficulty, item.level);
          if (token === activeSweepToken && idx + 1 < missing.length) {
            await yieldToMain();
          }
        }
      });
      await Promise.all(workers);
    } finally {
      if (token === activeSweepToken) {
        activeSweepPromise = null;
        activeSweepTargetsKey = null;
      }
    }
  })().catch(() => {
    // Silent background sweep
  });

  activeSweepPromise = sweepPromise;
  return sweepPromise;
}

/**
 * Generates and caches a single PuzzleBoard off the main thread in the background Web Worker.
 * Never touches the main thread if Worker support is unavailable, preventing foreground hitches.
 */
export function prefetchPuzzleBoardInWorker(
  difficulty: DifficultyId,
  level: number
): Promise<PuzzleBoard | null> {
  if (typeof window === 'undefined' || level < 1) return Promise.resolve(null);
  const safeLevel = Math.max(1, Math.floor(level));
  if (hasCachedGeneratedBoard(difficulty, safeLevel)) return Promise.resolve(null);

  const key = `${difficulty}:${safeLevel}`;
  const existing = inFlightBoardPrefetches.get(key);
  if (existing) return existing;

  const workPromise = (async (): Promise<PuzzleBoard | null> => {
    try {
      while (activeForegroundPromises.size > 0) {
        await Promise.allSettled(Array.from(activeForegroundPromises));
      }
      if (hasCachedGeneratedBoard(difficulty, safeLevel)) return null;

      const worker = getPrefetchWorker();
      if (!worker) return null;

      const id = ++prefetchWorkerReqId;
      const res = await new Promise<ArtPrefetchWorkerResponse>((resolve, reject) => {
        prefetchWorkerPending.set(id, { resolve, reject });
        const msg: ArtPrefetchWorkerRequest = {
          id,
          type: 'puzzle',
          difficulty,
          level: safeLevel,
        };
        worker.postMessage(msg);
      });
      if (res.ok && res.board) {
        cacheGeneratedBoard(res.board);
        return res.board;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightBoardPrefetches.delete(key);
    }
  })();

  inFlightBoardPrefetches.set(key, workPromise);
  return workPromise;
}

let activeBoardWarmToken = 0;

/**
 * Predictively warms the next-level and alternate-difficulty boards on a background Web Worker
 * during browser idle periods, yielding cleanly without busy-waiting.
 */
export function prefetchUpcomingBoards(
  targets: ReadonlyArray<{ difficulty: DifficultyId; level: number }>
): Promise<void> {
  if (typeof window === 'undefined' || targets.length === 0) return Promise.resolve();

  const seen = new Set<string>();
  const pendingTargets: Array<{ difficulty: DifficultyId; level: number }> = [];
  for (const t of targets) {
    const safeLevel = Math.max(1, Math.floor(t.level));
    const key = `${t.difficulty}:${safeLevel}`;
    if (seen.has(key) || hasCachedGeneratedBoard(t.difficulty, safeLevel)) continue;
    seen.add(key);
    pendingTargets.push({ difficulty: t.difficulty, level: safeLevel });
  }
  if (pendingTargets.length === 0) return Promise.resolve();

  const token = ++activeBoardWarmToken;
  return (async () => {
    for (let i = 0; i < pendingTargets.length; i++) {
      if (token !== activeBoardWarmToken) return;
      const item = pendingTargets[i];
      await prefetchPuzzleBoardInWorker(item.difficulty, item.level);
      if (token === activeBoardWarmToken && i + 1 < pendingTargets.length) {
        await yieldToMain();
      }
    }
  })().catch(() => {
    // Silent predictive warm
  });
}

// Reset internal cache flags cleanly for automated test isolation
export function resetArtCacheStateForTest(): void {
  activeSweepToken += 1;
  activeBoardWarmToken += 1;
  activeSweepTargetsKey = null;
  activeSweepPromise = null;
  activeForegroundPromises.clear();
  persistedCacheLoaded = false;
  hydrationCompleted = false;
  persistedCacheEntries = [];
  hydrationPromise = null;
  persistQueue = Promise.resolve();
  idbAvailable = typeof indexedDB !== 'undefined';
  artworkDataCache.clear();
  cachedPuzzleKeys.clear();
  inFlightRequests.clear();
  inFlightPuzzleKeys.clear();
  inFlightBoardPrefetches.clear();
  prioritizedPuzzleKeys = new Set();
  cachedMetDeptTotals = null;
  delete cachedProviderTotals.artic;
  delete cachedProviderTotals.cleveland;
  delete cachedProviderTotals.met;
}

export async function saveCachedEntryForTest(entry: CachedArtEntry): Promise<void> {
  await hydratePersistedArtCache();
  await saveArtToPersistentCache(entry.cacheKey, entry.puzzleKey, entry.data);
}

if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
  void hydratePersistedArtCache();
}
