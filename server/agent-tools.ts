import type {
  ArxivPaper,
  ItemFormat,
  PaperQuery,
  PaperSearchField,
  PaperSortOrder,
  PdfSource,
  SearchMode,
} from './types.ts';
import type { CatalogService } from './catalog-service.ts';
import type { LibraryHub } from './catalogues/library-hub.ts';
import { getArxivLinks, getLatestVersion } from './gcs-utils.ts';
import {
  downloadAndSavePdf,
  getLocalPdfStatus,
  listDownloadedArxivIds,
} from './pdf-proxy.ts';
import { extractLocalPdfPageText } from './pdf-reader-server.ts';

export interface JsonSchemaProperty {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  items?: { type: 'string' };
}

export interface JsonSchemaObject {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface AgentToolContext {
  service: CatalogService;
  hub?: LibraryHub;
  localPdfDir: string;
  fetchImpl?: typeof fetch;
}

export interface AgentToolResult {
  text: string;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

export interface AgentToolExample {
  description: string;
  args: Record<string, unknown>;
}

export interface AgentToolDefinition {
  name: string;
  cliAlias: string;
  description: string;
  positionalArg?: string;
  inputSchema: JsonSchemaObject;
  examples: AgentToolExample[];
  execute: (
    args: Record<string, unknown>,
    ctx: AgentToolContext,
  ) => Promise<AgentToolResult>;
}

function getPublishedDate(paper: ArxivPaper): string {
  const created = paper.versions?.[0]?.created;
  if (created) {
    const ms = Date.parse(created);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  return paper.update_date || '';
}

function cleanLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function validateToolArgs(
  tool: AgentToolDefinition,
  rawArgs: unknown,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  if (rawArgs === undefined || rawArgs === null) {
    const missing = (tool.inputSchema.required ?? []).filter(Boolean);
    if (missing.length > 0) {
      return {
        ok: false,
        error: `Missing required argument(s) for ${tool.name}: ${missing.join(', ')}`,
      };
    }
    return { ok: true, args: {} };
  }

  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, error: `Arguments for ${tool.name} must be a JSON object.` };
  }

  const record = rawArgs as Record<string, unknown>;
  const props = tool.inputSchema.properties;

  if (tool.inputSchema.additionalProperties === false) {
    for (const key of Object.keys(record)) {
      if (!(key in props)) {
        return {
          ok: false,
          error: `Unknown argument '${key}' for ${tool.name}. Allowed: ${Object.keys(props).join(', ')}`,
        };
      }
    }
  }

  for (const req of tool.inputSchema.required ?? []) {
    const val = record[req];
    if (val === undefined || val === null || val === '') {
      return {
        ok: false,
        error: `Missing required argument '${req}' for ${tool.name}.`,
      };
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const schema = props[key];
    if (!schema) continue;

    if (schema.type === 'string') {
      if (typeof value !== 'string') {
        return { ok: false, error: `Argument '${key}' must be a string.` };
      }
      if (schema.enum && !schema.enum.includes(value)) {
        return {
          ok: false,
          error: `Argument '${key}' must be one of: ${schema.enum.join(', ')}.`,
        };
      }
    } else if (schema.type === 'boolean') {
      if (typeof value !== 'boolean') {
        return { ok: false, error: `Argument '${key}' must be a boolean.` };
      }
    } else if (schema.type === 'integer') {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { ok: false, error: `Argument '${key}' must be an integer.` };
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        return {
          ok: false,
          error: `Argument '${key}' must be >= ${schema.minimum}.`,
        };
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        return {
          ok: false,
          error: `Argument '${key}' must be <= ${schema.maximum}.`,
        };
      }
    } else if (schema.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, error: `Argument '${key}' must be a number.` };
      }
    } else if (schema.type === 'array') {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return {
          ok: false,
          error: `Argument '${key}' must be an array of strings.`,
        };
      }
    }
  }

  return { ok: true, args: record };
}

