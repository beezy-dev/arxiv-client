import { useEffect, useState } from 'react';
import {
  IconCheck,
  IconDeviceFloppy,
  IconRefresh,
  IconScan,
  IconSettings,
} from '@tabler/icons-react';
import {
  fetchOcrSettings,
  runPageOcr,
  saveOcrTranscript,
  updateOcrSettings,
  type OcrSettings,
} from '@/lib/api';
import { MarkdownView } from '@/components/MarkdownView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface OcrWorkspaceProps {
  catalogueId: string;
  itemId: string;
  version: string;
  pageNum: number;
  initialMarkdown: string;
  lowText?: boolean;
  hasImages?: boolean;
  onCapturePageImage: () => string | null;
  onSaved: (markdown: string) => void;
  onNotify?: (message: string) => void;
}

const DEFAULT_OCR_SETTINGS: OcrSettings = {
  provider: 'manual',
  baseUrl: 'http://localhost:11434/v1',
  modelName: 'qwen2.5vl',
  apiKeyEnv: '',
};

export function OcrWorkspace({
  catalogueId,
  itemId,
  version,
  pageNum,
  initialMarkdown,
  lowText,
  hasImages,
  onCapturePageImage,
  onSaved,
  onNotify,
}: OcrWorkspaceProps) {
  const [draft, setDraft] = useState<string>(initialMarkdown);
  const [settings, setSettings] = useState<OcrSettings>(DEFAULT_OCR_SETTINGS);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [runningOcr, setRunningOcr] = useState<boolean>(false);
  const [savingTranscript, setSavingTranscript] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setDraft(initialMarkdown);
    setSavedNotice(null);
    setError(null);
  }, [pageNum, initialMarkdown]);

  useEffect(() => {
    const controller = new AbortController();
    fetchOcrSettings(controller.signal)
      .then((loaded) => setSettings(loaded))
      .catch(() => {
        // Keep defaults if settings endpoint is unavailable
      });
    return () => controller.abort();
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setError(null);
    try {
      const updated = await updateOcrSettings({
        provider: settings.provider,
        baseUrl: settings.baseUrl.trim(),
        modelName: settings.modelName.trim(),
        apiKeyEnv: settings.apiKeyEnv?.trim() ?? '',
      });
      setSettings(updated);
      setShowSettings(false);
      onNotify?.(`OCR endpoint updated (${updated.provider}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save OCR settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRunOcr = async () => {
    setError(null);
    setSavedNotice(null);
    if (settings.provider === 'manual') {
      setShowSettings(true);
      setError(
        'OCR provider is currently set to Manual. Configure an OpenAI-compatible vision endpoint below, or transcribe directly in the editor.',
      );
      return;
    }
    const imageDataUrl = onCapturePageImage();
    if (!imageDataUrl) {
      setError('PDF page image is not ready yet. Wait for the page to finish rendering.');
      return;
    }
    setRunningOcr(true);
    try {
      const res = await runPageOcr({ imageDataUrl });
      setDraft(res.markdown);
      onNotify?.(`OCR completed for page ${pageNum} using ${res.modelName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OCR request failed.');
    } finally {
      setRunningOcr(false);
    }
  };

  const handleSaveTranscript = async () => {
    setSavingTranscript(true);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await saveOcrTranscript({
        catalogueId,
        itemId,
        version,
        pageNum,
        markdown: draft,
      });
      onSaved(draft);
      const summary = `Saved sidecar (${res.sidecarPath}) • ${res.chunksIndexed} chunk${res.chunksIndexed === 1 ? '' : 's'} indexed`;
      setSavedNotice(summary);
      onNotify?.(`Saved & indexed OCR transcript for page ${pageNum}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save transcript.');
    } finally {
      setSavingTranscript(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col rounded-lg border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background-subtle px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-foreground">
            OCR Workspace — Page {pageNum}
          </span>
          {lowText && (
            <Badge variant="warning" className="text-[10px]">
              Low text{hasImages ? ' • scan/figure' : ''}
            </Badge>
          )}
          <Badge variant="outline" className="font-mono text-[10px]">
            {settings.provider === 'http-openai'
              ? settings.modelName || 'vision-endpoint'
              : 'Manual'}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowSettings((open) => !open)}
            aria-expanded={showSettings}
            className="h-7 px-2 text-xs"
          >
            <IconSettings className="size-3.5" aria-hidden="true" />
            <span>Endpoint</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={runningOcr}
            onClick={() => void handleRunOcr()}
            className="h-7 px-2 text-xs"
          >
            {runningOcr ? (
              <IconRefresh className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <IconScan className="size-3.5" aria-hidden="true" />
            )}
            <span>{runningOcr ? 'Running OCR…' : 'Run OCR'}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={savingTranscript}
            onClick={() => void handleSaveTranscript()}
            className="h-7 px-2 text-xs"
          >
            {savingTranscript ? (
              <IconRefresh className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <IconDeviceFloppy className="size-3.5" aria-hidden="true" />
            )}
            <span>{savingTranscript ? 'Saving…' : 'Save & Index'}</span>
          </Button>
        </div>
      </div>

      {showSettings && (
        <form
          onSubmit={(e) => void handleSaveSettings(e)}
          className="border-b border-border bg-background-subtle/60 p-3 space-y-2.5 text-xs"
        >
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="ocr-provider" className="font-medium text-muted-foreground">
                OCR Provider
              </label>
              <select
                id="ocr-provider"
                value={settings.provider}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    provider: e.target.value as 'manual' | 'http-openai',
                  }))
                }
                className="h-8 w-full rounded-md border border-border-strong bg-surface px-2 text-xs text-foreground cursor-pointer"
              >
                <option value="manual">Manual transcription only</option>
                <option value="http-openai">OpenAI-compatible Vision HTTP (Ollama / vLLM / LM Studio)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="ocr-model-name" className="font-medium text-muted-foreground">
                Vision Model Name
              </label>
              <Input
                id="ocr-model-name"
                value={settings.modelName}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, modelName: e.target.value }))
                }
                placeholder="qwen2.5vl"
                className="h-8 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="ocr-base-url" className="font-medium text-muted-foreground">
                Endpoint Base URL
              </label>
              <Input
                id="ocr-base-url"
                value={settings.baseUrl}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, baseUrl: e.target.value }))
                }
                placeholder="http://localhost:11434/v1"
                className="h-8 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="ocr-api-key-env" className="font-medium text-muted-foreground">
                API Key Env Var (optional)
              </label>
              <Input
                id="ocr-api-key-env"
                value={settings.apiKeyEnv ?? ''}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, apiKeyEnv: e.target.value }))
                }
                placeholder="OPENAI_API_KEY"
                className="h-8 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="submit" size="sm" disabled={savingSettings} className="h-7 text-xs">
              <IconCheck className="size-3.5" aria-hidden="true" />
              <span>Save Endpoint</span>
            </Button>
          </div>
        </form>
      )}

      {error && (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive-soft px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}

      {savedNotice && (
        <div
          role="status"
          className="border-b border-success/30 bg-success-soft px-3 py-2 text-xs text-success"
        >
          {savedNotice}
        </div>
      )}

      <div className="grid flex-1 min-h-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <div className="flex min-h-[200px] flex-col">
          <div className="border-b border-border bg-background-subtle/50 px-3 py-1 text-[11px] font-medium text-muted-foreground">
            Markdown &amp; LaTeX Editor
          </div>
          <textarea
            aria-label={`OCR Markdown editor for page ${pageNum}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Run OCR or transcribe formulas ($E = mc^2$) and tables in Markdown…"
            className="flex-1 w-full resize-none bg-surface p-3 font-mono text-xs leading-relaxed text-foreground focus:outline-none"
          />
        </div>

        <div className="flex min-h-[200px] flex-col overflow-hidden">
          <div className="border-b border-border bg-background-subtle/50 px-3 py-1 text-[11px] font-medium text-muted-foreground">
            Live KaTeX Preview
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {draft.trim() ? (
              <MarkdownView markdown={draft} />
            ) : (
              <p className="text-xs italic text-muted-foreground">
                Preview updates live as you edit Markdown or LaTeX.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
