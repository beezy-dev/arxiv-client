import { useEffect, useState } from 'react';
import {
  IconBook,
  IconCheck,
  IconCopy,
  IconFolderPlus,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';
import type {
  ArxivPaper,
  CatalogueSummary,
  PersonalSourceConfig,
} from '../../server/types.ts';
import {
  addPersonalSource,
  fetchPersonalSources,
  removePersonalSource,
  scanPersonalSources,
  syncGutenbergCatalog,
} from '@/lib/api';
import { BulkAccessPanel } from '@/components/BulkAccessPanel';
import { EmbeddingsPanel } from '@/components/EmbeddingsPanel';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export type SourcesTab = 'personal' | 'gutenberg' | 'arxiv-bulk' | 'embeddings';

export interface SourcesPanelProps {
  catalogues: CatalogueSummary[];
  selectedPapers: ArxivPaper[];
  activeTab?: SourcesTab;
  onTabChange?: (tab: SourcesTab) => void;
  onRemovePaper: (id: string) => void;
  onClearSelection: () => void;
  onCataloguesChanged: () => void;
  onNotify: (message: string) => void;
}

const GUTENBERG_RSYNC_CMD =
  'rsync -av --del aleph.gutenberg.org::gutenberg-epub ./gutenberg-epub/';

export function SourcesPanel({
  catalogues,
  selectedPapers,
  activeTab,
  onTabChange,
  onRemovePaper,
  onClearSelection,
  onCataloguesChanged,
  onNotify,
}: SourcesPanelProps) {
  const [personalSources, setPersonalSources] = useState<PersonalSourceConfig[]>([]);
  const [folderPath, setFolderPath] = useState('');
  const [folderName, setFolderName] = useState('');
  const [personalBusy, setPersonalBusy] = useState(false);
  const [personalError, setPersonalError] = useState<string | null>(null);

  const [csvPath, setCsvPath] = useState('');
  const [gutenbergBusy, setGutenbergBusy] = useState(false);
  const [gutenbergError, setGutenbergError] = useState<string | null>(null);
  const [copiedRsync, setCopiedRsync] = useState(false);

  const gutenbergSummary = catalogues.find((c) => c.id === 'gutenberg');
  const personalSummary = catalogues.find((c) => c.id === 'personal');

  useEffect(() => {
    const controller = new AbortController();
    fetchPersonalSources(controller.signal)
      .then(setPersonalSources)
      .catch(() => {
        // ignore initial load error
      });
    return () => controller.abort();
  }, []);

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
    <Tabs
      {...(activeTab !== undefined
        ? {
            value: activeTab,
            onValueChange: (v: string) => onTabChange?.(v as SourcesTab),
          }
        : { defaultValue: 'personal' })}
      className="space-y-4"
    >
      <TabsList aria-label="Source management tabs">
        <TabsTrigger value="personal">Personal Folders</TabsTrigger>
        <TabsTrigger value="gutenberg">Project Gutenberg</TabsTrigger>
        <TabsTrigger value="arxiv-bulk">arXiv Bulk (GCS)</TabsTrigger>
        <TabsTrigger value="embeddings">Embeddings</TabsTrigger>
      </TabsList>

      <TabsContent value="personal" className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add Local Personal Source</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Register local folders containing PDF, EPUB, Markdown, TXT, or HTML
              documents. Everything is indexed privately on your device with zero uploads.
            </p>
            <div className="grid gap-2 sm:grid-cols-[1fr_200px_auto]">
              <Input
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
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
            <CardTitle className="text-base">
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
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background-subtle px-3 py-2 text-xs"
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
            <CardTitle className="flex items-center gap-2 text-base">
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

            <div className="rounded-lg border border-border bg-background-subtle p-3 space-y-1.5">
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

      <TabsContent value="arxiv-bulk">
        <BulkAccessPanel
          selectedPapers={selectedPapers}
          onRemovePaper={onRemovePaper}
          onClearSelection={onClearSelection}
          onNotify={onNotify}
        />
      </TabsContent>

      <TabsContent value="embeddings">
        <EmbeddingsPanel onNotify={onNotify} />
      </TabsContent>
    </Tabs>
  );
}
