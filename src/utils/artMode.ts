import clevelandAccessionsJson from '../data/clevelandAccessions.json';
import { DIFFICULTY_ORDER, generatePuzzle } from '../engine/puzzleGenerator';
import { ArrowEntity, DifficultyId, PuzzleBoard } from '../types/game';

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

const PROVIDER_TOTALS_STORAGE_KEY = 'arrowway_art_totals_v4';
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
let prioritizedPuzzleKeys = new Set<string>();
let persistedCacheLoaded = false;
let hydrationCompleted = false;
let persistedCacheEntries: CachedArtEntry[] = [];
let hydrationPromise: Promise<void> | null = null;
let idbAvailable = typeof indexedDB !== 'undefined';
const TOUCH_THROTTLE_MS = 10_000;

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

interface LabColor {
  L: number;
  a: number;
  b: number;
}

function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(255, c)) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function rgbToLab(r: number, g: number, b: number): LabColor {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
  const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

function labToRgb(lab: LabColor): [number, number, number] {
  const fy = (lab.L + 16) / 116;
  const fx = lab.a / 500 + fy;
  const fz = fy - lab.b / 200;
  const finv = (t: number) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const x = 0.95047 * finv(fx);
  const y = 1.0 * finv(fy);
  const z = 1.08883 * finv(fz);
  return [
    linearToSrgb(x * 3.2404542 - y * 1.5371385 - z * 0.4985314),
    linearToSrgb(-x * 0.9692660 + y * 1.8760108 + z * 0.0415560),
    linearToSrgb(x * 0.0556434 - y * 0.2040259 + z * 1.0572252),
  ];
}

function labDistance(p: LabColor, q: LabColor): number {
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

function labChroma(p: LabColor): number {
  return Math.hypot(p.a, p.b);
}

const ARROW_CHROMA_BOOST = 1.28;
const ARROW_CLUSTER_SIGMA = 12;

function tuneLabForLightCanvas(lab: LabColor): string {
  // Light canvas (#FFFFFF): gently pull highlights below L=74 and boost chroma slightly
  // so thin arrow strokes preserve artwork hue and contrast against white background.
  const targetL = lab.L > 74 ? 74 - (lab.L - 74) * 0.12 : lab.L * 0.91;
  const [sr, sg, sb] = labToRgb({
    L: Math.max(4, targetL),
    a: lab.a * ARROW_CHROMA_BOOST,
    b: lab.b * ARROW_CHROMA_BOOST,
  });
  return `rgb(${sr}, ${sg}, ${sb})`;
}

function tuneLabForDarkCanvas(lab: LabColor): string {
  // Dark canvas (#0F172A): lift deep shadows above L=25 and boost chroma slightly
  // so thin arrow strokes retain color against dark slate.
  const targetL = lab.L < 27 ? 27 + (27 - lab.L) * 0.12 : 11 + (lab.L - 11) * 0.93;
  const [sr, sg, sb] = labToRgb({
    L: Math.min(97, Math.max(25, targetL)),
    a: lab.a * ARROW_CHROMA_BOOST,
    b: lab.b * ARROW_CHROMA_BOOST,
  });
  return `rgb(${sr}, ${sg}, ${sb})`;
}

export function shiftColorForLightCanvas(r: number, g: number, b: number): string {
  return tuneLabForLightCanvas(rgbToLab(r, g, b));
}

export function shiftColorForDarkCanvas(r: number, g: number, b: number): string {
  return tuneLabForDarkCanvas(rgbToLab(r, g, b));
}

export function invertColor(color: string): string {
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    if (hex.length === 3) {
      const r = 255 - parseInt(hex[0] + hex[0], 16);
      const g = 255 - parseInt(hex[1] + hex[1], 16);
      const b = 255 - parseInt(hex[2] + hex[2], 16);
      return `rgb(${r}, ${g}, ${b})`;
    }
    if (hex.length >= 6) {
      const r = 255 - parseInt(hex.slice(0, 2), 16);
      const g = 255 - parseInt(hex.slice(2, 4), 16);
      const b = 255 - parseInt(hex.slice(4, 6), 16);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  const match = color.match(/\d+/g);
  if (match && match.length >= 3) {
    const r = 255 - Math.min(255, Math.max(0, parseInt(match[0], 10)));
    const g = 255 - Math.min(255, Math.max(0, parseInt(match[1], 10)));
    const b = 255 - Math.min(255, Math.max(0, parseInt(match[2], 10)));
    return `rgb(${r}, ${g}, ${b})`;
  }
  return '#10B981';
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
  const labs = new Array<LabColor>(total);
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;

  for (let i = 0; i < total; i++) {
    const off = i * 4;
    const r = rgba[off] ?? 240;
    const g = rgba[off + 1] ?? 240;
    const b = rgba[off + 2] ?? 240;
    cellColors[i] = `rgb(${r}, ${g}, ${b})`;
    const lab = rgbToLab(r, g, b);
    labs[i] = lab;
    sumL += lab.L;
    sumA += lab.a;
    sumB += lab.b;
  }

  const safeTotal = Math.max(1, total);
  const globalMeanLab: LabColor = {
    L: sumL / safeTotal,
    a: sumA / safeTotal,
    b: sumB / safeTotal,
  };

  // Mild 3x3 Gaussian spatial fuzz in CIELAB to suppress 1-pixel speckles before scoring salience
  const fuzzedLabs = new Array<LabColor>(total);
  const kernel3 = [
    [1, 2, 1],
    [2, 4, 2],
    [1, 2, 1],
  ];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let wSum = 0;
      let accL = 0;
      let accA = 0;
      let accB = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = Math.min(rows - 1, Math.max(0, r + dr));
          const nc = Math.min(cols - 1, Math.max(0, c + dc));
          const w = kernel3[dr + 1][dc + 1];
          const lab = labs[nr * cols + nc];
          wSum += w;
          accL += lab.L * w;
          accA += lab.a * w;
          accB += lab.b * w;
        }
      }
      fuzzedLabs[r * cols + c] = {
        L: accL / wSum,
        a: accA / wSum,
        b: accB / wSum,
      };
    }
  }

  const arrowColorsLight: Record<string, string> = {};
  const arrowColorsDark: Record<string, string> = {};
  const twoSigmaSq = 2 * ARROW_CLUSTER_SIGMA * ARROW_CLUSTER_SIGMA;

  for (const arrow of arrows) {
    const idxs: number[] = [];
    for (const cell of arrow.cells) {
      if (cell.c < 0 || cell.c >= cols || cell.r < 0 || cell.r >= rows) continue;
      idxs.push(cell.r * cols + cell.c);
    }

    if (idxs.length === 0) {
      const fallback = rgbToLab(128, 128, 128);
      arrowColorsLight[arrow.id] = tuneLabForLightCanvas(fallback);
      arrowColorsDark[arrow.id] = tuneLabForDarkCanvas(fallback);
      continue;
    }

    // Pick the arrow's most distinctive/salient anchor cell relative to the global image average
    let anchorIdx = idxs[0];
    let bestScore = -1;
    for (const idx of idxs) {
      const fuzzedDist = labDistance(fuzzedLabs[idx], globalMeanLab);
      const rawDist = labDistance(labs[idx], globalMeanLab);
      const chroma = labChroma(labs[idx]);
      const score = fuzzedDist * 0.65 + rawDist * 0.35 + chroma * 0.2;
      if (score > bestScore) {
        bestScore = score;
        anchorIdx = idx;
      }
    }

    // Tight bilateral blend around the anchor pixel so matching neighbors smooth cleanly
    // while distinct edges and focal accents stay crisp instead of muddying together
    const anchorLab = labs[anchorIdx];
    let wSum = 0;
    let L = 0;
    let a = 0;
    let b = 0;
    for (const idx of idxs) {
      const d = labDistance(labs[idx], anchorLab);
      const w = Math.exp(-(d * d) / twoSigmaSq);
      wSum += w;
      L += labs[idx].L * w;
      a += labs[idx].a * w;
      b += labs[idx].b * w;
    }

    const blendedLab: LabColor = {
      L: L / wSum,
      a: a / wSum,
      b: b / wSum,
    };

    arrowColorsLight[arrow.id] = tuneLabForLightCanvas(blendedLab);
    arrowColorsDark[arrow.id] = tuneLabForDarkCanvas(blendedLab);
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

function readStoredProviderTotals(): Partial<Record<ArtProviderId, number>> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PROVIDER_TOTALS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Partial<Record<ArtProviderId, number>> = {};
    for (const id of ART_PROVIDERS) {
      const val = (parsed as Record<string, unknown>)[id];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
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
  if (typeof mem === 'number' && mem > 0) return mem;

  const stored = readStoredProviderTotals();
  const val = stored[provider];
  if (typeof val === 'number' && val > 0) {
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

function withCorsQuery(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('cors')) {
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
  const existing = getSavedMetDeptTotals();
  if (existing) return existing;

  const r1 = await fetch(buildMetDeptSearchUrl(1, 0), { signal });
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

  const r11 = await fetch(buildMetDeptSearchUrl(11, 0), { signal });
  if (!r11.ok) {
    throw new Error(`Met dept 11 count failed (${r11.status})`);
  }
  const j11 = (await r11.json()) as MetSearchResponse;
  const dept11Total = j11.total;
  if (typeof dept11Total !== 'number' || !Number.isFinite(dept11Total) || dept11Total <= 0) {
    throw new Error('Met dept 11 response missing total count');
  }

  return saveMetDeptTotals(dept1Total, dept11Total);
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

  const existing = getSavedProviderTotal(provider);
  if (existing !== null) {
    if (provider === 'met' && !getSavedMetDeptTotals()) {
      const totals = await fetchMetDeptTotals(signal);
      return totals.total;
    }
    return existing;
  }

  if (provider === 'artic') {
    const res = await fetch(buildArticSearchUrl(1), { signal });
    if (!res.ok) {
      throw new Error(`Artic count request failed (${res.status})`);
    }
    const json = (await res.json()) as ArticSearchResponse;
    const total = json.pagination?.total;
    if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
      throw new Error('Artic response missing total count');
    }
    return saveProviderTotal('artic', total);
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
    const safeIndex = Math.max(0, Math.floor(index));
    let sortOrder: 'asc' | 'desc' = 'asc';
    let page = safeIndex + 1;
    if (safeIndex >= 1000) {
      const totalForCalc = knownTotal ?? getSavedProviderTotal('artic') ?? 513;
      sortOrder = 'desc';
      const reversePage = Math.max(1, totalForCalc - safeIndex);
      page = reversePage <= 1000 ? reversePage : ((reversePage - 1) % 1000) + 1;
    }

    const res = await fetch(buildArticSearchUrl(page, sortOrder), { signal });
    if (!res.ok) {
      throw new Error(`Artic search failed (${res.status})`);
    }
    const json = (await res.json()) as ArticSearchResponse;
    if (getSavedProviderTotal('artic') === null && typeof json.pagination?.total === 'number' && json.pagination.total > 0) {
      saveProviderTotal('artic', json.pagination.total);
    }
    const rec = json.data?.[0];
    if (!rec || !rec.image_id) return null;
    const iiifBase = (json.config?.iiif_url || DEFAULT_IIIF_BASE).replace(/\/+$/, '');
    const websiteBase = (json.config?.website_url || DEFAULT_WEBSITE_BASE).replace(/\/+$/, '');
    const url843 = `${iiifBase}/${rec.image_id}/full/843,/0/default.jpg`;
    const url600 = `${iiifBase}/${rec.image_id}/full/600,/0/default.jpg`;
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
      corsCandidateUrls: [url843, url600],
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
      corsCandidateUrls: [webUrl, withCorsQuery(webUrl)],
    };
  }

  // The Met (direct client-side calls to dept 1 & dept 11 on-view canvas paintings)
  const totals = await fetchMetDeptTotals(signal);
  const safeIdx = Math.max(0, Math.floor(index)) % totals.total;
  const dept: 1 | 11 = safeIdx < totals.dept1Total ? 1 : 11;
  const offset = dept === 1 ? safeIdx : safeIdx - totals.dept1Total;

  const searchRes = await fetch(buildMetDeptSearchUrl(dept, offset), { signal });
  if (!searchRes.ok) {
    if (searchRes.status === 404 || searchRes.status === 400) return null;
    throw new Error(`Met search failed (${searchRes.status})`);
  }
  const searchJson = (await searchRes.json()) as MetSearchResponse;
  const objectID = searchJson.objectIDs?.[0];
  if (typeof objectID !== 'number' || !Number.isFinite(objectID)) return null;

  const objRes = await fetch(
    `https://collectionapi.metmuseum.org/public/collection/v1/objects/${objectID}`,
    { signal }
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
    corsCandidateUrls: [withCorsQuery(screenImageUrl), screenImageUrl],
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
        idbAvailable = true;
        resolve(req.result);
      };
      req.onerror = () => {
        idbAvailable = false;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbAvailable = false;
      resolve(null);
    }
  });
}

