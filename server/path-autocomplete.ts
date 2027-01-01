import { existsSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PathCompletionEntry, PathCompletionResponse } from './types.ts';

export type PathCompletionKind = 'file' | 'directory';

const ALLOWED_FILE_EXTENSIONS = new Set(['.json', '.jsonl', '.csv', '.gz']);

function expandHome(raw: string): string {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

/**
 * Lists local filesystem completions for a partially typed path.
 * Read-only, capped at 25 entries, directories sorted before files.
 */
export function listPathCompletions(
  partialPath: string,
  kind: PathCompletionKind = 'file',
  limit = 25,
): PathCompletionResponse {
  const trimmed = typeof partialPath === 'string' ? partialPath.trim() : '';
  if (!trimmed) {
    return { baseDir: '', entries: [] };
  }

  const expanded = expandHome(trimmed);
  const endsWithSep = expanded.endsWith('/') || expanded.endsWith(path.sep);
  const endsWithDot = expanded.endsWith('/.') || expanded.endsWith(`${path.sep}.`);
  const resolved = path.resolve(expanded);

  let dirToRead: string;
  let prefix: string;

  if (endsWithDot) {
    dirToRead = resolved;
    prefix = '.';
  } else if (endsWithSep) {
    dirToRead = resolved;
    prefix = '';
  } else if (existsSync(resolved)) {
    try {
      if (statSync(resolved).isDirectory()) {
        dirToRead = resolved;
        prefix = '';
      } else {
        dirToRead = path.dirname(resolved);
        prefix = path.basename(resolved);
      }
    } catch {
      return { baseDir: '', entries: [] };
    }
  } else {
    dirToRead = path.dirname(resolved);
    prefix = path.basename(resolved);
  }

  if (!existsSync(dirToRead)) {
    return { baseDir: dirToRead, entries: [] };
  }

  const showHidden = prefix.startsWith('.');
  const lowerPrefix = prefix.toLowerCase();

  let dirents;
  try {
    dirents = readdirSync(dirToRead, { withFileTypes: true });
  } catch {
    return { baseDir: dirToRead, entries: [] };
  }

  const entries: PathCompletionEntry[] = [];
  for (const dirent of dirents) {
    const name = dirent.name;
    if (!showHidden && name.startsWith('.')) continue;
    if (lowerPrefix && !name.toLowerCase().startsWith(lowerPrefix)) continue;

    let isDir = dirent.isDirectory();
    if (!isDir && dirent.isSymbolicLink()) {
      try {
        isDir = statSync(path.join(dirToRead, name)).isDirectory();
      } catch {
        continue;
      }
    }

    if (kind === 'directory' && !isDir) continue;
    if (kind === 'file' && !isDir) {
      const ext = path.extname(name).toLowerCase();
      if (!ALLOWED_FILE_EXTENSIONS.has(ext)) continue;
    }

    const fullPath = path.join(dirToRead, name);
    entries.push({
      path: isDir ? `${fullPath}${path.sep}` : fullPath,
      name: isDir ? `${name}/` : name,
      isDirectory: isDir,
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    baseDir: dirToRead,
    entries: entries.slice(0, Math.max(1, Math.min(50, limit))),
  };
}
