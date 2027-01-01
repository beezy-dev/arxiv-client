import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CatalogueId, OcrSaveResponse, OcrSettings } from './types.ts';
import type { PassageStore } from './passage-store.ts';
import { getLocalPdfStatus } from './pdf-proxy.ts';

const DEFAULT_OCR_SETTINGS: OcrSettings = {
  provider: 'manual',
  baseUrl: 'http://127.0.0.1:11434/v1',
  modelName: 'qwen2.5vl',
  apiKeyEnv: '',
};

const DEFAULT_OCR_PROMPT =
  'Transcribe this document page into clean GitHub-flavored Markdown. Preserve mathematical formulas using LaTeX ($...$ for inline and $$...$$ for display equations), section headings, and tables. Output only the transcribed Markdown.';

export function resolveChatCompletionsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export interface OcrServiceOptions {
  cacheDir: string;
  localPdfDir: string;
  passageStore: PassageStore;
  env?: Record<string, string | undefined>;
}

export class OcrService {
  readonly settingsPath: string;
  private readonly cacheDir: string;
  private readonly localPdfDir: string;
  private readonly passageStore: PassageStore;
  private readonly env: Record<string, string | undefined>;
  private settings: OcrSettings;

  constructor(options: OcrServiceOptions) {
    this.cacheDir = path.resolve(options.cacheDir);
    this.localPdfDir = path.resolve(options.localPdfDir);
    this.passageStore = options.passageStore;
    this.env = options.env ?? process.env;
    this.settingsPath = path.join(this.cacheDir, 'ocr-settings.json');
    this.settings = this.loadSettings();
  }

  private loadSettings(): OcrSettings {
    if (!existsSync(this.settingsPath)) {
      return { ...DEFAULT_OCR_SETTINGS };
    }
    try {
      const parsed = JSON.parse(
        readFileSync(this.settingsPath, 'utf8'),
      ) as Partial<OcrSettings>;
      return {
        provider: parsed.provider === 'http-openai' ? 'http-openai' : 'manual',
        baseUrl:
          typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
            ? parsed.baseUrl.trim()
            : DEFAULT_OCR_SETTINGS.baseUrl,
        modelName:
          typeof parsed.modelName === 'string' && parsed.modelName.trim()
            ? parsed.modelName.trim()
            : DEFAULT_OCR_SETTINGS.modelName,
        apiKeyEnv:
          typeof parsed.apiKeyEnv === 'string' ? parsed.apiKeyEnv.trim() : '',
      };
    } catch {
      return { ...DEFAULT_OCR_SETTINGS };
    }
  }

