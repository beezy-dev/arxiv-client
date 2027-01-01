import { existsSync } from 'node:fs';
import path from 'node:path';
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
import type { CatalogService } from './catalog-service.ts';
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

export interface StandaloneCliOptions {
  metadataPath: string;
  explicitMetadataPath?: boolean;
  cacheDir: string;
  localPdfDir: string;
  host: string;
  port: number;
  openBrowser: boolean;
  appMode: boolean;
  autoIndex: boolean;
  showHelp: boolean;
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

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function getMimeType(urlPath: string): string {
  const ext = path.posix.extname(urlPath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function getHelpText(): string {
  return [
    'Talamasca Library (Standalone)',
    '',
    'Usage: talamasca-library [options]  (alias: arxiv-client)',
    '',
    'Options:',
    '  --metadata <path>   Path to arxiv-metadata-oai-snapshot.json',
    '  --cache-dir <path>  Cache directory for SQLite index and PDFs (default: ./.arxiv-cache)',
    '  --pdf-dir <path>    Local PDF storage / gsutil mirror directory (default: <cache-dir>/pdfs)',
    '  --host <host>       Host interface to bind (default: 127.0.0.1)',
    '  --port <port>       Port to bind (default: 0 for ephemeral free port)',
    '  --app               Launch Chromium/Chrome/Edge in app window mode',
    '  --no-open           Do not open a browser automatically',
    '  --no-index          Disable automatic background SQLite FTS5 indexing',
    '  -h, --help          Show this help message',
    '',
    'Environment variables:',
    '  ARXIV_METADATA_PATH, TALAMASCA_CACHE_DIR, ARXIV_CACHE_DIR, ARXIV_PDF_DIR, PORT',
  ].join('\n');
}

export function parseCliArgs(
  argv: string[],
  options: {
    cwd?: string;
    execDir?: string;
    env?: Record<string, string | undefined>;
    fileExists?: (candidate: string) => boolean;
  } = {},
): StandaloneCliOptions {
  const cwd = options.cwd ?? process.cwd();
  const execDir = options.execDir ?? cwd;
  const env = options.env ?? process.env;
  const fileExists = options.fileExists ?? existsSync;

  let metadataPath = env.ARXIV_METADATA_PATH;
  let cacheDir = env.TALAMASCA_CACHE_DIR ?? env.ARXIV_CACHE_DIR;
  let localPdfDir = env.ARXIV_PDF_DIR;
  let host = '127.0.0.1';
  const envPort = env.PORT !== undefined ? Number(env.PORT) : 0;
  let port = Number.isFinite(envPort) && envPort >= 0 ? Math.floor(envPort) : 0;
  let openBrowser = true;
  let appMode = false;
  let autoIndex = true;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for option ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === '-h' || arg === '--help') {
      showHelp = true;
    } else if (arg === '--no-open') {
      openBrowser = false;
    } else if (arg === '--no-index') {
      autoIndex = false;
    } else if (arg === '--app') {
      appMode = true;
    } else if (arg === '--metadata') {
      metadataPath = nextValue();
    } else if (arg.startsWith('--metadata=')) {
      metadataPath = arg.slice('--metadata='.length);
    } else if (arg === '--cache-dir') {
      cacheDir = nextValue();
    } else if (arg.startsWith('--cache-dir=')) {
      cacheDir = arg.slice('--cache-dir='.length);
    } else if (arg === '--pdf-dir') {
      localPdfDir = nextValue();
    } else if (arg.startsWith('--pdf-dir=')) {
      localPdfDir = arg.slice('--pdf-dir='.length);
    } else if (arg === '--host') {
      host = nextValue();
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--port') {
      const parsed = Number(nextValue());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error('Invalid port number');
      }
      port = Math.floor(parsed);
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error('Invalid port number');
      }
      port = Math.floor(parsed);
    }
  }

  const explicitMetadataPath = Boolean(metadataPath);
  if (!metadataPath) {
    const cwdCandidate = path.resolve(cwd, 'arxiv-metadata-oai-snapshot.json');
    const execCandidate = path.resolve(execDir, 'arxiv-metadata-oai-snapshot.json');
    metadataPath =
      !fileExists(cwdCandidate) && fileExists(execCandidate)
        ? execCandidate
        : cwdCandidate;
  } else {
    metadataPath = path.resolve(cwd, metadataPath);
  }

  const resolvedCacheDir = cacheDir
    ? path.resolve(cwd, cacheDir)
    : path.resolve(cwd, '.arxiv-cache');
  const resolvedPdfDir = localPdfDir
    ? path.resolve(cwd, localPdfDir)
    : path.join(resolvedCacheDir, 'pdfs');

  return {
    metadataPath,
    explicitMetadataPath,
    cacheDir: resolvedCacheDir,
    localPdfDir: resolvedPdfDir,
    host,
    port,
    openBrowser,
    appMode,
    autoIndex,
    showHelp,
  };
}

