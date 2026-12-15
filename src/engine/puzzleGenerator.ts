import { ArrowEntity, DifficultyConfig, DifficultyId, Direction, GridCoord, PuzzleBoard } from '../types/game';

export const DIFFICULTY_CONFIGS: Record<DifficultyId, DifficultyConfig> = {
  classic: {
    id: 'classic',
    label: 'Nice',
    cols: 14,
    rows: 24,
    minLen: 2,
    maxLen: 6,
    straightBias: 0.14,
    description: '14×24 grid · 336 cells',
  },
  twisted: {
    id: 'twisted',
    label: 'Cool',
    cols: 20,
    rows: 34,
    minLen: 2,
    maxLen: 7,
    straightBias: 0.12,
    description: '20×34 grid · 680 cells',
  },
  intricate: {
    id: 'intricate',
    label: 'Groovy',
    cols: 28,
    rows: 48,
    minLen: 2,
    maxLen: 7,
    straightBias: 0.10,
    description: '28×48 grid · 1,344 cells',
  },
  master: {
    id: 'master',
    label: 'Gnarly',
    cols: 40,
    rows: 68,
    minLen: 2,
    maxLen: 8,
    straightBias: 0.08,
    description: '40×68 grid · 2,720 cells',
  },
  apex: {
    id: 'apex',
    label: 'Amazing',
    cols: 56,
    rows: 96,
    minLen: 2,
    maxLen: 8,
    straightBias: 0.07,
    description: '56×96 grid · 5,376 cells',
  },
};

export const DIFFICULTY_ORDER: DifficultyId[] = ['classic', 'twisted', 'intricate', 'master', 'apex'];

export const DIR_DELTA: Record<Direction, { dc: number; dr: number }> = {
  up: { dc: 0, dr: -1 },
  down: { dc: 0, dr: 1 },
  left: { dc: -1, dr: 0 },
  right: { dc: 1, dr: 0 },
};

const ALL_DIRS: Direction[] = ['up', 'down', 'left', 'right'];
const DIR_DX = [0, 0, -1, 1] as const;
const DIR_DY = [-1, 1, 0, 0] as const;

function coordKey(c: number, r: number): number {
  return r * 128 + c;
}

/**
 * Checks whether an arrow's straight exit ray hits any active arrow (or itself).
 * Returns null if clear to the edge, or the first blocking arrow ID + hit cell.
 */
export function findRayCollision(
  arrow: ArrowEntity,
  activeArrowsByCell: Map<number, string>,
  cols: number,
  rows: number
): { blockingArrowId: string; hitCell: GridCoord; distanceCells: number } | null {
  const head = arrow.cells[arrow.cells.length - 1];
  const { dc, dr } = DIR_DELTA[arrow.dir];
  let nc = head.c + dc;
  let nr = head.r + dr;
  let step = 1;

  while (nc >= 0 && nc < cols && nr >= 0 && nr < rows) {
    const occupant = activeArrowsByCell.get(coordKey(nc, nr));
    if (occupant !== undefined) {
      return {
        blockingArrowId: occupant,
        hitCell: { c: nc, r: nr },
        distanceCells: step,
      };
    }
    nc += dc;
    nr += dr;
    step += 1;
  }

  return null;
}

export function buildCellMap(arrows: ArrowEntity[]): Map<number, string> {
  const map = new Map<number, string>();
  for (const arrow of arrows) {
    for (const cell of arrow.cells) {
      map.set(coordKey(cell.c, cell.r), arrow.id);
    }
  }
  return map;
}

export function getFreeArrowIds(
  arrows: ArrowEntity[],
  cols: number,
  rows: number,
  precomputedCellMap?: Map<number, string>
): string[] {
  const cellMap = precomputedCellMap ?? buildCellMap(arrows);
  const free: string[] = [];
  for (const arrow of arrows) {
    if (!findRayCollision(arrow, cellMap, cols, rows)) {
      free.push(arrow.id);
    }
  }
  return free;
}

function runWavePeelSolver(
  arrows: { id?: string; cells: GridCoord[]; dir: Direction }[],
  cols: number,
  rows: number,
  alreadyClearedIds?: ReadonlySet<string>,
  collectOrder = false
): {
  solveOrder: string[];
  solvable: boolean;
  initialFreeCount: number;
  cascadeDepth: number;
} {
  const remaining = alreadyClearedIds
    ? arrows.filter((a) => !a.id || !alreadyClearedIds.has(a.id))
    : arrows;
  if (remaining.length === 0) {
    return { solveOrder: [], solvable: true, initialFreeCount: 0, cascadeDepth: 0 };
  }

  const owner = new Int32Array(cols * rows).fill(-1);
  for (let i = 0; i < remaining.length; i++) {
    for (const cell of remaining[i].cells) {
      owner[cell.r * cols + cell.c] = i;
    }
  }

  const alive = new Uint8Array(remaining.length).fill(1);
  const solveOrder: string[] = [];
  let remainingCount = remaining.length;
  let initialFreeCount = 0;
  let cascadeDepth = 0;

  while (remainingCount > 0) {
    const waveFree: number[] = [];
    for (let i = 0; i < remaining.length; i++) {
      if (!alive[i]) continue;
      const a = remaining[i];
      const head = a.cells[a.cells.length - 1];
      const { dc, dr } = DIR_DELTA[a.dir];
      let nc = head.c + dc;
      let nr = head.r + dr;
      let blocked = false;
      while (nc >= 0 && nc < cols && nr >= 0 && nr < rows) {
        if (owner[nr * cols + nc] !== -1) {
          blocked = true;
          break;
        }
        nc += dc;
        nr += dr;
      }
      if (!blocked) {
        waveFree.push(i);
      }
    }

    if (cascadeDepth === 0) {
      initialFreeCount = waveFree.length;
    }
    if (waveFree.length === 0) {
      return { solveOrder, solvable: false, initialFreeCount, cascadeDepth };
    }

    for (const idx of waveFree) {
      alive[idx] = 0;
      if (collectOrder && remaining[idx].id) {
        solveOrder.push(remaining[idx].id);
      }
      for (const cell of remaining[idx].cells) {
        owner[cell.r * cols + cell.c] = -1;
      }
    }
    remainingCount -= waveFree.length;
    cascadeDepth += 1;
  }

  return { solveOrder, solvable: true, initialFreeCount, cascadeDepth };
}

