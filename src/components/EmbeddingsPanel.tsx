import { useCallback, useEffect, useState } from 'react';
import {
  IconCheck,
  IconCpu,
  IconDownload,
  IconPlayerPause,
  IconPlayerPlay,
  IconRefresh,
  IconSparkles,
  IconSquare,
} from '@tabler/icons-react';
import {
  cancelSemanticIndex,
  cancelSemanticModelDownload,
  downloadSemanticModel,
  fetchSemanticModels,
  fetchSemanticStatus,
  pauseSemanticIndex,
  startSemanticIndex,
  updateSemanticSettings,
  type EmbeddingModelView,
  type IndexingTier,
  type SemanticStatusResponse,
} from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

export interface EmbeddingsPanelProps {
  onNotify: (message: string) => void;
}

function formatSizeMb(bytes: number): string {
  const mb = Math.round(bytes / 1_000_000);
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`;
}

export function EmbeddingsPanel({ onNotify }: EmbeddingsPanelProps) {
  const [status, setStatus] = useState<SemanticStatusResponse | null>(null);
  const [models, setModels] = useState<EmbeddingModelView[]>([]);
  const [licenseAcks, setLicenseAcks] = useState<Record<string, boolean>>({});
  const [selectedFormats, setSelectedFormats] = useState<Record<string, 'onnx' | 'gguf'>>({});
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [sliceCatalogue, setSliceCatalogue] = useState<string>('arxiv');
  const [sliceFacet, setSliceFacet] = useState<string>('cs.LG');
  const [sliceMonths, setSliceMonths] = useState<string>('12');

  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextModels] = await Promise.all([
        fetchSemanticStatus(),
        fetchSemanticModels(),
      ]);
      setStatus(nextStatus);
      setModels(nextModels);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load embedding engine status.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hasActiveDownload = models.some(
    (m) => m.downloadState.status === 'downloading' || m.downloadState.status === 'verifying',
  );

  useEffect(() => {
    const isIndexingActive =
      status?.indexing.state === 'running' || status?.indexing.state === 'paused';
    if (!isIndexingActive && !hasActiveDownload) {
      return;
    }
    const timer = window.setTimeout(() => void refresh(), 1200);
    return () => window.clearTimeout(timer);
  }, [status?.indexing.state, hasActiveDownload, refresh]);

  const handleDownload = async (model: EmbeddingModelView) => {
    const chosenFormat =
      selectedFormats[model.slug] ?? model.artifacts[0]?.format ?? 'onnx';
    setBusySlug(model.slug);
    setError(null);
    try {
      await downloadSemanticModel(model.slug, {
        format: chosenFormat,
        acceptNonCommercialLicense: Boolean(licenseAcks[model.slug]),
      });
      await refresh();
      onNotify(`Started downloading ${model.name} (${chosenFormat.toUpperCase()}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Model download failed.');
    } finally {
      setBusySlug(null);
    }
  };

  const handleCancelDownload = async (model: EmbeddingModelView) => {
    setError(null);
    try {
      await cancelSemanticModelDownload(model.slug);
      await refresh();
      onNotify(`Cancelled download for ${model.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel download.');
    }
  };

  const handleDimsChange = async (dims: number) => {
    setError(null);
    try {
      await updateSemanticSettings({ activeDims: dims });
      await refresh();
      onNotify(`Embedding dimension set to ${dims}d.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update dimension.');
    }
  };

  const handleActivate = async (model: EmbeddingModelView) => {
    setBusySlug(model.slug);
    setError(null);
    try {
      await updateSemanticSettings({
        activeModelSlug: model.slug,
        activeDims: model.defaultDims,
      });
      await refresh();
      onNotify(`Active embedding model set to ${model.name} (${model.defaultDims}d).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch active model.');
    } finally {
      setBusySlug(null);
    }
  };

  const handleBackendChange = async (preferredBackend: 'auto' | 'onnx' | 'llama-cpp') => {
    setError(null);
    try {
      await updateSemanticSettings({ preferredBackend });
      await refresh();
      onNotify(`Preferred backend set to ${preferredBackend}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update backend preference.');
    }
  };

  const handleStartIndex = async (tier: IndexingTier) => {
    setError(null);
    try {
      const months = Number.parseInt(sliceMonths, 10);
      await startSemanticIndex({
        tier,
        catalogue: tier === 'slice' ? sliceCatalogue : undefined,
        facet: tier === 'slice' && sliceFacet.trim() ? sliceFacet.trim() : undefined,
        months: tier === 'slice' && Number.isFinite(months) && months > 0 ? months : undefined,
      });
      await refresh();
      onNotify(`Started ${tier} semantic indexing.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start indexing.');
    }
  };

  const env = status?.environment;
  const indexing = status?.indexing;
  const isIndexing = indexing?.state === 'running' || indexing?.state === 'paused';

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive-soft p-3 text-xs text-destructive"
        >
          {error}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <IconCpu className="size-4 text-primary" aria-hidden="true" />
            <span>Cross-Platform Compute Runtime</span>
          </CardTitle>
          {env && (
            <Badge variant="info" className="uppercase font-mono text-[11px]">
              {env.selectedDevice}
              {env.cpuSimd.length > 0 ? ` • ${env.cpuSimd[0]}` : ''}
            </Badge>
          )}
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {env ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 text-muted-foreground">
                <p>
                  Platform: <strong className="text-foreground">{env.platform} / {env.arch}</strong>{' '}
                  • Available devices:{' '}
                  <span className="font-mono text-foreground">{env.availableDevices.join(', ')}</span>
                </p>
                <p>
                  ONNX Runtime:{' '}
                  <strong className={env.onnxRuntimeAvailable ? 'text-success' : 'text-warning'}>
                    {env.onnxRuntimeAvailable ? 'Detected' : 'Not installed (optional sidecar)'}
                  </strong>{' '}
                  • llama.cpp server:{' '}
                  <strong className={env.llamaServerAvailable ? 'text-success' : 'text-warning'}>
                    {env.llamaServerAvailable ? 'Detected' : 'Not installed (optional sidecar)'}
                  </strong>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="preferred-backend" className="font-medium text-muted-foreground">
                  Backend
                </label>
                <select
                  id="preferred-backend"
                  value={status?.settings.preferredBackend ?? 'auto'}
                  onChange={(e) =>
                    void handleBackendChange(e.target.value as 'auto' | 'onnx' | 'llama-cpp')
                  }
                  className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
                >
                  <option value="auto">Auto (recommended)</option>
                  <option value="onnx">ONNX Runtime</option>
                  <option value="llama-cpp">llama.cpp (GGUF)</option>
                </select>
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground">Detecting hardware capabilities…</p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {models.map((model) => {
          const isActive = status?.settings.activeModelSlug === model.slug;
          const needsAck = model.requiresLicenseAck && !licenseAcks[model.slug] && !model.installed;
          const chosenFormat = selectedFormats[model.slug] ?? model.artifacts[0]?.format ?? 'onnx';
          const primaryArtifact =
            model.artifacts.find((a) => a.format === chosenFormat) ?? model.artifacts[0];
          const downloading =
            busySlug === model.slug ||
            model.downloadState.status === 'downloading' ||
            model.downloadState.status === 'verifying';

          return (
            <Card
              key={model.slug}
              className={isActive ? 'border-primary/60 ring-1 ring-primary/20' : ''}
            >
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <CardTitle className="text-sm flex flex-wrap items-center gap-1.5">
                      <span>{model.name}</span>
                      {model.recommended && <Badge variant="info" className="text-[10px]">Default</Badge>}
                      {isActive && <Badge variant="success" className="text-[10px]">Active</Badge>}
                    </CardTitle>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <Badge
                        variant={model.requiresLicenseAck ? 'warning' : 'success'}
                        className="text-[10px]"
                      >
                        {model.license}
                      </Badge>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {model.defaultDims}d MRL
                      </Badge>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {model.maxTokens.toLocaleString('en-US')} ctx
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {model.modality}
                      </Badge>
                    </div>
                  </div>
                  {primaryArtifact && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatSizeMb(primaryArtifact.totalSizeBytes)}
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <p className="text-muted-foreground leading-relaxed">{model.description}</p>
                {model.vectorStats && (
                  <p className="font-mono text-[11px] text-foreground">
                    Indexed vectors: {model.vectorStats.activeVectors.toLocaleString('en-US')} (
                    {model.vectorStats.storeSlug})
                  </p>
                )}

                {model.requiresLicenseAck && !model.installed && (
                  <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft p-2.5 text-[11px] text-warning">
                    <Checkbox
                      id={`ack-${model.slug}`}
                      checked={Boolean(licenseAcks[model.slug])}
                      onCheckedChange={(checked) =>
                        setLicenseAcks((prev) => ({
                          ...prev,
                          [model.slug]: checked === true,
                        }))
                      }
                    />
                    <label htmlFor={`ack-${model.slug}`} className="cursor-pointer leading-snug">
                      I acknowledge this model uses the non-commercial{' '}
                      <strong>{model.license}</strong> license.
                    </label>
                  </div>
                )}

                {model.downloadState.status === 'downloading' || model.downloadState.status === 'verifying' ? (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-background-subtle">
                      <div
                        className="h-full bg-primary transition-all"
                        style={{ width: `${model.downloadState.percent}%` }}
                      />
                    </div>
                    <p className="font-mono text-[10px] text-muted-foreground">
                      {model.downloadState.status === 'verifying' ? 'Verifying SHA-256' : 'Downloading'}{' '}
                      {model.downloadState.currentFile ?? ''} ({model.downloadState.percent}%)
                    </p>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!model.installed ? (
                    <>
                      {model.artifacts.length > 1 && !downloading && (
                        <select
                          aria-label={`Artifact format for ${model.name}`}
                          value={chosenFormat}
                          onChange={(e) =>
                            setSelectedFormats((prev) => ({
                              ...prev,
                              [model.slug]: e.target.value as 'onnx' | 'gguf',
                            }))
                          }
                          className="h-8 rounded-md border border-border-strong bg-surface px-2 font-mono text-[11px] uppercase text-foreground cursor-pointer"
                        >
                          {model.artifacts.map((art) => (
                            <option key={art.format} value={art.format}>
                              {art.format.toUpperCase()}
                            </option>
                          ))}
                        </select>
                      )}
                      <Button
                        size="sm"
                        disabled={needsAck || downloading}
                        onClick={() => void handleDownload(model)}
                      >
                        {downloading ? (
                          <IconRefresh className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <IconDownload className="size-3.5" aria-hidden="true" />
                        )}
                        <span>Download {primaryArtifact?.format.toUpperCase() ?? 'Model'}</span>
                      </Button>
                      {(model.downloadState.status === 'downloading' ||
                        model.downloadState.status === 'verifying') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleCancelDownload(model)}
                          aria-label={`Cancel download for ${model.name}`}
                        >
                          <IconSquare className="size-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </Button>
                      )}
                    </>
                  ) : (
                    <Badge variant="success" className="py-1">
                      <IconCheck className="size-3" aria-hidden="true" />
                      <span>Installed ({model.installedFormat?.toUpperCase()})</span>
                    </Badge>
                  )}

                  {isActive && model.supportedDims.length > 1 && (
                    <select
                      aria-label={`Matryoshka dimensions for ${model.name}`}
                      value={status?.settings.activeDims ?? model.defaultDims}
                      onChange={(e) => void handleDimsChange(Number(e.target.value))}
                      className="h-8 rounded-md border border-border-strong bg-surface px-2 font-mono text-[11px] text-foreground cursor-pointer"
                    >
                      {model.supportedDims.map((d) => (
                        <option key={d} value={d}>
                          {d}d
                        </option>
                      ))}
                    </select>
                  )}

                  {!isActive && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busySlug === model.slug}
                      onClick={() => void handleActivate(model)}
                    >
                      <span>Set Active</span>
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <IconSparkles className="size-4 text-primary" aria-hidden="true" />
            <span>Progressive Semantic Indexing</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <p className="text-muted-foreground">
            Vectors are stored per model in <code className="font-mono">.codes</code> (1-bit binary) +{' '}
            <code className="font-mono">.vecs</code> (fp16) keyed by canonical{' '}
            <code className="font-mono">(catalogue_id, item_id)</code>. Switching models never deletes
            another model&apos;s index.
          </p>

          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-lg border border-border bg-background-subtle p-3 space-y-2">
              <p className="font-semibold text-foreground">Tier 1 — Local &amp; Downloaded</p>
              <p className="text-muted-foreground">
                Embed all extracted passages across downloaded arXiv PDFs, Gutenberg books, and
                Personal folders.
              </p>
              <Button
                size="sm"
                disabled={isIndexing}
                onClick={() => void handleStartIndex('downloaded')}
              >
                <IconPlayerPlay className="size-3.5" aria-hidden="true" />
                <span>Index Local Passages</span>
              </Button>
            </div>

            <div className="rounded-lg border border-border bg-background-subtle p-3 space-y-2">
              <p className="font-semibold text-foreground">Tier 2 — Catalogue Slice</p>
              <div className="flex flex-wrap gap-1.5">
                <select
                  aria-label="Slice catalogue"
                  value={sliceCatalogue}
                  onChange={(e) => setSliceCatalogue(e.target.value)}
                  className="h-7 rounded border border-border-strong bg-surface px-1.5 text-[11px]"
                >
                  <option value="arxiv">arXiv</option>
                  <option value="gutenberg">Gutenberg</option>
                  <option value="personal">Personal</option>
                </select>
                <Input
                  aria-label="Slice facet"
                  value={sliceFacet}
                  onChange={(e) => setSliceFacet(e.target.value)}
                  placeholder="cs.LG"
                  className="h-7 w-24 text-[11px] font-mono"
                />
                <Input
                  aria-label="Slice months"
                  value={sliceMonths}
                  onChange={(e) => setSliceMonths(e.target.value)}
                  placeholder="12"
                  className="h-7 w-14 text-[11px] font-mono"
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={isIndexing}
                onClick={() => void handleStartIndex('slice')}
              >
                <IconPlayerPlay className="size-3.5" aria-hidden="true" />
                <span>Index Slice</span>
              </Button>
            </div>

            <div className="rounded-lg border border-border bg-background-subtle p-3 space-y-2">
              <p className="font-semibold text-foreground">Tier 3 — Full Archive</p>
              <p className="text-muted-foreground">
                Resumable cooperative background indexing across metadata archives.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={isIndexing}
                onClick={() => void handleStartIndex('archive')}
              >
                <IconPlayerPlay className="size-3.5" aria-hidden="true" />
                <span>Index Archive</span>
              </Button>
            </div>
          </div>

          {indexing && indexing.state !== 'idle' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/30 bg-info-soft p-3 text-info">
              <div className="space-y-0.5">
                <p className="font-semibold">
                  Job: {indexing.state} ({indexing.tier ?? '—'}) — {indexing.modelSlug}
                </p>
                <p className="font-mono text-[11px]">
                  Processed {indexing.processed} • Embedded {indexing.embedded} • Skipped {indexing.skipped}
                  {indexing.error ? ` • Error: ${indexing.error}` : ''}
                </p>
              </div>
              {isIndexing && (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void pauseSemanticIndex().then(refresh)}
                  >
                    {indexing.state === 'paused' ? (
                      <IconPlayerPlay className="size-3.5" aria-hidden="true" />
                    ) : (
                      <IconPlayerPause className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{indexing.state === 'paused' ? 'Resume' : 'Pause'}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void cancelSemanticIndex().then(refresh)}
                  >
                    <IconSquare className="size-3.5" aria-hidden="true" />
                    <span>Cancel</span>
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
