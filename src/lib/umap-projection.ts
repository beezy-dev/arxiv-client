export interface UmapProjectionOptions {
  nNeighbors?: number;
  epochs?: number;
  minDist?: number;
  seed?: number;
  onProgress?: (percent: number) => void;
}

export interface UmapProjectionResult {
  coords: Array<[number, number]>;
  neighbors: number[][];
}

function makeRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function cosineDistance(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let d = 0; d < a.length; d += 1) {
    dot += a[d] * b[d];
  }
  return Math.max(0, 1 - Math.max(-1, Math.min(1, dot)));
}

function normalizeRows(vectors: number[][]): Float32Array[] {
  return vectors.map((raw) => {
    const out = new Float32Array(raw.length);
    let sumSq = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const v = Number(raw[i]) || 0;
      out[i] = v;
      sumSq += v * v;
    }
    const norm = Math.sqrt(sumSq);
    if (norm > 0 && Number.isFinite(norm)) {
      const inv = 1 / norm;
      for (let i = 0; i < out.length; i += 1) out[i] *= inv;
    }
    return out;
  });
}

function powerIterationPca2D(
  vecs: Float32Array[],
  rng: () => number,
): Array<[number, number]> {
  const n = vecs.length;
  const dims = vecs[0]?.length ?? 0;
  if (n === 0 || dims === 0) return [];

  const mean = new Float32Array(dims);
  for (let i = 0; i < n; i += 1) {
    for (let d = 0; d < dims; d += 1) mean[d] += vecs[i][d];
  }
  for (let d = 0; d < dims; d += 1) mean[d] /= n;

  const centered: Float32Array[] = vecs.map((v) => {
    const c = new Float32Array(dims);
    for (let d = 0; d < dims; d += 1) c[d] = v[d] - mean[d];
    return c;
  });

  const findAxis = (orthogonalTo?: Float32Array): Float32Array => {
    const w = new Float32Array(dims);
    for (let d = 0; d < dims; d += 1) w[d] = rng() - 0.5;
    const next = new Float32Array(dims);

    const normalizeVec = (vec: Float32Array) => {
      if (orthogonalTo) {
        let proj = 0;
        for (let d = 0; d < dims; d += 1) proj += vec[d] * orthogonalTo[d];
        for (let d = 0; d < dims; d += 1) vec[d] -= proj * orthogonalTo[d];
      }
      let s = 0;
      for (let d = 0; d < dims; d += 1) s += vec[d] * vec[d];
      const len = Math.sqrt(s);
      if (len > 1e-12) {
        const inv = 1 / len;
        for (let d = 0; d < dims; d += 1) vec[d] *= inv;
      }
    };

    normalizeVec(w);
    for (let iter = 0; iter < 14; iter += 1) {
      next.fill(0);
      for (let i = 0; i < n; i += 1) {
        const c = centered[i];
        let dot = 0;
        for (let d = 0; d < dims; d += 1) dot += c[d] * w[d];
        for (let d = 0; d < dims; d += 1) next[d] += c[d] * dot;
      }
      normalizeVec(next);
      w.set(next);
    }
    return w;
  };

  const axis1 = findAxis();
  const axis2 = findAxis(axis1);

  return centered.map((c) => {
    let x = 0;
    let y = 0;
    for (let d = 0; d < dims; d += 1) {
      x += c[d] * axis1[d];
      y += c[d] * axis2[d];
    }
    if (!Number.isFinite(x)) x = rng() - 0.5;
    if (!Number.isFinite(y)) y = rng() - 0.5;
    return [x, y];
  });
}

function normalizeCoords(coords: Array<[number, number]>): Array<[number, number]> {
  if (coords.length === 0) return [];
  if (coords.length === 1) return [[0.5, 0.5]];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  return coords.map(([x, y]) => [
    0.05 + ((x - minX) / spanX) * 0.9,
    0.05 + ((y - minY) / spanY) * 0.9,
  ]);
}

/**
 * Pure TypeScript, zero-dependency deterministic UMAP-style 2D projection:
 * 1. Exact cosine k-nearest-neighbor graph (also returned for UI neighbor lines).
 * 2. Fuzzy simplicial set edge weights (rho_i, binary-searched sigma_i, fuzzy union).
 * 3. Deterministic 2D PCA initialization for stable global island structure.
 * 4. Adaptive SGD force layout optimizing attractive edges + sampled repulsion.
 */
