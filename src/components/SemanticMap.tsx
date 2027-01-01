import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconBook2,
  IconRefresh,
  IconSparkles,
  IconZoomIn,
  IconZoomOut,
  IconZoomReset,
} from '@tabler/icons-react';
import type {
  EmbeddingModelView,
  LibraryItem,
  SemanticMapPoint,
} from '../../server/types.ts';
import { fetchSemanticMap, fetchSemanticModels } from '@/lib/api';
import { projectVectorsUmap } from '@/lib/umap-projection';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface SemanticMapProps {
  onOpenItem: (item: LibraryItem) => void;
  onFindSimilar: (item: LibraryItem) => void;
  onConfigureEmbeddings: () => void;
}

const CATALOGUE_COLORS: Record<string, string> = {
  arxiv: '#6366f1',
  gutenberg: '#f59e0b',
  personal: '#10b981',
};

const TAG_PALETTE = [
  '#6366f1',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
  '#14b8a6',
  '#84cc16',
  '#f97316',
];

function colorForTag(tag: string): string {
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = (hash * 31 + tag.charCodeAt(i)) | 0;
  }
  return TAG_PALETTE[Math.abs(hash) % TAG_PALETTE.length];
}

function pointToLibraryItem(p: SemanticMapPoint): LibraryItem {
  return {
    catalogueId: p.catalogueId,
    id: p.itemId,
    canonicalId: p.canonicalId,
    title: p.title,
    authors: p.authors,
    summary: '',
    tags: p.tags,
    format: p.format,
    availableFormats: [p.format],
    publishedDate: p.publishedDate,
    downloaded: p.downloaded,
  };
}

