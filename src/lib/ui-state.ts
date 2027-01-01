export type PersistedContextTab = 'context' | 'help';

export interface PersistedUiState {
  contextOpen: boolean;
  contextTab: PersistedContextTab;
  contextWidth: number;
  sidebarCollapsed: boolean;
}

export const CONTEXT_WIDTH_MIN = 300;
export const CONTEXT_WIDTH_MAX = 640;
export const CONTEXT_WIDTH_DEFAULT = 360;

const STORAGE_KEY = 'talamasca-ui-v1';

export function clampContextWidth(value: number): number {
  if (!Number.isFinite(value)) return CONTEXT_WIDTH_DEFAULT;
  return Math.min(CONTEXT_WIDTH_MAX, Math.max(CONTEXT_WIDTH_MIN, Math.round(value)));
}

export const DEFAULT_UI_STATE: PersistedUiState = {
  contextOpen: false,
  contextTab: 'context',
  contextWidth: CONTEXT_WIDTH_DEFAULT,
  sidebarCollapsed: false,
};

export function loadUiState(): PersistedUiState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_UI_STATE };
    const parsed = JSON.parse(raw) as Partial<PersistedUiState>;
    return {
      contextOpen: parsed.contextOpen === true,
      contextTab: parsed.contextTab === 'help' ? 'help' : 'context',
      contextWidth: clampContextWidth(
        typeof parsed.contextWidth === 'number'
          ? parsed.contextWidth
          : CONTEXT_WIDTH_DEFAULT,
      ),
      sidebarCollapsed: parsed.sidebarCollapsed === true,
    };
  } catch {
    return { ...DEFAULT_UI_STATE };
  }
}

export function saveUiState(state: PersistedUiState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}
