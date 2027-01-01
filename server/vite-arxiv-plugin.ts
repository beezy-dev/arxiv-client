import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import type {
  ArxivPaper,
  ByomModelInput,
  ItemFormat,
  OcrSettings,
  PaperQuery,
  PaperSearchField,
  PaperSortOrder,
  PdfSource,
  SearchMode,
  UnifiedLibraryQuery,
} from './types.ts';
import { CatalogService } from './catalog-service.ts';
import { LibraryHub } from './catalogues/library-hub.ts';
import type { ModelArtifactFormat } from './embeddings/model-catalog.ts';
import {
  LicenseAcknowledgementRequiredError,
  UnknownModelError,
} from './embeddings/model-downloader.ts';
import type { IndexingTier, SemanticSettings } from './embeddings/semantic-service.ts';
import { renderSkillMarkdown } from './agent-skill.ts';
import { handleMcpMessage } from './mcp-server.ts';
import { OcrService } from './ocr-service.ts';
import { listPathCompletions } from './path-autocomplete.ts';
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
const VALID_SEARCH_MODES = new Set<SearchMode>(['keyword', 'semantic', 'hybrid']);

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
  const modeParam = params.get('searchMode') as SearchMode | null;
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
    searchMode: modeParam && VALID_SEARCH_MODES.has(modeParam) ? modeParam : 'keyword',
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

const VALID_FORMATS = new Set<ItemFormat>(['pdf', 'epub', 'txt', 'md', 'html']);

