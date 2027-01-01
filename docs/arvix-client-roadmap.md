# `arxiv-client` → `talamasca-library` Implementation Roadmap

Engineering plan for evolving `arxiv-client` into **`talamasca-library`** — a generic, cross-platform multi-catalogue content & research client (named in link with the Talamasca secret society documenting the unexplained) supporting **arXiv**, **Project Gutenberg**, and **Personal Sources**.

Inspired by the strongest architectural ideas from [`omni-macos`](https://github.com/hanxiao/omni-macos), adapted for **cross-platform Linux & macOS execution** (including **x86_64**, **NVIDIA CUDA**, and **Apple Silicon** — zero MLX lock-in) and **multi-model / Bring-Your-Own-Model (BYOM)** embeddings.

> **Current baseline**: `arxiv-client` already provides instant backward streaming + background SQLite FTS5 indexing over the 5.5 GB / 3.32M-paper `arxiv-metadata-oai-snapshot.json` snapshot, latest-published-first browsing, Cards & responsive Table views, KaTeX rendering, on-demand local PDF storage with an embedded PDF.js + native viewer, a `Downloaded` filter, `gs://arxiv-dataset` bulk access + live bucket explorer, and a standalone single-file Bun executable (`dist-bin/arxiv-client`).

---

## 1. Architectural Inspiration (`omni-macos` → `arxiv-client`)

### Patterns Adopted Directly
| `omni-macos` Pattern | Why It Fits `arxiv-client` |
| :--- | :--- |
| **"No Vector DB" (1-bit `.codes` funnel + fp16 `.vecs` rescore)** | Flat binary-quantized Hamming scan + exact fp16 rescore stays exact under arbitrary metadata filters (`cat:`, `after:`, `is:downloaded`) and avoids HNSW memory blowup across millions of passages. |
| **Content-defined chunking (FastCDC) & content-addressed dedup** | Across arXiv versions (`v1` → `v2` → `v3`), most PDF pages stay unchanged. Content-hash keys prevent re-extracting and re-embedding unchanged passages. |
| **Search-first concurrency & cooperative yielding** | Live searches and agent queries must never stall behind a long background indexing job. Writes are sliced (`BEGIN IMMEDIATE` + lock retry backoff), and indexing yields between batches. |
| **Passage-level retrieval & page-jump viewer** | Clicking a matched passage jumps straight into `PdfReader` at that page with the phrase highlighted. |
| **One tool interface, three agent transports (`MCP` + `CLI` + `HTTP` + `SKILL.md`)** | A single canonical tool registry powers HTTP `/mcp`, stdio `mcp`, auto-generated CLI subcommands over a `0600` Unix socket, and `SKILL.md`. |
| **Probe-vector model stamp (`cosine >= 0.999`)** | Tracks embedding space compatibility by actual model output rather than brittle file `mtime` or filename checks, avoiding accidental full re-indexes. |
| **Silent automatic recovery & measurement-gated engineering** | Atomic `.tmp` → rename writes, automatic recovery on startup after crashes/SIGKILL, and a labeled eval harness measuring `MRR@10` / `Recall@10` before shipping ranking changes. |
| **Visual exploration (`Find Similar` + UMAP Semantic Map)** | Reuses existing vectors in `.vecs` for instant nearest-neighbor queries and 2D topic island maps. |

### Deliberate Changes for `arxiv-client`
1. **Zero Apple / MLX lock-in**: Linux (`x86_64` + `arm64`, with NVIDIA CUDA support) and macOS (`arm64` Apple Silicon + `x86_64` Intel) are first-class targets.
2. **User-selectable models (not a single bundled model)**: Users choose between **Qwen3-Embedding**, **Nomic Embed**, and **Jina Embeddings** — and later **Bring Your Own Model (BYOM)** via local ONNX/GGUF files or an OpenAI-compatible `/v1/embeddings` endpoint.
3. **Strict license transparency**: All core runtime dependencies and default models remain **MIT / Apache-2.0**. Non-commercial model weights (e.g., Jina's `CC-BY-NC-4.0`) are clearly labeled and strictly opt-in.
4. **Progressive scoped indexing**: Embedding all 3.32M abstracts + full PDFs upfront is impractical for most laptops. Indexing runs in opt-in tiers: **Downloaded PDFs / Personal Library** → **Selected Categories / Bookshelves / Recency** → **Full Catalogue Archive**.
5. **Multi-catalogue generalization (`talamasca-library`)**: Rather than hard-coding `arxiv` throughout storage, search, UI, and agent tools, `arxiv` becomes one pluggable `CatalogueProvider` alongside **Project Gutenberg** books and **Personal Sources** (local PDF, EPUB, Markdown, TXT, and HTML folders).

---

## 2. Cross-Platform Runtime Architecture

Instead of coupling the engine to `mlx-swift` or Core ML, all inference goes through a thin, runtime-agnostic `EmbeddingBackend` interface (`server/embeddings/backend.ts`):

```ts
export interface EmbeddingBackend {
  readonly id: 'onnx' | 'llama-cpp' | 'http-openai' | 'mlx';
  readonly device: 'cuda' | 'metal' | 'coreml' | 'vulkan' | 'cpu';
  readonly model: ModelDescriptor;
  load(signal?: AbortSignal): Promise<void>;
  embedBatch(
    texts: string[],
    kind: 'query' | 'document',
    options?: { yieldPoint?: () => Promise<void>; signal?: AbortSignal },
  ): Promise<Float32Array[]>;
  embedImages?(images: Uint8Array[]): Promise<Float32Array[]>; // omni models only
  unload(): Promise<void>;
}
```

### Execution Provider Matrix

| Runtime Backend | License | Linux `x86_64` (CPU) | Linux `x86_64` (NVIDIA) | Linux `arm64` | macOS Apple Silicon | macOS Intel |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **ONNX Runtime** (`onnxruntime-node` / Rust `ort`) *(Primary)* | MIT | AVX-512 / AVX2 / SSE | **CUDA EP / TensorRT EP** | NEON / CPU EP | CoreML EP / CPU EP | AVX2 / CPU EP |
| **`llama.cpp` server / native addon** *(Secondary, GGUF)* | MIT | AVX-512 / AVX2 | **CUDA (`ggml-cuda`)** | NEON | **Metal** | AVX2 |
| **OpenAI-compatible HTTP** (`/v1/embeddings`) *(BYOM)* | N/A | Ollama, vLLM, TEI, LM Studio | Remote or local GPU server | Any | Any | Any |
| **MLX** *(Optional accelerator plugin)* | MIT | Not available | Not available | Not available | Optional fast path | Not available |

**Device auto-selection order**:
- **Linux x86_64**: `cuda` (if NVIDIA driver + CUDA runtime detected) → `vulkan` (optional GGUF) → `cpu` (AVX-512/AVX2).
- **Linux arm64**: `cuda` (Jetson / Grace Hopper if available) → `cpu` (NEON).
- **macOS arm64**: `coreml` / `metal` → optional `mlx` (if user installs optional plugin) → `cpu` (NEON).
- **macOS x86_64**: `cpu` (AVX2).

### Portable 1-Bit Scan & Exact Rescore Kernel
The Hamming distance scan (`XOR` + `POPCNT`) over `.codes` and fp16 cosine rescore over `.vecs` must run fast everywhere without platform lock-in:
- **Tier A — Native SIMD library** (small C/Rust library loaded via `bun:ffi` or compiled into Tauri/Rust):
  - `x86_64`: runtime-dispatched **AVX-512 VPOPCNTDQ** / **AVX2** / scalar `popcnt`
  - `arm64`: **NEON `vcnt`**
  - Target: `< 15–30 ms` full scan across 3.32M × 512-dim (64-byte) binary codes.
- **Tier B — Pure TypeScript / WASM SIMD fallback**:
  - `BigInt64Array` / WebAssembly SIMD `i8x16.popcnt` loop inside the standalone Bun runtime (zero native build needed).
  - Target: `< 3 ms` across 100k passages (downloaded library & category slices).

### Packaging Strategy
- **Phases 1–5**: Continue shipping the **Bun single-file standalone executable** across Linux (`x86_64`, `arm64`) and macOS (`arm64`, `x86_64`), keeping shared pure logic in `server/` and Vite/React frontend assets embedded via `generate-embedded-assets.mjs` (aliasing/renaming the executable to `talamasca-library` starting in Phase 3).
  - Note: GPU runtime libraries (e.g., CUDA EP shared objects or `llama-server`) should be loaded as optional sidecar binaries/plugins rather than inflating the base binary for CPU-only users.
- **Optional Future Evolution — Tauri v2 (Rust)**: Consider migrating the core server engine to Rust + Tauri v2 only if you want true OS-level `mmap` without runtime overhead, smaller desktop installers (~15 MB vs Bun's ~158 MB), native OS WebView windowing, and first-class `ort` / `candle` / `llama-cpp-2` linking.

---

## 3. Multi-Model Embedding Catalog & Bring Your Own Model (BYOM)

### Built-In Selectable Models
Users select their preferred embedding model in **Settings → Embeddings** (and can install more than one model to compare search quality or switch per workspace):

| Model Family | Recommended Variant | Default / Matryoshka Dims | Context | Modality | License | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Qwen3-Embedding** | `Qwen3-Embedding-0.6B` (optionally `4B` for NVIDIA/high-RAM) | 1024 → **512** (MRL) | 32k | Text (strong math/code/STEM) | **Apache-2.0** | Recommended default for technical arXiv papers; instruction-prefixed queries. |
| **Nomic Embed** | `nomic-embed-text-v1.5` | 768 → **512** (MRL) | 8,192 | Text | **Apache-2.0** | Very fast on x86 CPU & NVIDIA; requires `search_query: ` / `search_document: ` prefixes. |
| **Jina Embeddings** | `jina-embeddings-v3` (text) or `jina-embeddings-v5.1-omni-nano` (multimodal) | 1024 → **512** (MRL) | 8,192 | Text (v3) / Text+Image (v5.1-omni) | **CC-BY-NC-4.0** *(opt-in)* | Requires explicit non-commercial license acknowledgement before download. Unlocks visual page/figure embedding when omni variant is chosen. |
| **BYOM** *(Phase 6)* | Local ONNX, local GGUF, or `/v1/embeddings` HTTP endpoint | User-declared (64–4096) | Declared | Text (optional image) | User-supplied | Works with Ollama, vLLM, HuggingFace TEI, LM Studio, or custom fine-tuned scientific models. |

> **Important**: Never silently switch models or mix vectors from two different models in the same index file. Prompt templates, pooling mode (`last_token`, `mean`, `cls`), normalization (`L2`), and Matryoshka truncation length are strictly part of each model's specification.

### Model-Isolated Storage Layout
Shared metadata and extracted text live once in SQLite; vectors are cleanly partitioned per model slug so switching models never deletes previous indexes or re-extracts PDF text:

```text
.arxiv-cache/                       # Migrates cleanly to .talamasca-cache/ in Phase 3
├── arxiv-index.sqlite              # arXiv metadata catalog + FTS5 (later per-catalogue *.sqlite)
├── arxiv-passages.sqlite           # Shared FastCDC passage store (generalized in Phase 3)
├── pdfs/                           # Local downloaded PDFs (ARXIV_PDF_DIR)
│   └── arxiv/<archive>/pdf/<yymm>/<stem><ver>.pdf
├── gutenberg/                      # Phase 3: pg_catalog.csv index + local EPUB/TXT/HTML cache
├── ocr/                            # Shared (Phase 6): optional <stem>.md page transcripts
├── models/                         # Downloaded model artifacts + SHA-256 manifests
│   ├── qwen3-embedding-0.6b/
│   ├── nomic-embed-text-v1.5/
│   └── jina-embeddings-v3/
└── vectors/                        # Model-isolated vector stores
    └── <model-slug>/               # e.g. qwen3-embedding-0.6b-d512
        ├── manifest.json           # dim, pooling, prompt template, probe vector, schema version
        ├── codes.bin               # 1-bit binary quantized codes (1 bit/dim, 64B @ 512d)
        ├── vecs.bin                # fp16 exact vectors (2 bytes/dim, 1024B @ 512d)
        └── slots.sqlite            # maps (catalogue_id, item_id, chunk_key) <-> slot, refs
```

> **Multi-catalogue vector compatibility**: Because Phase 3 introduces canonical `(catalogue_id, item_id)` identifiers (`arxiv:2612.41457`, `gutenberg:1342`, `personal:notes/field-theory.md`) *before* Phase 4 creates `.codes`/`.vecs`/`slots.sqlite`, a single model's vector store seamlessly indexes and searches across all catalogues with zero migration or re-embedding.

### Scale & Disk Budget (512-dim Matryoshka)
| Scope | Records | `.codes` (1-bit, RAM) | `.vecs` (fp16, mmap/disk) |
| :--- | :--- | :--- | :--- |
| Downloaded library (typical) | ~500 PDFs (~15k chunks) | ~1 MB | ~15 MB |
| Large research library | ~5,000 PDFs (~150k chunks) | ~10 MB | ~150 MB |
| Recent 12 months / 1 major category | ~250k abstracts | ~16 MB | ~256 MB |
| Full arXiv snapshot (abstracts) | 3.32M papers | **~213 MB** | **~3.4 GB** |

---

## 4. Phased Implementation Roadmap

### Phase 1 — Unified Agent Surface (`MCP` + `CLI` + `HTTP` + `SKILL.md`) & Qualifier Search *(Completed on branch `feat/phase-1-agent-surface`)*
*Goal: High-leverage agent and power-user workflows using zero ML dependencies, built directly on the existing `CatalogService` and Bun standalone binary.*

- **New files**:
  - `server/agent-tools.ts`: Canonical tool registry (JSON Schema, handlers, descriptions, CLI examples) for:
    - `search_papers`
    - `get_paper`
    - `download_paper_pdf`
    - `read_paper_page` (server-side per-page text extraction using `pdfjs-dist` already in `package.json`)
    - `list_categories`
    - `catalog_status`
  - `server/mcp-server.ts`: Streamable HTTP MCP endpoint (`POST /mcp`) + stdio JSON-RPC adapter (`./dist-bin/arxiv-client mcp`).
  - `server/cli-client.ts`: Generic MCP client that dynamically generates CLI subcommands and flags from `tools/list`, plus `skill` (renders `SKILL.md`).
  - `server/query-parser.ts`: Shared qualifier parser (`cat:cs.LG`, `-cat:hep-ph`, `author:Nadolsky`, `after:2025-01`, `before:2026-06`, `is:downloaded`, `is:doi`, `is:journal`, `sort:newest`).
- **Integration**:
  - Mount `POST /mcp` in both `server/vite-arxiv-plugin.ts` and `server/standalone-handler.ts`.
  - Add a `0600` Unix socket (`.arxiv-cache/arxiv.sock`, Linux/macOS) or named pipe in `server/bun-entry.ts` so CLI commands reach the running instance with zero token overhead; fall back to direct read-only SQLite access if no instance is running.
  - Render parsed qualifiers as removable token chips in `src/components/FilterBar.tsx`.
- **CLI conventions (from `omni-macos`)**: `stdout` = data only, `stderr` = diagnostics, `--json` structured output, progressive `--help`, exit codes `0` (ok), `1` (bad input), `2` (unavailable/error).
- **Exit criteria**:
  - Unit tests covering qualifier parsing/negation, MCP JSON-RPC protocol, and tool execution.
  - Claude Code / Cursor / Codex can connect via `arxiv-client mcp` or `http://127.0.0.1:<port>/mcp`.
  - `SKILL.md` is generated directly from the live tool registry.

---

### Phase 2 — Downloaded PDF Passage Indexing & Page-Jump Reader
*Goal: Turn locally downloaded PDFs into a passage-searchable workspace with exact page jump and highlighting.*

- **Schema additions** (`server/sqlite-core.mjs`, bump `SCHEMA_VERSION` to `'3'`, adopting Phase 3's canonical `(catalogue_id, item_id)` keys immediately):
  - `content_files(catalogue_id, item_id, version, format, file_hash, page_count, indexed_at, status, PRIMARY KEY(catalogue_id, item_id, version))`
  - `content_pages(catalogue_id, item_id, version, page_num, markdown, char_count, has_images, PRIMARY KEY(catalogue_id, item_id, version, page_num))`
  - `content_chunks(id, content_key UNIQUE, text, token_est, page_hint)`
  - `content_occurrences(id, catalogue_id, item_id, version, page_num, ordinal, chunk_id, char_start, char_end)`
  - `content_chunks_fts USING fts5(text, content='', tokenize='unicode61 remove_diacritics 2')`
  - `content_low_text_pages(catalogue_id, item_id, version, page_num, char_count, has_images, PRIMARY KEY(catalogue_id, item_id, version, page_num))` (flags scanned pages for Phase 6 OCR or multimodal embedding).
- **New files**:
  - `server/chunker.ts`: FastCDC content-defined chunker (target ~1,200 chars, line-snap, Unicode character-count gates) plus deterministic Markdown formatting (`formatPageTextAsMarkdown`).
  - `server/passage-store.ts` & `server/pdf-indexer.ts`: Extracts per-page text & Markdown with `pdfjs-dist` (cooperative async loop with batch yielding), computes content-addressed hashes so `v1` → `v2` only indexes changed pages, and populates `content_pages` / `content_chunks` / `content_chunks_fts`.
- **UI updates**:
  - Trigger automatic indexing immediately after `POST /api/pdf-download/*` completes and via a background scan of `ARXIV_PDF_DIR`.
  - Extend `PaperCard` / `PaperTable` to show matched passage excerpts + clickable page badges (`Page 7`) when searching downloaded PDFs.
  - Extend `PdfReader` with `initialPage`, `initialVersion`, `highlightQuery`, and **PDF / Markdown / Side-by-Side** view modes (rendering extracted content as Markdown + KaTeX or side-by-side synced by page with phrase highlighting).
  - Add `search_passages` to `server/agent-tools.ts`.
- **Forward compatibility**: Uses canonical `(catalogue_id, item_id)` keys (`arxiv:0704.0001`) directly in `arxiv-passages.sqlite` so Phase 3 plugs in Gutenberg and Personal providers with zero passage-schema migration.
- **Exit criteria**:
  - Indexing a 40-page downloaded PDF completes without stalling live `/api/papers` queries.
  - Re-indexing an updated version (`v2`) reuses unchanged page chunks by `content_key`.
  - Clicking a passage hit opens `PdfReader` at the exact matching page.

---

### Phase 3 — Multi-Catalogue Generalization (`talamasca-library`: arXiv + Project Gutenberg + Personal Sources)
*Goal: Evolve `arxiv-client` into **`talamasca-library`**, a generic multi-catalogue research & reading client unifying scientific preprints, public-domain books, and personal document folders behind one search, reader, and agent interface.*

- **Dependency Review — Why Phase 3?**
  - **After Phases 1 & 2**: Builds on the proven MCP/CLI/`SKILL.md` surface, qualifier parser, FastCDC chunker, and passage FTS5 engine rather than abstracting prematurely.
  - **Before Phases 4–7**: Prevents a breaking schema, storage, and UI rewrite later. Introducing canonical `(catalogue_id, item_id)` keys and the multi-catalogue workspace *before* building the vector store (Phase 4), similarity/UMAP map (Phase 5), BYOM/OCR (Phase 6), and release pipeline (Phase 7) means every downstream feature works uniformly across **arXiv**, **Project Gutenberg**, and **Personal Sources** from day one.
- **Rebranding & Packaging**:
  - Adopt **`talamasca-library`** as the product/UI title and primary binary name (keeping `arxiv-client` as a compatibility alias for CLI invocations and existing `.arxiv-cache` / `ARXIV_*` config discovery).
- **Pluggable `CatalogueProvider` Architecture (`server/catalogues/`)**:
  - `server/catalogues/types.ts`: Shared `CatalogueProvider`, `LibraryItem`, `ItemFormat` (`pdf` | `epub` | `txt` | `md` | `html`), `CatalogueFacets`, and `LocationRef` (page number, EPUB chapter/spine index, or Markdown heading + line range).
  - **`arxiv` provider**: Wraps existing `CatalogService` (5.5 GB OAI JSONL streaming + SQLite FTS5 + on-demand PDF + `gs://arxiv-dataset` bulk mirror).
  - **`gutenberg` provider**: Indexes Project Gutenberg (~75k+ public-domain books) from a local `pg_catalog.csv` (or RDF archive) into SQLite FTS5; supports on-demand local download of **EPUB**, **UTF-8 TXT**, and **HTML**, plus a bulk mirror/`rsync` helper.
  - **`personal` provider**: Indexes user-configured local directories containing **PDF**, **EPUB**, **Markdown**, **TXT**, and **HTML** files with incremental `mtime`/SHA-256 scanning, optional directory watching, YAML frontmatter & PDF metadata extraction, and strictly local privacy (zero outbound requests).
- **Unified Content & Passage Model**:
  - Canonical identifiers: `<catalogue_id>:<item_id>` (e.g., `arxiv:2612.41457`, `gutenberg:1342`, `personal:notes/field-theory.md`).
  - Builds directly on Phase 2's canonical `(catalogue_id, item_id, version)` passage tables (`content_files`, `content_pages`, `content_chunks`, `content_occurrences`, `content_chunks_fts`) and shared FastCDC `server/chunker.ts` — no schema migration needed.
  - Extend `server/query-parser.ts` with `source:` / `catalogue:` (`source:gutenberg`, `-source:arxiv`), `format:pdf,epub,md`, and `lang:en`.
- **Multi-Catalogue UI Redesign**:
  - **Catalogue switcher / left rail**: **All Catalogues** (unified cross-source search), **arXiv**, **Project Gutenberg**, **Personal Library**, and **Sources & Bulk Sync** (manage personal folders, Gutenberg catalog sync, and `gs://arxiv-dataset` bulk tools).
  - **Source-specific filter facets**: arXiv categories/dates/DOI vs Gutenberg subjects/bookshelves/language vs Personal folders/tags/file formats.
  - **Polymorphic detail & reader dialog**: Keeps PDF.js / Native viewer for PDFs and adds a lightweight **EPUB / Markdown / TXT / HTML reader** with chapter/heading navigation, passage jump, and phrase highlighting (using MIT/Apache-2.0 libs such as `fflate` for EPUB ZIP unpacking and a sanitized Markdown/HTML renderer).
- **Unified Agent Surface (`MCP` + `CLI` + `SKILL.md`)**:
  - Add `list_catalogues` and source-aware parameters across unified tools: `search_items` (keeping `search_papers` as an alias), `get_item`, `download_item`, `read_item_section`, and `search_passages`.
- **Exit criteria**:
  - Users can search **All Catalogues** or isolate **arXiv**, **Project Gutenberg**, and **Personal Sources** with source-specific facets and `source:` qualifiers.
  - Project Gutenberg books download locally on demand (never automatically) and open cleanly in the embedded EPUB/TXT reader with passage search and chapter/location jump.
  - Adding a local personal folder indexes PDF, EPUB, Markdown, and TXT files incrementally without uploading any data.
  - Existing arXiv workflows and Phase 1/2 tests continue passing without regression.

---

### Phase 4 — Cross-Platform Multi-Model Semantic Engine ("No Vector DB")
*Goal: Deliver on-device hybrid semantic + keyword search across Linux (`x86_64` / NVIDIA CUDA / `arm64`) and macOS (Apple Silicon / Intel) for all enabled catalogues (`arxiv`, `gutenberg`, `personal`) with user-selectable Qwen3, Nomic, and Jina models.*

- **New files**:
  - `server/embeddings/model-catalog.ts`: Declarative specs for **Qwen3-Embedding-0.6B**, **Nomic Embed v1.5**, and **Jina Embeddings** (`v3` + optional `v5.1-omni-nano`), including download URLs, SHA-256 manifests, pooling rules, query/document prefixes, Matryoshka dims, and license tags.
  - `server/embeddings/model-downloader.ts`: Resumable HTTP Range downloader with SHA-256 verification and atomic `.tmp` → rename.
  - `server/embeddings/backend.ts`: Common `EmbeddingBackend` interface + device auto-detection (`cuda` / `coreml` / `metal` / `vulkan` / `cpu`).
  - `server/embeddings/onnx-backend.ts`: ONNX Runtime backend (`onnxruntime-node`, MIT) with execution provider selection (`CUDAExecutionProvider`, `CoreMLExecutionProvider`, `CPUExecutionProvider`).
  - `server/embeddings/llama-cpp-backend.ts`: Optional GGUF backend wrapping `llama.cpp` (CUDA, Metal, Vulkan, CPU AVX2).
  - `server/embeddings/vector-store.ts`: Model-isolated `.codes` (1-bit packed) + `.vecs` (fp16) binary store with `slots.sqlite` keyed by `(catalogue_id, item_id, chunk_key)`, atomic append/compaction, quarantine-on-delete, and probe-vector cosine (`>= 0.999`) validation on open.
  - `server/embeddings/binary-scan.ts`: Portable 1-bit Hamming distance shortlist (`K = 480` default) + fp16 cosine rescore, with optional native SIMD acceleration (`native/popcount/`).
  - `server/embeddings/hybrid-ranker.ts`: Reciprocal Rank Fusion (RRF) combining SQLite FTS5 BM25 + semantic cosine score, honoring all catalogue filters (`source`, `format`, `category`, `bookshelf`, `yearMonth`, `downloadedOnly`, `hasDoi`, `hasJournal`).
- **Progressive indexing tiers** (UI + API `POST /api/semantic/index`):
  1. **Downloaded Items & Personal Library** (extracted passages across PDF/EPUB/MD/TXT — automatic once a model is installed).
  2. **Selected Catalogue Slice** (e.g., arXiv `cs.LG`, Gutenberg `Science Fiction` bookshelf, last 12 months).
  3. **Full Catalogue Archive** (e.g., all 3.32M arXiv abstracts + full Gutenberg catalog — resumable, pause/resume, yields cooperatively to incoming queries).
- **UI updates**:
  - **Settings → Embeddings** drawer/tab: model cards showing size, dims, context length, license badge (**Apache-2.0** vs **CC-BY-NC-4.0**), active device badge (`CUDA`, `CoreML`, `CPU AVX2`), download progress, and per-catalogue indexing scope controls.
  - Search mode selector in `FilterBar`: **Hybrid** / **Semantic** / **Keyword (FTS5)** (gracefully defaulting to Keyword until a model is downloaded).
- **Exit criteria**:
  - Same test fixture embeddings verified against Python reference (`cosine >= 0.999`) on both Linux x86_64 and macOS ARM64.
  - Works offline once a model is downloaded.
  - Search `p50 < 30 ms` on downloaded/personal/category slices and `< 50 ms` during active background indexing.
  - Switching between Qwen3, Nomic, and Jina keeps each model's `.codes`/`.vecs` intact without corrupting or wiping another model's index.

---

### Phase 5 — "Find Similar", Cross-Catalogue Semantic Map (UMAP) & Model Comparison
*Goal: Visual discovery and cross-catalogue neighborhood navigation powered by the vectors already stored in `.vecs`.*

- **API**:
  - `GET /api/items/:catalogue/:id/similar?model=<slug>&limit=20` (with `/api/papers/:id/similar` alias) — reads the item's vector directly from `.vecs` (zero re-embedding) and runs the filtered 1-bit funnel + fp16 rescore across one or all catalogues.
  - `POST /api/semantic/map` — returns vectors/metadata sample (up to ~5,000 points for the current filter/catalogue/personal library) for client-side projection.
  - `similar_items` (alias `similar_papers`) MCP/CLI tool.
- **UI**:
  - **"Find Similar"** button on item cards, table rows, and the detail dialog (enabling discovery like finding Project Gutenberg classics or personal notes related to an arXiv paper).
  - **Semantic Map** tab (`src/components/SemanticMap.tsx`):
    - Projects embeddings to 2D in a Web Worker using `umap-js` (MIT).
    - Renders interactive HTML5 Canvas (or WebGL) scatter plot with pan/zoom, color-coding by **catalogue** (`arXiv`, `Gutenberg`, `Personal`) or category/bookshelf, hover tooltips, click-to-inspect, and 10-nearest-neighbor highlight lines.
  - **Model Comparison view** (when ≥ 2 models are installed): side-by-side top-10 ranking and latency comparison for the same query across Qwen3, Nomic, and Jina.
- **Exit criteria**:
  - `Find Similar` returns results in `< 50 ms` without calling the embedding model.
  - Semantic Map remains interactive (60 fps pan/zoom) with 5,000 plotted items across multiple catalogues.

---

### Phase 6 — Bring Your Own Model (BYOM) & Optional Local OCR Workspace
*Goal: Open-ended extensibility for custom scientific/literary models and scanned PDFs across arXiv (`1991–2007`), Project Gutenberg, and Personal libraries.*

- **Bring Your Own Model (BYOM)** (`server/embeddings/byom.ts`):
  - Users can register custom models via UI or `~/.talamasca-library/models.json` using three formats:
    1. **Local ONNX directory**: `model.onnx`, `tokenizer.json`, plus pooling/prefix/dim/normalization manifest.
    2. **Local GGUF file**: executed via the `llama.cpp` backend (CUDA / Metal / Vulkan / CPU).
    3. **OpenAI-compatible HTTP endpoint**: `baseUrl`, `modelName`, optional `apiKeyEnv` (Ollama, vLLM, HuggingFace TEI, LM Studio, or private cluster).
  - Runs an automated **validation probe** on registration (checks output dimension, finite values, L2 normalization, and stores probe vector for drift detection).
  - Supports **non-blocking background re-embedding** into a new `vectors/<custom-slug>/` namespace while keeping existing models searchable.
- **Optional Local OCR / Figure-to-Markdown Workspace**:
  - Opt-in **OCR** tab inside the detail dialog for pages flagged in `pdf_low_text_pages` (pre-2007 scanned arXiv PDFs, scanned Gutenberg editions, and personal scans).
  - Side-by-side view: rendered PDF page ↔ editable Markdown source ↔ rendered KaTeX preview.
  - Saves transcripts alongside the local PDF (`<stem>.md`) and indexes them into `content_chunks_fts` + active vector store.
  - Pluggable OCR backend (local ONNX/llama.cpp vision runtime or user-configured OpenAI-compatible vision endpoint) so base installation size stays minimal.
- **Exit criteria**:
  - Custom local ONNX/GGUF and Ollama `/v1/embeddings` models register, pass probe validation, index downloaded/personal items, and appear in the model selector.
  - OCR transcripts persist locally and become immediately searchable by keyword and meaning.

---

### Phase 7 — Evaluation Harness, Crash Resilience & Cross-Platform Releases
*Goal: Adopt `omni-macos`'s measurement-gated discipline across Linux x86_64/NVIDIA and macOS for the full `talamasca-library` multi-catalogue client.*

- **Search Quality Evaluation (`scripts/eval-search.ts`)**:
  - Curated 150–200 labeled single- and cross-catalogue queries (arXiv exact/legacy IDs, LaTeX concepts, Gutenberg titles/authors/themes, personal-note phrases, paraphrases, negative/absent queries).
  - Reports **MRR@10**, **Recall@10**, and **1-bit funnel recall vs exact fp16** (`K = 128 / 256 / 480 / 1024`) across:
    - FTS5 only
    - Qwen3 / Nomic / Jina semantic only
    - Hybrid RRF
- **Performance & Resilience Benchmarks (`scripts/bench.ts`)**:
  - Cold-cache open & first-query latency.
  - Search `p50`/`p95` while background indexing runs (CPU vs NVIDIA CUDA vs Apple Silicon CoreML/Metal).
  - `SIGKILL` recovery test: kill process mid-write during content chunking and vector appends, reopen, and verify zero corrupt records and automatic repair with no user prompt.
- **Cross-Platform CI / Release Pipeline**:
  - GitHub Actions matrix producing standalone artifacts:
    - `talamasca-library-linux-x64` (CPU + optional CUDA EP plugin archive)
    - `talamasca-library-linux-arm64`
    - `talamasca-library-darwin-arm64` (Apple Silicon)
    - `talamasca-library-darwin-x64` (Intel Mac)
  - Publish SHA-256 checksums for every release binary and model pack.
  - Unit tests (`npm test`) and production builds (`npm run build:standalone`) required on every PR.

---

### Track U — UI/UX Improvements *(cross-cutting; started on `feat/phase-5-semantic-discovery`)*
*Goal: Resolve the findings of the UX review of the 3-panel workspace (`Sidebar` / center / `ContextPanel`). Items are grouped by priority; each item ships with unit tests.*

**U-P0 — Structural**
- **U1. Container-query layout & resizable right panel**: replace viewport breakpoints (`xl:`) in the center panel with container queries; collapse categories into a filter popover when narrow; make Panel 3 resizable, persisted, and overlay below a width threshold.
- **U2. Single search + command palette**: one primary search (passage scope as a toggle); `Ctrl/⌘+K` becomes a command palette (jump to item/section/setting, run actions); `/` focuses search; right panel is for item context only.
- **U3. Reader in the center panel**: open paper/document readers as a center-panel view with a back button instead of full-screen modals.
- **U4. URL routing & persisted UI state**: deep-linkable routes (`/library/:catalogue?q=…`, `/paper/:id`, `/settings/:tab`, `/map`, `/compare`); back/refresh/bookmark safe; persist panel open/tab/width.
- **U5. First-run setup**: empty-Library setup card (Kaggle link, path entry with live validation — exists, size, first-record preview) and a sidebar warning when the snapshot is missing.

**U-P1 — Clarity & hierarchy**
- **U6. Reduce Help entry points** to a contextual `?` per settings section plus one global entry.
- **U7. Color roles**: one brand accent (purple) for primary/selected, pink as a minor highlight, a distinct red for danger.
- **U8. Typography split**: mono only for IDs/paths/code/status; sans for navigation/buttons/titles; serif for paper titles and reading.
- **U9. Library filter consolidation**: catalogues as sub-items of Library in the sidebar; secondary filters (DOI, journal, year, downloaded) in a "Filters" popover with active-count chips.
- **U10. Semantic features discoverability**: Semantic Map / Compare show a "needs a model" state and a one-click path to Settings → Embeddings.
- **U11. Visible bulk-queue tray** in the Library (drawer with count); remove the queue badge from Settings.
- **U12. Visible toasts** for actions (saved, copied, download/indexing progress), keeping the polite live region for screen readers.

**U-P2 — Polish**
- **U13. Remove redundant chrome**: drop or slim the bottom status bar to real global state; remove decorative window dots and nav sub-descriptions (subject to the aesthetic decision below).
- **U14. Contrast audit** in both themes (WCAG AA); minimum text size ≈12px; validate the light theme, which is not part of `verbose-couscous`.
- **U15. Local font**: bundle JetBrains Mono (OFL) or use the system mono stack; remove the Google Fonts CDN link to honor local-first/offline.
- **U16. Shortcut hygiene**: avoid shadowing browser shortcuts; document shortcuts in Help.
- **U17. Path-entry assistance**: inline validation and server-side directory autocomplete for snapshot and personal folder paths.
- **U18. Explicit context selection**: the context panel follows the open/selected item rather than implicit side effects.
- **U19. Mobile pass**: backdrop and focus trap for Panel 3, tested layouts at phone widths.

**Open decision**: keep the dev-terminal aesthetic as brand (mono, window dots, status bar) or use `verbose-couscous` only for palette with calmer chrome — affects U8 and U13.

---

## 5. License Compliance Summary

| Component | License | Policy |
| :--- | :--- | :--- |
| Core app (`React`, `Vite`, `Tailwind`, `Radix`, `KaTeX`, `pdfjs-dist`, `Bun`, `Vitest`) | MIT / Apache-2.0 | Always bundled |
| Document parsing (`fflate` for EPUB ZIP, sanitized Markdown/HTML libs such as `marked` / `DOMPurify`) | MIT / Apache-2.0 | Phase 3 Gutenberg & Personal readers |
| ONNX Runtime (`onnxruntime-node` / `ort`) | MIT | Core optional inference dependency |
| `llama.cpp` | MIT | Optional GGUF / CUDA / Metal / Vulkan backend |
| `umap-js` | MIT | Phase 5 Semantic Map projection |
| Project Gutenberg texts | Public domain (US) | Downloaded on demand; respect PG trademark/redistribution guidelines |
| `Qwen3-Embedding` | **Apache-2.0** | Built-in default option |
| `nomic-embed-text-v1.5` | **Apache-2.0** | Built-in default option |
| `jina-embeddings-v3` / `v5.1-omni-nano` | **CC-BY-NC-4.0** | Opt-in only; explicit non-commercial license notice before download |
| BYOM user-supplied models | User-defined | Loaded only at user request |

---

## 6. Dependency Graph & Recommended Execution Sequence

```mermaid
flowchart LR
  P1["Phase 1: Agent Surface (MCP / CLI / SKILL)"] --> P2["Phase 2: PDF Passage Indexing & Page-Jump"]
  P2 --> P3["Phase 3: talamasca-library Multi-Catalogue (arXiv + Gutenberg + Personal)"]
  P3 --> P4["Phase 4: Multi-Model Semantic Engine (.codes / .vecs)"]
  P4 --> P5["Phase 5: Find Similar, UMAP Map & Model Compare"]
  P4 --> P6["Phase 6: BYOM & Local OCR Workspace"]
  P5 --> P7["Phase 7: Eval Harness, Resilience & Releases"]
  P6 --> P7
```

1. **Phase 1 *(done)*** — Unified MCP + CLI + `SKILL.md` + Qualifier Chips on branch `feat/phase-1-agent-surface`.
2. **Phase 2 *(done)*** — Downloaded PDF Passage Indexing + Page-Jump Reader (reuses `pdfjs-dist` already shipped in the repo and establishes the FastCDC chunker & passage engine).
3. **Phase 3 (`talamasca-library`) *(done)*** — Generalize into pluggable `CatalogueProvider`s (**arXiv**, **Project Gutenberg**, **Personal Sources**), canonical `(catalogue_id, item_id)` keys, multi-catalogue UI, and EPUB/Markdown/TXT readers *before* building the vector layer.
4. **Phase 4 *(done)*** — Cross-Platform Multi-Model Semantic Engine (ONNX Runtime / `llama.cpp` + Qwen3 / Nomic / Jina selector) indexing all enabled catalogues with model-isolated `.codes`/`.vecs`.
5. **Phase 5 *(done)*** — `Find Similar`, Cross-Catalogue UMAP Semantic Map, and Model Comparison once `.vecs` exists.
6. **Phase 6 *(done)*** — BYOM (local ONNX/GGUF & OpenAI-compatible HTTP endpoints) + optional Local OCR workspace for scanned PDFs across all catalogues.
7. **Phase 7** — Single- and cross-catalogue evaluation harness, `SIGKILL` resilience benchmarks, and cross-platform `talamasca-library` release automation.
