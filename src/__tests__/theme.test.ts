import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyThemePreference,
  getStoredThemePreference,
} from '@/lib/theme';

describe('theme manager', () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = '<meta name="color-scheme" content="light dark">';
  });

  it('defaults to system preference and updates meta + localStorage', () => {
    expect(getStoredThemePreference()).toBe('system');
    const meta = document.querySelector('meta[name="color-scheme"]');

    applyThemePreference('dark');
    expect(meta?.getAttribute('content')).toBe('dark');
    expect(localStorage.getItem('color-scheme')).toBe('dark');
    expect(getStoredThemePreference()).toBe('dark');

    applyThemePreference('light');
    expect(meta?.getAttribute('content')).toBe('light');
    expect(localStorage.getItem('color-scheme')).toBe('light');

    applyThemePreference('system');
    expect(meta?.getAttribute('content')).toBe('light dark');
    expect(localStorage.getItem('color-scheme')).toBeNull();
  });
});
