import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  IconBook2,
  IconCheck,
  IconExternalLink,
  IconFileTypePdf,
  IconMenu2,
  IconPlus,
  IconSparkles,
} from '@tabler/icons-react';
import type { ArxivPaper, PassageMatch } from '../../server/types.ts';
import {
  cleanTextWhitespace,
  getArxivLinks,
  getPublishedDate,
  splitCategories,
} from '@/lib/arxiv';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { MathText } from '@/components/MathText';
import { renderHighlightedText } from '@/components/MarkdownView';

export interface PaperTableProps {
  papers: ArxivPaper[];
  selectedIds: Set<string>;
  matchedPassages?: Record<string, PassageMatch[]>;
  onToggleSelect: (paper: ArxivPaper) => void;
  onInspect: (paper: ArxivPaper, initialLayout?: 'split' | 'pdf') => void;
  onInspectPassage?: (paper: ArxivPaper, passage: PassageMatch) => void;
  onFindSimilar?: (paper: ArxivPaper) => void;
  onSelectCategory: (category: string) => void;
}

interface RowActionsMenuProps {
  paper: ArxivPaper;
  isSelected: boolean;
  onToggleSelect: (paper: ArxivPaper) => void;
  onInspect: (paper: ArxivPaper, initialLayout?: 'split' | 'pdf') => void;
  onFindSimilar?: (paper: ArxivPaper) => void;
}

function getMenuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]'),
  ).filter((el) => el.getAttribute('aria-disabled') !== 'true');
}