export const AGENT_TOOLS: AgentToolDefinition[] = [
  {
    name: 'search_papers',
    cliAlias: 'search',
    positionalArg: 'query',
    description:
      'Search the local arXiv metadata catalogue (supports qualifiers like cat:cs.LG, -cat:hep-ph, author:"Last", after:2025-01, before:2026-06, is:downloaded, is:doi, sort:newest).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Search text and optional inline qualifiers.',
        },
        field: {
          type: 'string',
          enum: ['all', 'title', 'authors', 'abstract', 'id'],
          default: 'all',
          description: 'Field to search for non-qualifier text.',
        },
        category: {
          type: 'string',
          description: 'Filter to a single arXiv category (e.g. cs.LG).',
        },
        exclude_category: {
          type: 'string',
          description: 'Exclude a category (e.g. hep-ph).',
        },
        author: {
          type: 'string',
          description: 'Filter by author name substring.',
        },
        year_month: {
          type: 'string',
          description: 'Filter by publication month (YYYY-MM or YYMM).',
        },
        published_after: {
          type: 'string',
          description: 'Filter to papers published on/after YYYY-MM-DD.',
        },
        published_before: {
          type: 'string',
          description: 'Filter to papers published on/before YYYY-MM-DD.',
        },
        has_doi: {
          type: 'boolean',
          description: 'Only include papers with a DOI.',
        },
        has_journal: {
          type: 'boolean',
          description: 'Only include papers with a journal reference.',
        },
        downloaded_only: {
          type: 'boolean',
          description: 'Only include papers whose PDF is stored locally.',
        },
        sort: {
          type: 'string',
          enum: ['newest', 'oldest', 'relevance', 'id_asc', 'id_desc'],
          default: 'newest',
          description: 'Sort order for results.',
        },
        mode: {
          type: 'string',
          enum: ['keyword', 'semantic', 'hybrid'],
          default: 'keyword',
          description: 'Search mode (falls back to keyword when no embedding model is ready).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 10,
          description: 'Maximum number of papers to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Zero-based offset for pagination.',
        },
      },
    },
    examples: [
      {
        description: 'Latest machine learning papers',
        args: { query: 'cat:cs.LG -cat:hep-ph transformer', limit: 5 },
      },
      {
        description: 'Only locally downloaded papers',
        args: { downloaded_only: true, limit: 10 },
      },
    ],
    async execute(args, ctx) {
      const limit = (args.limit as number | undefined) ?? 10;
      const offset = (args.offset as number | undefined) ?? 0;
      const downloadedIds = listDownloadedArxivIds(ctx.localPdfDir);

      const query: PaperQuery = {
        q: args.query as string | undefined,
        field: args.field as PaperSearchField | undefined,
        category: args.category as string | undefined,
        excludeCategories: args.exclude_category
          ? [String(args.exclude_category)]
          : undefined,
        author: args.author as string | undefined,
        yearMonth: args.year_month as string | undefined,
        publishedAfter: args.published_after as string | undefined,
        publishedBefore: args.published_before as string | undefined,
        hasDoi: Boolean(args.has_doi),
        hasJournal: Boolean(args.has_journal),
        downloadedOnly: Boolean(args.downloaded_only),
        sort: args.sort as PaperSortOrder | undefined,
        searchMode: (args.mode as SearchMode | undefined) ?? 'keyword',
        pageSize: limit,
        offset,
      };

      const requestedMode = (args.mode as SearchMode | undefined) ?? 'keyword';
      const res =
        requestedMode !== 'keyword' && ctx.hub && args.query
          ? await (async () => {
              const u = await ctx.hub!.queryItems({
                q: String(args.query),
                sources: ['arxiv'],
                facet: args.category as string | undefined,
                author: args.author as string | undefined,
                yearMonth: args.year_month as string | undefined,
                publishedAfter: args.published_after as string | undefined,
                publishedBefore: args.published_before as string | undefined,
                hasDoi: Boolean(args.has_doi),
                hasJournal: Boolean(args.has_journal),
                downloadedOnly: Boolean(args.downloaded_only),
                sort: args.sort as PaperSortOrder | undefined,
                searchMode: requestedMode,
                pageSize: limit,
                offset,
              });
              return {
                items: u.items
                  .map((it) => it.metadata?.paper as ArxivPaper | undefined)
                  .filter((p): p is ArxivPaper => Boolean(p)),
                total: u.total,
                hasMore: u.hasMore,
                mode: ctx.service.getStatus().mode,
                partial: false,
                queryTimeMs: u.queryTimeMs,
                searchModeUsed: u.searchModeUsed,
                semanticFallbackReason: u.semanticFallbackReason,
              };
            })()
          : await ctx.service.queryPapers(query);
      const enriched = res.items.map((paper) => ({
        id: paper.id,
        title: cleanLine(paper.title),
        authors: cleanLine(paper.authors),
        categories: paper.categories,
        published_date: getPublishedDate(paper),
        update_date: paper.update_date,
        doi: paper.doi,
        downloaded: downloadedIds.has(paper.id),
        abs_url: getArxivLinks(paper).absUrl,
        pdf_url: getArxivLinks(paper).pdfUrl,
      }));

      const nextOffset = res.hasMore ? offset + enriched.length : null;
      const lines = enriched.map((p, idx) => {
        const dlTag = p.downloaded ? ' [downloaded]' : '';
        return `${offset + idx + 1}. ${p.id} (${p.published_date}, ${p.categories})${dlTag} — ${p.title}\n   ${p.authors}`;
      });
      if (lines.length === 0) {
        lines.push('No matching papers found.');
      } else if (nextOffset !== null) {
        lines.push(`\nMore results available. Next page: --offset ${nextOffset}`);
      }

      return {
        text: lines.join('\n'),
        structuredContent: {
          items: enriched,
          total: res.total,
          count: enriched.length,
          offset,
          limit,
          hasMore: res.hasMore,
          nextOffset,
          mode: res.mode,
          partial: res.partial,
          queryTimeMs: res.queryTimeMs,
        },
      };
    },
  },
  {
    name: 'get_paper',
    cliAlias: 'get',
    positionalArg: 'id',
    description:
      'Retrieve complete metadata, version history, arXiv/GCS links, and local PDF status for one paper ID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'arXiv identifier (e.g. 0704.0001 or gr-qc/9801108).',
        },
      },
    },
    examples: [
      { description: 'Inspect paper metadata', args: { id: '0704.0001' } },
      { description: 'Inspect legacy archive paper', args: { id: 'gr-qc/9801108' } },
    ],
    async execute(args, ctx) {
      const id = String(args.id).trim();
      const paper = await ctx.service.getPaperById(id);
      if (!paper) {
        return {
          text: `Paper not found: ${id}`,
          structuredContent: { error: `Paper not found: ${id}` },
          isError: true,
        };
      }
      const latestVersion = getLatestVersion(paper);
      const links = getArxivLinks(paper, latestVersion);
      const pdfStatus = getLocalPdfStatus(paper.id, ctx.localPdfDir, latestVersion);

      const text = [
        `${paper.id} — ${cleanLine(paper.title)}`,
        `Authors: ${cleanLine(paper.authors)}`,
        `Categories: ${paper.categories}`,
        `Published: ${getPublishedDate(paper)} | Updated: ${paper.update_date || '—'} | Latest: ${latestVersion}`,
        `PDF: ${pdfStatus.downloaded ? `downloaded (${pdfStatus.relativePath})` : 'not downloaded locally'}`,
        `arXiv: ${links.absUrl}`,
        '',
        cleanLine(paper.abstract),
      ].join('\n');

      return {
        text,
        structuredContent: {
          paper,
          links,
          pdf_status: pdfStatus,
        },
      };
    },
  },
  {
    name: 'download_paper_pdf',
    cliAlias: 'download',
    positionalArg: 'id',
    description:
      'Explicitly download a paper PDF from arXiv.org or the GCS mirror and store it locally for offline reading.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'arXiv identifier (e.g. 2612.41457 or gr-qc/9801108).',
        },
        source: {
          type: 'string',
          enum: ['auto', 'arxiv', 'gcs'],
          default: 'auto',
          description: 'Upstream PDF source preference.',
        },
        version: {
          type: 'string',
          description: 'Optional version string (e.g. v1, v2). Defaults to latest.',
        },
      },
    },
    examples: [
      { description: 'Download latest PDF locally', args: { id: '0704.0001' } },
      {
        description: 'Download specific version from GCS',
        args: { id: '0704.0001', version: 'v2', source: 'gcs' },
      },
    ],
    async execute(args, ctx) {
      const id = String(args.id).trim();
      let version = args.version as string | undefined;
      if (!version) {
        const paper = await ctx.service.getPaperById(id);
        if (paper) {
          version = getLatestVersion(paper);
        }
      }
      const source = (args.source as PdfSource | undefined) ?? 'auto';
      const status = await downloadAndSavePdf(
        id,
        { localPdfDir: ctx.localPdfDir, source, version },
        ctx.fetchImpl,
      );
      ctx.service.enqueuePdfIndex(status.id, status.version, 'arxiv');
      return {
        text: `Stored ${status.id} (${status.version}) locally at ${status.relativePath} (${status.sizeBytes ?? 0} bytes, source: ${status.source ?? 'local'}).`,
        structuredContent: { ...status },
      };
    },
  },
  {
    name: 'read_paper_page',
    cliAlias: 'read',
    positionalArg: 'id',
    description:
      'Extract text from a specific page of a locally downloaded paper PDF. Never auto-downloads; run download_paper_pdf first if missing.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'arXiv identifier of a locally downloaded paper.',
        },
        page: {
          type: 'integer',
          minimum: 1,
          default: 1,
          description: '1-based page number to read.',
        },
        version: {
          type: 'string',
          description: 'Optional version string (e.g. v1, v2).',
        },
        max_chars: {
          type: 'integer',
          minimum: 100,
          maximum: 50000,
          default: 8000,
          description: 'Maximum characters returned from the page.',
        },
        char_offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Character offset for continuing a truncated page.',
        },
      },
    },
    examples: [
      { description: 'Read page 1 of a local PDF', args: { id: '0704.0001', page: 1 } },
    ],
    async execute(args, ctx) {
      const id = String(args.id).trim();
      let version = args.version as string | undefined;
      if (!version) {
        const paper = await ctx.service.getPaperById(id);
        if (paper) {
          const latestVersion = getLatestVersion(paper);
          if (getLocalPdfStatus(id, ctx.localPdfDir, latestVersion).downloaded) {
            version = latestVersion;
          } else if (Array.isArray(paper.versions) && paper.versions.length > 0) {
            for (let i = paper.versions.length - 1; i >= 0; i -= 1) {
              const candidate = paper.versions[i]?.version;
              if (
                candidate &&
                candidate !== latestVersion &&
                getLocalPdfStatus(id, ctx.localPdfDir, candidate).downloaded
              ) {
                version = candidate;
                break;
              }
            }
            version ??= latestVersion;
          } else {
            version = latestVersion;
          }
        }
      }
      const res = await extractLocalPdfPageText({
        id,
        localPdfDir: ctx.localPdfDir,
        version,
        page: (args.page as number | undefined) ?? 1,
        maxChars: (args.max_chars as number | undefined) ?? 8000,
        charOffset: (args.char_offset as number | undefined) ?? 0,
      });

      const header = `[${res.id} ${res.version} — Page ${res.page}/${res.totalPages}${res.truncated ? `, truncated; next --char-offset ${res.nextOffset}` : ''}]`;
      return {
        text: `${header}\n\n${res.text}`,
        structuredContent: { ...res },
      };
    },
  },
  {
    name: 'search_passages',
    cliAlias: 'passages',
    positionalArg: 'query',
    description:
      'Search extracted full-text passages inside locally indexed PDFs and return exact page numbers and snippets.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'Keyword or phrase query to match inside indexed PDF body text.',
        },
        catalogue: {
          type: 'string',
          description: 'Optional catalogue filter (arxiv, gutenberg, personal). Omit to search all.',
        },
        paper_id: {
          type: 'string',
          description: 'Optional arXiv/item ID to search within a single document.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum number of passage matches to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Zero-based offset for pagination.',
        },
      },
    },
    examples: [
      { description: 'Search indexed PDF body text', args: { query: 'resummation', limit: 5 } },
      {
        description: 'Search inside one downloaded paper',
        args: { query: 'diphoton', paper_id: '0704.0001' },
      },
    ],
    async execute(args, ctx) {
      const limit = (args.limit as number | undefined) ?? 10;
      const offset = (args.offset as number | undefined) ?? 0;
      const res = ctx.service.searchPassages({
        q: String(args.query),
        catalogueId: (args.catalogue as string | undefined) || undefined,
        itemId: (args.paper_id as string | undefined) || undefined,
        limit,
        offset,
      });
      const nextOffset = res.hasMore ? offset + res.items.length : null;
      const lines = res.items.map(
        (m, idx) =>
          `${offset + idx + 1}. ${m.canonicalId} (${m.version}, Page ${m.pageNum}) — ${m.snippet}`,
      );
      if (lines.length === 0) {
        lines.push('No matching indexed passages found.');
      } else if (nextOffset !== null) {
        lines.push(`\nMore passages available. Next page: --offset ${nextOffset}`);
      }
      return {
        text: lines.join('\n'),
        structuredContent: {
          items: res.items,
          total: res.total,
          count: res.items.length,
          offset,
          limit,
          hasMore: res.hasMore,
          nextOffset,
          queryTimeMs: res.queryTimeMs,
        },
      };
    },
  },
  {
    name: 'list_catalogues',
    cliAlias: 'catalogues',
    description:
      'List all configured Talamasca Library catalogues (arXiv, Project Gutenberg, Personal Library) with counts and status.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    examples: [{ description: 'Show all catalogues', args: {} }],
    async execute(_args, ctx) {
      const catalogues = ctx.hub
        ? ctx.hub.listCatalogues()
        : [
            {
              id: 'arxiv',
              name: 'arXiv',
              description: 'Local arXiv metadata snapshot.',
              enabled: true,
              itemCount: ctx.service.getStatus().indexedCount,
              downloadedCount: listDownloadedArxivIds(ctx.localPdfDir).size,
              status: ctx.service.getStatus().mode === 'indexed' ? 'ready' : 'streaming',
            },
          ];
      const lines = catalogues.map(
        (c) =>
          `${c.id.padEnd(10)} ${c.name} — ${c.itemCount !== null ? `${c.itemCount.toLocaleString('en-US')} items` : 'streaming'}, ${c.downloadedCount} local (${c.status})`,
      );
      return {
        text: lines.join('\n'),
        structuredContent: { catalogues },
      };
    },
  },
  {
    name: 'search_library',
    cliAlias: 'library',
    positionalArg: 'query',
    description:
      'Search across all Talamasca Library catalogues (arXiv, Project Gutenberg, Personal Library) with qualifiers like source:gutenberg, -source:arxiv, format:epub,md, and lang:en.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Search text and optional inline qualifiers.',
        },
        source: {
          type: 'string',
          description: 'Restrict to one catalogue (arxiv, gutenberg, personal).',
        },
        format: {
          type: 'string',
          enum: ['pdf', 'epub', 'txt', 'md', 'html'],
          description: 'Filter by item format.',
        },
        language: {
          type: 'string',
          description: 'Filter by language code (e.g. en, fr).',
        },
        facet: {
          type: 'string',
          description: 'Filter by category, bookshelf, or personal format/tag.',
        },
        downloaded_only: {
          type: 'boolean',
          description: 'Only return locally available items.',
        },
        sort: {
          type: 'string',
          enum: ['newest', 'oldest', 'relevance'],
          description: 'Result sort order (defaults to relevance when searching, newest when browsing).',
        },
        mode: {
          type: 'string',
          enum: ['keyword', 'semantic', 'hybrid'],
          default: 'keyword',
          description: 'Search mode (falls back to keyword when no embedding model is ready).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum items to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Zero-based pagination offset.',
        },
      },
    },
    examples: [
      { description: 'Search across all catalogues', args: { query: 'quantum', limit: 5 } },
      { description: 'Search Gutenberg books', args: { query: 'source:gutenberg sherlock', limit: 5 } },
    ],
    async execute(args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Unified library hub is not initialized in this context.',
          structuredContent: { error: 'Unified library hub unavailable.' },
          isError: true,
        };
      }
      const limit = (args.limit as number | undefined) ?? 10;
      const offset = (args.offset as number | undefined) ?? 0;
      const res = await ctx.hub.queryItems({
        q: args.query as string | undefined,
        sources: args.source ? [String(args.source)] : undefined,
        formats: args.format ? [args.format as ItemFormat] : undefined,
        language: args.language as string | undefined,
        facet: args.facet as string | undefined,
        downloadedOnly: Boolean(args.downloaded_only),
        sort: args.sort as PaperSortOrder | undefined,
        searchMode: (args.mode as SearchMode | undefined) ?? 'keyword',
        pageSize: limit,
        offset,
      });
      const nextOffset = res.hasMore ? offset + res.items.length : null;
      const lines = res.items.map((item, idx) => {
        const dl = item.downloaded ? ' [local]' : '';
        return `${offset + idx + 1}. ${item.canonicalId} (${item.format.toUpperCase()})${dl} — ${item.title}\n   ${item.authors}`;
      });
      if (lines.length === 0) {
        lines.push('No matching library items found.');
      } else if (nextOffset !== null) {
        lines.push(`\nMore results available. Next page: --offset ${nextOffset}`);
      }
      return {
        text: lines.join('\n'),
        structuredContent: {
          items: res.items,
          total: res.total,
          count: res.items.length,
          offset,
          limit,
          hasMore: res.hasMore,
          nextOffset,
          matchedPassages: res.matchedPassages,
          queryTimeMs: res.queryTimeMs,
        },
      };
    },
  },
  {
    name: 'get_item',
    cliAlias: 'item',
    positionalArg: 'id',
    description:
      'Retrieve metadata and local availability for any item across arXiv, Project Gutenberg, or Personal Library.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['catalogue', 'id'],
      properties: {
        catalogue: {
          type: 'string',
          enum: ['arxiv', 'gutenberg', 'personal'],
          description: 'Catalogue ID (arxiv, gutenberg, or personal).',
        },
        id: {
          type: 'string',
          description: 'Item identifier within the catalogue.',
        },
      },
    },
    examples: [
      { description: 'Inspect a Gutenberg book', args: { catalogue: 'gutenberg', id: '1342' } },
      { description: 'Inspect an arXiv paper', args: { catalogue: 'arxiv', id: '0704.0001' } },
    ],
    async execute(args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Unified library hub is not initialized in this context.',
          structuredContent: { error: 'Unified library hub unavailable.' },
          isError: true,
        };
      }
      const catalogue = String(args.catalogue).trim();
      const id = String(args.id).trim();
      const item = await ctx.hub.getItem(catalogue, id);
      if (!item) {
        return {
          text: `Item not found: ${catalogue}:${id}`,
          structuredContent: { error: `Item not found: ${catalogue}:${id}` },
          isError: true,
        };
      }
      const lines = [
        `${item.canonicalId} (${item.format.toUpperCase()}) — ${item.title}`,
        `Authors: ${item.authors}`,
        `Status: ${item.downloaded ? 'local' : 'remote only'}${item.publishedDate ? ` | Date: ${item.publishedDate}` : ''}`,
        item.language ? `Language: ${item.language}` : '',
        item.tags.length > 0 ? `Tags: ${item.tags.join(', ')}` : '',
        '',
        item.summary,
      ].filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '');
      return {
        text: lines.join('\n'),
        structuredContent: { item },
      };
    },
  },
  {
    name: 'download_item',
    cliAlias: 'fetch',
    positionalArg: 'id',
    description:
      'Explicitly download an arXiv PDF or Project Gutenberg book (EPUB/TXT) to local storage and index its content.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['catalogue', 'id'],
      properties: {
        catalogue: {
          type: 'string',
          enum: ['arxiv', 'gutenberg'],
          description: 'Catalogue ID supporting downloads (arxiv or gutenberg).',
        },
        id: {
          type: 'string',
          description: 'Item identifier within the catalogue.',
        },
        format: {
          type: 'string',
          enum: ['pdf', 'epub', 'txt'],
          description: 'Preferred download format (epub/txt for Gutenberg, pdf for arXiv).',
        },
        source: {
          type: 'string',
          enum: ['auto', 'arxiv', 'gcs'],
          description: 'Upstream PDF source preference for arXiv.',
        },
        version: {
          type: 'string',
          description: 'Optional version string for arXiv PDFs.',
        },
      },
    },
    examples: [
      { description: 'Download a Gutenberg EPUB', args: { catalogue: 'gutenberg', id: '1342', format: 'epub' } },
      { description: 'Download an arXiv PDF', args: { catalogue: 'arxiv', id: '0704.0001' } },
    ],
    async execute(args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Unified library hub is not initialized in this context.',
          structuredContent: { error: 'Unified library hub unavailable.' },
          isError: true,
        };
      }
      const catalogue = String(args.catalogue).trim();
      const id = String(args.id).trim();
      const res = await ctx.hub.downloadItem(
        catalogue,
        id,
        {
          format: args.format as string | undefined,
          source: args.source as PdfSource | undefined,
          version: args.version as string | undefined,
        },
        ctx.fetchImpl,
      );
      return {
        text: `Downloaded ${catalogue}:${id} locally (${JSON.stringify(res)}).`,
        structuredContent: { catalogue, ...(res as Record<string, unknown>) },
      };
    },
  },
  {
    name: 'read_item_section',
    cliAlias: 'section',
    positionalArg: 'id',
    description:
      'Read a specific page or chapter section from any locally available arXiv, Project Gutenberg, or Personal Library item. Never auto-downloads.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['catalogue', 'id'],
      properties: {
        catalogue: {
          type: 'string',
          enum: ['arxiv', 'gutenberg', 'personal'],
          description: 'Catalogue ID (arxiv, gutenberg, or personal).',
        },
        id: {
          type: 'string',
          description: 'Item identifier within the catalogue.',
        },
        section: {
          type: 'integer',
          minimum: 1,
          default: 1,
          description: '1-based page or section number to read.',
        },
        version: {
          type: 'string',
          description: 'Optional version or format (e.g. v1, epub, txt).',
        },
        max_chars: {
          type: 'integer',
          minimum: 100,
          maximum: 50000,
          default: 8000,
          description: 'Maximum characters returned.',
        },
        char_offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Character offset for continuing a truncated section.',
        },
      },
    },
    examples: [
      { description: 'Read chapter 1 of a local Gutenberg book', args: { catalogue: 'gutenberg', id: '1342', section: 1 } },
    ],
    async execute(args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Unified library hub is not initialized in this context.',
          structuredContent: { error: 'Unified library hub unavailable.' },
          isError: true,
        };
      }
      const catalogue = String(args.catalogue).trim();
      const id = String(args.id).trim();
      const version = args.version as string | undefined;
      const doc = await ctx.hub.getItemContent(catalogue, id, version);
      if (!doc) {
        return {
          text: `Local content not available for ${catalogue}:${id}. Download it first with download_item if remote.`,
          structuredContent: { error: `Local content not available for ${catalogue}:${id}` },
          isError: true,
        };
      }
      const requestedSection = Math.max(1, (args.section as number | undefined) ?? 1);
      const pageEntry =
        doc.pages.find((p) => p.pageNum === requestedSection) ??
        doc.pages[requestedSection - 1];
      if (!pageEntry) {
        return {
          text: `Section ${requestedSection} out of range (1..${doc.pageCount}) for ${doc.canonicalId}.`,
          structuredContent: { error: `Section ${requestedSection} out of range`, pageCount: doc.pageCount },
          isError: true,
        };
      }
      const maxChars = (args.max_chars as number | undefined) ?? 8000;
      const charOffset = (args.char_offset as number | undefined) ?? 0;
      const fullText = pageEntry.markdown;
      const slice = fullText.slice(charOffset, charOffset + maxChars);
      const truncated = charOffset + slice.length < fullText.length;
      const nextOffset = truncated ? charOffset + slice.length : null;
      const header = `[${doc.canonicalId} ${doc.version} — Section ${pageEntry.pageNum}/${doc.pageCount}${truncated ? `, truncated; next --char-offset ${nextOffset}` : ''}]`;
      return {
        text: `${header}\n\n${slice}`,
        structuredContent: {
          catalogueId: doc.catalogueId,
          itemId: doc.itemId,
          canonicalId: doc.canonicalId,
          version: doc.version,
          section: pageEntry.pageNum,
          totalSections: doc.pageCount,
          text: slice,
          truncated,
          nextOffset,
        },
      };
    },
  },
  {
    name: 'list_categories',
    cliAlias: 'categories',
    description:
      'List top arXiv categories in the catalogue with paper counts (counts available once SQLite index is ready).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 30,
          description: 'Maximum number of categories to return.',
        },
      },
    },
    examples: [{ description: 'Top 20 categories', args: { limit: 20 } }],
    async execute(args, ctx) {
      const limit = (args.limit as number | undefined) ?? 30;
      const categories = ctx.service.getCategories(limit);
      const lines = categories.map((c) =>
        c.count !== null ? `${c.code}\t${c.count}` : c.code,
      );
      return {
        text: lines.join('\n'),
        structuredContent: { categories },
      };
    },
  },
  {
    name: 'similar_items',
    cliAlias: 'similar',
    positionalArg: 'id',
    description:
      'Find semantically similar items across arXiv, Project Gutenberg, and Personal Library directly from stored vectors (zero re-embedding). Alias: similar_papers.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'Item identifier (e.g. 0704.0001, 1342, or personal path).',
        },
        catalogue: {
          type: 'string',
          enum: ['arxiv', 'gutenberg', 'personal'],
          default: 'arxiv',
          description: 'Source catalogue of the item.',
        },
        model: {
          type: 'string',
          description: 'Optional embedding model slug.',
        },
        source: {
          type: 'string',
          description: 'Optional target catalogue filter (arxiv, gutenberg, personal).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum number of similar items to return.',
        },
      },
    },
    examples: [
      { description: 'Find papers & books similar to an arXiv paper', args: { id: '0704.0001', catalogue: 'arxiv', limit: 10 } },
    ],
    async execute(args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Unified library hub is not initialized in this context.',
          structuredContent: { error: 'Unified library hub unavailable.' },
          isError: true,
        };
      }
      const id = String(args.id).trim();
      const catalogue = (args.catalogue as string | undefined) ?? 'arxiv';
      const modelSlug = (args.model as string | undefined) || undefined;
      const sourceFilter = args.source ? [String(args.source)] : undefined;
      const limit = (args.limit as number | undefined) ?? 10;

      const res = await ctx.hub.findSimilarItems(catalogue, id, {
        modelSlug,
        sources: sourceFilter,
        limit,
      });

      const lines = res.items.map(
        (hit, idx) =>
          `${idx + 1}. ${hit.item.canonicalId} (${Math.round(hit.score * 100)}%) — ${hit.item.title}`,
      );
      if (lines.length === 0) {
        lines.push(res.error ?? `No similar items found for ${catalogue}:${id}.`);
      }

      return {
        text: lines.join('\n'),
        structuredContent: { ...res },
      };
    },
  },
  {
    name: 'semantic_status',
    cliAlias: 'semantic',
    description:
      'Report detected compute device (CUDA/CoreML/Metal/Vulkan/CPU), active embedding model, installed models, vector counts, and semantic indexing progress.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    examples: [{ description: 'Check semantic engine status', args: {} }],
    async execute(_args, ctx) {
      if (!ctx.hub) {
        return {
          text: 'Semantic engine is unavailable without an active library hub.',
          structuredContent: { error: 'Library hub unavailable.' },
          isError: true,
        };
      }
      const status = ctx.hub.semantic.getStatus();
      const models = ctx.hub.semantic.listModels();
      const text = [
        `Device: ${status.environment.selectedDevice} (${status.environment.platform}/${status.environment.arch})`,
        `ONNX Runtime: ${status.environment.onnxRuntimeAvailable ? 'available' : 'not installed'} | llama-server: ${status.environment.llamaServerAvailable ? 'available' : 'not installed'}`,
        `Active model: ${status.settings.activeModelSlug} (${status.settings.activeDims}d, ${status.activeModelInstalled ? 'installed' : 'not downloaded'})`,
        `Vectors: ${status.activeVectorStats?.activeVectors ?? 0}`,
        `Indexing: ${status.indexing.state}${status.indexing.tier ? ` (${status.indexing.tier})` : ''}`,
      ].join('\n');
      return {
        text,
        structuredContent: { status, models },
      };
    },
  },
  {
    name: 'catalog_status',
    cliAlias: 'status',
    description:
      'Report catalogue indexing mode/progress, snapshot file details, and number of locally downloaded PDFs.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    examples: [{ description: 'Check index and PDF cache status', args: {} }],
    async execute(_args, ctx) {
      const status = ctx.service.getStatus();
      const passages = ctx.service.getPassageStatus();
      const downloadedCount = listDownloadedArxivIds(ctx.localPdfDir).size;
      const text = [
        `Mode: ${status.mode} (${status.progressPercent}%)`,
        `Indexed: ${status.indexedCount.toLocaleString('en-US')}`,
        `Snapshot: ${status.filePath} (${status.fileSizeBytes} bytes)`,
        `Local PDFs: ${downloadedCount}`,
        `Indexed PDFs: ${passages.indexedFiles} (${passages.totalChunks} chunks)`,
        `PDF Dir: ${ctx.localPdfDir}`,
      ].join('\n');
      return {
        text,
        structuredContent: {
          ...status,
          downloaded_count: downloadedCount,
          local_pdf_dir: ctx.localPdfDir,
          passages,
        },
      };
    },
  },
];

export function findAgentTool(nameOrAlias: string): AgentToolDefinition | undefined {
  const normalized = nameOrAlias === 'similar_papers' ? 'similar_items' : nameOrAlias;
  return AGENT_TOOLS.find(
    (t) => t.name === normalized || t.cliAlias === normalized,
  );
}