export function projectVectorsUmap(
  rawVectors: number[][],
  options: UmapProjectionOptions = {},
): UmapProjectionResult {
  const n = rawVectors.length;
  if (n === 0) {
    options.onProgress?.(100);
    return { coords: [], neighbors: [] };
  }
  if (n === 1) {
    options.onProgress?.(100);
    return { coords: [[0.5, 0.5]], neighbors: [[]] };
  }

  const k = Math.min(Math.max(1, Math.floor(options.nNeighbors ?? 10)), n - 1);
  const epochs =
    options.epochs ??
    (n <= 500 ? 120 : n <= 2000 ? 60 : 35);
  const rng = makeRng(options.seed ?? 42);
  const vecs = normalizeRows(rawVectors);

  // 1. Compute exact cosine k-NN graph
  const neighbors: number[][] = new Array(n);
  const neighborDists: number[][] = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const bestIdx = new Int32Array(k);
    const bestDist = new Float32Array(k);
    let size = 0;

    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const dist = cosineDistance(vecs[i], vecs[j]);
      if (size < k) {
        bestIdx[size] = j;
        bestDist[size] = dist;
        size += 1;
        // Insertion sort small k ascending
        let p = size - 1;
        while (p > 0 && bestDist[p - 1] > bestDist[p]) {
          const td = bestDist[p - 1];
          bestDist[p - 1] = bestDist[p];
          bestDist[p] = td;
          const ti = bestIdx[p - 1];
          bestIdx[p - 1] = bestIdx[p];
          bestIdx[p] = ti;
          p -= 1;
        }
      } else if (dist < bestDist[k - 1]) {
        bestIdx[k - 1] = j;
        bestDist[k - 1] = dist;
        let p = k - 1;
        while (p > 0 && bestDist[p - 1] > bestDist[p]) {
          const td = bestDist[p - 1];
          bestDist[p - 1] = bestDist[p];
          bestDist[p] = td;
          const ti = bestIdx[p - 1];
          bestIdx[p - 1] = bestIdx[p];
          bestIdx[p] = ti;
          p -= 1;
        }
      }
    }

    neighbors[i] = Array.from(bestIdx.subarray(0, size));
    neighborDists[i] = Array.from(bestDist.subarray(0, size));
  }

  options.onProgress?.(20);

  if (n <= 3) {
    const init = powerIterationPca2D(vecs, rng);
    options.onProgress?.(100);
    return { coords: normalizeCoords(init), neighbors };
  }

  // 2. Fuzzy simplicial set weights (symmetrized fuzzy union)
  const targetEntropy = Math.log2(k + 1);
  const edgeMap = new Map<string, { i: number; j: number; w: number }>();

  for (let i = 0; i < n; i += 1) {
    const dists = neighborDists[i];
    const nbrs = neighbors[i];
    const rho = dists[0] ?? 0;

    let lo = 1e-4;
    let hi = 100;
    let sigma = 1;
    for (let iter = 0; iter < 16; iter += 1) {
      sigma = 0.5 * (lo + hi);
      let sum = 0;
      for (let m = 0; m < dists.length; m += 1) {
        const d = Math.max(0, dists[m] - rho);
        sum += Math.exp(-d / sigma);
      }
      if (Math.abs(sum - targetEntropy) < 1e-3) break;
      if (sum > targetEntropy) hi = sigma;
      else lo = sigma;
    }

    for (let m = 0; m < nbrs.length; m += 1) {
      const j = nbrs[m];
      const w = Math.exp(-Math.max(0, dists[m] - rho) / Math.max(sigma, 1e-4));
      const a = i < j ? i : j;
      const b = i < j ? j : i;
      const key = `${a}:${b}`;
      const existing = edgeMap.get(key);
      if (existing) {
        existing.w = existing.w + w - existing.w * w;
      } else {
        edgeMap.set(key, { i: a, j: b, w });
      }
    }
  }

  const edges = Array.from(edgeMap.values());

  // 3. Deterministic 2D PCA initialization scaled to [-1, 1]
  const rawInit = powerIterationPca2D(vecs, rng);
  const normInit = normalizeCoords(rawInit);
  const posX = new Float64Array(n);
  const posY = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    posX[i] = (normInit[i][0] - 0.5) * 4;
    posY[i] = (normInit[i][1] - 0.5) * 4;
  }

  const aParam = options.minDist !== undefined ? Math.max(0.5, 2 - options.minDist * 2) : 1.57;
  const bParam = 0.9;
  const negativeSamples = 5;

  // 4. Adaptive SGD optimization
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const alpha = 0.6 * (1 - epoch / epochs);
    for (let e = 0; e < edges.length; e += 1) {
      const edge = edges[e];
      if (rng() > edge.w) continue;

      const i = edge.i;
      const j = edge.j;
      const dx = posX[i] - posX[j];
      const dy = posY[i] - posY[j];
      const distSq = dx * dx + dy * dy + 1e-6;

      // Attractive force
      const gradCoeff =
        (-2 * aParam * bParam * Math.pow(distSq, bParam - 1)) /
        (1 + aParam * Math.pow(distSq, bParam));
      const stepX = Math.max(-2, Math.min(2, gradCoeff * dx)) * alpha;
      const stepY = Math.max(-2, Math.min(2, gradCoeff * dy)) * alpha;
      posX[i] += stepX;
      posY[i] += stepY;
      posX[j] -= stepX;
      posY[j] -= stepY;

      // Sampled repulsive forces
      for (let s = 0; s < negativeSamples; s += 1) {
        const neg = Math.floor(rng() * n);
        if (neg === i) continue;
        const rdx = posX[i] - posX[neg];
        const rdy = posY[i] - posY[neg];
        const rDistSq = rdx * rdx + rdy * rdy + 1e-4;
        const repCoeff = (2 * bParam) / ((0.01 + rDistSq) * (1 + aParam * Math.pow(rDistSq, bParam)));
        posX[i] += Math.max(-2, Math.min(2, repCoeff * rdx)) * alpha * 0.35;
        posY[i] += Math.max(-2, Math.min(2, repCoeff * rdy)) * alpha * 0.35;
      }
    }

    if (epoch % 5 === 0 || epoch === epochs - 1) {
      options.onProgress?.(20 + Math.round(((epoch + 1) / epochs) * 80));
    }
  }

  const finalCoords: Array<[number, number]> = new Array(n);
  for (let i = 0; i < n; i += 1) {
    finalCoords[i] = [posX[i], posY[i]];
  }
  return {
    coords: normalizeCoords(finalCoords),
    neighbors,
  };
}
