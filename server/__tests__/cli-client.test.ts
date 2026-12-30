import { describe, expect, it, vi } from 'vitest';
import { findAgentTool } from '../agent-tools.ts';
import { parseToolCliArgs, runAgentCli, suggestClosest } from '../cli-client.ts';

describe('cli-client', () => {
  it('parses schema-driven flags, booleans, positional args, and -- terminator', () => {
    const search = findAgentTool('search_papers')!;
    const parsed = parseToolCliArgs(search, [
      '--limit',
      '5',
      '--downloaded-only',
      '--no-has-doi',
      '--json',
      '--',
      'cat:cs.LG',
      'transformer',
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.json).toBe(true);
      expect(parsed.value.args).toEqual({
        query: 'cat:cs.LG transformer',
        limit: 5,
        downloaded_only: true,
        has_doi: false,
      });
    }

    const badFlag = parseToolCliArgs(search, ['--limt', '5']);
    expect(badFlag.ok).toBe(false);
    if (!badFlag.ok) {
      expect(badFlag.error).toContain('--limit');
    }

    for (const flag of ['--url', '--socket', '--metadata', '--cache-dir', '--pdf-dir']) {
      const missing = parseToolCliArgs(search, [flag]);
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error).toContain(`Missing value for option '${flag}'`);
      }
      const empty = parseToolCliArgs(search, [`${flag}=`]);
      expect(empty.ok).toBe(false);
      if (!empty.ok) {
        expect(empty.error).toContain(`Missing value for option '${flag}'`);
      }
    }
  });

  it('suggests closest command/flag on typos', () => {
    expect(suggestClosest('serach', ['search', 'get', 'status'])).toBe('search');
    expect(suggestClosest('zzzzzzzz', ['search', 'get'])).toBeNull();
  });

  it('executes CLI commands with clean stdout/stderr and exit codes', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const callTool = vi.fn(async () => ({
      text: 'ok text',
      structuredContent: { ok: true },
    }));

    const helpCode = await runAgentCli(['search', '--help'], {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      callTool,
    });
    expect(helpCode).toBe(0);
    expect(out[0]).toContain('Usage: talamasca-library search');

    out.length = 0;
    const jsonCode = await runAgentCli(['search', 'quantum', '--json'], {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      callTool,
    });
    expect(jsonCode).toBe(0);
    expect(JSON.parse(out[0])).toEqual({ ok: true });
    expect(callTool).toHaveBeenCalledWith(
      'search_papers',
      { query: 'quantum' },
      expect.objectContaining({ json: true }),
    );

    const badCode = await runAgentCli(['serach'], {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      callTool,
    });
    expect(badCode).toBe(1);
    expect(err[0]).toContain("Did you mean 'search'?");

    const toolErrCode = await runAgentCli(['get', '0704.0001'], {
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      callTool: async () => ({
        text: 'Not found',
        structuredContent: { error: 'Not found' },
        isError: true,
      }),
    });
    expect(toolErrCode).toBe(2);
  });
});