/**
 * Computes a valid wave-by-wave solve order for all arrows not in alreadyClearedIds.
 */
export function computeSolveOrder(
  arrows: ArrowEntity[],
  cols: number,
  rows: number,
  alreadyClearedIds?: ReadonlySet<string>
): string[] {
  return runWavePeelSolver(arrows, cols, rows, alreadyClearedIds, true).solveOrder;
}

/**
 * Fast O(N) solvability verifier using flat typed arrays.
 */
function analyzeSolvability(
  arrows: { cells: GridCoord[]; dir: Direction }[],
  cols: number,
  rows: number
): {
  solvable: boolean;
  initialFreeCount: number;
  cascadeDepth: number;
} {
  const { solvable, initialFreeCount, cascadeDepth } = runWavePeelSolver(arrows, cols, rows, undefined, false);
  return { solvable, initialFreeCount, cascadeDepth };
}

/**
 * FNV-1a 32-bit string hash + Mulberry32 deterministic PRNG.
 */
function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MutableArrow {
  cells: GridCoord[];
  dir: Direction;
  raySet: Set<number>;
}

function buildRaySet(head: GridCoord, dir: Direction, cols: number, rows: number): Set<number> {
  const { dc, dr } = DIR_DELTA[dir];
  const ray = new Set<number>();
  let rc = head.c + dc;
  let rr = head.r + dr;
  while (rc >= 0 && rc < cols && rr >= 0 && rr < rows) {
    ray.add(rr * cols + rc);
    rc += dc;
    rr += dr;
  }
  return ray;
}