function positionPopoverRelativeToTrigger(
  trigger: HTMLElement,
  popover: HTMLElement,
): void {
  const triggerRect = trigger.getBoundingClientRect();
  const popRect = popover.getBoundingClientRect();
  const gap = 4;
  const margin = 8;
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;

  let top = triggerRect.bottom + gap;
  if (top + popRect.height > vh - margin && triggerRect.top - gap - popRect.height >= margin) {
    top = triggerRect.top - gap - popRect.height;
  }
  top = Math.max(margin, Math.min(top, vh - margin - popRect.height));

  let left = triggerRect.right - popRect.width;
  if (left < margin) {
    left = triggerRect.left;
  }
  left = Math.max(margin, Math.min(left, vw - margin - popRect.width));

  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function RowActionsMenu({
  paper,
  isSelected,
  onToggleSelect,
  onInspect,
  onFindSimilar,
}: RowActionsMenuProps) {
  const rawId = useId();
  const triggerId = `paper-actions-trigger-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const menuId = `paper-actions-menu-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const features = useMemo(() => {
    const supportsPopover =
      typeof HTMLElement !== 'undefined' &&
      Object.hasOwn(HTMLElement.prototype, 'popover');
    const supportsInvoker =
      typeof HTMLButtonElement !== 'undefined' &&
      'commandForElement' in HTMLButtonElement.prototype;
    const supportsFocusGroup =
      typeof HTMLElement !== 'undefined' &&
      'focusGroup' in HTMLElement.prototype;
    const supportsAnchor =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('position-area: block-end');
    return {
      supportsPopover,
      supportsInvoker,
      supportsFocusGroup,
      supportsAnchor,
    };
  }, []);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const pointerOpenRef = useRef(false);
  const enterOnOpenRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);

  const links = useMemo(() => getArxivLinks(paper), [paper]);

  const closeMenu = useCallback(
    (restoreFocus: boolean) => {
      const popover = popoverRef.current;
      if (features.supportsPopover && popover) {
        try {
          if (popover.matches(':popover-open')) {
            popover.hidePopover();
          }
        } catch {
          // ignore if already closed
        }
      }
      setIsOpen(false);
      enterOnOpenRef.current = false;
      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [features.supportsPopover],
  );

  const openMenu = useCallback(
    (enterFocus: boolean) => {
      enterOnOpenRef.current = enterFocus;
      const popover = popoverRef.current;
      const trigger = triggerRef.current;
      if (features.supportsPopover && popover && trigger) {
        try {
          if (!popover.matches(':popover-open')) {
            (popover as HTMLElement & { showPopover: (opts?: { source?: HTMLElement }) => void }).showPopover({
              source: trigger,
            });
          } else if (enterFocus) {
            getMenuItems(groupRef.current)[0]?.focus();
            enterOnOpenRef.current = false;
          }
        } catch {
          // fallback if source option unsupported
          popover.showPopover?.();
        }
        return;
      }
      setIsOpen(true);
    },
    [features.supportsPopover],
  );

  // Sync native popover toggle events (for both invoker & showPopover paths)
  useEffect(() => {
    const popover = popoverRef.current;
    if (!features.supportsPopover || !popover) return;

    const handleToggle = (event: Event) => {
      const nextState = (event as Event & { newState?: string }).newState;
      const opened = nextState === 'open';
      setIsOpen(opened);

      if (opened) {
        if (!features.supportsAnchor && triggerRef.current) {
          positionPopoverRelativeToTrigger(triggerRef.current, popover);
        }
        const shouldEnter = enterOnOpenRef.current || !pointerOpenRef.current;
        pointerOpenRef.current = false;
        enterOnOpenRef.current = false;
        if (shouldEnter) {
          getMenuItems(groupRef.current)[0]?.focus();
        } else {
          triggerRef.current?.focus();
        }
      } else {
        pointerOpenRef.current = false;
        enterOnOpenRef.current = false;
      }
    };

    popover.addEventListener('toggle', handleToggle);
    return () => popover.removeEventListener('toggle', handleToggle);
  }, [features.supportsPopover, features.supportsAnchor]);

  // Fallback focus & positioning when native Popover API is unavailable
  useEffect(() => {
    if (features.supportsPopover || !isOpen) return;
    const popover = popoverRef.current;
    const trigger = triggerRef.current;
    if (popover && trigger && !features.supportsAnchor) {
      positionPopoverRelativeToTrigger(trigger, popover);
    }
    if (enterOnOpenRef.current) {
      enterOnOpenRef.current = false;
      getMenuItems(groupRef.current)[0]?.focus();
    }

    const handleOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !trigger?.contains(target) &&
        !popover?.contains(target)
      ) {
        closeMenu(false);
      }
    };
    const handleOutsideFocus = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !trigger?.contains(target) &&
        !popover?.contains(target)
      ) {
        closeMenu(false);
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointer);
    document.addEventListener('focusin', handleOutsideFocus);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('focusin', handleOutsideFocus);
    };
  }, [features.supportsPopover, features.supportsAnchor, isOpen, closeMenu]);

  const handleTriggerPointerDown = () => {
    pointerOpenRef.current = true;
  };

  const handleTriggerClick = () => {
    if (features.supportsInvoker && features.supportsPopover) {
      // Native commandfor="toggle-popover" handles toggling
      return;
    }
    const viaKeyboard = !pointerOpenRef.current;
    pointerOpenRef.current = false;
    if (isOpen) {
      closeMenu(false);
    } else {
      openMenu(viaKeyboard);
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      pointerOpenRef.current = false;
      if (isOpen) {
        getMenuItems(groupRef.current)[0]?.focus();
      } else if (features.supportsInvoker && features.supportsPopover) {
        enterOnOpenRef.current = true;
        triggerRef.current?.click();
      } else {
        openMenu(true);
      }
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      closeMenu(true);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMenu(false);
      return;
    }
    if (
      !features.supportsFocusGroup &&
      ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
    ) {
      const items = getMenuItems(groupRef.current);
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLElement);
      let nextIdx = 0;
      if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      } else if (event.key === 'ArrowDown') {
        nextIdx = current < 0 ? 0 : (current + 1) % items.length;
      } else {
        nextIdx =
          current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      }
      event.preventDefault();
      event.stopPropagation();
      items[nextIdx]?.focus();
    }
  };

  const itemRole = features.supportsFocusGroup ? undefined : 'menuitem';

  return (
    <div className="inline-block text-left">
      <Button
        ref={triggerRef}
        id={triggerId}
        size="icon"
        variant="outline"
        aria-label={`Actions for ${paper.id}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onPointerDown={handleTriggerPointerDown}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        {...(features.supportsInvoker && features.supportsPopover
          ? ({
              commandfor: menuId,
              command: 'toggle-popover',
            } as Record<string, string>)
          : {})}
      >
        <IconMenu2 className="size-4" aria-hidden="true" />
      </Button>
      <div
        ref={popoverRef}
        id={menuId}
        popover={features.supportsPopover ? 'auto' : undefined}
        className="row-action-menu"
        hidden={!features.supportsPopover && !isOpen}
      >
        <div
          ref={groupRef}
          aria-labelledby={triggerId}
          role={features.supportsFocusGroup ? undefined : 'menu'}
          className="row-action-menu-list"
          onKeyDown={handleMenuKeyDown}
          {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}
        >
          <button
            type="button"
            role={itemRole}
            className="row-action-item"
            onClick={() => {
              closeMenu(true);
              onInspect(paper, 'split');
            }}
          >
            <IconBook2 className="size-4 shrink-0" aria-hidden="true" />
            <span>Inspect details</span>
          </button>

          <button
            type="button"
            role={itemRole}
            className="row-action-item"
            onClick={() => {
              closeMenu(true);
              onInspect(paper, 'pdf');
            }}
          >
            <IconFileTypePdf className="size-4 shrink-0" aria-hidden="true" />
            <span>Read PDF</span>
          </button>

          {onFindSimilar && (
            <button
              type="button"
              role={itemRole}
              className="row-action-item"
              onClick={() => {
                closeMenu(true);
                onFindSimilar(paper);
              }}
            >
              <IconSparkles className="size-4 shrink-0" aria-hidden="true" />
              <span>Find similar items</span>
            </button>
          )}

          <button
            type="button"
            role={itemRole}
            className="row-action-item"
            onClick={() => {
              onToggleSelect(paper);
              closeMenu(true);
            }}
          >
            {isSelected ? (
              <>
                <IconCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
                <span>Remove from bulk queue</span>
              </>
            ) : (
              <>
                <IconPlus className="size-4 shrink-0" aria-hidden="true" />
                <span>Add to bulk queue</span>
              </>
            )}
          </button>

          <hr aria-hidden="true" className="my-1 border-border" />

          <a
            role={itemRole}
            href={links.absUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="row-action-item"
            onClick={() => closeMenu(false)}
          >
            <IconExternalLink className="size-4 shrink-0" aria-hidden="true" />
            <span>Open arXiv abstract</span>
          </a>

          <a
            role={itemRole}
            href={links.pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="row-action-item"
            onClick={() => closeMenu(false)}
          >
            <IconExternalLink className="size-4 shrink-0" aria-hidden="true" />
            <span>Open arXiv PDF</span>
          </a>

          {links.doiUrl && (
            <a
              role={itemRole}
              href={links.doiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="row-action-item"
              onClick={() => closeMenu(false)}
            >
              <IconExternalLink className="size-4 shrink-0" aria-hidden="true" />
              <span>Open DOI</span>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export function PaperTable({
  papers,
  selectedIds,
  matchedPassages,
  onToggleSelect,
  onInspect,
  onInspectPassage,
  onFindSimilar,
  onSelectCategory,
}: PaperTableProps) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby="catalogue-table-caption"
      className="table-wrapper"
    >
      <table className="arxiv-table">
        <caption id="catalogue-table-caption" className="visually-hidden">
          arXiv metadata catalogue results
        </caption>
        <thead>
          <tr>
            <th scope="col" className="w-10">
              <span className="visually-hidden">Select</span>
            </th>
            <th scope="col">arXiv ID</th>
            <th scope="col">Title &amp; Authors</th>
            <th scope="col">Categories</th>
            <th scope="col">Published</th>
            <th scope="col" className="w-14 text-right">
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {papers.map((paper) => {
            const categories = splitCategories(paper.categories);
            const isSelected = selectedIds.has(paper.id);
            return (
              <tr key={paper.id}>
                <td>
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={() => onToggleSelect(paper)}
                    aria-label={`Select ${paper.id} for bulk GCS download`}
                  />
                </td>
                <th scope="row">
                  <button
                    type="button"
                    onClick={() => onInspect(paper, 'split')}
                    className="font-mono text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    {paper.id}
                  </button>
                </th>
                <td className="min-w-[260px] max-w-[480px]">
                  <button
                    type="button"
                    onClick={() => onInspect(paper, 'split')}
                    className="text-left font-medium text-foreground hover:text-primary transition-colors cursor-pointer"
                  >
                    <MathText text={cleanTextWhitespace(paper.title)} />
                  </button>
                  <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1">
                    {cleanTextWhitespace(paper.authors)}
                  </p>
                  {matchedPassages?.[paper.id]?.length ? (
                    <div className="mt-1.5 space-y-1">
                      {matchedPassages[paper.id].map((passage, idx) => (
                        <div
                          key={`${passage.canonicalId}-${passage.pageNum}-${passage.ordinal}-${idx}`}
                          className="flex items-start gap-1.5 text-[11px] text-foreground/85"
                        >
                          <button
                            type="button"
                            onClick={() => onInspectPassage?.(paper, passage)}
                            className="shrink-0 rounded border border-primary/40 bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary hover:opacity-90 cursor-pointer"
                            aria-label={`Jump to page ${passage.pageNum} of ${paper.id}`}
                          >
                            Page {passage.pageNum}
                          </button>
                          <span className="line-clamp-1 leading-snug">
                            {renderHighlightedText(
                              passage.snippet,
                              passage.matchedTerms,
                              `tbl-p-${paper.id}-${idx}`,
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </td>
                <td>
                  <div className="flex flex-wrap gap-1 max-w-[200px]">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => onSelectCategory(cat)}
                        className="rounded border border-border bg-background-subtle px-1.5 py-0.5 font-mono text-[11px] hover:border-primary hover:text-primary cursor-pointer"
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </td>
                <td className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                  {getPublishedDate(paper) || '—'}
                </td>
                <td className="text-right">
                  <RowActionsMenu
                    paper={paper}
                    isSelected={isSelected}
                    onToggleSelect={onToggleSelect}
                    onInspect={onInspect}
                    onFindSimilar={onFindSimilar}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