  getSettings(): OcrSettings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<OcrSettings>): OcrSettings {
    const provider =
      patch.provider === 'http-openai' || patch.provider === 'manual'
        ? patch.provider
        : this.settings.provider;
    const baseUrl =
      patch.baseUrl !== undefined ? patch.baseUrl.trim() : this.settings.baseUrl;
    if (provider === 'http-openai') {
      let url: URL;
      try {
        url = new URL(baseUrl);
      } catch {
        throw new Error('Invalid OCR baseUrl: must be a valid http:// or https:// URL.');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('Invalid OCR baseUrl: must use http:// or https://.');
      }
    }
    const modelName =
      patch.modelName !== undefined
        ? patch.modelName.trim()
        : this.settings.modelName;
    if (provider === 'http-openai' && !modelName) {
      throw new Error('Invalid OCR modelName: vision model name is required.');
    }
    const apiKeyEnv =
      patch.apiKeyEnv !== undefined
        ? patch.apiKeyEnv.trim()
        : this.settings.apiKeyEnv;

    const next: OcrSettings = { provider, baseUrl, modelName, apiKeyEnv };
    mkdirSync(this.cacheDir, { recursive: true });
    const tmp = `${this.settingsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    renameSync(tmp, this.settingsPath);
    this.settings = next;
    return { ...next };
  }

  async runPageOcr(options: {
    imageDataUrl: string;
    prompt?: string;
    overrideSettings?: Partial<OcrSettings>;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }): Promise<{ markdown: string; modelName: string }> {
    const imageDataUrl = options.imageDataUrl?.trim();
    if (!imageDataUrl || !imageDataUrl.startsWith('data:image/')) {
      throw new Error('Invalid imageDataUrl: expected a data:image/* base64 payload.');
    }
    const effective: OcrSettings = {
      ...this.settings,
      ...(options.overrideSettings ?? {}),
    };
    if (effective.provider !== 'http-openai') {
      throw new Error(
        'No OCR vision endpoint is enabled. Configure an OpenAI-compatible vision endpoint (e.g. Ollama qwen2.5vl / llava) in OCR settings, or edit Markdown manually.',
      );
    }

    const endpoint = resolveChatCompletionsEndpoint(effective.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (effective.apiKeyEnv) {
      const key = this.env[effective.apiKeyEnv];
      if (key) {
        headers.Authorization = `Bearer ${key}`;
      }
    }

    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: effective.modelName,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: options.prompt?.trim() || DEFAULT_OCR_PROMPT },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          },
        ],
        temperature: 0,
      }),
      signal: options.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `OCR endpoint returned HTTP ${res.status}: ${text.slice(0, 200) || res.statusText}`,
      );
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const rawContent = json?.choices?.[0]?.message?.content;
    const markdown =
      typeof rawContent === 'string'
        ? rawContent.trim()
        : Array.isArray(rawContent)
          ? rawContent
              .map((part) => (typeof part?.text === 'string' ? part.text : ''))
              .join('\n')
              .trim()
          : '';

    if (!markdown) {
      throw new Error('OCR endpoint returned an empty transcript.');
    }

    return { markdown, modelName: effective.modelName };
  }

  private resolveSidecarPath(
    catalogueId: CatalogueId,
    itemId: string,
    version: string,
  ): string {
    if (catalogueId === 'arxiv') {
      const pdfStatus = getLocalPdfStatus(itemId, this.localPdfDir, version);
      if (pdfStatus.downloaded && pdfStatus.relativePath) {
        const pdfAbs = path.join(this.localPdfDir, pdfStatus.relativePath);
        const parsed = path.parse(pdfAbs);
        return path.join(parsed.dir, `${parsed.name}.md`);
      }
    }
    const safeCat = String(catalogueId).replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeId = itemId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeVer = version.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.cacheDir, 'ocr', safeCat, `${safeId}-${safeVer}.md`);
  }

  savePageTranscript(input: {
    catalogueId: CatalogueId;
    itemId: string;
    version: string;
    pageNum: number;
    markdown: string;
  }): OcrSaveResponse {
    if (!input.itemId?.trim()) {
      throw new Error('Invalid itemId: required.');
    }
    if (!Number.isFinite(input.pageNum) || input.pageNum < 1) {
      throw new Error('Invalid pageNum: must be >= 1.');
    }
    if (typeof input.markdown !== 'string') {
      throw new Error('Invalid markdown: must be a string.');
    }

    const version = input.version?.trim() || 'v1';
    const { chunksIndexed } = this.passageStore.upsertPageTranscript({
      catalogueId: input.catalogueId,
      itemId: input.itemId.trim(),
      version,
      pageNum: Math.floor(input.pageNum),
      markdown: input.markdown,
    });

    const doc = this.passageStore.getDocumentMarkdown(
      input.catalogueId,
      input.itemId.trim(),
      version,
    );
    const sidecarPath = this.resolveSidecarPath(
      input.catalogueId,
      input.itemId.trim(),
      version,
    );
    mkdirSync(path.dirname(sidecarPath), { recursive: true });
    writeFileSync(sidecarPath, doc?.fullMarkdown ?? input.markdown, 'utf8');

    return {
      saved: true,
      catalogueId: input.catalogueId,
      itemId: input.itemId.trim(),
      version,
      pageNum: Math.floor(input.pageNum),
      sidecarPath,
      chunksIndexed,
    };
  }
}