function generateCandidateBoard(
  config: DifficultyConfig,
  rng: () => number
): {
  arrows: ArrowEntity[];
  score: number;
  coverage: number;
  initialFreeCount: number;
  cascadeDepth: number;
} | null {
  const { cols, rows, minLen, maxLen, straightBias } = config;
  const totalCells = cols * rows;
  const owner = new Int32Array(totalCells).fill(-1);

  // Incremental ray-clear cache for Phase 1 reverse-peeling
  const rayClear = new Uint8Array(totalCells * 4).fill(1);
  const openDirCount = new Uint8Array(totalCells).fill(4);
  const cellRayWatchers: number[][] = Array.from({ length: totalCells }, () => []);

  const arrows: MutableArrow[] = [];
  const blockerCounts: number[] = [];

  const visitStamp = new Int32Array(totalCells);
  const forbidStamp = new Int32Array(totalCells);
  let stampCounter = 1;

  // Compact list of unfilled indices for fast Phase 1 scanning
  let emptyIndices = new Int32Array(totalCells);
  for (let i = 0; i < totalCells; i++) emptyIndices[i] = i;
  let emptyCount = totalCells;

  const markCellOccupied = (c: number, r: number, slotIdx: number) => {
    const idx = r * cols + c;
    owner[idx] = slotIdx;

    for (let xc = c - 1; xc >= 0; xc--) {
      const xIdx = r * cols + xc;
      if (owner[xIdx] !== -1) break;
      if (rayClear[xIdx * 4 + 3]) {
        rayClear[xIdx * 4 + 3] = 0;
        openDirCount[xIdx] -= 1;
      }
    }
    for (let xc = c + 1; xc < cols; xc++) {
      const xIdx = r * cols + xc;
      if (owner[xIdx] !== -1) break;
      if (rayClear[xIdx * 4 + 2]) {
        rayClear[xIdx * 4 + 2] = 0;
        openDirCount[xIdx] -= 1;
      }
    }
    for (let xr = r - 1; xr >= 0; xr--) {
      const xIdx = xr * cols + c;
      if (owner[xIdx] !== -1) break;
      if (rayClear[xIdx * 4 + 1]) {
        rayClear[xIdx * 4 + 1] = 0;
        openDirCount[xIdx] -= 1;
      }
    }
    for (let xr = r + 1; xr < rows; xr++) {
      const xIdx = xr * cols + c;
      if (owner[xIdx] !== -1) break;
      if (rayClear[xIdx * 4 + 0]) {
        rayClear[xIdx * 4 + 0] = 0;
        openDirCount[xIdx] -= 1;
      }
    }
  };

  // Phase 1: Reverse-peeling placement using top-K selection (flat typed buffers, zero object churn)
  const TOP_K = 8;
  const topC = new Int32Array(TOP_K);
  const topR = new Int32Array(TOP_K);
  const topD = new Int8Array(TOP_K);
  const topP = new Float64Array(TOP_K);
  let topLen = 0;
  const rayIndices: number[] = [];
  let attemptsWithoutPlacement = 0;

  while (attemptsWithoutPlacement < 8) {
    topLen = 0;
    let minTopPriority = -1e9;
    let writeEmpty = 0;

    for (let e = 0; e < emptyCount; e++) {
      const idx = emptyIndices[e];
      if (owner[idx] !== -1) continue;
      emptyIndices[writeEmpty++] = idx;

      const openDirs = openDirCount[idx];
      if (openDirs === 0) continue;

      const c = idx % cols;
      const r = (idx / cols) | 0;

      let emptyDeg = 0;
      if (c > 0 && owner[idx - 1] === -1) emptyDeg++;
      if (c + 1 < cols && owner[idx + 1] === -1) emptyDeg++;
      if (r > 0 && owner[idx - cols] === -1) emptyDeg++;
      if (r + 1 < rows && owner[idx + cols] === -1) emptyDeg++;
      if (emptyDeg === 0) continue;

      let watcherBonus = 0;
      const watchers = cellRayWatchers[idx];
      for (let w = 0; w < watchers.length; w++) {
        watcherBonus += blockerCounts[watchers[w]] === 0 ? 5.2 : 1.5;
      }

      const idx4 = idx * 4;
      for (let dIdx = 0; dIdx < 4; dIdx++) {
        if (!rayClear[idx4 + dIdx]) continue;
        const dc = DIR_DX[dIdx];
        const dr = DIR_DY[dIdx];

        const fnc = c + dc;
        const fnr = r + dr;
        const forwardIsEmpty =
          fnc >= 0 && fnc < cols && fnr >= 0 && fnr < rows && owner[fnr * cols + fnc] === -1 ? 1 : 0;
        if (emptyDeg - forwardIsEmpty <= 0) continue;

        const snc = c - dc;
        const snr = r - dr;
        const hasStraightNeck =
          snc >= 0 && snc < cols && snr >= 0 && snr < rows && owner[snr * cols + snc] === -1;

        let priority = (hasStraightNeck ? 4.2 : 0.3) + watcherBonus + (4 - openDirs) * 0.65;
        if (emptyDeg === 1) priority += 2.8;
        priority += rng() * 1.8;

        if (topLen < TOP_K) {
          topC[topLen] = c;
          topR[topLen] = r;
          topD[topLen] = dIdx;
          topP[topLen] = priority;
          topLen += 1;
          if (topLen === TOP_K) {
            minTopPriority = topP[0];
            for (let t = 1; t < TOP_K; t++) {
              if (topP[t] < minTopPriority) minTopPriority = topP[t];
            }
          }
        } else if (priority > minTopPriority) {
          let minIdx = 0;
          for (let t = 1; t < TOP_K; t++) {
            if (topP[t] < topP[minIdx]) minIdx = t;
          }
          topC[minIdx] = c;
          topR[minIdx] = r;
          topD[minIdx] = dIdx;
          topP[minIdx] = priority;
          minTopPriority = topP[0];
          for (let t = 1; t < TOP_K; t++) {
            if (topP[t] < minTopPriority) minTopPriority = topP[t];
          }
        }
      }
    }

    emptyCount = writeEmpty;
    if (topLen === 0) break;

    const chosenPoolIdx = Math.floor(rng() * topLen);
    const hc = topC[chosenPoolIdx];
    const hr = topR[chosenPoolIdx];
    const headDirIdx = topD[chosenPoolIdx];
    const dir = ALL_DIRS[headDirIdx];
    const headDc = DIR_DX[headDirIdx];
    const headDr = DIR_DY[headDirIdx];
    const stamp = ++stampCounter;

    rayIndices.length = 0;
    {
      let rc = hc + headDc;
      let rr = hr + headDr;
      while (rc >= 0 && rc < cols && rr >= 0 && rr < rows) {
        const rIdx = rr * cols + rc;
        rayIndices.push(rIdx);
        forbidStamp[rIdx] = stamp;
        rc += headDc;
        rr += headDr;
      }
    }

    const targetLen = minLen + Math.floor(rng() * (maxLen - minLen + 1));
    const path: GridCoord[] = [{ c: hc, r: hr }];
    visitStamp[hr * cols + hc] = stamp;

    let curC = hc;
    let curR = hr;
    let prevStepDc = -headDc;
    let prevStepDr = -headDr;

    for (let step = 1; step < targetLen; step++) {
      let hasBest = false;
      let bestC = 0;
      let bestR = 0;
      let bestDc = 0;
      let bestDr = 0;
      let bestScore = 0;

      for (let nIdx = 0; nIdx < 4; nIdx++) {
        const dc = DIR_DX[nIdx];
        const dr = DIR_DY[nIdx];
        const nc = curC + dc;
        const nr = curR + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const nCellIdx = nr * cols + nc;
        if (owner[nCellIdx] !== -1) continue;
        if (visitStamp[nCellIdx] === stamp || forbidStamp[nCellIdx] === stamp) continue;

        let score = 0;
        if (step === 1) {
          if (dc === -headDc && dr === -headDr) {
            score += 22;
          }
        } else {
          const isStraight = dc === prevStepDc && dr === prevStepDr;
          score += isStraight ? straightBias * 6 : (1 - straightBias) * 4.5;
        }

        const watchers = cellRayWatchers[nCellIdx];
        for (let w = 0; w < watchers.length; w++) {
          score += blockerCounts[watchers[w]] === 0 ? 6.5 : 2.0;
        }

        const openDirs = openDirCount[nCellIdx];
        if (openDirs === 0) score += 3.5;
        else if (openDirs === 1) score += 1.4;

        let emptyNeighbors = 0;
        let createsIsolatedCell = false;
        for (let cIdx = 0; cIdx < 4; cIdx++) {
          const xc = nc + DIR_DX[cIdx];
          const xr = nr + DIR_DY[cIdx];
          if (xc >= 0 && xc < cols && xr >= 0 && xr < rows) {
            const xIdx = xr * cols + xc;
            if (owner[xIdx] === -1 && visitStamp[xIdx] !== stamp) {
              emptyNeighbors += 1;
              let rem = 0;
              if (xc > 0 && xIdx - 1 !== nCellIdx && owner[xIdx - 1] === -1 && visitStamp[xIdx - 1] !== stamp) rem++;
              if (xc + 1 < cols && xIdx + 1 !== nCellIdx && owner[xIdx + 1] === -1 && visitStamp[xIdx + 1] !== stamp) rem++;
              if (xr > 0 && xIdx - cols !== nCellIdx && owner[xIdx - cols] === -1 && visitStamp[xIdx - cols] !== stamp) rem++;
              if (xr + 1 < rows && xIdx + cols !== nCellIdx && owner[xIdx + cols] === -1 && visitStamp[xIdx + cols] !== stamp) rem++;
              if (rem === 0) createsIsolatedCell = true;
            }
          }
        }

        if (emptyNeighbors === 0 && step < targetLen - 1) {
          score += 5.5;
        } else if (createsIsolatedCell) {
          score -= 18;
        } else {
          score += (4 - emptyNeighbors) * 1.1;
        }

        score += rng() * 1.2;

        if (!hasBest || score > bestScore) {
          hasBest = true;
          bestC = nc;
          bestR = nr;
          bestDc = dc;
          bestDr = dr;
          bestScore = score;
        }
      }

      if (!hasBest) break;
      path.push({ c: bestC, r: bestR });
      visitStamp[bestR * cols + bestC] = stamp;
      prevStepDc = bestDc;
      prevStepDr = bestDr;
      curC = bestC;
      curR = bestR;
    }

    if (path.length < 2) {
      attemptsWithoutPlacement += 1;
      continue;
    }

    attemptsWithoutPlacement = 0;
    const arrowIdx = arrows.length;
    const orderedCells = path.reverse();

    for (const cell of orderedCells) {
      markCellOccupied(cell.c, cell.r, arrowIdx);
      const watchers = cellRayWatchers[cell.r * cols + cell.c];
      for (let w = 0; w < watchers.length; w++) {
        blockerCounts[watchers[w]] += 1;
      }
    }

    for (let r = 0; r < rayIndices.length; r++) {
      cellRayWatchers[rayIndices[r]].push(arrowIdx);
    }

    arrows.push({
      cells: orderedCells,
      dir,
      raySet: new Set(rayIndices),
    });
    blockerCounts.push(0);
  }

  // Phase 2 state setup (supports dynamic insertion, removal, tail-extension, splicing, and local rebuild)
  owner.fill(-1);
  const headDir = new Int8Array(totalCells).fill(-1);
  const active: boolean[] = new Array(arrows.length).fill(true);

  for (let i = 0; i < arrows.length; i++) {
    for (const cell of arrows[i].cells) {
      owner[cell.r * cols + cell.c] = i;
    }
    const h = arrows[i].cells[arrows[i].cells.length - 1];
    headDir[h.r * cols + h.c] = ALL_DIRS.indexOf(arrows[i].dir);
  }

  const getWatchersOfCell = (c: number, r: number): number[] => {
    const watchers: number[] = [];
    const rowBase = r * cols;
    for (let xc = c - 1; xc >= 0; xc--) {
      const idx = rowBase + xc;
      if (headDir[idx] === 3 && owner[idx] !== -1) watchers.push(owner[idx]);
    }
    for (let xc = c + 1; xc < cols; xc++) {
      const idx = rowBase + xc;
      if (headDir[idx] === 2 && owner[idx] !== -1) watchers.push(owner[idx]);
    }
    for (let xr = r - 1; xr >= 0; xr--) {
      const idx = xr * cols + c;
      if (headDir[idx] === 1 && owner[idx] !== -1) watchers.push(owner[idx]);
    }
    for (let xr = r + 1; xr < rows; xr++) {
      const idx = xr * cols + c;
      if (headDir[idx] === 0 && owner[idx] !== -1) watchers.push(owner[idx]);
    }
    return watchers;
  };

  let bfsStamp: number[] = new Array(arrows.length + 128).fill(0);
  let targetStamp: number[] = new Array(arrows.length + 128).fill(0);
  const outgoingVer: number[] = new Array(arrows.length + 128).fill(0);
  const outgoingAdj: number[][] = Array.from({ length: arrows.length + 128 }, () => []);
  const edgeDedupeStamp: number[] = new Array(arrows.length + 128).fill(0);
  let boardMutVer = 1;
  let edgeDedupeCounter = 1;
  let bfsCounter = 1;
  let targetCounter = 1;
  const bfsQueue: number[] = [];

  const ensureStampCapacity = (len: number) => {
    while (bfsStamp.length < len) bfsStamp.push(0);
    while (targetStamp.length < len) targetStamp.push(0);
    while (outgoingVer.length < len) outgoingVer.push(0);
    while (outgoingAdj.length < len) outgoingAdj.push([]);
    while (edgeDedupeStamp.length < len) edgeDedupeStamp.push(0);
  };

  const createsCycle = (
    startArrows: readonly number[],
    forbiddenA: readonly number[],
    forbiddenB?: readonly number[]
  ): boolean => {
    const hasForbiddenB = forbiddenB !== undefined && forbiddenB.length > 0;
    if (startArrows.length === 0 || (forbiddenA.length === 0 && !hasForbiddenB)) {
      return false;
    }
    ensureStampCapacity(arrows.length + 8);
    const tStamp = ++targetCounter;
    for (let i = 0; i < forbiddenA.length; i++) {
      targetStamp[forbiddenA[i]] = tStamp;
    }
    if (hasForbiddenB) {
      for (let i = 0; i < forbiddenB.length; i++) {
        targetStamp[forbiddenB[i]] = tStamp;
      }
    }

    const vStamp = ++bfsCounter;
    bfsQueue.length = 0;
    for (let i = 0; i < startArrows.length; i++) {
      const s = startArrows[i];
      if (s < 0 || !active[s]) continue;
      if (targetStamp[s] === tStamp) return true;
      if (bfsStamp[s] !== vStamp) {
        bfsStamp[s] = vStamp;
        bfsQueue.push(s);
      }
    }

    let qHead = 0;
    while (qHead < bfsQueue.length) {
      const curIdx = bfsQueue[qHead++];
      const adj = outgoingAdj[curIdx];
      if (outgoingVer[curIdx] !== boardMutVer) {
        adj.length = 0;
        const cur = arrows[curIdx];
        const h = cur.cells[cur.cells.length - 1];
        const { dc, dr } = DIR_DELTA[cur.dir];
        const dStamp = ++edgeDedupeCounter;
        let rc = h.c + dc;
        let rr = h.r + dr;
        while (rc >= 0 && rc < cols && rr >= 0 && rr < rows) {
          const occ = owner[rr * cols + rc];
          if (occ !== -1 && occ !== curIdx && active[occ] && edgeDedupeStamp[occ] !== dStamp) {
            edgeDedupeStamp[occ] = dStamp;
            adj.push(occ);
          }
          rc += dc;
          rr += dr;
        }
        outgoingVer[curIdx] = boardMutVer;
      }

      for (let k = 0; k < adj.length; k++) {
        const occ = adj[k];
        if (targetStamp[occ] === tStamp) return true;
        if (bfsStamp[occ] !== vStamp) {
          bfsStamp[occ] = vStamp;
          bfsQueue.push(occ);
        }
      }
    }
    return false;
  };

  const unplaceArrow = (idx: number) => {
    if (!active[idx]) return;
    active[idx] = false;
    const a = arrows[idx];
    const h = a.cells[a.cells.length - 1];
    headDir[h.r * cols + h.c] = -1;
    for (const cell of a.cells) {
      owner[cell.r * cols + cell.c] = -1;
    }
    boardMutVer += 1;
  };

  const trySpawnArrowAt = (c: number, r: number, preferredLen: number): boolean => {
    const idx = r * cols + c;
    if (owner[idx] !== -1) return false;

    const dirOrder = [...ALL_DIRS];
    for (let k = dirOrder.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      const tmp = dirOrder[k];
      dirOrder[k] = dirOrder[j];
      dirOrder[j] = tmp;
    }

    for (const dir of dirOrder) {
      const { dc, dr } = DIR_DELTA[dir];
      const raySet = new Set<number>();
      const rayBlockers = new Set<number>();
      let rc = c + dc;
      let rr = r + dr;
      while (rc >= 0 && rc < cols && rr >= 0 && rr < rows) {
        const rIdx = rr * cols + rc;
        raySet.add(rIdx);
        const occ = owner[rIdx];
        if (occ !== -1 && active[occ]) {
          rayBlockers.add(occ);
        }
        rc += dc;
        rr += dr;
      }

      const rayBlockerArr = Array.from(rayBlockers);
      const headWatchers = getWatchersOfCell(c, r);
      if (createsCycle(rayBlockerArr, headWatchers)) continue;

      const path: GridCoord[] = [{ c, r }];
      const pathIdxSet = new Set<number>([idx]);
      const allWatchersArr: number[] = [...headWatchers];
      const allWatchersSet = new Set<number>(headWatchers);

      let curC = c;
      let curR = r;
      for (let step = 1; step < preferredLen; step++) {
        let chosen: { c: number; r: number; watchers: number[]; score: number } | null = null;

        for (let nIdx = 0; nIdx < 4; nIdx++) {
          const nd = DIR_DELTA[ALL_DIRS[nIdx]];
          const nc = curC + nd.dc;
          const nr = curR + nd.dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const nCellIdx = nr * cols + nc;
          if (owner[nCellIdx] !== -1 || pathIdxSet.has(nCellIdx) || raySet.has(nCellIdx)) continue;

          const cellWatchers = getWatchersOfCell(nc, nr);
          if (
            rayBlockerArr.length > 0 &&
            (allWatchersArr.length > 0 || cellWatchers.length > 0) &&
            createsCycle(rayBlockerArr, allWatchersArr, cellWatchers)
          ) {
            continue;
          }

          let emptyDeg = 0;
          let isolatesNeighbor = false;
          for (let k = 0; k < 4; k++) {
            const kd = DIR_DELTA[ALL_DIRS[k]];
            const xc = nc + kd.dc;
            const xr = nr + kd.dr;
            if (xc >= 0 && xc < cols && xr >= 0 && xr < rows) {
              const xIdx = xr * cols + xc;
              if (owner[xIdx] === -1 && !pathIdxSet.has(xIdx)) {
                emptyDeg++;
                let rem = 0;
                if (xc > 0 && xIdx - 1 !== nCellIdx && owner[xIdx - 1] === -1 && !pathIdxSet.has(xIdx - 1)) rem++;
                if (xc + 1 < cols && xIdx + 1 !== nCellIdx && owner[xIdx + 1] === -1 && !pathIdxSet.has(xIdx + 1)) rem++;
                if (xr > 0 && xIdx - cols !== nCellIdx && owner[xIdx - cols] === -1 && !pathIdxSet.has(xIdx - cols)) rem++;
                if (xr + 1 < rows && xIdx + cols !== nCellIdx && owner[xIdx + cols] === -1 && !pathIdxSet.has(xIdx + cols)) rem++;
                if (rem === 0) isolatesNeighbor = true;
              }
            }
          }

          let score = (4 - emptyDeg) * 3;
          if (step === 1 && nd.dc === -dc && nd.dr === -dr) score += 6;
          if (emptyDeg === 0 && step < preferredLen - 1) score += 8;
          else if (isolatesNeighbor) score -= 20;
          score += rng() * 0.8;

          if (!chosen || score > chosen.score) {
            chosen = { c: nc, r: nr, watchers: cellWatchers, score };
          }
        }

        if (!chosen) break;
        path.push({ c: chosen.c, r: chosen.r });
        pathIdxSet.add(chosen.r * cols + chosen.c);
        for (const w of chosen.watchers) {
          if (!allWatchersSet.has(w)) {
            allWatchersSet.add(w);
            allWatchersArr.push(w);
          }
        }
        curC = chosen.c;
        curR = chosen.r;
      }

      if (path.length >= 2) {
        const ordered = path.reverse();
        const newIdx = arrows.length;
        arrows.push({ cells: ordered, dir, raySet });
        active.push(true);
        ensureStampCapacity(arrows.length + 8);
        for (const cell of ordered) {
          owner[cell.r * cols + cell.c] = newIdx;
        }
        headDir[r * cols + c] = ALL_DIRS.indexOf(dir);
        boardMutVer += 1;
        return true;
      }
    }
    return false;
  };

  const getEmptyCells = (): GridCoord[] => {
    const empty: GridCoord[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (owner[r * cols + c] === -1) empty.push({ c, r });
      }
    }
    return empty;
  };

  const runTailAndSplicePass = (lenCap: number) => {
    let changed = true;
    while (changed) {
      changed = false;

      // 1. Tail extension
      for (let i = 0; i < arrows.length; i++) {
        if (!active[i]) continue;
        const a = arrows[i];
        if (a.cells.length >= lenCap) continue;
        const tail = a.cells[0];

        let bestCand: { c: number; r: number; emptyDeg: number } | null = null;
        for (let nIdx = 0; nIdx < 4; nIdx++) {
          const nd = DIR_DELTA[ALL_DIRS[nIdx]];
          const nc = tail.c + nd.dc;
          const nr = tail.r + nd.dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const cIdx = nr * cols + nc;
          if (owner[cIdx] !== -1 || a.raySet.has(cIdx)) continue;

          const watchers = getWatchersOfCell(nc, nr);
          if (createsCycle([i], watchers)) continue;

          let emptyDeg = 0;
          if (nc > 0 && owner[cIdx - 1] === -1) emptyDeg++;
          if (nc + 1 < cols && owner[cIdx + 1] === -1) emptyDeg++;
          if (nr > 0 && owner[cIdx - cols] === -1) emptyDeg++;
          if (nr + 1 < rows && owner[cIdx + cols] === -1) emptyDeg++;
          if (!bestCand || emptyDeg < bestCand.emptyDeg) {
            bestCand = { c: nc, r: nr, emptyDeg };
          }
        }

        if (bestCand) {
          a.cells.unshift({ c: bestCand.c, r: bestCand.r });
          owner[bestCand.r * cols + bestCand.c] = i;
          boardMutVer += 1;
          changed = true;
        }
      }

      // 2. 2-cell U-detour splice into adjacent body segments: A[k] -> E1 -> E2 -> A[k+1]
      for (let i = 0; i < arrows.length; i++) {
        if (!active[i]) continue;
        const a = arrows[i];
        if (a.cells.length + 2 > lenCap) continue;

        let spliced = false;
        for (let k = 0; k < a.cells.length - 1; k++) {
          const p = a.cells[k];
          const q = a.cells[k + 1];
          const pdc = q.c - p.c;
          const perps =
            pdc !== 0
              ? [
                  { dc: 0, dr: -1 },
                  { dc: 0, dr: 1 },
                ]
              : [
                  { dc: -1, dr: 0 },
                  { dc: 1, dr: 0 },
                ];

          for (const perp of perps) {
            const e1c = p.c + perp.dc;
            const e1r = p.r + perp.dr;
            const e2c = q.c + perp.dc;
            const e2r = q.r + perp.dr;
            if (e1c < 0 || e1c >= cols || e1r < 0 || e1r >= rows) continue;
            if (e2c < 0 || e2c >= cols || e2r < 0 || e2r >= rows) continue;
            const idx1 = e1r * cols + e1c;
            const idx2 = e2r * cols + e2c;
            if (owner[idx1] !== -1 || owner[idx2] !== -1) continue;
            if (a.raySet.has(idx1) || a.raySet.has(idx2)) continue;

            if (
              createsCycle([i], getWatchersOfCell(e1c, e1r), getWatchersOfCell(e2c, e2r))
            ) {
              continue;
            }

            a.cells.splice(k + 1, 0, { c: e1c, r: e1r }, { c: e2c, r: e2r });
            owner[idx1] = i;
            owner[idx2] = i;
            boardMutVer += 1;
            spliced = true;
            changed = true;
            break;
          }
          if (spliced) break;
        }
      }
    }
  };

  const fillPockets = (tailLenCap: number) => {
    let progress = true;
    while (progress) {
      progress = false;
      const empties = getEmptyCells();
      for (let i = 0; i < empties.length; i++) {
        const { c, r } = empties[i];
        if (owner[r * cols + c] !== -1) continue;
        const prefLen = minLen + Math.floor(rng() * (maxLen - minLen + 1));
        if (trySpawnArrowAt(c, r, prefLen)) {
          progress = true;
        }
      }
      runTailAndSplicePass(tailLenCap);
    }
  };

  // Phase 2A: Pack pockets keeping arrow lengths balanced near maxLen
  fillPockets(maxLen + 3);

  // Phase 2B: Allow longer tail extensions for isolated leftovers
  runTailAndSplicePass(maxLen + 14);

  // Phase 2C: Targeted local repair for 100% grid occupancy
  const trySplitToAbsorb = (e: GridCoord): boolean => {
    for (let nIdx = 0; nIdx < 4; nIdx++) {
      const nd = DIR_DELTA[ALL_DIRS[nIdx]];
      const ac = e.c + nd.dc;
      const ar = e.r + nd.dr;
      if (ac < 0 || ac >= cols || ar < 0 || ar >= rows) continue;
      const aIdx = owner[ar * cols + ac];
      if (aIdx === -1 || !active[aIdx]) continue;
      const a = arrows[aIdx];
      const segPos = a.cells.findIndex((cell) => cell.c === ac && cell.r === ar);
      if (segPos < 1 || a.cells.length - (segPos + 1) < 2) continue;

      const backCells = [...a.cells.slice(0, segPos + 1), e];
      const frontCells = a.cells.slice(segPos + 1);
      const backHead = backCells[backCells.length - 1];

      const savedCells = a.cells;
      const savedDir = a.dir;
      const savedRay = a.raySet;

      for (let k = 0; k <= segPos; k++) {
        owner[savedCells[k].r * cols + savedCells[k].c] = -1;
      }
      a.cells = frontCells;
      boardMutVer += 1;

      let splitWorked = false;
      for (const dir of ALL_DIRS) {
        const rSet = buildRaySet(backHead, dir, cols, rows);
        let hitsSelf = false;
        for (const bc of backCells) {
          if (rSet.has(bc.r * cols + bc.c)) {
            hitsSelf = true;
            break;
          }
        }
        if (hitsSelf) continue;

        const rayBlockers = new Set<number>();
        rSet.forEach((rIdx) => {
          const occ = owner[rIdx];
          if (occ !== -1 && active[occ]) rayBlockers.add(occ);
        });

        const watchers = new Set<number>();
        for (const bc of backCells) {
          for (const w of getWatchersOfCell(bc.c, bc.r)) watchers.add(w);
        }

        const directSelfLoop = rayBlockers.has(aIdx) && watchers.has(aIdx);
        if (!directSelfLoop && !createsCycle(Array.from(rayBlockers), Array.from(watchers))) {
          const newIdx = arrows.length;
          arrows.push({ cells: backCells, dir, raySet: rSet });
          active.push(true);
          ensureStampCapacity(arrows.length + 8);
          for (const bc of backCells) {
            owner[bc.r * cols + bc.c] = newIdx;
          }
          headDir[backHead.r * cols + backHead.c] = ALL_DIRS.indexOf(dir);
          boardMutVer += 1;
          splitWorked = true;
          break;
        }
      }

      if (splitWorked) return true;

      a.cells = savedCells;
      a.dir = savedDir;
      a.raySet = savedRay;
      for (const c of savedCells) {
        owner[c.r * cols + c.c] = aIdx;
      }
      boardMutVer += 1;
    }
    return false;
  };

  let repairRounds = 0;
  while (repairRounds < 28) {
    const emptyList = getEmptyCells();
    if (emptyList.length === 0) break;
    repairRounds++;

    let repairedOne = false;
    for (const e of emptyList) {
      if (trySplitToAbsorb(e)) {
        repairedOne = true;
        break;
      }
    }
    if (repairedOne) {
      fillPockets(maxLen + 14);
      continue;
    }

    const target = emptyList[Math.floor(rng() * emptyList.length)];
    const adjArrows = new Set<number>();
    for (let nIdx = 0; nIdx < 4; nIdx++) {
      const nd = DIR_DELTA[ALL_DIRS[nIdx]];
      const nc = target.c + nd.dc;
      const nr = target.r + nd.dr;
      if (nc >= 0 && nc < cols && nr >= 0 && nr < rows) {
        const occ = owner[nr * cols + nc];
        if (occ !== -1 && active[occ]) adjArrows.add(occ);
      }
    }

    const watchersOfTarget = getWatchersOfCell(target.c, target.r);
    if (watchersOfTarget.length > 0 && adjArrows.size < 3) {
      adjArrows.add(watchersOfTarget[Math.floor(rng() * watchersOfTarget.length)]);
    }

    const toRemove = Array.from(adjArrows);
    if (toRemove.length === 0) break;

    for (const aIdx of toRemove) {
      unplaceArrow(aIdx);
    }

    trySpawnArrowAt(target.c, target.r, 2 + Math.floor(rng() * Math.max(2, maxLen - 1)));
    fillPockets(maxLen + 16);
    runTailAndSplicePass(maxLen + 24);
  }

  if (getEmptyCells().length > 0) {
    runTailAndSplicePass(totalCells);
  }

  const finalArrows = arrows.filter((_, i) => active[i]);
  if (finalArrows.length < 3) return null;

  const rawArrows: ArrowEntity[] = finalArrows.map((p) => {
    const head = p.cells[p.cells.length - 1];
    return {
      id: `${head.c},${head.r}`,
      cells: p.cells,
      dir: p.dir,
      colorIndex: 0,
    };
  });

  const analysis = analyzeSolvability(rawArrows, cols, rows);
  if (!analysis.solvable) return null;

  const usedCells = rawArrows.reduce((sum, a) => sum + a.cells.length, 0);
  const coverage = usedCells / totalCells;
  const blockedRatio = 1 - analysis.initialFreeCount / rawArrows.length;
  const idealBlockedBonus = blockedRatio >= 0.45 ? blockedRatio * 40 : blockedRatio * 15;
  const score =
    (coverage === 1 ? 1000 : coverage * 500) +
    idealBlockedBonus +
    analysis.cascadeDepth * 2.5 +
    rawArrows.length * 0.4;

  return {
    arrows: rawArrows,
    score,
    coverage,
    initialFreeCount: analysis.initialFreeCount,
    cascadeDepth: analysis.cascadeDepth,
  };
}

