import { ArrowEntity } from '../types/game';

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
  const targetL = lab.L > 74 ? 74 - (lab.L - 74) * 0.12 : lab.L * 0.91;
  const [sr, sg, sb] = labToRgb({
    L: Math.max(4, targetL),
    a: lab.a * ARROW_CHROMA_BOOST,
    b: lab.b * ARROW_CHROMA_BOOST,
  });
  return `rgb(${sr}, ${sg}, ${sb})`;
}

function tuneLabForDarkCanvas(lab: LabColor): string {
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
