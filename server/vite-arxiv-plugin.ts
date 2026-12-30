import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import type {
  PaperQuery,
  PaperSearchField,
  PaperSortOrder,
  PdfSource,
} from './types.ts';
import { CatalogService } from './catalog-service.ts';
import { renderSkillMarkdown } from './agent-skill.ts';
import { handleMcpMessage } from './mcp-server.ts';
import {
  downloadAndSavePdf,
  getLocalPdfStatus,
  InvalidArxivIdError,
  readLocalPdfBuffer,
} from './pdf-proxy.ts';

export interface ArxivApiPluginOptions {
  metadataPath?: string;
  cacheDir?: string;
  localPdfDir?: string;
  autoIndex?: boolean;
}

const VALID_FIELDS = new Set<PaperSearchField>([
  'all',
  'title',
  'authors',
  'abstract',
  'id',
]);
const VALID_SORTS = new Set<PaperSortOrder>([
  'relevance',
  'newest',
  'oldest',
  'id_asc',
  'id_desc',
]);
const VALID_PDF_SOURCES = new Set<PdfSource>(['auto', 'arxiv', 'gcs']);

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function parsePaperQuery(params: URLSearchParams): PaperQuery {
  const fieldParam = params.get('field') as PaperSearchField | null;
  const sortParam = params.get('sort') as PaperSortOrder | null;
  const pageRaw = Number(params.get('page') ?? '1');
  const pageSizeRaw = Number(params.get('pageSize') ?? '20');
  const offsetRaw = params.get('offset');
  const excludeParam = params.get('excludeCategory');

  return {
    q: params.get('q') ?? undefined,
    field: fieldParam && VALID_FIELDS.has(fieldParam) ? fieldParam : 'all',
    category: params.get('category') ?? undefined,
    excludeCategories: excludeParam
      ? excludeParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
    author: params.get('author') ?? undefined,
    title: params.get('title') ?? undefined,
    yearMonth: params.get('yearMonth') ?? undefined,
    publishedAfter: params.get('publishedAfter') ?? undefined,
    publishedBefore: params.get('publishedBefore') ?? undefined,
    hasDoi: params.get('hasDoi') === 'true' || params.get('hasDoi') === '1',
    noDoi: params.get('noDoi') === 'true' || params.get('noDoi') === '1',
    hasJournal:
      params.get('hasJournal') === 'true' || params.get('hasJournal') === '1',
    noJournal:
      params.get('noJournal') === 'true' || params.get('noJournal') === '1',
    downloadedOnly:
      params.get('downloadedOnly') === 'true' ||
      params.get('downloadedOnly') === '1',
    sort: sortParam && VALID_SORTS.has(sortParam) ? sortParam : undefined,
    page: Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1,
    pageSize:
      Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1
        ? Math.min(100, Math.floor(pageSizeRaw))
        : 20,
    offset:
      offsetRaw !== null && Number.isFinite(Number(offsetRaw)) && Number(offsetRaw) >= 0
        ? Math.floor(Number(offsetRaw))
        : undefined,
  };
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function createApiMiddleware(
  service: CatalogService,
  localPdfDir: string,
) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ): Promise<void> => {
    const rawUrl = req.url ?? '';
    if (!rawUrl.startsWith('/api/') && !rawUrl.startsWith('/mcp')) {
      next();
      return;
    }

    const url = new URL(rawUrl, 'http://localhost');
    const pathname = url.pathname;

    try {
      if (req.method === 'POST' && pathname === '/mcp') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON.' },
          });
          return;
        }
        const rpcResp = await handleMcpMessage(body, { service, localPdfDir });
        if (rpcResp === null) {
          res.statusCode = 202;
          res.end();
          return;
        }
        sendJson(res, 200, rpcResp);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/skill') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(renderSkillMarkdown());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        sendJson(res, 200, service.getStatus());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/categories') {
        const limitRaw = Number(url.searchParams.get('limit') ?? '50');
        const limit = Number.isFinite(limitRaw)
          ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
          : 50;
        sendJson(res, 200, { categories: service.getCategories(limit) });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/passages/status') {
        sendJson(res, 200, service.getPassageStatus());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/passages/scan') {
        service.scanAndIndexLocalPdfs();
        sendJson(res, 202, service.getPassageStatus());
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/passages/markdown/')) {
        const encodedId = pathname.slice('/api/passages/markdown/'.length);
        const id = decodeURIComponent(encodedId);
        const version = url.searchParams.get('version') ?? undefined;
        const catalogue = url.searchParams.get('catalogue') ?? 'arxiv';
        const doc = await service.getDocumentMarkdown(id, version, catalogue);
        if (!doc) {
          sendJson(res, 404, {
            error: `PDF not downloaded locally for ${id}`,
          });
          return;
        }
        sendJson(res, 200, doc);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/passages') {
        const q = url.searchParams.get('q') ?? '';
        const catalogueId = url.searchParams.get('catalogue') ?? undefined;
        const itemId =
          url.searchParams.get('itemId') ??
          url.searchParams.get('paperId') ??
          undefined;
        const limitRaw = Number(url.searchParams.get('limit') ?? '20');
        const offsetRaw = Number(url.searchParams.get('offset') ?? '0');
        const limit = Number.isFinite(limitRaw)
          ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
          : 20;
        const offset = Number.isFinite(offsetRaw)
          ? Math.max(0, Math.floor(offsetRaw))
          : 0;
        sendJson(
          res,
          200,
          service.searchPassages({ q, catalogueId, itemId, limit, offset }),
        );
        return;
      }

      if (req.method === 'GET' && pathname === '/api/papers') {
        const query = parsePaperQuery(url.searchParams);
        const result = await service.queryPapers(query);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/papers/')) {
        const encodedId = pathname.slice('/api/papers/'.length);
        const id = decodeURIComponent(encodedId);
        const paper = await service.getPaperById(id);
        if (!paper) {
          sendJson(res, 404, { error: `Paper not found: ${id}` });
          return;
        }
        sendJson(res, 200, paper);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/pdf-status/')) {
        const encodedId = pathname.slice('/api/pdf-status/'.length);
        const id = decodeURIComponent(encodedId);
        const version = url.searchParams.get('version') ?? undefined;
        const status = getLocalPdfStatus(id, localPdfDir, version);
        sendJson(res, 200, status);
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/pdf-download/')) {
        const encodedId = pathname.slice('/api/pdf-download/'.length);
        const id = decodeURIComponent(encodedId);
        const sourceParam = url.searchParams.get('source') as PdfSource | null;
        const source =
          sourceParam && VALID_PDF_SOURCES.has(sourceParam)
            ? sourceParam
            : 'auto';
        const version = url.searchParams.get('version') ?? undefined;
        const status = await downloadAndSavePdf(id, {
          localPdfDir,
          source,
          version,
        });
        service.enqueuePdfIndex(status.id, status.version, 'arxiv');
        sendJson(res, 200, status);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/pdf/')) {
        const encodedId = pathname.slice('/api/pdf/'.length);
        const id = decodeURIComponent(encodedId);
        const version = url.searchParams.get('version') ?? undefined;

        const pdf = await readLocalPdfBuffer(id, localPdfDir, version);
        if (!pdf) {
          sendJson(res, 404, {
            error: `PDF not downloaded locally for ${id}`,
          });
          return;
        }

        const safeFileName = `${id.replace(/[^a-zA-Z0-9._-]/g, '_')}${version ? `-${version.replace(/[^a-zA-Z0-9]/g, '')}` : ''}.pdf`;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
        res.setHeader('Content-Length', String(pdf.buffer.byteLength));
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.setHeader('X-Arxiv-Pdf-Source', pdf.source);
        res.end(Buffer.from(pdf.buffer));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/index/rebuild') {
        const status = await service.rebuildIndex();
        sendJson(res, 202, status);
        return;
      }

      sendJson(res, 404, { error: `Unknown API endpoint: ${pathname}` });
    } catch (error) {
      if (error instanceof InvalidArxivIdError) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const statusCode = pathname.startsWith('/api/pdf-download/') ? 502 : 500;
      sendJson(res, statusCode, { error: message });
    }
  };
}

export function arxivApiPlugin(options: ArxivApiPluginOptions = {}): Plugin {
  let service: CatalogService | null = null;

  const attach = (server: ViteDevServer | PreviewServer) => {
    const root = server.config.root;
    const metadataPath =
      options.metadataPath ??
      process.env.ARXIV_METADATA_PATH ??
      path.join(root, 'arxiv-metadata-oai-snapshot.json');
    const cacheDir =
      options.cacheDir ??
      process.env.ARXIV_CACHE_DIR ??
      path.join(root, '.arxiv-cache');
    const localPdfDir =
      options.localPdfDir ??
      process.env.ARXIV_PDF_DIR ??
      path.join(cacheDir, 'pdfs');

    service = new CatalogService({
      metadataPath,
      cacheDir,
      localPdfDir,
      autoIndex: options.autoIndex ?? true,
    });

    server.middlewares.use(createApiMiddleware(service, localPdfDir));

    server.httpServer?.once('close', () => {
      void service?.dispose();
      service = null;
    });
  };

  return {
    name: 'vite-arxiv-api-plugin',
    configureServer(server) {
      attach(server);
    },
    configurePreviewServer(server) {
      attach(server);
    },
  };
}