function readAllEntriesFromIdb(db: IDBDatabase): Promise<CachedArtEntry[]> {
  return new Promise((resolve) => {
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
        resolve(valid);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function syncEntriesToIdb(db: IDBDatabase, entries: CachedArtEntry[]): Promise<boolean> {
  return new Promise((resolve) => {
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
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function putSingleEntryToIdb(db: IDBDatabase, entry: CachedArtEntry): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(ART_DB_STORE, 'readwrite');
      tx.objectStore(ART_DB_STORE).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export function syncInProgressArtPriority(puzzleKeys: Iterable<string>): void {
  prioritizedPuzzleKeys = new Set(puzzleKeys);
  if (typeof window === 'undefined') return;
  if (hydrationCompleted && persistedCacheEntries.length <= MAX_CACHED_ART_COUNT) {
    return;
  }
  void hydratePersistedArtCache().then(() => {
    if (persistedCacheEntries.length > MAX_CACHED_ART_COUNT) {
      const pruned = pruneArtCacheEntries(
        persistedCacheEntries,
        getInProgressKeysFromStorage(),
        MAX_CACHED_ART_COUNT
      );
      void persistArtEntries(pruned);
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

async function persistArtEntries(entries: CachedArtEntry[]): Promise<void> {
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
  await persistArtEntries(next);
}

async function persistSingleTouchedEntry(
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
  await persistArtEntries(allEntries);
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
  void persistSingleTouchedEntry(updatedEntry, updated);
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

export async function loadPuzzleArtwork(
  board: PuzzleBoard,
  signal?: AbortSignal
): Promise<ArtworkPuzzleData> {
  await hydratePersistedArtCache();
  const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
  const puzzleKey = `${board.difficulty}:${board.level}`;
  const cached = getCachedPuzzleArtwork(board);
  if (cached) return cached;

  const existingPromise = inFlightRequests.get(cacheKey);
  if (existingPromise) return existingPromise;

  const promise = (async (): Promise<ArtworkPuzzleData> => {
    const seedKey = `${board.difficulty}:level:${board.level}`;
    const { provider, providerIndex, imageSeed } = selectProviderFromSeed(seedKey);

    let lastError: unknown = null;
    for (let providerOffset = 0; providerOffset < ART_PROVIDERS.length; providerOffset++) {
      const currentProvider = ART_PROVIDERS[(providerIndex + providerOffset) % ART_PROVIDERS.length];
      try {
        const total = await fetchTotalForProvider(currentProvider, signal);
        const startIndex = imageSeed % total;
        const maxAttempts =
          currentProvider === 'cleveland'
            ? Math.min(2, total)
            : Math.min(12, total);
        const stride = total <= 139 ? 1 : total % 137 === 0 ? 139 : 137;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const candidateIndex = (startIndex + attempt * stride) % total;
          const record = await fetchRecordAtIndex(currentProvider, candidateIndex, signal, total);
          if (!record) continue;

          for (const candidateImgUrl of record.corsCandidateUrls) {
            try {
              const img = await loadCorsImage(candidateImgUrl, signal);
              const rgba = sampleImageToGridPixels(img, board.cols, board.rows);
              const { cellColors, arrowColorsLight, arrowColorsDark } = buildArtworkColorsFromPixels(
                rgba,
                board.arrows,
                board.cols,
                board.rows
              );

              const naturalW = img.naturalWidth || img.width || board.cols;
              const naturalH = img.naturalHeight || img.height || board.rows;
              const imageAspect = Math.max(0.05, naturalW / Math.max(1, naturalH));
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
                cols: board.cols,
                rows: board.rows,
                cellColors,
                arrowColorsLight,
                arrowColorsDark,
              };
              await saveArtToPersistentCache(cacheKey, puzzleKey, result);
              return result;
            } catch (err) {
              if (err instanceof DOMException && err.name === 'AbortError') throw err;
              lastError = err;
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        lastError = err;
        if (providerOffset === 0 && currentProvider === provider) {
          // Fall through to next provider only if primary fails completely
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Unable to load artwork image');
  })();

  inFlightRequests.set(cacheKey, promise);
  inFlightPuzzleKeys.add(puzzleKey);
  try {
    return await promise;
  } finally {
    inFlightRequests.delete(cacheKey);
    inFlightPuzzleKeys.delete(puzzleKey);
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

export async function prefetchPuzzleArtwork(difficulty: DifficultyId, level: number): Promise<void> {
  if (typeof window === 'undefined' || level < 1) return;
  await hydratePersistedArtCache();
  const safeLevel = Math.floor(level);
  const puzzleKey = `${difficulty}:${safeLevel}`;
  if (hasCachedPuzzleArtwork(difficulty, safeLevel) || inFlightPuzzleKeys.has(puzzleKey)) {
    return;
  }
  const board = generatePuzzle(difficulty, safeLevel);
  const cacheKey = `${board.id}:${board.cols}x${board.rows}`;
  if (getCachedPuzzleArtwork(board) || inFlightRequests.has(cacheKey)) {
    return;
  }
  try {
    await loadPuzzleArtwork(board);
  } catch {
    // Silent background prefetch
  }
}

let activeSweepToken = 0;

/**
 * Hydrates durable storage (IndexedDB + index), cheaply sweeps the cache for the current level
 * of every difficulty (zero API requests when cached), and fetches/caches any missing entries.
 */
export function prefetchCurrentLevelsArt(
  levelsByDifficulty: Partial<Record<DifficultyId, number>>,
  activeDifficulty?: DifficultyId
): void {
  if (typeof window === 'undefined') return;
  const token = ++activeSweepToken;
  (async () => {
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

    for (const item of missing) {
      if (token !== activeSweepToken) return;
      await prefetchPuzzleArtwork(item.difficulty, item.level);
    }
  })().catch(() => {
    // Silent background sweep
  });
}

// Reset internal cache flags cleanly for automated test isolation
export function resetArtCacheStateForTest(): void {
  persistedCacheLoaded = false;
  hydrationCompleted = false;
  persistedCacheEntries = [];
  hydrationPromise = null;
  idbAvailable = typeof indexedDB !== 'undefined';
  artworkDataCache.clear();
  cachedPuzzleKeys.clear();
}

export async function saveCachedEntryForTest(entry: CachedArtEntry): Promise<void> {
  await hydratePersistedArtCache();
  await saveArtToPersistentCache(entry.cacheKey, entry.puzzleKey, entry.data);
}

if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
  void hydratePersistedArtCache();
}