function parseUnifiedQuery(params: URLSearchParams): UnifiedLibraryQuery {
  const sortParam = params.get('sort') as PaperSortOrder | null;
  const modeParam = params.get('searchMode') as SearchMode | null;
  const pageRaw = Number(params.get('page') ?? '1');
  const pageSizeRaw = Number(params.get('pageSize') ?? '20');
  const offsetRaw = params.get('offset');
  const sourcesParam = params.get('source') ?? params.get('sources');
  const excludeParam = params.get('excludeSource') ?? params.get('excludeSources');
  const formatsParam = params.get('format') ?? params.get('formats');
  const formats = formatsParam
    ? formatsParam
        .split(',')
        .map((s) => s.trim().toLowerCase() as ItemFormat)
        .filter((f) => VALID_FORMATS.has(f))
    : undefined;

  return {
    q: params.get('q') ?? undefined,
    sources: sourcesParam
      ? sourcesParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : undefined,
    excludeSources: excludeParam
      ? excludeParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : undefined,
    formats: formats && formats.length > 0 ? formats : undefined,
    language: params.get('lang') ?? params.get('language') ?? undefined,
    facet: params.get('facet') ?? params.get('category') ?? undefined,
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
    searchMode: modeParam && VALID_SEARCH_MODES.has(modeParam) ? modeParam : 'keyword',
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

function parseItemRoute(rest: string): {
  catalogueId: string;
  itemId: string;
  action: 'meta' | 'content' | 'raw' | 'download' | 'similar';
} | null {
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) return null;
  const catalogueId = decodeURIComponent(rest.slice(0, slashIdx));
  let itemPart = rest.slice(slashIdx + 1);
  let action: 'meta' | 'content' | 'raw' | 'download' | 'similar' = 'meta';

  for (const suffix of ['content', 'raw', 'download', 'similar'] as const) {
    if (itemPart.endsWith(`/${suffix}`)) {
      action = suffix;
      itemPart = itemPart.slice(0, -(suffix.length + 1));
      break;
    }
  }

  const itemId = decodeURIComponent(itemPart);
  if (!catalogueId || !itemId) return null;
  return { catalogueId, itemId, action };
}

function formatMimeType(format: ItemFormat): string {
  if (format === 'pdf') return 'application/pdf';
  if (format === 'epub') return 'application/epub+zip';
  if (format === 'html') return 'text/html; charset=utf-8';
  if (format === 'md') return 'text/markdown; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

function createApiMiddleware(
  service: CatalogService,
  hub: LibraryHub,
  localPdfDir: string,
) {
  const ocrService = new OcrService({
    cacheDir: service.cacheDir,
    localPdfDir,
    passageStore: service.passageStore,
  });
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
        const rpcResp = await handleMcpMessage(body, { service, hub, localPdfDir });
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

      if (req.method === 'GET' && pathname === '/api/catalogues') {
        sendJson(res, 200, { catalogues: hub.listCatalogues() });
        return;
      }

      if (
        req.method === 'GET' &&
        pathname.startsWith('/api/catalogues/') &&
        pathname.endsWith('/facets')
      ) {
        const id = decodeURIComponent(
          pathname.slice('/api/catalogues/'.length, -'/facets'.length),
        );
        const limitRaw = Number(url.searchParams.get('limit') ?? '40');
        const limit = Number.isFinite(limitRaw)
          ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
          : 40;
        sendJson(res, 200, { facets: hub.getFacets(id, limit) });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/items') {
        const q = parseUnifiedQuery(url.searchParams);
        sendJson(res, 200, await hub.queryItems(q));
        return;
      }

      if (pathname.startsWith('/api/items/')) {
        const parsed = parseItemRoute(pathname.slice('/api/items/'.length));
        if (!parsed) {
          sendJson(res, 400, { error: 'Invalid item route.' });
          return;
        }
        if (req.method === 'GET' && parsed.action === 'content') {
          const version = url.searchParams.get('version') ?? undefined;
          const doc = await hub.getItemContent(
            parsed.catalogueId,
            parsed.itemId,
            version,
          );
          if (!doc) {
            sendJson(res, 404, {
              error: `Content not available locally for ${parsed.catalogueId}:${parsed.itemId}`,
            });
            return;
          }
          sendJson(res, 200, doc);
          return;
        }
        if (
          req.method === 'GET' &&
          parsed.action === 'raw' &&
          parsed.catalogueId === 'personal'
        ) {
          const file = await hub.readPersonalRawFile(parsed.itemId);
          if (!file) {
            sendJson(res, 404, { error: `Personal file not found: ${parsed.itemId}` });
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', formatMimeType(file.format));
          res.setHeader(
            'Content-Disposition',
            `inline; filename="${file.fileName.replace(/"/g, '')}"`,
          );
          res.setHeader('Content-Length', String(file.buffer.byteLength));
          res.end(Buffer.from(file.buffer));
          return;
        }
        if (req.method === 'POST' && parsed.action === 'download') {
          const sourceParam = url.searchParams.get('source') as PdfSource | null;
          const source =
            sourceParam && VALID_PDF_SOURCES.has(sourceParam)
              ? sourceParam
              : 'auto';
          const status = await hub.downloadItem(parsed.catalogueId, parsed.itemId, {
            format: url.searchParams.get('format') ?? undefined,
            source,
            version: url.searchParams.get('version') ?? undefined,
          });
          sendJson(res, 200, status);
          return;
        }
        if (req.method === 'GET' && parsed.action === 'similar') {
          const modelSlug = url.searchParams.get('model') ?? undefined;
          const sourceParam = url.searchParams.get('source') ?? url.searchParams.get('sources');
          const sources = sourceParam
            ? sourceParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
            : undefined;
          const limitRaw = Number(url.searchParams.get('limit') ?? '20');
          const limit = Number.isFinite(limitRaw)
            ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
            : 20;
          sendJson(
            res,
            200,
            await hub.findSimilarItems(parsed.catalogueId, parsed.itemId, {
              modelSlug,
              sources,
              limit,
            }),
          );
          return;
        }
        if (req.method === 'GET' && parsed.action === 'meta') {
          const item = await hub.getItem(parsed.catalogueId, parsed.itemId);
          if (!item) {
            sendJson(res, 404, {
              error: `Item not found: ${parsed.catalogueId}:${parsed.itemId}`,
            });
            return;
          }
          sendJson(res, 200, item);
          return;
        }
      }

      if (req.method === 'POST' && pathname === '/api/gutenberg/sync') {
        let body: { localCsvPath?: string } = {};
        try {
          body = (await readJsonBody(req)) as { localCsvPath?: string };
        } catch {
          body = {};
        }
        const synced = await hub.gutenberg.syncCatalog({
          localCsvPath: body?.localCsvPath?.trim() || undefined,
        });
        sendJson(res, 200, synced);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/personal/sources') {
        sendJson(res, 200, { sources: hub.personal.listSources() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/personal/sources') {
        let body: { path?: string; name?: string };
        try {
          body = (await readJsonBody(req)) as { path?: string; name?: string };
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        if (!body?.path?.trim()) {
          sendJson(res, 400, { error: 'Missing required field: path' });
          return;
        }
        const added = await hub.personal.addSource(body.path, body.name);
        sendJson(res, 201, added);
        return;
      }

      if (
        req.method === 'DELETE' &&
        pathname.startsWith('/api/personal/sources/')
      ) {
        const sourceId = decodeURIComponent(
          pathname.slice('/api/personal/sources/'.length),
        );
        const ok = hub.personal.removeSource(sourceId);
        if (!ok) {
          sendJson(res, 404, { error: `Source not found: ${sourceId}` });
          return;
        }
        sendJson(res, 200, { removed: true, sourceId });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/personal/scan') {
        const scan = await hub.personal.scanSources();
        sendJson(res, 200, scan);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/semantic/status') {
        sendJson(res, 200, hub.semantic.getStatus());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/semantic/models') {
        sendJson(res, 200, { models: hub.semantic.listModels() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/models/custom') {
        let body: ByomModelInput & { skipProbe?: boolean };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        const result = await hub.semantic.registerCustomModel(body, {
          skipProbe: body?.skipProbe === true,
        });
        sendJson(res, 201, { ...result, status: hub.semantic.getStatus() });
        return;
      }

      if (
        req.method === 'DELETE' &&
        pathname.startsWith('/api/semantic/models/custom/')
      ) {
        const slug = decodeURIComponent(
          pathname.slice('/api/semantic/models/custom/'.length),
        );
        const removed = hub.semantic.removeCustomModel(slug);
        if (!removed) {
          sendJson(res, 404, { error: `Custom model not found: ${slug}` });
          return;
        }
        sendJson(res, 200, { removed: true, status: hub.semantic.getStatus() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/ocr/settings') {
        sendJson(res, 200, ocrService.getSettings());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ocr/settings') {
        let body: Partial<OcrSettings>;
        try {
          body = (await readJsonBody(req)) as Partial<OcrSettings>;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        sendJson(res, 200, ocrService.updateSettings(body));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ocr/run') {
        let body: {
          imageDataUrl?: string;
          prompt?: string;
          overrideSettings?: Partial<OcrSettings>;
        };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        const out = await ocrService.runPageOcr({
          imageDataUrl: body?.imageDataUrl ?? '',
          prompt: body?.prompt,
          overrideSettings: body?.overrideSettings,
        });
        sendJson(res, 200, out);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/ocr/save') {
        let body: {
          catalogueId?: string;
          itemId?: string;
          version?: string;
          pageNum?: number;
          markdown?: string;
        };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        const saved = ocrService.savePageTranscript({
          catalogueId: body?.catalogueId || 'arxiv',
          itemId: body?.itemId ?? '',
          version: body?.version ?? 'v1',
          pageNum: Number(body?.pageNum ?? 1),
          markdown: body?.markdown ?? '',
        });
        sendJson(res, 200, saved);
        return;
      }

      if (
        req.method === 'POST' &&
        pathname.startsWith('/api/semantic/models/') &&
        pathname.endsWith('/download')
      ) {
        const slug = decodeURIComponent(
          pathname.slice('/api/semantic/models/'.length, -'/download'.length),
        );
        let body: { format?: ModelArtifactFormat; acceptNonCommercialLicense?: boolean } = {};
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          body = {};
        }
        const wait = url.searchParams.get('wait') === 'true' || url.searchParams.get('wait') === '1';
        if (wait) {
          const manifest = await hub.semantic.downloadModel(slug, {
            format: body.format,
            acceptNonCommercialLicense: Boolean(body.acceptNonCommercialLicense),
          });
          sendJson(res, 200, { manifest, status: hub.semantic.getStatus() });
          return;
        }
        const downloadState = hub.semantic.startModelDownload(slug, {
          format: body.format,
          acceptNonCommercialLicense: Boolean(body.acceptNonCommercialLicense),
        });
        sendJson(res, 202, { downloadState, status: hub.semantic.getStatus() });
        return;
      }

      if (
        req.method === 'POST' &&
        pathname.startsWith('/api/semantic/models/') &&
        pathname.endsWith('/cancel')
      ) {
        const slug = decodeURIComponent(
          pathname.slice('/api/semantic/models/'.length, -'/cancel'.length),
        );
        const cancelled = hub.semantic.cancelModelDownload(slug);
        sendJson(res, 200, {
          cancelled,
          downloadState: hub.semantic.downloader.getDownloadState(slug),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/settings') {
        let body: Partial<SemanticSettings>;
        try {
          body = (await readJsonBody(req)) as Partial<SemanticSettings>;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        const settings = hub.semantic.updateSettings(body);
        sendJson(res, 200, { settings, status: hub.semantic.getStatus() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/index') {
        let body: {
          tier?: IndexingTier;
          catalogue?: string;
          facet?: string;
          months?: number;
          maxItems?: number;
        } = {};
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          body = {};
        }
        const tier: IndexingTier =
          body.tier === 'slice' || body.tier === 'archive' ? body.tier : 'downloaded';
        const job = hub.semantic.startIndexing({
          tier,
          catalogue: body.catalogue,
          facet: body.facet,
          months: body.months,
          maxItems: body.maxItems,
        });
        sendJson(res, 202, job);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/index/pause') {
        sendJson(res, 200, hub.semantic.pauseIndexing());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/index/cancel') {
        sendJson(res, 200, hub.semantic.cancelIndexing());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/map') {
        let body: {
          model?: string;
          sources?: string[];
          facet?: string;
          limit?: number;
        } = {};
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          body = {};
        }
        sendJson(
          res,
          200,
          await hub.buildSemanticMap({
            modelSlug: body.model?.trim() || undefined,
            sources: Array.isArray(body.sources) ? body.sources : undefined,
            facet: body.facet?.trim() || undefined,
            limit: body.limit,
          }),
        );
        return;
      }

      if (req.method === 'POST' && pathname === '/api/semantic/compare') {
        let body: {
          q?: string;
          models?: string[];
          sources?: string[];
          limit?: number;
        };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        if (!body?.q?.trim()) {
          sendJson(res, 400, { error: 'Missing required field: q' });
          return;
        }
        sendJson(
          res,
          200,
          await hub.compareModelsSearch({
            q: body.q.trim(),
            modelSlugs: Array.isArray(body.models) ? body.models : undefined,
            sources: Array.isArray(body.sources) ? body.sources : undefined,
            limit: body.limit,
          }),
        );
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

      if (req.method === 'GET' && pathname === '/api/fs/autocomplete') {
        const partial = url.searchParams.get('path') ?? '';
        const kind =
          url.searchParams.get('kind') === 'directory' ? 'directory' : 'file';
        sendJson(res, 200, listPathCompletions(partial, kind));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/settings/arxiv') {
        sendJson(res, 200, service.getArxivSettings());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/arxiv/validate') {
        let body: { metadataPath?: unknown };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        if (typeof body?.metadataPath !== 'string') {
          sendJson(res, 400, { error: 'Missing required field: metadataPath' });
          return;
        }
        sendJson(res, 200, service.inspectMetadataPath(body.metadataPath));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/settings/arxiv') {
        let body: { metadataPath?: unknown; rebuild?: unknown };
        try {
          body = (await readJsonBody(req)) as typeof body;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        if (typeof body?.metadataPath !== 'string' || !body.metadataPath.trim()) {
          sendJson(res, 400, { error: 'Missing required field: metadataPath' });
          return;
        }
        const updated = await service.setMetadataPath(body.metadataPath, {
          autoRebuild: body.rebuild !== false,
        });
        sendJson(res, 200, updated);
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
        if (query.searchMode && query.searchMode !== 'keyword' && query.q?.trim()) {
          const unified = await hub.queryItems({
            q: query.q,
            sources: ['arxiv'],
            facet: query.category,
            excludeFacets: query.excludeCategories,
            author: query.author,
            title: query.title,
            yearMonth: query.yearMonth,
            publishedAfter: query.publishedAfter,
            publishedBefore: query.publishedBefore,
            hasDoi: query.hasDoi,
            noDoi: query.noDoi,
            hasJournal: query.hasJournal,
            noJournal: query.noJournal,
            downloadedOnly: query.downloadedOnly,
            sort: query.sort,
            searchMode: query.searchMode,
            page: query.page,
            pageSize: query.pageSize,
            offset: query.offset,
          });
          const papers = unified.items
            .map((it) => it.metadata?.paper as ArxivPaper | undefined)
            .filter((p): p is ArxivPaper => Boolean(p));
          const matchedById: Record<string, NonNullable<typeof unified.matchedPassages>[string]> = {};
          if (unified.matchedPassages) {
            for (const [key, val] of Object.entries(unified.matchedPassages)) {
              matchedById[key.startsWith('arxiv:') ? key.slice('arxiv:'.length) : key] = val;
            }
          }
          sendJson(res, 200, {
            items: papers,
            page: unified.page,
            pageSize: unified.pageSize,
            total: unified.total,
            hasMore: unified.hasMore,
            mode: service.getStatus().mode,
            partial: false,
            queryTimeMs: unified.queryTimeMs,
            matchedPassages:
              Object.keys(matchedById).length > 0 ? matchedById : undefined,
            searchModeUsed: unified.searchModeUsed,
            semanticFallbackReason: unified.semanticFallbackReason,
          });
          return;
        }
        const result = await service.queryPapers(query);
        sendJson(res, 200, result);
        return;
      }

      if (
        req.method === 'GET' &&
        pathname.startsWith('/api/papers/') &&
        pathname.endsWith('/similar')
      ) {
        const encodedId = pathname.slice('/api/papers/'.length, -'/similar'.length);
        const id = decodeURIComponent(encodedId);
        const modelSlug = url.searchParams.get('model') ?? undefined;
        const sourceParam = url.searchParams.get('source') ?? url.searchParams.get('sources');
        const sources = sourceParam
          ? sourceParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
          : undefined;
        const limitRaw = Number(url.searchParams.get('limit') ?? '20');
        const limit = Number.isFinite(limitRaw)
          ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
          : 20;
        sendJson(
          res,
          200,
          await hub.findSimilarItems('arxiv', id, {
            modelSlug,
            sources,
            limit,
          }),
        );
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
      if (error instanceof LicenseAcknowledgementRequiredError) {
        sendJson(res, 400, { error: error.message, code: 'LICENSE_ACK_REQUIRED' });
        return;
      }
      if (error instanceof UnknownModelError) {
        sendJson(res, 404, { error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const isClientError =
        message.startsWith('Invalid ') ||
        message.startsWith('Missing ') ||
        message.startsWith('No OCR vision endpoint') ||
        message.startsWith('Personal library directory not found') ||
        message.startsWith('Path escapes') ||
        message.startsWith('Downloads are not supported');
      const isDownloadRoute =
        pathname.startsWith('/api/pdf-download/') ||
        (pathname.startsWith('/api/items/') && pathname.endsWith('/download'));
      const statusCode = isClientError ? 400 : isDownloadRoute ? 502 : 500;
      sendJson(res, statusCode, { error: message });
    }
  };
}

export function arxivApiPlugin(options: ArxivApiPluginOptions = {}): Plugin {
  let service: CatalogService | null = null;
  let hub: LibraryHub | null = null;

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
      allowPersistedSettings: !(options.metadataPath || process.env.ARXIV_METADATA_PATH),
    });
    hub = new LibraryHub({ service });

    server.middlewares.use(createApiMiddleware(service, hub, localPdfDir));

    server.httpServer?.once('close', () => {
      hub?.dispose();
      hub = null;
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
