import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  it('merges body-only passage matches, filters dates, and blocks symlinks', async () => {
    const outsideDir = path.join(tempDir, 'outside');
    mkdirSync(outsideDir, { recursive: true });
    const secretFile = path.join(outsideDir, 'secret.txt');
    writeFileSync(secretFile, 'top secret outside file', 'utf8');

    const longBody = `${'Introductory context line. '.repeat(25)}Zirconium resonance signature uniquely buried in body.`;
    writeFileSync(path.join(notesDir, 'deep.md'), `# Boring Title\n\n${longBody}`, 'utf8');
    symlinkSync(secretFile, path.join(notesDir, 'escape-link.txt'));

    const { scan } = await provider.addSource(notesDir, 'Vault');
    expect(scan.scanned).toBe(1);

    // Phrase only appears in passage index, past the 260-char summary truncation
    const deepHit = provider.queryItems({ q: 'Zirconium' });
    expect(deepHit.total).toBe(1);
    expect(deepHit.items[0].title).toBe('Boring Title');

    const today = new Date().toISOString().slice(0, 10);
    const ym = today.slice(0, 7);
    expect(provider.queryItems({ publishedAfter: today }).total).toBe(1);
    expect(provider.queryItems({ publishedBefore: '2000-01-01' }).total).toBe(0);
    expect(provider.queryItems({ yearMonth: ym }).total).toBe(1);
  });
});
