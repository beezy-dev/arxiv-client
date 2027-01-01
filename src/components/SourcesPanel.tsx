import { useEffect, useState } from 'react';
import {
  IconBook,
  IconCheck,
  IconCopy,
  IconDatabase,
  IconExternalLink,
  IconFolderPlus,
  IconHelpCircle,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';
import {
  ARXIV_KAGGLE_DATASET_URL,
  type ArxivPaper,
  type ArxivSettings,
  type CatalogueSummary,
  type PersonalSourceConfig,
} from '../../server/types.ts';
import {
  addPersonalSource,
  fetchArxivSettings,
  fetchPersonalSources,
  removePersonalSource,
  scanPersonalSources,
  syncGutenbergCatalog,
  updateArxivSettings,
} from '@/lib/api';
import {
  PathValidationNote,
  formatBytes,
  useMetadataPathValidation,
} from '@/components/ArxivSetupCard';
import { BulkAccessPanel } from '@/components/BulkAccessPanel';
import { EmbeddingsPanel } from '@/components/EmbeddingsPanel';
import { PathAutocompleteInput } from '@/components/PathAutocompleteInput';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export type SettingsTab = 'arxiv' | 'gutenberg' | 'personal' | 'embeddings';
export type SourcesTab = SettingsTab;

export interface SettingsPanelProps {
  catalogues: CatalogueSummary[];
  selectedPapers: ArxivPaper[];
  activeTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  onRemovePaper: (id: string) => void;
  onClearSelection: () => void;
  onCataloguesChanged: () => void;
  onArxivSettingsChanged?: (settings: ArxivSettings) => void;
  onRebuildIndex?: () => void;
  onOpenHelp?: (topic: SettingsTab) => void;
  onNotify: (message: string) => void;
}

export type SourcesPanelProps = SettingsPanelProps;

const GUTENBERG_RSYNC_CMD =
  'rsync -av --del aleph.gutenberg.org::gutenberg-epub ./gutenberg-epub/';

export function SettingsPanel({
  catalogues,
  selectedPapers,
  activeTab,
  onTabChange,
  onRemovePaper,
  onClearSelection,
  onCataloguesChanged,
  onArxivSettingsChanged,
  onRebuildIndex,
  onOpenHelp,
  onNotify,
}: SettingsPanelProps) {
  const [internalTab, setInternalTab] = useState<SettingsTab>('arxiv');
  const currentTab = activeTab ?? internalTab;

  const handleTabChange = (next: string) => {
    const typed = next as SettingsTab;
    if (activeTab === undefined) {
      setInternalTab(typed);
    }
    onTabChange?.(typed);
  };

  // arXiv JSON snapshot settings state
  const [arxivSettings, setArxivSettings] = useState<ArxivSettings | null>(null);
  const [metadataPathInput, setMetadataPathInput] = useState('');
  const [arxivBusy, setArxivBusy] = useState(false);
  const [arxivError, setArxivError] = useState<string | null>(null);
  const [arxivSavedMsg, setArxivSavedMsg] = useState<string | null>(null);
  const { validation: pathValidation, checking: pathChecking } =
    useMetadataPathValidation(
      metadataPathInput,
      metadataPathInput.trim() !== (arxivSettings?.metadataPath ?? ''),
    );

  // Personal folders state
  const [personalSources, setPersonalSources] = useState<PersonalSourceConfig[]>([]);
  const [folderPath, setFolderPath] = useState('');
  const [folderName, setFolderName] = useState('');
  const [personalBusy, setPersonalBusy] = useState(false);
  const [personalError, setPersonalError] = useState<string | null>(null);

  // Gutenberg state
  const [csvPath, setCsvPath] = useState('');
  const [gutenbergBusy, setGutenbergBusy] = useState(false);
  const [gutenbergError, setGutenbergError] = useState<string | null>(null);
  const [copiedRsync, setCopiedRsync] = useState(false);

  const gutenbergSummary = catalogues.find((c) => c.id === 'gutenberg');
  const personalSummary = catalogues.find((c) => c.id === 'personal');

  useEffect(() => {
    const controller = new AbortController();
    fetchArxivSettings(controller.signal)
      .then((settings) => {
        setArxivSettings(settings);
        setMetadataPathInput(settings.metadataPath);
      })
      .catch(() => {
        // ignore initial load error in minimal test environments
      });
    fetchPersonalSources(controller.signal)
      .then(setPersonalSources)
      .catch(() => {
        // ignore initial load error
      });
    return () => controller.abort();
  }, []);

  const handleSaveArxivPath = async () => {
    const trimmed = metadataPathInput.trim();
    if (!trimmed) return;
    setArxivBusy(true);
    setArxivError(null);
    setArxivSavedMsg(null);
    try {
      const updated = await updateArxivSettings(trimmed, true);
      setArxivSettings(updated);
      setMetadataPathInput(updated.metadataPath);
      setArxivSavedMsg(
        updated.indexStatus.mode === 'indexed'
          ? 'Saved arXiv metadata path and loaded existing SQLite index.'
          : 'Saved arXiv metadata path and started SQLite indexing.',
      );
      onArxivSettingsChanged?.(updated);
      onCataloguesChanged();
      onNotify(`Updated arXiv snapshot path to ${updated.metadataPath}.`);
    } catch (err) {
      setArxivError(
        err instanceof Error ? err.message : 'Failed to update arXiv snapshot path.',
      );
    } finally {
      setArxivBusy(false);
    }
  };

  const handleAddFolder = async () => {
    if (!folderPath.trim()) return;
    setPersonalBusy(true);
    setPersonalError(null);
    try {
      const res = await addPersonalSource(folderPath.trim(), folderName.trim() || undefined);
      setPersonalSources((prev) =>
        prev.some((s) => s.id === res.source.id) ? prev : [...prev, res.source],
      );
      setFolderPath('');
      setFolderName('');
      onCataloguesChanged();
      onNotify(
        `Added "${res.source.name}" and indexed ${res.scan.indexed} of ${res.scan.scanned} files.`,
      );
    } catch (err) {
      setPersonalError(err instanceof Error ? err.message : 'Failed to add folder.');
    } finally {
      setPersonalBusy(false);
    }
  };

  const handleRemoveFolder = async (source: PersonalSourceConfig) => {
    setPersonalBusy(true);
    setPersonalError(null);
    try {
      await removePersonalSource(source.id);
      setPersonalSources((prev) => prev.filter((s) => s.id !== source.id));
      onCataloguesChanged();
      onNotify(`Removed personal folder "${source.name}".`);
    } catch (err) {
      setPersonalError(err instanceof Error ? err.message : 'Failed to remove folder.');
    } finally {
      setPersonalBusy(false);
    }
  };

  const handleRescanPersonal = async () => {
    setPersonalBusy(true);
    setPersonalError(null);
    try {
      const res = await scanPersonalSources();
      onCataloguesChanged();
      onNotify(
        `Rescanned personal library: ${res.indexed} updated, ${res.removed} removed.`,
      );
    } catch (err) {
      setPersonalError(err instanceof Error ? err.message : 'Rescan failed.');
    } finally {
      setPersonalBusy(false);
    }
  };

  const handleSyncGutenberg = async (useLocalCsv: boolean) => {
    setGutenbergBusy(true);
    setGutenbergError(null);
    try {
      const res = await syncGutenbergCatalog(useLocalCsv ? csvPath : undefined);
      onCataloguesChanged();
      onNotify(`Imported ${res.imported.toLocaleString('en-US')} Project Gutenberg books.`);
    } catch (err) {
      setGutenbergError(
        err instanceof Error ? err.message : 'Failed to sync Gutenberg catalog.',
      );
    } finally {
      setGutenbergBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Settings
          </h2>
          <p className="text-xs text-muted-foreground">
            Configure the arXiv JSON snapshot, personal folders, Project Gutenberg, bulk GCS access, and embedding models.
          </p>
        </div>
        {onOpenHelp && (
          <Button
            size="sm"
            variant="outline"
            aria-label="Open Settings Help"
            onClick={() => onOpenHelp(currentTab)}
          >
            <IconHelpCircle className="size-4 text-primary" aria-hidden="true" />
            <span>Help</span>
          </Button>
        )}
      </div>

      <Tabs
        value={currentTab}
        onValueChange={handleTabChange}
        className="space-y-4"
      >
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="arxiv">arXiv</TabsTrigger>
          <TabsTrigger value="gutenberg">Project Gutenberg</TabsTrigger>
          <TabsTrigger value="personal">Personal Folders</TabsTrigger>
          <TabsTrigger value="embeddings">Embeddings</TabsTrigger>
        </TabsList>

        <TabsContent value="arxiv" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <IconDatabase className="size-4 text-primary" aria-hidden="true" />
                <span>arXiv Metadata JSON Snapshot</span>
              </CardTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                {arxivSettings && !arxivSettings.exists && (
                  <Badge variant="destructive">File not found</Badge>
                )}
                {arxivSettings?.exists && arxivSettings.indexStatus.mode === 'indexed' && (
                  <Badge variant="success">
                    {arxivSettings.indexStatus.indexedCount.toLocaleString('en-US')} indexed
                  </Badge>
                )}
                {arxivSettings?.exists && arxivSettings.indexStatus.mode === 'indexing' && (
                  <Badge variant="info">
                    Indexing {arxivSettings.indexStatus.progressPercent}%
                  </Badge>
                )}
                {arxivSettings?.exists && arxivSettings.indexStatus.mode === 'streaming' && (
                  <Badge variant="warning">Streaming snapshot</Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="arxiv-metadata-path"
                  className="block font-mono text-xs font-semibold text-foreground"
                >
                  JSON Index File Path
                </label>
                <p id="arxiv-metadata-hint" className="text-xs text-muted-foreground">
                  Point to your local <code className="font-mono text-foreground">arxiv-metadata-oai-snapshot.json</code> file. Saved in{' '}
                  <code className="font-mono text-foreground">arxiv-settings.json</code> inside your cache directory. The snapshot file is opened read-only and never modified.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <PathAutocompleteInput
                    id="arxiv-metadata-path"
                    kind="file"
                    value={metadataPathInput}
                    onValueChange={setMetadataPathInput}
                    placeholder="/path/to/arxiv-metadata-oai-snapshot.json"
                    aria-describedby="arxiv-metadata-hint"
                    className="flex-1 min-w-[260px] font-mono text-xs"
                  />
                  <Button
                    disabled={
                      arxivBusy ||
                      !metadataPathInput.trim() ||
                      pathValidation?.valid === false
                    }
                    onClick={() => void handleSaveArxivPath()}
                  >
                    <IconCheck className="size-4" aria-hidden="true" />
                    <span>{arxivBusy ? 'Saving…' : 'Save & Index'}</span>
                  </Button>
                  {onRebuildIndex && (
                    <Button
                      variant="outline"
                      disabled={arxivBusy}
                      onClick={onRebuildIndex}
                    >
                      <IconRefresh className="size-4" aria-hidden="true" />
                      <span>Re-index</span>
                    </Button>
                  )}
                </div>
              </div>

              <PathValidationNote validation={pathValidation} checking={pathChecking} />

              {arxivError && (
                <p role="alert" className="rounded-md border border-destructive/40 bg-destructive-soft px-3 py-2 text-xs text-destructive">
                  {arxivError}
                </p>
              )}

              {arxivSavedMsg && (
                <p role="status" className="rounded-md border border-success/40 bg-success-soft px-3 py-2 text-xs text-success">
                  {arxivSavedMsg}
                </p>
              )}

              {arxivSettings && (
                <dl className="grid gap-2 rounded-md border border-border bg-background-subtle p-3 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="font-mono text-[10px] uppercase text-muted-foreground">
                      Snapshot size
                    </dt>
                    <dd className="font-mono text-foreground">
                      {arxivSettings.exists
                        ? formatBytes(arxivSettings.fileSizeBytes)
                        : 'Missing'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase text-muted-foreground">
                      SQLite index
                    </dt>
                    <dd className="font-mono text-foreground break-all">
                      {arxivSettings.dbPath}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase text-muted-foreground">
                      Cache directory
                    </dt>
                    <dd className="font-mono text-foreground break-all">
                      {arxivSettings.cacheDir}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-mono text-[10px] uppercase text-muted-foreground">
                      Local PDF directory
                    </dt>
                    <dd className="font-mono text-foreground break-all">
                      {arxivSettings.localPdfDir}
                    </dd>
                  </div>
                </dl>
              )}
            </CardContent>
          </Card>

          <div className="lip-pattern-band p-4">
            <div className="rounded-md border border-primary bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono text-xs font-bold text-pink-bright">
                  &gt; kaggle_snapshot_source
                </p>
                <Badge variant="default">Public Dataset</Badge>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                The arXiv OAI JSON metadata snapshot (<code className="font-mono text-foreground">arxiv-metadata-oai-snapshot.json</code>) is available for free on Kaggle:
              </p>
              <a
                href={arxivSettings?.kaggleUrl ?? ARXIV_KAGGLE_DATASET_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-primary/50 bg-primary-soft px-3 py-1.5 font-mono text-xs font-semibold text-primary hover:opacity-90 break-all"
              >
                <IconExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{arxivSettings?.kaggleUrl ?? ARXIV_KAGGLE_DATASET_URL}</span>
              </a>
              <ul className="space-y-1.5 text-xs pt-1">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-success shrink-0" aria-hidden="true">✓</span>
                  <span className="text-muted-foreground">
                    Download the archive from Kaggle and extract <code className="font-mono text-foreground">arxiv-metadata-oai-snapshot.json</code> to your local drive.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-success shrink-0" aria-hidden="true">✓</span>
                  <span className="text-muted-foreground">
                    Paste its full path in the input above and click <strong className="text-foreground">Save &amp; Index</strong> to build the local SQLite FTS5 catalog.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-success shrink-0" aria-hidden="true">✓</span>
                  <span className="text-muted-foreground">
                    CLI overrides <code className="font-mono text-foreground">--metadata</code> and <code className="font-mono text-foreground">ARXIV_METADATA_PATH</code> take precedence when launching the binary.
                  </span>
                </li>
              </ul>
            </div>
          </div>

          <BulkAccessPanel
            selectedPapers={selectedPapers}
            onRemovePaper={onRemovePaper}
            onClearSelection={onClearSelection}
            onNotify={onNotify}
          />
        </TabsContent>

        <TabsContent value="personal" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Add Local Personal Source</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Register local folders containing PDF, EPUB, Markdown, TXT, or HTML
                documents. Everything is indexed privately on your device with zero uploads.
              </p>
              <div className="grid gap-2 sm:grid-cols-[1fr_200px_auto]">
                <PathAutocompleteInput
                  kind="directory"
                  value={folderPath}
                  onValueChange={setFolderPath}
                  placeholder="/path/to/your/notes-or-books"
                  aria-label="Personal folder path"
                  className="font-mono text-xs"
                />
                <Input
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  placeholder="Optional label"
                  aria-label="Personal folder label"
                  className="text-xs"
                />
                <Button
                  disabled={personalBusy || !folderPath.trim()}
                  onClick={() => void handleAddFolder()}
                >
                  <IconFolderPlus className="size-4" aria-hidden="true" />
                  <span>Add &amp; Scan</span>
                </Button>
              </div>
              {personalError && (
                <p role="alert" className="text-xs text-destructive">
                  {personalError}
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>
                Configured Folders ({personalSummary?.itemCount ?? 0} indexed files)
              </CardTitle>
              <Button
                size="sm"
                variant="outline"
                disabled={personalBusy || personalSources.length === 0}
                onClick={() => void handleRescanPersonal()}
              >
                <IconRefresh
                  className={personalBusy ? 'size-3.5 animate-spin' : 'size-3.5'}
                  aria-hidden="true"
                />
                <span>Rescan All</span>
              </Button>
            </CardHeader>
            <CardContent>
              {personalSources.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No personal folders added yet.
                </p>
              ) : (
                <ul className="space-y-2">
                  {personalSources.map((src) => (
                    <li
                      key={src.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background-subtle px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground">{src.name}</p>
                        <p className="font-mono text-muted-foreground break-all">{src.path}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={personalBusy}
                        onClick={() => void handleRemoveFolder(src)}
                        aria-label={`Remove folder ${src.name}`}
                      >
                        <IconTrash className="size-4 text-destructive" aria-hidden="true" />
                        <span>Remove</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="gutenberg" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <IconBook className="size-4 text-primary" aria-hidden="true" />
                <span>Project Gutenberg Catalog Sync</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-xs text-muted-foreground">
                Currently indexed:{' '}
                <strong className="text-foreground">
                  {(gutenbergSummary?.itemCount ?? 0).toLocaleString('en-US')}
                </strong>{' '}
                books ({gutenbergSummary?.downloadedCount ?? 0} downloaded locally).
                Books are only downloaded when you explicitly click Download.
              </p>

              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={gutenbergBusy}
                  onClick={() => void handleSyncGutenberg(false)}
                >
                  <IconRefresh
                    className={gutenbergBusy ? 'size-4 animate-spin' : 'size-4'}
                    aria-hidden="true"
                  />
                  <span>Sync Official Catalog CSV</span>
                </Button>
              </div>

              <div className="space-y-2 border-t border-border pt-3">
                <label
                  htmlFor="gutenberg-local-csv"
                  className="text-xs font-medium text-foreground"
                >
                  Or import a local <code className="font-mono">pg_catalog.csv</code> / <code className="font-mono">.csv.gz</code>
                </label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id="gutenberg-local-csv"
                    value={csvPath}
                    onChange={(e) => setCsvPath(e.target.value)}
                    placeholder="/path/to/pg_catalog.csv"
                    className="flex-1 min-w-[240px] font-mono text-xs"
                  />
                  <Button
                    variant="secondary"
                    disabled={gutenbergBusy || !csvPath.trim()}
                    onClick={() => void handleSyncGutenberg(true)}
                  >
                    Import CSV
                  </Button>
                </div>
              </div>

              {gutenbergError && (
                <p role="alert" className="text-xs text-destructive">
                  {gutenbergError}
                </p>
              )}

              <div className="rounded-md border border-border bg-background-subtle p-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    Optional bulk mirror (rsync)
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(GUTENBERG_RSYNC_CMD);
                        setCopiedRsync(true);
                        onNotify('Copied Project Gutenberg rsync command.');
                        window.setTimeout(() => setCopiedRsync(false), 1800);
                      } catch {
                        onNotify('Could not copy command.');
                      }
                    }}
                  >
                    {copiedRsync ? (
                      <IconCheck className="size-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <IconCopy className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedRsync ? 'Copied' : 'Copy'}</span>
                  </Button>
                </div>
                <pre className="overflow-x-auto font-mono text-[11px] text-foreground">
                  {GUTENBERG_RSYNC_CMD}
                </pre>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="embeddings">
          <EmbeddingsPanel onNotify={onNotify} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export const SourcesPanel = SettingsPanel;
