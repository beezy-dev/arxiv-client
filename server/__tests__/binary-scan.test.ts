import { describe, expect, it } from 'vitest';
import {
  codeByteLength,
  decodeFp16Vector,
  encodeFp16Vector,
  float16ToFloat32,
  float32ToFloat16,
  funnelSearch,
  hammingDistance,
  quantizeVectorToBits,
} from '../embeddings/binary-scan.ts';
import { l2Normalize } from '../embeddings/model-catalog.ts';

function seededVector(seed: number, dims: number): Float32Array {
  let state = seed >>> 0;
  const vec = new Float32Array(dims);
  for (let i = 0; i < dims; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    vec[i] = (state / 0xffffffff) * 2 - 1;
  }
  return l2Normalize(vec);
}

describe('binary-scan (fp16 + 1-bit Hamming funnel)', () => {
  it('round-trips fp16 values within half-precision tolerance', () => {
    const samples = [0, -0, 1, -1, 0.25, -0.12345, 3.14159, 0.0005];
    for (const s of samples) {
      const half = float32ToFloat16(s);
      const back = float16ToFloat32(half);
      expect(Math.abs(back - s)).toBeLessThan(0.002);
    }

    const vec = seededVector(42, 512);
    const decoded = decodeFp16Vector(encodeFp16Vector(vec));
    for (let i = 0; i < vec.length; i += 1) {
      expect(Math.abs(decoded[i] - vec[i])).toBeLessThan(0.001);
    }
  });

  it('quantizes vectors to 1-bit codes and computes exact Hamming distance', () => {
    const a = Float32Array.from([1, -1, 1, -1, 0.5, -0.5, 0, -0.1]);
    const b = Float32Array.from([1, 1, -1, -1, 0.5, -0.5, 0, -0.1]);
    const qa = quantizeVectorToBits(a);
    const qb = quantizeVectorToBits(b);
    expect(qa.length).toBe(1);
    expect(hammingDistance(qa, 0, qb, 0, 1)).toBe(2);
    expect(hammingDistance(qa, 0, qa, 0, 1)).toBe(0);
  });

  it('retrieves exact nearest neighbors with metadata mask on 2,000 x 512d vectors', () => {
    const dims = 512;
    const count = 2000;
    const bytes = codeByteLength(dims);
    const codes = new Uint8Array(count * bytes);
    const vecs = new Uint16Array(count * dims);

    const query = seededVector(9999, dims);

    for (let i = 0; i < count; i += 1) {
      let v = seededVector(i + 1, dims);
      if (i === 123 || i === 1500) {
        // Construct near-duplicates of query
        const mixed = new Float32Array(dims);
        const noiseScale = i === 123 ? 0.05 : 0.25;
        for (let d = 0; d < dims; d += 1) {
          mixed[d] = query[d] + v[d] * noiseScale;
        }
        v = l2Normalize(mixed);
      }
      codes.set(quantizeVectorToBits(v), i * bytes);
      vecs.set(encodeFp16Vector(v), i * dims);
    }

    const hits = funnelSearch({
      queryVector: query,
      codesBuffer: codes,
      vecsBuffer: vecs,
      slotCount: count,
      dims,
      shortlistK: 256,
      topK: 5,
    });
    expect(hits[0].slot).toBe(123);
    expect(hits[0].score).toBeGreaterThan(0.99);
    expect(hits[1].slot).toBe(1500);

    // Masking out slot 123 promotes slot 1500 to rank 1
    const mask = new Uint8Array(count).fill(1);
    mask[123] = 0;
    const masked = funnelSearch({
      queryVector: query,
      codesBuffer: codes,
      vecsBuffer: vecs,
      slotCount: count,
      dims,
      allowedSlots: mask,
      shortlistK: 256,
      topK: 5,
    });
    expect(masked[0].slot).toBe(1500);
  });
});
