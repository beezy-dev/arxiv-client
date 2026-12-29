import { useMemo, useState } from 'react';
import {
  IconCheck,
  IconCloudDownload,
  IconCopy,
  IconDownload,
  IconExternalLink,
  IconFile,
  IconFolder,
  IconRefresh,
  IconTerminal2,
  IconTrash,
} from '@tabler/icons-react';
import type { ArxivPaper } from '../../server/types.ts';
import {
  GCS_BUCKET_URI,
  GCS_HTTP_BASE,
  GCS_JSON_API_DOCS,
  GCS_XML_API_DOCS,
  GSUTIL_DOCS,
  KNOWN_GCS_ARCHIVES,
  buildBulkGsutilScript,
  buildBulkUriList,
  buildGsutilCommand,
  buildGsutilPrefix,
  buildGsutilPresets,
  formatBytes,
  gcsJsonApiUrl,
  gcsXmlApiUrl,
  getArxivLinks,
} from '@/lib/arxiv';
import { listGcsObjects, type GcsListResponse } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

export interface BulkAccessPanelProps {
  selectedPapers: ArxivPaper[];
  onRemovePaper: (id: string) => void;
  onClearSelection: () => void;
  onNotify: (message: string) => void;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function BulkAccessPanel({
  selectedPapers,
  onRemovePaper,
  onClearSelection,
  onNotify,
}: BulkAccessPanelProps) {
  const [destDir, setDestDir] = useState('./a_local_directory/');
  const [archive, setArchive] = useState('arxiv');
  const [format, setFormat] = useState<'pdf' | 'src' | 'all'>('pdf');
  const [yymm, setYymm] = useState('2003');
  const [parallel, setParallel] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Live GCS Explorer state
  const [prefix, setPrefix] = useState('arxiv/');
  const [gcsData, setGcsData] = useState<GcsListResponse | null>(null);
  const [gcsLoading, setGcsLoading] = useState(false);
  const [gcsError, setGcsError] = useState<string | null>(null);

  const presets = useMemo(() => buildGsutilPresets(destDir), [destDir]);
  const customCommand = useMemo(
    () => buildGsutilCommand({ archive, format, yymm, destDir, parallel }),
    [archive, format, yymm, destDir, parallel],
  );
  const customPrefix = useMemo(
    () => buildGsutilPrefix({ archive, format, yymm }),
    [archive, format, yymm],
  );
  const bulkScript = useMemo(
    () => buildBulkGsutilScript(selectedPapers, destDir),
    [selectedPapers, destDir],
  );
  const bulkUris = useMemo(
    () => buildBulkUriList(selectedPapers),
    [selectedPapers],
  );

  const copyCommand = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify(`Copied ${label}`);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onNotify(`Could not copy ${label}`);
    }
  };

  const browseGcs = async (targetPrefix: string, pageToken?: string) => {
    const cleanPrefix = targetPrefix.replace(/^\/+/, '');
    setPrefix(cleanPrefix);
    setGcsLoading(true);
    setGcsError(null);
    try {
      const data = await listGcsObjects(cleanPrefix, pageToken);
      setGcsData((prev) =>
        pageToken && prev
          ? {
              prefixes: [...(prev.prefixes ?? []), ...(data.prefixes ?? [])],
              items: [...(prev.items ?? []), ...(data.items ?? [])],
              nextPageToken: data.nextPageToken,
            }
          : data,
      );
    } catch (err) {
      setGcsError(err instanceof Error ? err.message : String(err));
    } finally {
      setGcsLoading(false);
    }
  };

  const breadcrumbs = useMemo(() => {
    const parts = prefix.split('/').filter(Boolean);
    const crumbs: Array<{ label: string; prefix: string }> = [
      { label: 'bucket root', prefix: '' },
    ];
    let acc = '';
    for (const part of parts) {
      acc += `${part}/`;
      crumbs.push({ label: part, prefix: acc });
    }
    return crumbs;
  }, [prefix]);

  return (
    <div className="space-y-6">
      {/* Banner & Documentation */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">Free Public Dataset</Badge>
            <span className="font-mono text-xs text-muted-foreground">
              {GCS_BUCKET_URI}
            </span>
          </div>
          <CardTitle className="text-xl mt-1">
            Bulk PDF &amp; Source Access (Google Cloud Storage)
          </CardTitle>
          <CardDescription>
            The full arXiv PDF and source dataset (1.1TB+) is hosted for free in{' '}
            <code className="font-mono text-xs">{GCS_BUCKET_URI}</code> and accessible via{' '}
            <code className="font-mono text-xs">gsutil</code>, HTTPS, the GCS JSON API, and the XML API.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild size="sm" variant="default">
            <a href={GCS_HTTP_BASE} target="_blank" rel="noopener noreferrer">
              <IconCloudDownload className="size-4" aria-hidden="true" />
              <span>Google API Endpoint</span>
              <IconExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={GCS_JSON_API_DOCS} target="_blank" rel="noopener noreferrer">
              <span>JSON API Docs</span>
              <IconExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={GCS_XML_API_DOCS} target="_blank" rel="noopener noreferrer">
              <span>XML API Docs</span>
              <IconExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={GSUTIL_DOCS} target="_blank" rel="noopener noreferrer">
              <IconTerminal2 className="size-4" aria-hidden="true" />
              <span>gsutil Docs</span>
              <IconExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
        </CardContent>
      </Card>

      {/* Section 1: Selected Papers Bulk Queue */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Selected Papers Download Queue ({selectedPapers.length})</CardTitle>
            <CardDescription>
              Check papers in the catalogue to generate a batch{' '}
              <code className="font-mono text-xs">gsutil -m cp -I</code> download script.
            </CardDescription>
          </div>
          {selectedPapers.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() =>
                  void copyCommand('bulk-script', bulkScript, 'bulk gsutil script')
                }
              >
                {copiedId === 'bulk-script' ? (
                  <>
                    <IconCheck className="size-3.5" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <IconCopy className="size-3.5" aria-hidden="true" />
                    <span>Copy Script</span>
                  </>
                )}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  downloadTextFile('download-arxiv.sh', bulkScript, 'text/x-shellscript')
                }
              >
                <IconDownload className="size-3.5" aria-hidden="true" />
                <span>download-arxiv.sh</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  downloadTextFile('arxiv-gcs-uris.txt', `${bulkUris}\n`)
                }
              >
                <IconDownload className="size-3.5" aria-hidden="true" />
                <span>URI List (.txt)</span>
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={onClearSelection}
              >
                <IconTrash className="size-3.5" aria-hidden="true" />
                <span>Clear</span>
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {selectedPapers.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border-strong bg-background-subtle/50 p-4 text-sm text-muted-foreground">
              No papers queued yet. Select checkboxes on papers in the Catalogue to export their exact GCS URIs and a ready-to-run download script.
            </p>
          ) : (
            <>
              <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {selectedPapers.map((p) => {
                  const links = getArxivLinks(p);
                  return (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background-subtle px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-mono font-semibold text-primary">
                          {p.id}
                        </span>
                        <span className="ml-2 text-foreground truncate">
                          {p.title.replace(/\s+/g, ' ').trim()}
                        </span>
                        {links.gcsPdfUri && (
                          <div className="font-mono text-[11px] text-muted-foreground truncate">
                            {links.gcsPdfUri}
                          </div>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onRemovePaper(p.id)}
                        aria-label={`Remove ${p.id} from bulk queue`}
                      >
                        <IconTrash className="size-3.5" aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <pre className="overflow-x-auto rounded-lg border border-border bg-background-subtle p-3 font-mono text-xs text-foreground">
                {bulkScript}
              </pre>
            </>
          )}
        </CardContent>
      </Card>

      {/* Section 2: Presets & Custom gsutil Builder */}
      <Card>
        <CardHeader>
          <CardTitle>Interactive gsutil Command Builder</CardTitle>
          <CardDescription>
            Build mirror commands by archive, content format, and submission month (<code className="font-mono text-xs">YYMM</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-3 md:grid-cols-3">
            {presets.map((preset) => (
              <div
                key={preset.id}
                className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-background-subtle p-3"
              >
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-foreground">
                    {preset.label}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {preset.description}
                  </p>
                </div>
                <div className="space-y-2">
                  <pre className="overflow-x-auto rounded border border-border bg-surface p-2 font-mono text-[11px] text-foreground">
                    {preset.command}
                  </pre>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void copyCommand(preset.id, preset.command, preset.label)
                    }
                    className="w-full"
                  >
                    {copiedId === preset.id ? (
                      <>
                        <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <IconCopy className="size-3.5" aria-hidden="true" />
                        <span>Copy command</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="builder-archive" className="text-xs font-medium text-muted-foreground">
                Archive
              </label>
              <select
                id="builder-archive"
                value={archive}
                onChange={(e) => setArchive(e.target.value)}
                className="h-9 w-full rounded-md border border-border-strong bg-surface px-2.5 text-sm text-foreground cursor-pointer"
              >
                {KNOWN_GCS_ARCHIVES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="builder-format" className="text-xs font-medium text-muted-foreground">
                Format
              </label>
              <select
                id="builder-format"
                value={format}
                onChange={(e) => setFormat(e.target.value as 'pdf' | 'src' | 'all')}
                className="h-9 w-full rounded-md border border-border-strong bg-surface px-2.5 text-sm text-foreground cursor-pointer"
              >
                <option value="pdf">PDFs (pdf/)</option>
                <option value="src">Source files (src/)</option>
                <option value="all">All files</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="builder-yymm" className="text-xs font-medium text-muted-foreground">
                Month folder (YYMM)
              </label>
              <Input
                id="builder-yymm"
                value={yymm}
                onChange={(e) => setYymm(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="2003"
                disabled={format === 'all'}
                className="font-mono"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="builder-dest" className="text-xs font-medium text-muted-foreground">
                Local destination
              </label>
              <Input
                id="builder-dest"
                value={destDir}
                onChange={(e) => setDestDir(e.target.value)}
                placeholder="./a_local_directory/"
                className="font-mono"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="builder-parallel"
              checked={parallel}
              onCheckedChange={(checked) => setParallel(checked === true)}
            />
            <label htmlFor="builder-parallel" className="text-xs font-medium cursor-pointer">
              Use parallel multi-threaded transfer (<code className="font-mono">-m</code>)
            </label>
          </div>

          <div className="rounded-lg border border-border bg-background-subtle p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                Generated command
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    void copyCommand('custom-cmd', customCommand, 'custom gsutil command')
                  }
                >
                  {copiedId === 'custom-cmd' ? (
                    <>
                      <IconCheck className="size-3.5" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <IconCopy className="size-3.5" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void browseGcs(customPrefix)}
                >
                  Browse in GCS Explorer
                </Button>
              </div>
            </div>
            <pre className="overflow-x-auto rounded border border-border bg-surface p-2.5 font-mono text-xs text-foreground">
              {customCommand}
            </pre>

            <div className="grid gap-2 md:grid-cols-2 text-[11px]">
              <div className="rounded border border-border bg-surface p-2">
                <div className="font-medium text-muted-foreground mb-1">JSON API URL</div>
                <a
                  href={gcsJsonApiUrl(customPrefix)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-primary hover:underline break-all"
                >
                  {gcsJsonApiUrl(customPrefix)}
                </a>
              </div>
              <div className="rounded border border-border bg-surface p-2">
                <div className="font-medium text-muted-foreground mb-1">XML API URL</div>
                <a
                  href={gcsXmlApiUrl(customPrefix)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-primary hover:underline break-all"
                >
                  {gcsXmlApiUrl(customPrefix)}
                </a>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Section 3: Live GCS Bucket Explorer */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Live GCS Bucket Explorer</CardTitle>
            <CardDescription>
              Directly queries the public GCS JSON API (<code className="font-mono text-xs">storage/v1/b/arxiv-dataset/o</code>).
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void browseGcs('arxiv/')}
              disabled={gcsLoading}
            >
              Load <code className="font-mono">arxiv/</code>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void browseGcs('arxiv/arxiv/pdf/2003/')}
              disabled={gcsLoading}
            >
              Jump to <code className="font-mono">pdf/2003/</code>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Breadcrumbs */}
          <nav aria-label="GCS bucket path" className="flex flex-wrap items-center gap-1 text-xs">
            {breadcrumbs.map((crumb, idx) => (
              <span key={crumb.prefix || 'root'} className="inline-flex items-center gap-1">
                {idx > 0 && <span className="text-muted-foreground">/</span>}
                <button
                  type="button"
                  onClick={() => void browseGcs(crumb.prefix)}
                  className="rounded px-1.5 py-0.5 font-mono text-primary hover:bg-primary-soft cursor-pointer"
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>

          {gcsLoading && (
            <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <IconRefresh className="size-4 animate-spin text-primary" aria-hidden="true" />
              <span>Listing {prefix || 'bucket root'}...</span>
            </div>
          )}

          {gcsError && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive-soft p-3 text-xs text-destructive"
            >
              Could not reach Google Cloud Storage JSON API: {gcsError}
            </div>
          )}

          {!gcsData && !gcsLoading && !gcsError && (
            <p className="rounded-lg border border-dashed border-border-strong bg-background-subtle/50 p-4 text-sm text-muted-foreground">
              Click <strong>Load arxiv/</strong> or <strong>Jump to pdf/2003/</strong> to query the live bucket listing.
            </p>
          )}

          {gcsData && (
            <div className="space-y-3">
              {gcsData.prefixes && gcsData.prefixes.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
                    Folders ({gcsData.prefixes.length})
                  </h4>
                  <div className="grid gap-1.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                    {gcsData.prefixes.map((p) => {
                      const label = p.slice(prefix.length) || p;
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => void browseGcs(p)}
                          className="flex items-center gap-2 rounded-md border border-border bg-background-subtle px-2.5 py-2 text-left font-mono text-xs hover:border-primary hover:text-primary transition-colors cursor-pointer"
                        >
                          <IconFolder className="size-4 shrink-0 text-primary" aria-hidden="true" />
                          <span className="truncate">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {gcsData.items && gcsData.items.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
                    Objects ({gcsData.items.length})
                  </h4>
                  <ul className="divide-y divide-border rounded-lg border border-border bg-surface max-h-96 overflow-y-auto">
                    {gcsData.items.map((item) => {
                      const httpsUrl = `${GCS_HTTP_BASE}/${item.name}`;
                      const gsUri = `${GCS_BUCKET_URI}/${item.name}`;
                      const cmd = `gsutil cp ${gsUri} ${destDir || './'}`;
                      return (
                        <li
                          key={item.name}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <IconFile className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="font-mono truncate">
                              {item.name.slice(prefix.length) || item.name}
                            </span>
                            <span className="shrink-0 text-muted-foreground">
                              {formatBytes(Number(item.size))}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void copyCommand(item.name, cmd, 'gsutil cp command')}
                            >
                              {copiedId === item.name ? (
                                <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                              ) : (
                                <IconCopy className="size-3.5" aria-hidden="true" />
                              )}
                              <span>gsutil</span>
                            </Button>
                            <Button asChild size="sm" variant="outline">
                              <a href={httpsUrl} target="_blank" rel="noopener noreferrer">
                                <span>Download</span>
                                <IconExternalLink className="size-3" aria-hidden="true" />
                              </a>
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {gcsData.nextPageToken && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={gcsLoading}
                  onClick={() => void browseGcs(prefix, gcsData.nextPageToken)}
                >
                  Load more objects
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
