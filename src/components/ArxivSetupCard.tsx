import { useEffect, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconExternalLink,
} from '@tabler/icons-react';
import {
  ARXIV_KAGGLE_DATASET_URL,
  type ArxivSettings,
  type MetadataPathValidation,
} from '../../server/types.ts';
import { updateArxivSettings, validateArxivMetadataPath } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { PathAutocompleteInput } from '@/components/PathAutocompleteInput';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** Debounced live validation of a candidate snapshot path. */
export function useMetadataPathValidation(path: string, enabled = true) {
  const [validation, setValidation] = useState<MetadataPathValidation | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const trimmed = path.trim();
    if (!enabled || !trimmed) {
      setValidation(null);
      setChecking(false);
      return;
    }
    const controller = new AbortController();
    setChecking(true);
    const timer = window.setTimeout(() => {
      validateArxivMetadataPath(trimmed, controller.signal)
        .then((res) => {
          setValidation(res);
          setChecking(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setValidation(null);
          setChecking(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [path, enabled]);

  return { validation, checking };
}

export function PathValidationNote({
  validation,
  checking,
}: {
  validation: MetadataPathValidation | null;
  checking: boolean;
}) {
  if (checking) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Checking file…
      </p>
    );
  }
  if (!validation) return null;
  if (validation.valid) {
    return (
      <p
        role="status"
        className="flex items-start gap-1.5 text-xs text-success"
      >
        <IconCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span>
          Valid snapshot · {formatBytes(validation.sizeBytes)} · first record{' '}
          <code className="font-mono">{validation.firstRecord?.id}</code>:{' '}
          {validation.firstRecord?.title}
        </span>
      </p>
    );
  }
  return (
    <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
      <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{validation.reason ?? 'This path cannot be used.'}</span>
    </p>
  );
}

export interface ArxivSetupCardProps {
  initialPath?: string;
  onSaved: (settings: ArxivSettings) => void;
  onNotify: (message: string) => void;
}

/** First-run card shown in the Library when no arXiv snapshot is configured. */
export function ArxivSetupCard({ initialPath = '', onSaved, onNotify }: ArxivSetupCardProps) {
  const [pathInput, setPathInput] = useState(initialPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { validation, checking } = useMetadataPathValidation(pathInput);

  const canSave = Boolean(pathInput.trim()) && !busy && validation?.valid !== false;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await updateArxivSettings(pathInput, true);
      onNotify(`arXiv snapshot connected: ${updated.metadataPath}`);
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save snapshot path.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="arxiv-setup-title"
      className="lip-pattern-band p-4"
    >
      <div className="mx-auto max-w-2xl space-y-3 rounded-md border border-primary bg-surface p-5">
        <div>
          <h2 id="arxiv-setup-title" className="text-base font-semibold text-foreground">
            Connect your arXiv snapshot
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The arXiv catalogue reads a local metadata file. Download{' '}
            <code className="font-mono text-foreground">arxiv-metadata-oai-snapshot.json</code>{' '}
            from Kaggle, extract it, then enter its path below.
          </p>
        </div>

        <a
          href={ARXIV_KAGGLE_DATASET_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md border border-primary/50 bg-primary-soft px-3 py-1.5 font-mono text-xs font-semibold text-primary hover:opacity-90 break-all"
        >
          <IconExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{ARXIV_KAGGLE_DATASET_URL}</span>
        </a>

        <div className="space-y-1.5">
          <label htmlFor="setup-metadata-path" className="block text-xs font-semibold text-foreground">
            Snapshot file path
          </label>
          <div className="flex flex-wrap gap-2">
            <PathAutocompleteInput
              id="setup-metadata-path"
              kind="file"
              value={pathInput}
              onValueChange={setPathInput}
              placeholder="/path/to/arxiv-metadata-oai-snapshot.json"
              className="flex-1 min-w-[240px] font-mono text-xs"
            />
            <Button disabled={!canSave} onClick={() => void save()}>
              <span>{busy ? 'Saving…' : 'Save & Index'}</span>
            </Button>
          </div>
          <PathValidationNote validation={validation} checking={checking} />
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
