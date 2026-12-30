// Precomputed 256-entry popcount lookup table for portable 1-bit Hamming scans.
const POPCOUNT_8 = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  let x = i;
  let c = 0;
  while (x > 0) {
    c += x & 1;
    x >>= 1;
  }
  POPCOUNT_8[i] = c;
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

/**
 * Converts an IEEE-754 float32 value to IEEE-754 binary16 (uint16 representation).
 */
export function float32ToFloat16(val: number): number {
  f32Scratch[0] = val;
  const bits = u32Scratch[0];
  const sign = (bits >>> 16) & 0x8000;
  let exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x7fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - exp);
    return sign + ((mant + 0x1000) >>> 13);
  }
  if (exp === 0xff - 127 + 15) {
    if (mant === 0) return sign | 0x7c00;
    return sign | 0x7e00;
  }
  const rounded = mant + 0x1000;
  if (rounded >= 0x800000) {
    exp += 1;
    if (exp > 30) return sign | 0x7c00;
    return sign | (exp << 10);
  }
  if (exp > 30) {
    return sign | 0x7c00;
  }
  return sign | (exp << 10) | (rounded >>> 13);
}

/**
 * Converts an IEEE-754 binary16 (uint16) value back to float32.
 */
export function float16ToFloat32(half: number): number {
  const sign = (half & 0x8000) << 16;
  let exp = (half >>> 10) & 0x1f;
  let mant = half & 0x03ff;

  if (exp === 0) {
    if (mant === 0) {
      u32Scratch[0] = sign;
      return f32Scratch[0];
    }
    while ((mant & 0x0400) === 0) {
      mant <<= 1;
      exp -= 1;
    }
    exp += 1;
    mant &= ~0x0400;
    u32Scratch[0] = sign | ((exp + 127 - 15) << 23) | (mant << 13);
    return f32Scratch[0];
  }
  if (exp === 31) {
    u32Scratch[0] = sign | 0x7f800000 | (mant << 13);
    return f32Scratch[0];
  }
  u32Scratch[0] = sign | ((exp + 127 - 15) << 23) | (mant << 13);
  return f32Scratch[0];
}

export function encodeFp16Vector(vec: Float32Array): Uint16Array {
  const out = new Uint16Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = float32ToFloat16(vec[i]);
  }
  return out;
}

export function decodeFp16Vector(fp16: Uint16Array): Float32Array {
  const out = new Float32Array(fp16.length);
  for (let i = 0; i < fp16.length; i += 1) {
    out[i] = float16ToFloat32(fp16[i]);
  }
  return out;
}

export function codeByteLength(dims: number): number {
  return Math.ceil(dims / 8);
}

/**
 * 1-bit sign quantization: sets bit `i` to 1 iff `vec[i] >= 0`.
 */
export function quantizeVectorToBits(vec: Float32Array): Uint8Array {
  const out = new Uint8Array(codeByteLength(vec.length));
  for (let i = 0; i < vec.length; i += 1) {
    if (vec[i] >= 0) {
      out[i >>> 3] |= 1 << (i & 7);
    }
  }
  return out;
}

export function hammingDistance(
  a: Uint8Array,
  aOffset: number,
  b: Uint8Array,
  bOffset: number,
  byteLen: number,
): number {
  let dist = 0;
  for (let i = 0; i < byteLen; i += 1) {
    dist += POPCOUNT_8[a[aOffset + i] ^ b[bOffset + i]];
  }
  return dist;
}

export function dotProductFloat32WithFp16(
  query: Float32Array,
  vecsBuffer: Uint16Array,
  vecOffset: number,
  dims: number,
): number {
  let sum = 0;
  for (let i = 0; i < dims; i += 1) {
    sum += query[i] * float16ToFloat32(vecsBuffer[vecOffset + i]);
  }
  return sum;
}

export interface FunnelSearchOptions {
  queryVector: Float32Array;
  codesBuffer: Uint8Array;
  vecsBuffer: Uint16Array;
  slotCount: number;
  dims: number;
  allowedSlots?: Uint8Array;
  shortlistK?: number;
  topK?: number;
}

export interface FunnelSearchHit {
  slot: number;
  score: number;
  hamming: number;
}

