import { useEffect, useId, useState } from 'react';
import type { PathCompletionEntry } from '../../server/types.ts';
import { fetchPathCompletions } from '@/lib/api';
import { Input } from '@/components/ui/input';

export interface PathAutocompleteInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: string;
  onValueChange: (next: string) => void;
  kind?: 'file' | 'directory';
}

/**
 * Text input with debounced server-side filesystem autocomplete via native <datalist>.
 */
export function PathAutocompleteInput({
  value,
  onValueChange,
  kind = 'file',
  ...props
}: PathAutocompleteInputProps) {
  const listId = useId();
  const [entries, setEntries] = useState<PathCompletionEntry[]>([]);

  useEffect(() => {
    const trimmed = value.trim();
    if (!trimmed) {
      setEntries([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchPathCompletions(trimmed, kind, controller.signal)
        .then((res) => setEntries(Array.isArray(res?.entries) ? res.entries : []))
        .catch(() => {
          if (!controller.signal.aborted) setEntries([]);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value, kind]);

  return (
    <>
      <Input
        {...props}
        list={listId}
        autoComplete="off"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
      />
      <datalist id={listId}>
        {entries.map((entry) => (
          <option key={entry.path} value={entry.path}>
            {entry.name}
          </option>
        ))}
      </datalist>
    </>
  );
}