const MAX_CACHED_BOARDS = 24;
const generatedBoardCache = new Map<string, PuzzleBoard>();

export function generatePuzzle(difficulty: DifficultyId, level = 1): PuzzleBoard {
  const safeLevel = Math.max(1, Math.floor(level));
  const cacheKey = `${difficulty}:${safeLevel}`;
  const cached = generatedBoardCache.get(cacheKey);
  if (cached) {
    generatedBoardCache.delete(cacheKey);
    generatedBoardCache.set(cacheKey, cached);
    return cached;
  }

  const config = DIFFICULTY_CONFIGS[difficulty];
  const maxAttempts = config.cols >= 50 ? 4 : 8;
  const rng = createSeededRng(hashSeed(`${difficulty}:level:${safeLevel}`));

  let best: {
    arrows: ArrowEntity[];
    score: number;
    coverage: number;
    initialFreeCount: number;
    cascadeDepth: number;
  } | null = null;

  for (let i = 0; i < maxAttempts; i++) {
    const candidate = generateCandidateBoard(config, rng);
    if (candidate && (!best || candidate.score > best.score)) {
      best = candidate;
    }
    if (best && best.coverage >= 1 && (config.cols >= 50 || i >= 1)) {
      break;
    }
  }

  const result: PuzzleBoard = !best
    ? {
        id: `${difficulty}-level-${safeLevel}`,
        difficulty,
        level: safeLevel,
        cols: config.cols,
        rows: config.rows,
        arrows: [
          { id: '2,2', cells: [{ c: 1, r: 2 }, { c: 2, r: 2 }], dir: 'right', colorIndex: 0 },
          { id: '3,3', cells: [{ c: 3, r: 1 }, { c: 3, r: 2 }, { c: 3, r: 3 }], dir: 'down', colorIndex: 1 },
        ],
        initialFreeCount: 1,
        cascadeDepth: 2,
      }
    : {
        id: `${difficulty}-level-${safeLevel}`,
        difficulty,
        level: safeLevel,
        cols: config.cols,
        rows: config.rows,
        arrows: best.arrows,
        initialFreeCount: best.initialFreeCount,
        cascadeDepth: best.cascadeDepth,
      };

  if (generatedBoardCache.size >= MAX_CACHED_BOARDS) {
    const oldestKey = generatedBoardCache.keys().next().value;
    if (oldestKey !== undefined) {
      generatedBoardCache.delete(oldestKey);
    }
  }
  generatedBoardCache.set(cacheKey, result);
  return result;
}

export function hasCachedGeneratedBoard(difficulty: DifficultyId, level = 1): boolean {
  const safeLevel = Math.max(1, Math.floor(level));
  return generatedBoardCache.has(`${difficulty}:${safeLevel}`);
}

export function cacheGeneratedBoard(board: PuzzleBoard): void {
  const cacheKey = `${board.difficulty}:${Math.max(1, Math.floor(board.level))}`;
  if (generatedBoardCache.has(cacheKey)) {
    generatedBoardCache.delete(cacheKey);
  } else if (generatedBoardCache.size >= MAX_CACHED_BOARDS) {
    const oldestKey = generatedBoardCache.keys().next().value;
    if (oldestKey !== undefined) {
      generatedBoardCache.delete(oldestKey);
    }
  }
  generatedBoardCache.set(cacheKey, board);
}

