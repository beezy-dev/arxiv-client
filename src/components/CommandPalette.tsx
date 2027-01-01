import { useEffect, useMemo, useRef, useState } from 'react';
import { IconCommand, IconFileText, IconQuote, IconSearch } from '@tabler/icons-react';
import type { LibraryItem, PassageMatch } from '../../server/types.ts';
import { fetchLibraryItems, fetchPassages } from '@/lib/api';
import { cn } from '@/lib/utils';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
  onOpenLibraryItem: (item: LibraryItem, pageNum?: number, highlightQuery?: string) => void;
  onOpenPassage: (passage: PassageMatch, query: string) => void;
}

type PaletteOption =
  | { kind: 'command'; id: string; command: PaletteCommand }
  | { kind: 'item'; id: string; item: LibraryItem }
  | { kind: 'passage'; id: string; passage: PassageMatch };

export function CommandPalette({
  open,
  onClose,
  commands,
  onOpenLibraryItem,
  onOpenPassage,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [passages, setPassages] = useState<PassageMatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      setQuery('');
      setDebounced('');
      setActiveIndex(0);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!open || !debounced) {
      setItems([]);
      setPassages([]);
      setBusy(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    Promise.allSettled([
      fetchLibraryItems({ q: debounced, pageSize: 6 }, controller.signal),
      fetchPassages({ q: debounced, limit: 6 }, controller.signal),
    ]).then(([itemsRes, passagesRes]) => {
      if (controller.signal.aborted) return;
      setItems(itemsRes.status === 'fulfilled' ? itemsRes.value.items : []);
      setPassages(passagesRes.status === 'fulfilled' ? passagesRes.value.items : []);
      if (itemsRes.status === 'rejected' && passagesRes.status === 'rejected') {
        setError('Search is unavailable right now.');
      }
      setBusy(false);
    });
    return () => controller.abort();
  }, [open, debounced]);

  const options = useMemo<PaletteOption[]>(() => {
    const needle = query.trim().toLowerCase();
    const matchedCommands = commands.filter((c) => {
      if (!needle) return true;
      return `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(needle);
    });
    const list: PaletteOption[] = matchedCommands.map((command) => ({
      kind: 'command',
      id: `cmd-${command.id}`,
      command,
    }));
    for (const item of items) {
      list.push({ kind: 'item', id: `item-${item.canonicalId}`, item });
    }
    passages.forEach((passage, idx) => {
      list.push({
        kind: 'passage',
        id: `passage-${passage.canonicalId}-${passage.pageNum}-${passage.ordinal}-${idx}`,
        passage,
      });
    });
    return list;
  }, [commands, items, passages, query]);

  useEffect(() => {
    setActiveIndex((prev) => Math.min(prev, Math.max(0, options.length - 1)));
  }, [options.length]);

  const execute = (option: PaletteOption | undefined) => {
    if (!option) return;
    onClose();
    if (option.kind === 'command') {
      option.command.run();
    } else if (option.kind === 'item') {
      onOpenLibraryItem(option.item, undefined, debounced || undefined);
    } else {
      onOpenPassage(option.passage, debounced);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((i) => (options.length === 0 ? 0 : (i + 1) % options.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) =>
        options.length === 0 ? 0 : (i - 1 + options.length) % options.length,
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(options[activeIndex]);
    }
  };

  const activeId = options[activeIndex]?.id;

  const renderGroup = (kind: PaletteOption['kind'], label: string) => {
    const group = options.filter((o) => o.kind === kind);
    if (group.length === 0) return null;
    return (
      <li role="presentation" key={kind} className="py-1">
        <p className="px-3 pb-1 pt-2 font-mono text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <ul role="presentation" className="space-y-0.5">
          {group.map((option) => {
            const index = options.indexOf(option);
            const selected = index === activeIndex;
            return (
              <li
                key={option.id}
                id={option.id}
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => execute(option)}
                className={cn(
                  'mx-1.5 flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-sm',
                  selected ? 'bg-primary-soft text-foreground' : 'text-foreground',
                )}
              >
                {option.kind === 'command' && (
                  <>
                    <IconCommand className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.command.label}</span>
                      {option.command.hint && (
                        <span className="block truncate text-xs text-muted-foreground">
                          {option.command.hint}
                        </span>
                      )}
                    </span>
                  </>
                )}
                {option.kind === 'item' && (
                  <>
                    <IconFileText className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.item.title}</span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground">
                        {option.item.catalogueId}:{option.item.id}
                        {option.item.authors ? ` · ${option.item.authors}` : ''}
                      </span>
                    </span>
                  </>
                )}
                {option.kind === 'passage' && (
                  <>
                    <IconQuote className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[11px] text-primary">
                        {option.passage.catalogueId}:{option.passage.itemId} · p.{option.passage.pageNum}
                      </span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {option.passage.snippet || option.passage.text}
                      </span>
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </li>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-label="Command palette"
      onClose={onClose}
      className="mt-[12vh] w-[min(42rem,94vw)] overflow-hidden"
    >
      <div className="flex max-h-[70vh] flex-col bg-surface text-foreground">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <IconSearch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label="Search commands, items and passages"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type a command, or search papers, books, notes and passages…"
            className="h-8 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground outline-none"
          />
          <kbd className="rounded border border-border bg-background-subtle px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            Esc
          </kbd>
        </div>

        <ul
          id="command-palette-list"
          role="listbox"
          aria-label="Results"
          className="panel-scroll flex-1 py-1"
        >
          {renderGroup('command', 'Commands')}
          {renderGroup('item', 'Library items')}
          {renderGroup('passage', 'Passages')}
        </ul>

        <div role="status" className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          {error
            ? error
            : busy
              ? 'Searching…'
              : options.length === 0
                ? 'No results.'
                : '↑↓ navigate · Enter select'}
        </div>
      </div>
    </dialog>
  );
}
