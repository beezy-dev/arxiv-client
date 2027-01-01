import { describe, expect, it } from 'vitest';
import { projectVectorsUmap } from '@/lib/umap-projection';

describe('umap-projection', () => {
  it('handles edge cases (0, 1, 3 points)', () => {
    expect(projectVectorsUmap([]).coords).toEqual([]);
    expect(projectVectorsUmap([[1, 0]]).coords).toEqual([[0.5, 0.5]]);

    const small = projectVectorsUmap([
      [1, 0, 0],
      [0.9, 0.1, 0],
      [0, 0, 1],
    ]);
    expect(small.coords.length).toBe(3);
    expect(small.neighbors[0][0]).toBe(1);
  });

  it('separates distinct semantic clusters and builds exact cosine neighbor lists', () => {
    const vectors: number[][] = [];
    // Cluster A near [1, 0, 0, ...]
    for (let i = 0; i < 12; i += 1) {
      vectors.push([1, 0.02 * i, 0, 0, 0, 0, 0, 0]);
    }
    // Cluster B near [0, 0, 1, ...]
    for (let i = 0; i < 12; i += 1) {
      vectors.push([0, 0, 1, 0.02 * i, 0, 0, 0, 0]);
    }

    const res = projectVectorsUmap(vectors, { nNeighbors: 5, epochs: 40, seed: 42 });
    expect(res.coords.length).toBe(24);
    expect(res.neighbors[0].length).toBe(5);
    // All neighbors of cluster A point 0 should also belong to cluster A (indices 0..11)
    expect(res.neighbors[0].every((idx) => idx < 12)).toBe(true);
    // All neighbors of cluster B point 12 should belong to cluster B (indices 12..23)
    expect(res.neighbors[12].every((idx) => idx >= 12)).toBe(true);

    // Coordinates bounded cleanly in [0.05, 0.95]
    for (const [x, y] of res.coords) {
      expect(x).toBeGreaterThanOrEqual(0.049);
      expect(x).toBeLessThanOrEqual(0.951);
      expect(y).toBeGreaterThanOrEqual(0.049);
      expect(y).toBeLessThanOrEqual(0.951);
    }

    // Intra-cluster mean distance smaller than inter-cluster distance
    const dist = (a: [number, number], b: [number, number]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1]);
    const intra = dist(res.coords[0], res.coords[2]);
    const inter = dist(res.coords[0], res.coords[12]);
    expect(intra).toBeLessThan(inter);
  });
});
