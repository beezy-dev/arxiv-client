import type { VectorSearchHit } from './vector-store.ts';

export type SearchMode = 'keyword' | 'semantic' | 'hybrid';

export interface CanonicalRankedHit {
  canonicalId: string;
  rrfScore: number;
  keywordRank?: number;
  semanticRank?: number;
  semanticScore?: number;
  bestPageNum?: number;
}

/**
 * Reciprocal Rank Fusion (RRF) combining SQLite FTS5 keyword results and
 * semantic cosine hits across canonical `<catalogue>:<item_id>` identifiers.
 */
export function fuseReciprocalRank(options: {
  keywordCanonicalIds: string[];
  semanticHits: VectorSearchHit[];
  k?: number;
  keywordWeight?: number;
  semanticWeight?: number;
}): CanonicalRankedHit[] {
  const k = options.k ?? 60;
  const kwWeight = options.keywordWeight ?? 1;
  const semWeight = options.semanticWeight ?? 1;

  const byId = new Map<string, CanonicalRankedHit>();

  for (let i = 0; i < options.keywordCanonicalIds.length; i += 1) {
    const id = options.keywordCanonicalIds[i];
    const rank = i + 1;
    const existing = byId.get(id) ?? { canonicalId: id, rrfScore: 0 };
    if (existing.keywordRank === undefined) {
      existing.keywordRank = rank;
      existing.rrfScore += kwWeight / (k + rank);
    }
    byId.set(id, existing);
  }

  // Collapse multiple passage hits per item, preserving highest-scoring passage
  const bestSemanticById = new Map<string, VectorSearchHit>();
  for (const hit of options.semanticHits) {
    const prev = bestSemanticById.get(hit.canonicalId);
    if (!prev || hit.score > prev.score) {
      bestSemanticById.set(hit.canonicalId, hit);
    }
  }
  const orderedSemantic = Array.from(bestSemanticById.values()).sort(
    (a, b) => b.score - a.score,
  );

  for (let i = 0; i < orderedSemantic.length; i += 1) {
    const hit = orderedSemantic[i];
    const rank = i + 1;
    const existing = byId.get(hit.canonicalId) ?? {
      canonicalId: hit.canonicalId,
      rrfScore: 0,
    };
    existing.semanticRank = rank;
    existing.semanticScore = hit.score;
    existing.bestPageNum = hit.pageNum;
    existing.rrfScore += semWeight / (k + rank);
    byId.set(hit.canonicalId, existing);
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    return (b.semanticScore ?? -1) - (a.semanticScore ?? -1);
  });
}
