import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listPathCompletions } from '../path-autocomplete.ts';

describe('listPathCompletions', () => {
  const tempDirs: string[] = [];

  const createTempDir = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'talamasca-autocomplete-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('lists directories first and filters allowed file extensions', () => {
    const dir = createTempDir();
    mkdirSync(path.join(dir, 'sub-dir'));
    mkdirSync(path.join(dir, '.hidden-dir'));
    writeFileSync(path.join(dir, 'arxiv-snapshot.json'), '{}');
    writeFileSync(path.join(dir, 'notes.txt'), 'ignored in file mode');
    writeFileSync(path.join(dir, '.secret.json'), '{}');

    const fileRes = listPathCompletions(`${dir}${path.sep}`, 'file');
    expect(fileRes.entries.map((e) => e.name)).toEqual([
      'sub-dir/',
      'arxiv-snapshot.json',
    ]);

    const dirRes = listPathCompletions(`${dir}${path.sep}`, 'directory');
    expect(dirRes.entries.map((e) => e.name)).toEqual(['sub-dir/']);

    const prefixRes = listPathCompletions(path.join(dir, 'arx'), 'file');
    expect(prefixRes.entries.map((e) => e.name)).toEqual(['arxiv-snapshot.json']);

    const hiddenRes = listPathCompletions(`${dir}${path.sep}.`, 'file');
    expect(hiddenRes.entries.map((e) => e.name)).toEqual([
      '.hidden-dir/',
      '.secret.json',
    ]);
  });

  it('returns empty entries for empty or non-existent parent paths', () => {
    expect(listPathCompletions('', 'file').entries).toEqual([]);
    expect(
      listPathCompletions('/definitely-not-a-real-root-dir-xyz/foo', 'file').entries,
    ).toEqual([]);
  });
});
