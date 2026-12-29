export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';

function getMetaElement(): HTMLMetaElement | null {
  return document.querySelector('meta[name="color-scheme"]');
}

export function getStoredThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
  } catch {
    // ignore storage access errors
  }
  return 'system';
}

export function getSystemColorScheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

export function applyThemePreference(preference: ThemePreference): void {
  const meta = getMetaElement();
  const contentValue = preference === 'system' ? 'light dark' : preference;
  if (meta) {
    meta.setAttribute('content', contentValue);
  }
  try {
    if (preference === 'system') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, preference);
    }
  } catch {
    // ignore storage access errors
  }
}

export function subscribeToThemeStorage(
  onChange: (preference: ThemePreference) => void,
): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    const next: ThemePreference =
      event.newValue === 'light' || event.newValue === 'dark'
        ? event.newValue
        : 'system';
    const meta = getMetaElement();
    if (meta) {
      meta.setAttribute('content', next === 'system' ? 'light dark' : next);
    }
    onChange(next);
  };
  window.addEventListener('storage', handleStorage);
  return () => window.removeEventListener('storage', handleStorage);
}
