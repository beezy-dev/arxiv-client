import { useEffect, useState, type FormEvent } from 'react';
import {
  IconBook2,
  IconRefresh,
  IconSearch,
  IconSparkles,
} from '@tabler/icons-react';
import type {
  EmbeddingModelView,
  LibraryItem,
  ModelComparisonResponse,
} from '../../server/types.ts';
import { compareSemanticModels, fetchSemanticModels } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

export interface ModelComparisonPanelProps {
  onOpenItem: (item: LibraryItem, pageNum?: number) => void;
  onFindSimilar: (item: LibraryItem) => void;
  onConfigureEmbeddings: () => void;
}

export function ModelComparisonPanel({
  onOpenItem,
  onFindSimilar,
  onConfigureEmbeddings,
}: ModelComparisonPanelProps) {
  const [models, setModels] = useState<EmbeddingModelView[]>([]);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<'all' | 'arxiv' | 'gutenberg' | 'personal'>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ModelComparisonResponse | null>(null);

  useEffect(() => {
    fetchSemanticModels()
      .then(setModels)
      .catch(() => {
        // non-fatal
      });
  }, []);

  const indexedModels = models.filter((m) => (m.vectorStats?.activeVectors ?? 0) > 0);
  const overlapSet = new Set(result?.overlapCanonicalIds ?? []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const cmp = await compareSemanticModels({
        q: query.trim(),
        sources: source === 'all' ? undefined : [source],
        limit: 10,
      });
      setResult(cmp);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model comparison failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Side-by-Side Model Comparison</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[240px]">
              <IconSearch
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Enter a semantic query to compare top-10 rankings across models..."
                aria-label="Comparison query"
                className="pl-9"
              />
            </div>
            <select
              aria-label="Comparison catalogue filter"
              value={source}
              onChange={(e) => setSource(e.target.value as typeof source)}
              className="h-9 rounded-md border border-border-strong bg-surface px-2.5 text-xs text-foreground cursor-pointer"
            >
              <option value="all">All Catalogues</option>
              <option value="arxiv">arXiv</option>
              <option value="gutenberg">Gutenberg</option>
              <option value="personal">Personal</option>
            </select>
            <Button type="submit" disabled={loading || !query.trim()}>
              {loading ? (
                <IconRefresh className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <IconSparkles className="size-4" aria-hidden="true" />
              )}
              <span>Compare Models</span>
            </Button>
          </form>

          {indexedModels.length < 2 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/30 bg-info-soft p-2.5 text-info">
              <span>
                {indexedModels.length === 0
                  ? 'No models are indexed yet. Install and index Qwen3, Nomic, or Jina to compare rankings.'
                  : `Only ${indexedModels[0].name} is indexed right now. Index a second model for side-by-side comparison.`}
              </span>
              <Button size="sm" variant="outline" onClick={onConfigureEmbeddings}>
                Install / Index Another Model
              </Button>
            </div>
          )}

          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      </Card>

      {result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              Compared <strong className="text-foreground">{result.columns.length}</strong> model(s) for{' '}
              <strong className="text-foreground">&ldquo;{result.query}&rdquo;</strong> in{' '}
              <span className="font-mono">{result.queryTimeMs} ms</span>.
            </span>
            {result.overlapCanonicalIds.length > 0 && (
              <Badge variant="success" className="text-[11px]">
                {result.overlapCanonicalIds.length} shared top-10 item(s)
              </Badge>
            )}
          </div>

          <div className="grid gap-4 grid-cols-1 lg:grid-cols-2 xl:grid-cols-3">
            {result.columns.map((col) => (
              <Card key={`${col.modelSlug}-${col.dims}`} className="flex flex-col">
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <CardTitle className="text-sm">{col.modelName}</CardTitle>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={col.license === 'CC-BY-NC-4.0' ? 'warning' : 'success'}
                          className="text-[10px]"
                        >
                          {col.license}
                        </Badge>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {col.dims}d
                        </Badge>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {col.latencyMs} ms
                        </Badge>
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {col.activeVectors.toLocaleString('en-US')} vecs
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="flex-1 space-y-2 text-xs">
                  {col.error ? (
                    <p className="text-warning">{col.error}</p>
                  ) : col.items.length === 0 ? (
                    <p className="text-muted-foreground">No matches returned.</p>
                  ) : (
                    <ol className="space-y-2">
                      {col.items.map((hit, idx) => {
                        const isShared = overlapSet.has(hit.item.canonicalId);
                        return (
                          <li
                            key={hit.item.canonicalId}
                            className="rounded-md border border-border bg-background-subtle/50 p-2.5 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="font-mono text-muted-foreground">#{idx + 1}</span>
                                <Badge variant="secondary" className="text-[10px]">
                                  {hit.item.catalogueId}
                                </Badge>
                                {isShared && (
                                  <Badge variant="success" className="text-[10px]">
                                    Overlap
                                  </Badge>
                                )}
                              </div>
                              <span className="font-mono text-[11px] font-semibold text-primary">
                                {Math.round(hit.score * 100)}%
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => onOpenItem(hit.item, hit.bestPageNum)}
                              className="text-left font-semibold text-foreground hover:text-primary line-clamp-2 cursor-pointer"
                            >
                              {hit.item.title}
                            </button>
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 px-2 text-[11px]"
                                onClick={() => onOpenItem(hit.item, hit.bestPageNum)}
                              >
                                <IconBook2 className="size-3" aria-hidden="true" />
                                <span>Open</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 px-2 text-[11px]"
                                onClick={() => onFindSimilar(hit.item)}
                              >
                                <IconSparkles className="size-3" aria-hidden="true" />
                                <span>Similar</span>
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
