import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CatalogService } from '../catalog-service.ts';
import { parseArxivId } from '../gcs-utils.ts';
import { AGENT_TOOLS, findAgentTool, validateToolArgs } from '../agent-tools.ts';
import { renderSkillMarkdown } from '../agent-skill.ts';
import { handleMcpMessage } from '../mcp-server.ts';
import { createStandaloneFetchHandler } from '../standalone-handler.ts';

function buildMinimalPdf(text: string): Buffer {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  const streamContent = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  const header = '%PDF-1.4\n';
  const offsets: number[] = [0];
  let body = header;
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefStart = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  return Buffer.from(
    `${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`,
    'utf8',
  );
}

describe('agent-tools, SKILL.md, and MCP server', () => {
  let tempDir = '';
  let sourcePath = '';
  let cacheDir = '';
  let pdfDir = '';
  let service: CatalogService;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'arxiv-mcp-'));
    cacheDir = path.join(tempDir, 'cache');
    pdfDir = path.join(cacheDir, 'pdfs');
    sourcePath = path.join(tempDir, 'snapshot.json');
    writeFileSync(
      sourcePath,
      [
        {
          id: '0704.0001',
          submitter: 'Pavel Nadolsky',
          authors: 'C. Balázs, E. L. Berger, P. M. Nadolsky',
          title: 'Prompt diphoton production cross sections',
          comments: '37 pages',
          'journal-ref': 'Phys.Rev.D76:013009,2007',
          doi: '10.1103/PhysRevD.76.013009',
          'report-no': null,
          categories: 'hep-ph',
          license: null,
          abstract: 'A differential calculation in perturbative QCD.',
          versions: [
            { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
            { version: 'v2', created: 'Tue, 3 Apr 2007 12:00:00 GMT' },
          ],
          update_date: '2008-11-26',
        },
        {
          id: '2612.00001',
          submitter: 'Alice Smith',
          authors: 'Alice Smith',
          title: 'Efficient Transformers at Scale',
          comments: '12 pages',
          'journal-ref': null,
          doi: null,
          'report-no': null,
          categories: 'cs.LG cs.AI',
          license: null,
          abstract: 'Transformer architectures for fast inference.',
          versions: [{ version: 'v1', created: 'Thu, 24 Dec 2026 12:00:00 GMT' }],
          update_date: '2026-12-25',
        },
      ]
        .map((p) => JSON.stringify(p))
        .join('\n') + '\n',
      'utf8',
    );
    service = new CatalogService({
      metadataPath: sourcePath,
      cacheDir,
      localPdfDir: pdfDir,
      autoIndex: false,
      useWorker: false,
    });
  });

  afterEach(async () => {
    await service.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('validates tool arguments against JSON schema', () => {
    const search = findAgentTool('search_papers')!;
    expect(validateToolArgs(search, { limit: 0 }).ok).toBe(false);
    expect(validateToolArgs(search, { bogus: true }).ok).toBe(false);
    expect(validateToolArgs(search, { query: 'test', limit: 5 }).ok).toBe(true);

    const get = findAgentTool('get_paper')!;
    expect(validateToolArgs(get, {}).ok).toBe(false);
  });

  it('executes search, get, download, read (missing error), categories, and status tools', async () => {
    const fakePdf = Buffer.from('%PDF-1.4 dummy');
    const fakeFetch = vi.fn().mockResolvedValueOnce(
      new Response(fakePdf, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
    );
    const ctx = { service, localPdfDir: pdfDir, fetchImpl: fakeFetch as unknown as typeof fetch };

    const searchRes = await findAgentTool('search_papers')!.execute(
      { query: 'cat:cs.LG -cat:hep-ph', limit: 5 },
      ctx,
    );
    expect(searchRes.structuredContent.count).toBe(1);
    expect(searchRes.text).toContain('2612.00001');

    const getRes = await findAgentTool('get_paper')!.execute({ id: '0704.0001' }, ctx);
    expect(getRes.isError).toBeUndefined();
    expect(getRes.text).toContain('Prompt diphoton');

    const readMissing = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'read_paper_page', arguments: { id: '0704.0001', page: 1 } },
      },
      ctx,
    );
    expect((readMissing?.result as { isError: boolean }).isError).toBe(true);

    const dlRes = await findAgentTool('download_paper_pdf')!.execute(
      { id: '0704.0001', source: 'arxiv' },
      ctx,
    );
    expect(dlRes.structuredContent.downloaded).toBe(true);
    expect(fakeFetch).toHaveBeenCalledTimes(1);

    const statusRes = await findAgentTool('catalog_status')!.execute({}, ctx);
    expect(statusRes.structuredContent.downloaded_count).toBe(1);

    const catsRes = await findAgentTool('list_categories')!.execute({ limit: 5 }, ctx);
    expect((catsRes.structuredContent.categories as unknown[]).length).toBe(5);

    // Filter with is:downloaded, -is:downloaded, -is:doi, -is:journal
    const dlOnly = await findAgentTool('search_papers')!.execute(
      { query: 'is:downloaded', limit: 5 },
      ctx,
    );
    expect(dlOnly.structuredContent.count).toBe(1);
    expect(dlOnly.text).toContain('0704.0001');

    const notDl = await findAgentTool('search_papers')!.execute(
      { query: '-is:downloaded -is:doi -is:journal', limit: 5 },
      ctx,
    );
    expect(notDl.structuredContent.count).toBe(1);
    expect(notDl.text).toContain('2612.00001');

    // Read real local PDF with v2 -> v1 fallback when args.version is omitted
    const parsed0704 = parseArxivId('0704.0001')!;
    const v2Path = path.join(
      pdfDir,
      'arxiv',
      parsed0704.archive,
      'pdf',
      parsed0704.yymm,
      `${parsed0704.fileStem}v2.pdf`,
    );
    const v1Path = path.join(
      pdfDir,
      'arxiv',
      parsed0704.archive,
      'pdf',
      parsed0704.yymm,
      `${parsed0704.fileStem}v1.pdf`,
    );
    rmSync(v2Path, { force: true });
    mkdirSync(path.dirname(v1Path), { recursive: true });
    writeFileSync(v1Path, buildMinimalPdf('Diphoton fallback v1 body text'));

    const readFallback = await findAgentTool('read_paper_page')!.execute(
      { id: '0704.0001', page: 1 },
      ctx,
    );
    expect(readFallback.structuredContent.version).toBe('v1');
    expect(readFallback.text).toContain('Diphoton fallback v1 body text');

    await service.indexLocalPdf('0704.0001', 'v1');
    const passageRes = await findAgentTool('search_passages')!.execute(
      { query: 'fallback', paper_id: '0704.0001', limit: 5 },
      ctx,
    );
    expect(passageRes.structuredContent.count).toBe(1);
    expect(passageRes.text).toContain('arxiv:0704.0001 (v1, Page 1)');

    const mcpPassageRes = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 'p-1',
        method: 'tools/call',
        params: { name: 'search_passages', arguments: { query: 'Diphoton' } },
      },
      ctx,
    );
    expect(mcpPassageRes?.id).toBe('p-1');
    expect((mcpPassageRes?.result as { structuredContent: { count: number } }).structuredContent.count).toBe(1);
  });

  it('handles MCP protocol lifecycle and renders valid SKILL.md', async () => {
    const ctx = { service, localPdfDir: pdfDir };

    const init = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      ctx,
    );
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('talamasca-library');

    const notif = await handleMcpMessage(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      ctx,
    );
    expect(notif).toBeNull();

    const list = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual(AGENT_TOOLS.map((t) => t.name));

    const badMethod = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'nope/x' }, ctx);
    expect(badMethod?.error?.code).toBe(-32601);

    const skill = renderSkillMarkdown();
    expect(skill.startsWith('---\nname: talamasca-library\n')).toBe(true);
    expect(skill).toContain('passages "resummation" --json');
    expect(skill).toContain('list_catalogues');
    expect(skill).toContain('search_library');
    for (const tool of AGENT_TOOLS) {
      expect(skill).toContain(tool.name);
    }
  });

  it('exposes POST /mcp and GET /api/skill via standalone fetch handler', async () => {
    const handler = createStandaloneFetchHandler({
      service,
      localPdfDir: pdfDir,
      assets: {},
      readAsset: async () => null,
    });

    const skillRes = await handler(new Request('http://127.0.0.1/api/skill'));
    expect(skillRes.status).toBe(200);
    expect(skillRes.headers.get('content-type')).toContain('text/markdown');
    expect(await skillRes.text()).toContain('search_papers');

    const mcpRes = await handler(
      new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'req-42', method: 'tools/list' }),
      }),
    );
    expect(mcpRes.status).toBe(200);
    const payload = (await mcpRes.json()) as {
      id: string | number;
      result: { tools: unknown[] };
    };
    expect(payload.id).toBe('req-42');
    expect(payload.result.tools.length).toBe(AGENT_TOOLS.length);

    const notifRes = await handler(
      new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      }),
    );
    expect(notifRes.status).toBe(202);

    const badMdRes = await handler(
      new Request('http://127.0.0.1/api/passages/markdown/..%2Fbad'),
    );
    expect(badMdRes.status).toBe(400);
  });
});