export function getBrowserOpenCandidates(
  url: string,
  platform: string,
  appMode: boolean,
): Array<{ cmd: string; args: string[] }> {
  const candidates: Array<{ cmd: string; args: string[] }> = [];
  if (appMode) {
    if (platform === 'darwin') {
      candidates.push(
        {
          cmd: 'open',
          args: ['-na', 'Google Chrome', '--args', `--app=${url}`],
        },
        {
          cmd: 'open',
          args: ['-na', 'Microsoft Edge', '--args', `--app=${url}`],
        },
      );
    } else if (platform === 'win32') {
      candidates.push(
        { cmd: 'chrome', args: [`--app=${url}`] },
        { cmd: 'msedge', args: [`--app=${url}`] },
      );
    } else {
      candidates.push(
        { cmd: 'google-chrome', args: [`--app=${url}`] },
        { cmd: 'chromium', args: [`--app=${url}`] },
        { cmd: 'chromium-browser', args: [`--app=${url}`] },
        { cmd: 'microsoft-edge', args: [`--app=${url}`] },
      );
    }
  }

  if (platform === 'darwin') {
    candidates.push({ cmd: 'open', args: [url] });
  } else if (platform === 'win32') {
    candidates.push({ cmd: 'cmd', args: ['/c', 'start', '', url] });
  } else {
    candidates.push({ cmd: 'xdg-open', args: [url] });
  }
  return candidates;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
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

export interface StandaloneHandlerDeps {
  service: CatalogService;
  hub?: LibraryHub;
  localPdfDir: string;
  assets: Record<string, string>;
  readAsset: (
    assetRef: string,
  ) => Promise<Blob | string | ArrayBuffer | Uint8Array | null>;
}

export function createStandaloneFetchHandler(
  deps: StandaloneHandlerDeps,
): (request: Request) => Promise<Response> {
  const { service, localPdfDir, assets, readAsset } = deps;
  const hub = deps.hub ?? new LibraryHub({ service });
  const ocrService = new OcrService({
    cacheDir: service.cacheDir,
    localPdfDir,
    passageStore: service.passageStore,
  });

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (pathname === '/mcp' && method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON.' },
          },
          400,
        );
      }
      const rpcResp = await handleMcpMessage(body, { service, hub, localPdfDir });
      if (rpcResp === null) {
        return new Response(null, { status: 202 });
      }
      return jsonResponse(rpcResp, 200);
    }

    if (pathname.startsWith('/api/')) {
      try {
        if (method === 'GET' && pathname === '/api/skill') {
          return new Response(renderSkillMarkdown(), {
            status: 200,
            headers: {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Cache-Control': 'no-cache',
            },
          });
        }

        if (method === 'GET' && pathname === '/api/catalogues') {
          return jsonResponse({ catalogues: hub.listCatalogues() }, 200);
        }

        if (
          method === 'GET' &&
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
          return jsonResponse({ facets: hub.getFacets(id, limit) }, 200);
        }

        if (method === 'GET' && pathname === '/api/items') {
          return jsonResponse(await hub.queryItems(parseUnifiedQuery(url.searchParams)), 200);
        }

        if (pathname.startsWith('/api/items/')) {
          const parsed = parseItemRoute(pathname.slice('/api/items/'.length));
          if (!parsed) {
            return jsonResponse({ error: 'Invalid item route.' }, 400);
          }
          if (method === 'GET' && parsed.action === 'content') {
            const version = url.searchParams.get('version') ?? undefined;
            const doc = await hub.getItemContent(
              parsed.catalogueId,
              parsed.itemId,
              version,
            );
            if (!doc) {
              return jsonResponse(
                { error: `Content not available locally for ${parsed.catalogueId}:${parsed.itemId}` },
                404,
              );
            }
            return jsonResponse(doc, 200);
          }
          if (
            method === 'GET' &&
            parsed.action === 'raw' &&
            parsed.catalogueId === 'personal'
          ) {
            const file = await hub.readPersonalRawFile(parsed.itemId);
            if (!file) {
              return jsonResponse(
                { error: `Personal file not found: ${parsed.itemId}` },
                404,
              );
            }
            return new Response(Buffer.from(file.buffer), {
              status: 200,
              headers: {
                'Content-Type': formatMimeType(file.format),
                'Content-Disposition': `inline; filename="${file.fileName.replace(/"/g, '')}"`,
                'Content-Length': String(file.buffer.byteLength),
              },
            });
          }
          if (method === 'POST' && parsed.action === 'download') {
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
            return jsonResponse(status, 200);
          }
          if (method === 'GET' && parsed.action === 'similar') {
            const modelSlug = url.searchParams.get('model') ?? undefined;
            const sourceParam = url.searchParams.get('source') ?? url.searchParams.get('sources');
            const sources = sourceParam
              ? sourceParam.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
              : undefined;
            const limitRaw = Number(url.searchParams.get('limit') ?? '20');
            const limit = Number.isFinite(limitRaw)
              ? Math.min(100, Math.max(1, Math.floor(limitRaw)))
              : 20;
            const similar = await hub.findSimilarItems(parsed.catalogueId, parsed.itemId, {
              modelSlug,
              sources,
              limit,
            });
            return jsonResponse(similar, 200);
          }
          if (method === 'GET' && parsed.action === 'meta') {
            const item = await hub.getItem(parsed.catalogueId, parsed.itemId);
            if (!item) {
              return jsonResponse(
                { error: `Item not found: ${parsed.catalogueId}:${parsed.itemId}` },
                404,
              );
            }
            return jsonResponse(item, 200);
          }
        }

        if (method === 'POST' && pathname === '/api/gutenberg/sync') {
          let body: { localCsvPath?: string } = {};
          try {
            body = (await request.json()) as { localCsvPath?: string };
          } catch {
            body = {};
          }
          const synced = await hub.gutenberg.syncCatalog({
            localCsvPath: body?.localCsvPath?.trim() || undefined,
          });
          return jsonResponse(synced, 200);
        }

        if (method === 'GET' && pathname === '/api/personal/sources') {
          return jsonResponse({ sources: hub.personal.listSources() }, 200);
        }

        if (method === 'POST' && pathname === '/api/personal/sources') {
          let body: { path?: string; name?: string };
          try {
            body = (await request.json()) as { path?: string; name?: string };
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          if (!body?.path?.trim()) {
            return jsonResponse({ error: 'Missing required field: path' }, 400);
          }
          const added = await hub.personal.addSource(body.path, body.name);
          return jsonResponse(added, 201);
        }

        if (
          method === 'DELETE' &&
          pathname.startsWith('/api/personal/sources/')
        ) {
          const sourceId = decodeURIComponent(
            pathname.slice('/api/personal/sources/'.length),
          );
          const ok = hub.personal.removeSource(sourceId);
          if (!ok) {
            return jsonResponse({ error: `Source not found: ${sourceId}` }, 404);
          }
          return jsonResponse({ removed: true, sourceId }, 200);
        }

        if (method === 'POST' && pathname === '/api/personal/scan') {
          const scan = await hub.personal.scanSources();
          return jsonResponse(scan, 200);
        }

        if (method === 'GET' && pathname === '/api/semantic/status') {
          return jsonResponse(hub.semantic.getStatus(), 200);
        }

        if (method === 'GET' && pathname === '/api/semantic/models') {
          return jsonResponse({ models: hub.semantic.listModels() }, 200);
        }

        if (method === 'POST' && pathname === '/api/semantic/models/custom') {
          let body: ByomModelInput & { skipProbe?: boolean };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          const result = await hub.semantic.registerCustomModel(body, {
            skipProbe: body?.skipProbe === true,
          });
          return jsonResponse(
            { ...result, status: hub.semantic.getStatus() },
            201,
          );
        }

        if (
          method === 'DELETE' &&
          pathname.startsWith('/api/semantic/models/custom/')
        ) {
          const slug = decodeURIComponent(
            pathname.slice('/api/semantic/models/custom/'.length),
          );
          const removed = hub.semantic.removeCustomModel(slug);
          if (!removed) {
            return jsonResponse({ error: `Custom model not found: ${slug}` }, 404);
          }
          return jsonResponse({ removed: true, status: hub.semantic.getStatus() }, 200);
        }

        if (method === 'GET' && pathname === '/api/ocr/settings') {
          return jsonResponse(ocrService.getSettings(), 200);
        }

        if (method === 'POST' && pathname === '/api/ocr/settings') {
          let body: Partial<OcrSettings>;
          try {
            body = (await request.json()) as Partial<OcrSettings>;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          return jsonResponse(ocrService.updateSettings(body), 200);
        }

        if (method === 'POST' && pathname === '/api/ocr/run') {
          let body: {
            imageDataUrl?: string;
            prompt?: string;
            overrideSettings?: Partial<OcrSettings>;
          };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          const out = await ocrService.runPageOcr({
            imageDataUrl: body?.imageDataUrl ?? '',
            prompt: body?.prompt,
            overrideSettings: body?.overrideSettings,
          });
          return jsonResponse(out, 200);
        }

        if (method === 'POST' && pathname === '/api/ocr/save') {
          let body: {
            catalogueId?: string;
            itemId?: string;
            version?: string;
            pageNum?: number;
            markdown?: string;
          };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          const saved = ocrService.savePageTranscript({
            catalogueId: body?.catalogueId || 'arxiv',
            itemId: body?.itemId ?? '',
            version: body?.version ?? 'v1',
            pageNum: Number(body?.pageNum ?? 1),
            markdown: body?.markdown ?? '',
          });
          return jsonResponse(saved, 200);
        }

        if (
          method === 'POST' &&
          pathname.startsWith('/api/semantic/models/') &&
          pathname.endsWith('/download')
        ) {
          const slug = decodeURIComponent(
            pathname.slice('/api/semantic/models/'.length, -'/download'.length),
          );
          let body: { format?: ModelArtifactFormat; acceptNonCommercialLicense?: boolean } = {};
          try {
            body = (await request.json()) as {
              format?: ModelArtifactFormat;
              acceptNonCommercialLicense?: boolean;
            };
          } catch {
            body = {};
          }
          const wait = url.searchParams.get('wait') === 'true' || url.searchParams.get('wait') === '1';
          if (wait) {
            const manifest = await hub.semantic.downloadModel(slug, {
              format: body.format,
              acceptNonCommercialLicense: Boolean(body.acceptNonCommercialLicense),
            });
            return jsonResponse(
              { manifest, status: hub.semantic.getStatus() },
              200,
            );
          }
          const downloadState = hub.semantic.startModelDownload(slug, {
            format: body.format,
            acceptNonCommercialLicense: Boolean(body.acceptNonCommercialLicense),
          });
          return jsonResponse(
            { downloadState, status: hub.semantic.getStatus() },
            202,
          );
        }

        if (
          method === 'POST' &&
          pathname.startsWith('/api/semantic/models/') &&
          pathname.endsWith('/cancel')
        ) {
          const slug = decodeURIComponent(
            pathname.slice('/api/semantic/models/'.length, -'/cancel'.length),
          );
          const cancelled = hub.semantic.cancelModelDownload(slug);
          return jsonResponse(
            { cancelled, downloadState: hub.semantic.downloader.getDownloadState(slug) },
            200,
          );
        }

        if (method === 'POST' && pathname === '/api/semantic/settings') {
          let body: Partial<SemanticSettings>;
          try {
            body = (await request.json()) as Partial<SemanticSettings>;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          const settings = hub.semantic.updateSettings(body);
          return jsonResponse({ settings, status: hub.semantic.getStatus() }, 200);
        }

        if (method === 'POST' && pathname === '/api/semantic/index') {
          let body: {
            tier?: IndexingTier;
            catalogue?: string;
            facet?: string;
            months?: number;
            maxItems?: number;
          } = {};
          try {
            body = (await request.json()) as typeof body;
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
          return jsonResponse(job, 202);
        }

        if (method === 'POST' && pathname === '/api/semantic/index/pause') {
          return jsonResponse(hub.semantic.pauseIndexing(), 200);
        }

        if (method === 'POST' && pathname === '/api/semantic/index/cancel') {
          return jsonResponse(hub.semantic.cancelIndexing(), 200);
        }

        if (method === 'POST' && pathname === '/api/semantic/map') {
          let body: {
            model?: string;
            sources?: string[];
            facet?: string;
            limit?: number;
          } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            body = {};
          }
          const mapRes = await hub.buildSemanticMap({
            modelSlug: body.model?.trim() || undefined,
            sources: Array.isArray(body.sources) ? body.sources : undefined,
            facet: body.facet?.trim() || undefined,
            limit: body.limit,
          });
          return jsonResponse(mapRes, 200);
        }

        if (method === 'POST' && pathname === '/api/semantic/compare') {
          let body: {
            q?: string;
            models?: string[];
            sources?: string[];
            limit?: number;
          };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          if (!body?.q?.trim()) {
            return jsonResponse({ error: 'Missing required field: q' }, 400);
          }
          const cmp = await hub.compareModelsSearch({
            q: body.q.trim(),
            modelSlugs: Array.isArray(body.models) ? body.models : undefined,
            sources: Array.isArray(body.sources) ? body.sources : undefined,
            limit: body.limit,
          });
          return jsonResponse(cmp, 200);
        }

        if (method === 'GET' && pathname === '/api/fs/autocomplete') {
          const partial = url.searchParams.get('path') ?? '';
          const kind =
            url.searchParams.get('kind') === 'directory' ? 'directory' : 'file';
          return jsonResponse(listPathCompletions(partial, kind), 200);
        }

        if (method === 'GET' && pathname === '/api/settings/arxiv') {
          return jsonResponse(service.getArxivSettings(), 200);
        }

        if (method === 'POST' && pathname === '/api/settings/arxiv/validate') {
          let body: { metadataPath?: unknown };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          if (typeof body?.metadataPath !== 'string') {
            return jsonResponse(
              { error: 'Missing required field: metadataPath' },
              400,
            );
          }
          return jsonResponse(service.inspectMetadataPath(body.metadataPath), 200);
        }

        if (method === 'POST' && pathname === '/api/settings/arxiv') {
          let body: { metadataPath?: unknown; rebuild?: unknown };
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
          }
          if (
            typeof body?.metadataPath !== 'string' ||
            !body.metadataPath.trim()
          ) {
            return jsonResponse(
              { error: 'Missing required field: metadataPath' },
              400,
            );
          }
          const updated = await service.setMetadataPath(body.metadataPath, {
            autoRebuild: body.rebuild !== false,
          });
          return jsonResponse(updated, 200);
        }

        if (method === 'GET' && pathname === '/api/status') {
          return jsonResponse(service.getStatus(), 200);
        }

        if (method === 'GET' && pathname === '/api/categories') {
          const limitRaw = Number(url.searchParams.get('limit') ?? '50');
          const limit = Number.isFinite(limitRaw)
            ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
            : 50;
          return jsonResponse({ categories: service.getCategories(limit) }, 200);
        }

        if (method === 'GET' && pathname === '/api/passages/status') {
          return jsonResponse(service.getPassageStatus(), 200);
        }

        if (method === 'POST' && pathname === '/api/passages/scan') {
          service.scanAndIndexLocalPdfs();
          return jsonResponse(service.getPassageStatus(), 202);
        }

        if (method === 'GET' && pathname.startsWith('/api/passages/markdown/')) {
          const id = decodeURIComponent(
            pathname.slice('/api/passages/markdown/'.length),
          );
          const version = url.searchParams.get('version') ?? undefined;
          const catalogue = url.searchParams.get('catalogue') ?? 'arxiv';
          const doc = await service.getDocumentMarkdown(id, version, catalogue);
          if (!doc) {
            return jsonResponse(
              { error: `PDF not downloaded locally for ${id}` },
              404,
            );
          }
          return jsonResponse(doc, 200);
        }

        if (method === 'GET' && pathname === '/api/passages') {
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
          return jsonResponse(
            service.searchPassages({ q, catalogueId, itemId, limit, offset }),
            200,
          );
        }

        if (method === 'GET' && pathname === '/api/papers') {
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
            return jsonResponse(
              {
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
              },
              200,
            );
          }
          const result = await service.queryPapers(query);
          return jsonResponse(result, 200);
        }

        if (
          method === 'GET' &&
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
          const similar = await hub.findSimilarItems('arxiv', id, {
            modelSlug,
            sources,
            limit,
          });
          return jsonResponse(similar, 200);
        }

        if (method === 'GET' && pathname.startsWith('/api/papers/')) {
          const id = decodeURIComponent(pathname.slice('/api/papers/'.length));
          const paper = await service.getPaperById(id);
          if (!paper) {
            return jsonResponse({ error: `Paper not found: ${id}` }, 404);
          }
          return jsonResponse(paper, 200);
        }

        if (method === 'GET' && pathname.startsWith('/api/pdf-status/')) {
          const id = decodeURIComponent(
            pathname.slice('/api/pdf-status/'.length),
          );
          const version = url.searchParams.get('version') ?? undefined;
          return jsonResponse(getLocalPdfStatus(id, localPdfDir, version), 200);
        }

        if (method === 'POST' && pathname.startsWith('/api/pdf-download/')) {
          const id = decodeURIComponent(
            pathname.slice('/api/pdf-download/'.length),
          );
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
          return jsonResponse(status, 200);
        }

        if (method === 'GET' && pathname.startsWith('/api/pdf/')) {
          const id = decodeURIComponent(pathname.slice('/api/pdf/'.length));
          const version = url.searchParams.get('version') ?? undefined;
          const pdf = await readLocalPdfBuffer(id, localPdfDir, version);
          if (!pdf) {
            return jsonResponse(
              { error: `PDF not downloaded locally for ${id}` },
              404,
            );
          }
          const safeFileName = `${id.replace(/[^a-zA-Z0-9._-]/g, '_')}${version ? `-${version.replace(/[^a-zA-Z0-9]/g, '')}` : ''}.pdf`;
          return new Response(Buffer.from(pdf.buffer), {
            status: 200,
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': `inline; filename="${safeFileName}"`,
              'Content-Length': String(pdf.buffer.byteLength),
              'Cache-Control': 'public, max-age=3600',
              'X-Arxiv-Pdf-Source': pdf.source,
            },
          });
        }

        if (method === 'POST' && pathname === '/api/index/rebuild') {
          const status = await service.rebuildIndex();
          return jsonResponse(status, 202);
        }

        return jsonResponse({ error: `Unknown API endpoint: ${pathname}` }, 404);
      } catch (error) {
        if (error instanceof InvalidArxivIdError) {
          return jsonResponse({ error: error.message }, 400);
        }
        if (error instanceof LicenseAcknowledgementRequiredError) {
          return jsonResponse({ error: error.message, code: 'LICENSE_ACK_REQUIRED' }, 400);
        }
        if (error instanceof UnknownModelError) {
          return jsonResponse({ error: error.message }, 404);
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
        return jsonResponse({ error: message }, statusCode);
      }
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const normalizedPath = pathname === '/' ? '/index.html' : pathname;
    const directAsset = assets[normalizedPath];
    const shouldFallbackSpa =
      !directAsset && !path.posix.extname(normalizedPath) && assets['/index.html'];
    const servedPath = directAsset ? normalizedPath : shouldFallbackSpa ? '/index.html' : null;
    const assetRef = directAsset ?? (shouldFallbackSpa ? assets['/index.html'] : undefined);

    if (!servedPath || !assetRef) {
      return new Response('Not Found', { status: 404 });
    }

    const body = await readAsset(assetRef);
    if (body === null) {
      return new Response('Not Found', { status: 404 });
    }

    const cacheControl = servedPath.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    return new Response(
      method === 'HEAD' ? null : (body as Blob | string | ArrayBuffer),
      {
      status: 200,
      headers: {
        'Content-Type': getMimeType(servedPath),
        'Cache-Control': cacheControl,
      },
    });
  };
}