export function SemanticMap({
  onOpenItem,
  onFindSimilar,
  onConfigureEmbeddings,
}: SemanticMapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const [models, setModels] = useState<EmbeddingModelView[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [sampleLimit, setSampleLimit] = useState<number>(2000);
  const [colorBy, setColorBy] = useState<'catalogue' | 'tag'>('catalogue');
  const [visibleSources, setVisibleSources] = useState<Record<string, boolean>>({
    arxiv: true,
    gutenberg: true,
    personal: true,
  });

  const [points, setPoints] = useState<SemanticMapPoint[]>([]);
  const [coords, setCoords] = useState<Array<[number, number]>>([]);
  const [neighbors, setNeighbors] = useState<number[][]>([]);
  const [totalIndexed, setTotalIndexed] = useState(0);
  const [loading, setLoading] = useState(false);
  const [projecting, setProjecting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const viewRef = useRef({ tx: 0, ty: 0, zoom: 1 });
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number; moved: boolean }>({
    active: false,
    lastX: 0,
    lastY: 0,
    moved: false,
  });

  useEffect(() => {
    fetchSemanticModels()
      .then((list) => {
        setModels(list);
        const withVectors = list.find((m) => (m.vectorStats?.activeVectors ?? 0) > 0);
        if (withVectors && !selectedModel) {
          setSelectedModel(withVectors.slug);
        }
      })
      .catch(() => {
        // non-fatal
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMap = useCallback(async () => {
    const activeSources = Object.entries(visibleSources)
      .filter(([, on]) => on)
      .map(([id]) => id);
    if (activeSources.length === 0) {
      setPoints([]);
      setCoords([]);
      setNeighbors([]);
      setTotalIndexed(0);
      return;
    }

    setLoading(true);
    setError(null);
    setHoveredIdx(null);
    setSelectedIdx(null);

    try {
      const res = await fetchSemanticMap({
        model: selectedModel || undefined,
        sources: activeSources,
        limit: sampleLimit,
      });
      setTotalIndexed(res.totalIndexedItems);
      setPoints(res.points);

      if (res.error) {
        setError(res.error);
        setCoords([]);
        setNeighbors([]);
        setLoading(false);
        return;
      }

      if (res.points.length === 0) {
        setCoords([]);
        setNeighbors([]);
        setLoading(false);
        return;
      }

      setLoading(false);
      setProjecting(true);
      setProgress(5);
      const vectors = res.points.map((p) => p.vector);

      if (typeof Worker !== 'undefined') {
        workerRef.current?.terminate();
        const worker = new Worker(
          new URL('../workers/umap.worker.ts', import.meta.url),
          { type: 'module' },
        );
        workerRef.current = worker;
        const requestId = Date.now();
        worker.onmessage = (event: MessageEvent<{
          type: 'progress' | 'done' | 'error';
          requestId: number;
          percent?: number;
          coords?: Array<[number, number]>;
          neighbors?: number[][];
          message?: string;
        }>) => {
          if (event.data.requestId !== requestId) return;
          if (event.data.type === 'progress') {
            setProgress(event.data.percent ?? 0);
          } else if (event.data.type === 'done') {
            setCoords(event.data.coords ?? []);
            setNeighbors(event.data.neighbors ?? []);
            setProgress(100);
            setProjecting(false);
            worker.terminate();
            if (workerRef.current === worker) workerRef.current = null;
          } else {
            setError(event.data.message ?? 'UMAP projection failed.');
            setProjecting(false);
            worker.terminate();
            if (workerRef.current === worker) workerRef.current = null;
          }
        };
        worker.postMessage({ requestId, vectors, nNeighbors: 10 });
      } else {
        // Fallback for environments without Web Worker (e.g. jsdom)
        const result = projectVectorsUmap(vectors, {
          nNeighbors: 10,
          epochs: Math.min(20, vectors.length <= 200 ? 20 : 10),
          onProgress: setProgress,
        });
        setCoords(result.coords);
        setNeighbors(result.neighbors);
        setProjecting(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load semantic map.');
      setLoading(false);
      setProjecting(false);
    }
  }, [selectedModel, sampleLimit, visibleSources]);

  useEffect(() => {
    void loadMap();
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [loadMap]);

  const pointColors = useMemo(
    () =>
      points.map((p) =>
        colorBy === 'catalogue'
          ? CATALOGUE_COLORS[p.catalogueId] ?? '#64748b'
          : colorForTag(p.primaryTag),
      ),
    [points, colorBy],
  );

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 500;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const { tx, ty, zoom } = viewRef.current;
    const toScreen = (c: [number, number]): [number, number] => [
      (c[0] * width - width / 2) * zoom + width / 2 + tx,
      (c[1] * height - height / 2) * zoom + height / 2 + ty,
    ];

    const focusIdx = hoveredIdx ?? selectedIdx;

    // Draw 10-nearest-neighbor highlight lines for hovered or selected point
    if (focusIdx !== null && coords[focusIdx] && neighbors[focusIdx]) {
      const [fx, fy] = toScreen(coords[focusIdx]);
      ctx.save();
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.55)';
      ctx.lineWidth = 1.25;
      for (const nIdx of neighbors[focusIdx]) {
        if (!coords[nIdx]) continue;
        const [nx, ny] = toScreen(coords[nIdx]);
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(nx, ny);
        ctx.stroke();
      }
      ctx.restore();
    }

    const radius = Math.max(2.5, Math.min(6, 3.2 + Math.log2(zoom + 1) * 0.8));
    for (let i = 0; i < coords.length; i += 1) {
      const [sx, sy] = toScreen(coords[i]);
      if (sx < -20 || sx > width + 20 || sy < -20 || sy > height + 20) continue;

      const isFocus = i === focusIdx;
      const isNbr = focusIdx !== null && (neighbors[focusIdx]?.includes(i) ?? false);
      ctx.beginPath();
      ctx.arc(sx, sy, isFocus ? radius + 3.5 : isNbr ? radius + 1.5 : radius, 0, Math.PI * 2);
      ctx.fillStyle = pointColors[i] ?? '#64748b';
      ctx.globalAlpha = focusIdx === null || isFocus || isNbr ? 0.9 : 0.35;
      ctx.fill();
      if (isFocus) {
        ctx.globalAlpha = 1;
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }, [coords, neighbors, pointColors, hoveredIdx, selectedIdx]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [draw]);

  const findNearestPoint = (clientX: number, clientY: number): number | null => {
    const canvas = canvasRef.current;
    if (!canvas || coords.length === 0) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const width = canvas.clientWidth || rect.width || 800;
    const height = canvas.clientHeight || rect.height || 500;
    const { tx, ty, zoom } = viewRef.current;

    let bestIdx: number | null = null;
    let bestDistSq = 14 * 14;
    for (let i = 0; i < coords.length; i += 1) {
      const sx = (coords[i][0] * width - width / 2) * zoom + width / 2 + tx;
      const sy = (coords[i][1] * height - height / 2) * zoom + height / 2 + ty;
      const dx = sx - mx;
      const dy = sy - my;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const adjustZoom = (factor: number) => {
    viewRef.current.zoom = Math.max(0.4, Math.min(12, viewRef.current.zoom * factor));
    draw();
  };

  const resetView = () => {
    viewRef.current = { tx: 0, ty: 0, zoom: 1 };
    draw();
  };

  const activePoint =
    selectedIdx !== null ? points[selectedIdx] : hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3.5 shadow-xs text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Semantic map model"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
          >
            <option value="">Active model</option>
            {models.map((m) => (
              <option key={m.slug} value={m.slug}>
                {m.name} ({m.vectorStats?.activeVectors ?? 0} vecs)
              </option>
            ))}
          </select>

          <div role="group" aria-label="Catalogue visibility" className="inline-flex items-center gap-1">
            {(['arxiv', 'gutenberg', 'personal'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={visibleSources[cat]}
                onClick={() =>
                  setVisibleSources((prev) => ({ ...prev, [cat]: !prev[cat] }))
                }
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize cursor-pointer',
                  visibleSources[cat]
                    ? 'border-border-strong bg-background-subtle text-foreground'
                    : 'border-border text-muted-foreground opacity-60',
                )}
              >
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: CATALOGUE_COLORS[cat] }}
                  aria-hidden="true"
                />
                <span>{cat}</span>
              </button>
            ))}
          </div>

          <div role="group" aria-label="Color points by" className="inline-flex rounded-md border border-border bg-background-subtle p-0.5">
            <button
              type="button"
              aria-pressed={colorBy === 'catalogue'}
              onClick={() => setColorBy('catalogue')}
              className={cn(
                'rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                colorBy === 'catalogue' ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground',
              )}
            >
              Catalogue
            </button>
            <button
              type="button"
              aria-pressed={colorBy === 'tag'}
              onClick={() => setColorBy('tag')}
              className={cn(
                'rounded px-2 py-1 text-[11px] font-medium cursor-pointer',
                colorBy === 'tag' ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground',
              )}
            >
              Tag
            </button>
          </div>

          <select
            aria-label="Sample size"
            value={sampleLimit}
            onChange={(e) => setSampleLimit(Number(e.target.value))}
            className="h-8 rounded-md border border-border-strong bg-surface px-2 font-mono text-[11px] text-foreground cursor-pointer"
          >
            <option value={500}>500 pts</option>
            <option value={2000}>2,000 pts</option>
            <option value={5000}>5,000 pts</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-muted-foreground mr-1">
            {points.length.toLocaleString('en-US')} / {totalIndexed.toLocaleString('en-US')} items
          </span>
          <Button size="icon" variant="outline" onClick={() => adjustZoom(1.3)} aria-label="Zoom in map">
            <IconZoomIn className="size-4" aria-hidden="true" />
          </Button>
          <Button size="icon" variant="outline" onClick={() => adjustZoom(1 / 1.3)} aria-label="Zoom out map">
            <IconZoomOut className="size-4" aria-hidden="true" />
          </Button>
          <Button size="icon" variant="outline" onClick={resetView} aria-label="Reset map zoom">
            <IconZoomReset className="size-4" aria-hidden="true" />
          </Button>
          <Button size="icon" variant="outline" onClick={() => void loadMap()} aria-label="Refresh semantic map">
            <IconRefresh className={loading || projecting ? 'size-4 animate-spin' : 'size-4'} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {projecting && (
        <div className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-background-subtle">
            <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">
            Projecting {points.length.toLocaleString('en-US')} vectors with UMAP… {progress}%
          </p>
        </div>
      )}

      {!loading && !projecting && points.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-surface p-12 text-center space-y-3">
          <h2 className="text-base font-semibold text-foreground">
            {error ?? 'No semantic vectors indexed yet'}
          </h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            Index local passages or a catalogue slice in <strong>Sources &amp; Bulk → Embeddings</strong> to visualize cross-catalogue topic islands.
          </p>
          <Button size="sm" onClick={onConfigureEmbeddings}>
            Configure Embeddings
          </Button>
        </div>
      ) : (
        <div
          ref={containerRef}
          className="relative overflow-hidden rounded-xl border border-border bg-surface shadow-xs"
        >
          <canvas
            ref={canvasRef}
            aria-label="Interactive cross-catalogue UMAP semantic map"
            className="block h-[540px] w-full cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              dragRef.current = {
                active: true,
                lastX: e.clientX,
                lastY: e.clientY,
                moved: false,
              };
            }}
            onPointerMove={(e) => {
              if (dragRef.current.active) {
                const dx = e.clientX - dragRef.current.lastX;
                const dy = e.clientY - dragRef.current.lastY;
                if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragRef.current.moved = true;
                viewRef.current.tx += dx;
                viewRef.current.ty += dy;
                dragRef.current.lastX = e.clientX;
                dragRef.current.lastY = e.clientY;
                draw();
              } else {
                setHoveredIdx(findNearestPoint(e.clientX, e.clientY));
              }
            }}
            onPointerUp={(e) => {
              const wasDrag = dragRef.current.moved;
              dragRef.current.active = false;
              if (!wasDrag) {
                setSelectedIdx(findNearestPoint(e.clientX, e.clientY));
              }
            }}
            onPointerLeave={() => {
              dragRef.current.active = false;
              setHoveredIdx(null);
            }}
            onWheel={(e) => {
              e.preventDefault();
              adjustZoom(e.deltaY < 0 ? 1.15 : 1 / 1.15);
            }}
          />

          {activePoint && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background-subtle/90 px-4 py-3 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    variant={
                      activePoint.catalogueId === 'gutenberg'
                        ? 'info'
                        : activePoint.catalogueId === 'personal'
                          ? 'success'
                          : 'secondary'
                    }
                    className="text-[10px]"
                  >
                    {activePoint.catalogueId}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {activePoint.primaryTag}
                  </Badge>
                  <span className="font-mono text-muted-foreground">{activePoint.itemId}</span>
                </div>
                <p className="font-semibold text-foreground line-clamp-1">{activePoint.title}</p>
                <p className="text-muted-foreground line-clamp-1">{activePoint.authors}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => onOpenItem(pointToLibraryItem(activePoint))}>
                  <IconBook2 className="size-3.5" aria-hidden="true" />
                  <span>Open</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onFindSimilar(pointToLibraryItem(activePoint))}
                >
                  <IconSparkles className="size-3.5" aria-hidden="true" />
                  <span>Find Similar</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
