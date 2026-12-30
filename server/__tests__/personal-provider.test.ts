import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PassageStore } from '../passage-store.ts';
import { PersonalProvider } from '../catalogues/personal-provider.ts';

describe('personal-provider', () => {
  let tempDir = '';
  let notesDir = '';
  let passageStore: PassageStore;
  let provider: PersonalProvider;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'talamasca-personal-'));
    notesDir = path.join(tempDir, 'my-notes');
    mkdirSync(notesDir, { recursive: true });
    passageStore = new PassageStore(path.join(tempDir, 'passages.sqlite'));
    provider = new PersonalProvider({ cacheDir: tempDir, passageStore });
  });

  afterEach(() => {
    provider.close();
    passageStore.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('registers folders, indexes MD/TXT/HTML incrementally, prunes deleted files, and blocks traversal', async () => {
    const mdPath = path.join(notesDir, 'research.md');
    writeFileSync(
      mdPath,
      '---\ntitle: Unexplained Signals\ntags: [talamasca, anomaly]\n---\n# Log\nDetected unusual harmonic resonance at 1420 MHz.',
      'utf8',
    );
    writeFileSync(
      path.join(notesDir, 'memo.txt'),
      'Archive vault inventory memo regarding manuscripts.',
      'utf8',
    );

    const { source, scan } = await provider.addSource(notesDir, 'Field Notes');
    expect(scan.scanned).toBe(2);
    expect(scan.indexed).toBe(2);
    expect(provider.getSummary().itemCount).toBe(2);

    const search = provider.queryItems({ q: 'Unexplained' });
    expect(search.total).toBe(1);
    expect(search.items[0].catalogueId).toBe('personal');
    expect(search.items[0].format).toBe('md');

    const passage = passageStore.searchPassages({
      q: 'harmonic resonance',
      catalogueId: 'personal',
    });
    expect(passage.total).toBe(1);

    const content = await provider.getItemContent(search.items[0].id);
    expect(content?.pages[0].markdown).toContain('1420 MHz');

    // Incremental rescan skips unchanged files
    const rescan1 = await provider.scanSources();
    expect(rescan1.indexed).toBe(0);
    expect(rescan1.removed).toBe(0);

    // Deleting a file prunes metadata and passages
    rmSync(mdPath);
    const rescan2 = await provider.scanSources();
    expect(rescan2.removed).toBe(1);
    expect(provider.getSummary().itemCount).toBe(1);
    expect(passageStore.searchPassages({ q: 'harmonic resonance', catalogueId: 'personal' }).total).toBe(0);

    // Path traversal blocked
    await expect(provider.readRawFile('../etc/passwd')).rejects.toThrow(/Invalid/i);

    // Removing source clears remaining items
    expect(provider.removeSource(source.id)).toBe(true);
    expect(provider.getSummary().itemCount).toBe(0);
  });
});