export interface HammingShortlistOptions {
  queryVector: Float32Array;
  codesBuffer: Uint8Array;
  slotCount: number;
  dims: number;
  allowedSlots?: Uint8Array;
  shortlistK?: number;
}

export interface HammingShortlistHit {
  slot: number;
  hamming: number;
}

/**
 * Stage 1 of the two-stage "No Vector DB" retrieval funnel:
 * flat 1-bit Hamming distance scan over `.codes` honoring `allowedSlots`.
 */
export function hammingShortlist(
  options: HammingShortlistOptions,
): HammingShortlistHit[] {
  const { queryVector, codesBuffer, slotCount, dims, allowedSlots } = options;
  const shortlistK = Math.max(1, Math.floor(options.shortlistK ?? 480));
  if (slotCount <= 0 || dims <= 0) return [];

  const byteLen = codeByteLength(dims);
  const qBits = quantizeVectorToBits(queryVector);

  // Bounded max-heap (worst Hamming distance at index 0) for O(N log K) shortlist
  const heapSlots = new Int32Array(Math.min(shortlistK, slotCount));
  const heapDists = new Int32Array(Math.min(shortlistK, slotCount));
  let heapSize = 0;
  const cap = heapSlots.length;

  const siftUp = (idx: number) => {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (heapDists[parent] >= heapDists[i]) break;
      const tmpD = heapDists[parent];
      heapDists[parent] = heapDists[i];
      heapDists[i] = tmpD;
      const tmpS = heapSlots[parent];
      heapSlots[parent] = heapSlots[i];
      heapSlots[i] = tmpS;
      i = parent;
    }
  };

  const siftDown = (idx: number) => {
    let i = idx;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let largest = i;
      if (left < heapSize && heapDists[left] > heapDists[largest]) largest = left;
      if (right < heapSize && heapDists[right] > heapDists[largest]) largest = right;
      if (largest === i) break;
      const tmpD = heapDists[i];
      heapDists[i] = heapDists[largest];
      heapDists[largest] = tmpD;
      const tmpS = heapSlots[i];
      heapSlots[i] = heapSlots[largest];
      heapSlots[largest] = tmpS;
      i = largest;
    }
  };

  for (let slot = 0; slot < slotCount; slot += 1) {
    if (allowedSlots && allowedSlots[slot] === 0) continue;
    const codeOffset = slot * byteLen;
    if (codeOffset + byteLen > codesBuffer.byteLength) break;
    const dist = hammingDistance(qBits, 0, codesBuffer, codeOffset, byteLen);
    if (heapSize < cap) {
      heapSlots[heapSize] = slot;
      heapDists[heapSize] = dist;
      siftUp(heapSize);
      heapSize += 1;
    } else if (dist < heapDists[0]) {
      heapSlots[0] = slot;
      heapDists[0] = dist;
      siftDown(0);
    }
  }

  const out: HammingShortlistHit[] = new Array(heapSize);
  for (let i = 0; i < heapSize; i += 1) {
    out[i] = { slot: heapSlots[i], hamming: heapDists[i] };
  }
  return out;
}

/**
 * Two-stage "No Vector DB" retrieval funnel:
 *   1. Flat 1-bit Hamming distance scan across `.codes` honoring `allowedSlots`.
 *   2. Exact fp16 dot-product / cosine rescore over `.vecs` for the top `shortlistK`.
 */
export function funnelSearch(options: FunnelSearchOptions): FunnelSearchHit[] {
  const {
    queryVector,
    codesBuffer,
    vecsBuffer,
    slotCount,
    dims,
    allowedSlots,
  } = options;
  const topK = Math.max(1, Math.floor(options.topK ?? 20));
  const shortlistK = Math.max(topK, Math.floor(options.shortlistK ?? 480));
  const shortlist = hammingShortlist({
    queryVector,
    codesBuffer,
    slotCount,
    dims,
    allowedSlots,
    shortlistK,
  });

  const hits: FunnelSearchHit[] = new Array(shortlist.length);
  for (let i = 0; i < shortlist.length; i += 1) {
    const { slot, hamming } = shortlist[i];
    const score = dotProductFloat32WithFp16(queryVector, vecsBuffer, slot * dims, dims);
    hits[i] = { slot, score, hamming };
  }

  hits.sort((a, b) => b.score - a.score || a.hamming - b.hamming);
  return hits.slice(0, topK);
}
