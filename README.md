# Talamasca Library (`talamasca-library` / `arxiv-client`)

A fast local multi-catalogue research & reading client unifying **arXiv** (`arxiv-metadata-oai-snapshot.json`, ~5.5 GB / 3.3M+ records), **Project Gutenberg** public-domain books (`pg_catalog.csv`), and **Personal Sources** (local folders of PDF, EPUB, Markdown, TXT, and HTML files).

Built with **Vite**, **React 19**, **TypeScript**, **Tailwind CSS v4**, **shadcn/ui-style Radix primitives**, **KaTeX**, and **PDF.js**. All direct runtime and dev dependencies use **MIT** or **Apache-2.0** licenses.

---

## Features

- **Instant startup on a 5.5 GB NDJSON snapshot**: Serves the **latest published articles** immediately via backward byte-offset streaming while a background worker builds a full-text SQLite FTS5 index.
- **Full-text search & faceted filtering**: Search across all fields or specifically by Title, Authors, Abstract, or arXiv ID (both modern `0704.0001` / `2612.41457` and legacy `gr-qc/9801108` / `supr-con/9609002` formats). Supports inline qualifiers with removable filter chips (`cat:cs.LG,cs.AI`, `-cat:hep-ph`, `author:"Last"`, `title:keyword`, `id:0704.0001`, `month:2026-12`, `after:2025-01`, `before:30d`, `is:downloaded`, `is:doi`, `is:journal`, `-is:...`, and `sort:oldest|newest|relevance`). Filter by category, publication month (`YYYY-MM` or `YYMM`), DOI presence, journal publication, and locally downloaded PDFs.
- **Cards & responsive Table views**: Displays rendered LaTeX math (KaTeX) in titles and abstracts, publication dates (with update date when different), version counts, clickable matched PDF passage excerpts (`Page N`), a compact burger action menu per table row, and direct links to `https://arxiv.org/abs/{id}`, `https://arxiv.org/pdf/{id}`, and DOI resolvers.
- **Categories sidebar with full-name focus**: Displays human-readable category names as the primary label with the arXiv code shown subtly below.
- **Article detail modal & embedded PDF / Markdown reader**:
  - **Split**, **Metadata**, and **PDF** layout modes inside a native `<dialog>` modal.
  - Inspecting a paper **never automatically downloads** its PDF. When a PDF is not stored locally, the reader shows a **Download** button; once downloaded, it is saved to local disk, indexed into FastCDC passages (`arxiv-passages.sqlite` using canonical `(catalogue_id, item_id)` keys), and served offline.
  - Switch between **PDF** (PDF.js canvas with phrase highlight overlays or browser **Native** `<iframe>` with `#page=N`), **Markdown** (extracted text rendered with KaTeX), and **Side-by-Side** (PDF ↔ synced page Markdown) views.
- **Google Cloud Storage (`gs://arxiv-dataset`) bulk access**:
  - Select papers in the catalogue to generate a deduplicated `gsutil -m cp -I` download script (`download-arxiv.sh`) or URI list (`arxiv-gcs-uris.txt`).
  - Ready-to-copy `gsutil` presets (list archives, download March 2020 `2003/` PDFs, download full archive) and an interactive command builder with live **JSON API** and **XML API** URLs.
  - Live **GCS Bucket Explorer** querying `https://storage.googleapis.com/storage/v1/b/arxiv-dataset/o` with folder breadcrumbs, pagination, direct HTTPS downloads, and `gsutil cp` copy buttons.
- **Multi-catalogue workspace (`Talamasca Library`)**: Switch between **All Catalogues**, **arXiv**, **Project Gutenberg**, and **Personal Library**, with `source:`, `-source:`, `format:`, and `lang:` search qualifiers.
- **Project Gutenberg & Personal Sources**: Sync `pg_catalog.csv` (or import a local CSV) and download EPUB/plain text books on demand; add local personal folders of PDF, EPUB, Markdown, TXT, and HTML files indexed privately on device with automatic pruning when files are removed.
- **Agent-native CLI, MCP & SKILL surface**: Shared 13-tool registry (`search_papers`, `get_paper`, `download_paper_pdf`, `read_paper_page`, `search_passages`, `list_catalogues`, `search_library`, `get_item`, `download_item`, `read_item_section`, `list_categories`, `semantic_status`, `catalog_status`) exposed identically via standalone `talamasca-library` binary (plus `arxiv-client` alias), stdio MCP, HTTP `POST /mcp`, private `0600` Unix socket (`<cache-dir>/arxiv.sock`), and generated `SKILL.md` (`GET /api/skill`).
- **Cross-platform multi-model semantic engine ("No Vector DB")**: User-selectable **Qwen3-Embedding-0.6B** (`Apache-2.0`, default), **Nomic Embed Text v1.5** (`Apache-2.0`), **Jina Embeddings v3** / **v5.1 Omni Nano** (`CC-BY-NC-4.0`, opt-in with explicit license acknowledgement). Auto-detects Linux CUDA/Vulkan/CPU and macOS CoreML/Metal/CPU via optional ONNX Runtime or `llama.cpp` sidecars. Stores model-isolated 1-bit binary `.codes` + fp16 `.vecs` + `slots.sqlite` keyed by canonical `(catalogue_id, item_id, chunk_key)` with positional fp16 rescoring, probe-vector compatibility checks (`cosine >= 0.999`), crash recovery, progressive Tier 1/2/3 indexing, and hybrid **Keyword / Hybrid (RRF) / Semantic** search.
- **Accessible Light / Dark / System theming**: Follows OS preference via `<meta name="color-scheme" content="light dark">` with FOUC-free persistence in `localStorage`.

---

## Technical Architecture

```text
Browser (React + Vite)
  │
  ├── /api/status, /api/categories, /api/papers, /api/papers/*, /api/index/rebuild
  │     └── Vite Node Middleware (server/vite-arxiv-plugin.ts)
  │           └── CatalogService (server/catalog-service.ts)
  │                 ├── Streaming Mode (startup / during indexing)
  │                 │     └── server/jsonl-scanner.ts
  │                 │           ├── O(log N) binary search for modern→legacy ID boundary
  │                 │           └── Backward chunk scan for latest-published-first pages
  │                 └── Indexed Mode (after background build completes)
  │                       ├── server/index-worker.mjs (Node worker_threads)
  │                       └── server/sqlite-core.mjs (Node 22 built-in node:sqlite + FTS5)
  │                             ├── .arxiv-cache/arxiv-index.sqlite
  │                             └── Exact (byte_offset, byte_length) reads from snapshot
  │
  ├── /api/pdf-status/*, /api/pdf-download/*, /api/pdf/*
  │     └── server/pdf-proxy.ts
  │           ├── Strict arXiv ID validation (SSRF / path-traversal protection)
  │           ├── Read-only local cache checks (.arxiv-cache/pdfs or ARXIV_PDF_DIR)
  │           ├── Explicit download with %PDF- signature check + atomic rename
  │           └── Strictly local-only serving on GET /api/pdf/*
  │
  └── Direct browser fetches (on demand)
        └── GCS JSON API (storage/v1/b/arxiv-dataset/o) for Live Bucket Explorer
```

### Two-Tier Local Metadata Engine
1. **Immediate Streaming (`server/jsonl-scanner.ts`)**
   - In `arxiv-metadata-oai-snapshot.json`, modern numeric IDs (`YYMM.NNNNN`, chronological up to the newest publication) appear first, followed by legacy alphabetic archive IDs (`acc-phys/...`, `astro-ph/...`, ...).
   - For large snapshots (> 4 MB), `findModernSectionEndOffset` uses binary search (~20 reads of 32 KB) to locate the exact modern→legacy byte boundary, then `scanJsonlBackwards` reads 512 KB chunks backward from that offset. Page 1 of the latest published papers typically returns in **~5 ms**.
   - Filtered scans during streaming mode are capped (`maxScanRecords: 200_000`, `maxScanMs: 2500`) and marked `partial: true` until indexing completes.
2. **Background SQLite FTS5 Index (`server/sqlite-core.mjs`, `server/index-worker.mjs`)**
   - Uses Node.js 22's built-in `node:sqlite` (`DatabaseSync`) inside a background worker thread so the UI stays responsive immediately.
   - Scans raw UTF-8 `Buffer` chunks (never character lengths) to record exact `(byte_offset, byte_length)` pointers for every JSON line—preserving multi-byte UTF-8 authors and abstracts.
   - Stores only lightweight metadata + pointers + a contentless FTS5 table (`papers_fts`, `tokenize='unicode61 remove_diacritics 2'`) in `.arxiv-cache/arxiv-index.sqlite`, hydrating full JSON records on demand via `fs.promises.open` + `handle.read`.
   - Builds an index on `published_at DESC, id DESC` (derived from `versions[0].created`, falling back to `update_date`) and pre-aggregates `category_counts`.
   - User search terms are double-quoted token-by-token (`sanitizeFtsQuery`) so punctuation in queries like `hep-ph`, `d-wave`, `0704.0001`, or `gr-qc/9801108` never causes FTS5 syntax errors.
   - Index validity is checked against `source_size`, `source_mtime_ms`, and `SCHEMA_VERSION` (currently `'3'`). Writes happen to a `.tmp` file and atomically rename into place.

### Local-First On-Demand PDF Pipeline (`server/pdf-proxy.ts`)
- Every requested ID is validated by `isValidArxivId` (strict regex for modern and legacy formats; rejects `..`, backslashes, null bytes, and arbitrary URLs).
- **Inspecting an article** only calls `GET /api/pdf-status/*` (filesystem check only—no network traffic).
- **Clicking Download** calls `POST /api/pdf-download/*`, fetches from allowlisted upstream URLs (`https://arxiv.org/pdf/...` and `https://storage.googleapis.com/arxiv-dataset/arxiv/...`), verifies the `%PDF-` header (or `application/pdf` content type), and atomically writes the file to:
  ```text
  <ARXIV_PDF_DIR>/arxiv/<archive>/pdf/<yymm>/<fileStem><version>.pdf
  ```
- **Rendering the PDF** calls `GET /api/pdf/*`, which reads strictly from local disk (returning HTTP `404` if not yet downloaded). If you already mirrored PDFs locally with `gsutil`, point `ARXIV_PDF_DIR` at that folder to read them offline immediately.

### GCS Bulk Utilities (`server/gcs-utils.ts`)
- Pure TypeScript module (zero Node imports, shared across server and client) that maps modern (`YYMM.NNNNN` → `arxiv/arxiv/pdf/YYMM/YYMM.NNNNNvN.pdf`) and legacy (`gr-qc/9801108` → `arxiv/gr-qc/pdf/9801/gr-qc9801108vN.pdf`) IDs to `gs://arxiv-dataset`, HTTPS, JSON API, XML API, and shell-escaped `gsutil` commands.

### Frontend & Accessibility
- **LaTeX math (`src/lib/math.ts`, `src/components/MathText.tsx`)**: Parses `$...$` and `$$...$$` safely into typed segments (leaving escaped `\$` as literal text and rendering only math segments through KaTeX with `trust: false`).
- **Modern Web standards**: Native `<dialog>` modal with `closedby="any"` (+ pointer fallback) and `overscroll-behavior: contain`; `<meta name="color-scheme">` theme mapping via CSS `:has()` and `light-dark()`; sticky `@container` responsive table that stacks into cards on narrow viewports; semantic landmarks, skip link, `:focus-visible` outlines, and centralized `aria-live="polite"` announcements.

---

## API Endpoints

Served by `server/vite-arxiv-plugin.ts` during both `npm run dev` and `npm run preview`:

| Method & Path | Description |
| :--- | :--- |
| `GET /api/status` | Index mode (`streaming`, `indexing`, `indexed`), progress, file size, error state. |
| `GET /api/categories?limit=50` | Top categories with counts (or fallback list while indexing). |
| `GET /api/papers` | Paginated search/filter. Query params: `q`, `field`, `category`, `excludeCategory`, `author`, `title`, `yearMonth` (`YYYY-MM` or `YYMM`), `publishedAfter`, `publishedBefore`, `hasDoi`, `noDoi`, `hasJournal`, `noJournal`, `downloadedOnly`, `sort` (`newest`, `oldest`, `relevance`, `id_asc`, `id_desc`), `page`, `pageSize`, `offset`. |
| `GET /api/papers/<id>` | Fetch full metadata JSON for a single paper (supports legacy IDs containing `/`, e.g. `gr-qc/9801108`). |
| `GET /api/pdf-status/<id>?version=vN` | Read-only check whether a PDF version exists in local storage. |
| `POST /api/pdf-download/<id>?source=auto\|arxiv\|gcs&version=vN` | Explicitly downloads a PDF and stores it locally. |
| `GET /api/pdf/<id>?version=vN` | Streams a **locally stored** PDF inline (`404` if not downloaded). |
| `GET /api/passages?q=...&catalogue=arxiv&paperId=<id>&limit=20&offset=0` | Full-text search across FastCDC-indexed passages inside downloaded PDFs (canonical `(catalogue_id, item_id)` schema). |
| `GET /api/passages/status` | Reports indexed file count, chunk/occurrence counts, low-text pages, and active queue. |
| `POST /api/passages/scan` | Scans `ARXIV_PDF_DIR` and enqueues unindexed local PDFs asynchronously (`202`). |
| `GET /api/passages/markdown/<id>?version=vN&catalogue=arxiv` | Returns extracted per-page Markdown and full Markdown for a locally downloaded PDF (indexes on demand if missing; `404` if not downloaded). |
| `POST /api/index/rebuild` | Terminates any running worker and rebuilds the SQLite FTS5 index. |
| `GET /api/catalogues` | Lists all catalogues (`arxiv`, `gutenberg`, `personal`) with item counts and status. |
| `GET /api/catalogues/<id>/facets?limit=40` | Returns top facets (arXiv categories, Gutenberg bookshelves, or personal formats). |
| `GET /api/items?q=...&source=...&format=...&lang=...&searchMode=keyword\|semantic\|hybrid` | Unified federated search across one or all catalogues with canonical `matchedPassages` and optional semantic/hybrid RRF ranking. |
| `GET /api/semantic/status` | Reports detected compute device (CUDA/CoreML/Metal/Vulkan/CPU), runtime availability, active model/dims, vector counts, and indexing status. |
| `GET /api/semantic/models` | Lists built-in Qwen3, Nomic, and Jina models with license badges, download states, and per-model vector counts. |
| `POST /api/semantic/models/<slug>/download` | Starts resumable model download (`202`; pass `?wait=true` to await `200`). Requires `acceptNonCommercialLicense: true` for `CC-BY-NC-4.0` models. |
| `POST /api/semantic/models/<slug>/cancel` | Cancels an in-flight model download. |
| `POST /api/semantic/settings` | Switches active model, Matryoshka dimension (`activeDims`), or preferred backend (`auto`, `onnx`, `llama-cpp`). |
| `POST /api/semantic/index`, `/pause`, `/cancel` | Starts, pauses/resumes, or cancels progressive Tier 1 (`downloaded`), Tier 2 (`slice`), or Tier 3 (`archive`) semantic indexing. |
| `GET /api/items/<catalogue>/<id>/content?version=...` | Returns extracted Markdown sections/pages for a locally available item (`404` if not downloaded). |
| `GET /api/items/personal/<id>/raw` | Streams a local personal file inline with strict directory-containment checks. |
| `POST /api/items/<catalogue>/<id>/download?format=epub\|txt` | Explicit on-demand download for arXiv PDFs or Gutenberg EPUB/TXT books. |
| `POST /api/gutenberg/sync` | Imports local `{ localCsvPath }` or downloads official `pg_catalog.csv`. |
| `GET/POST /api/personal/sources`, `DELETE /api/personal/sources/<id>`, `POST /api/personal/scan` | Manage and incrementally scan local personal document folders. |
| `POST /mcp` | JSON-RPC 2.0 MCP endpoint exposing all 13 agent tools (`202` for notifications). |
| `GET /api/skill` | Returns generated `SKILL.md` documentation for AI agents. |

---

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ARXIV_METADATA_PATH` | `./arxiv-metadata-oai-snapshot.json` | Path to the local OAI JSONL metadata snapshot. |
| `ARXIV_CACHE_DIR` / `TALAMASCA_CACHE_DIR` | `./.arxiv-cache` | Directory for the SQLite indexes, downloaded PDFs/books, models, and vector stores. |
| `ARXIV_PDF_DIR` | `<ARXIV_CACHE_DIR>/pdfs` | Local directory for storing and reading downloaded PDFs (also compatible with `gsutil` mirrors). |

---

## Project Structure

```text
arxiv-client/
├── arxiv-metadata-oai-snapshot.json   # Local dataset (gitignored, never modified)
├── .arxiv-cache/                      # Generated SQLite index & local PDFs (gitignored)
├── server/
│   ├── types.ts                       # Shared TypeScript interfaces
│   ├── gcs-utils.ts                   # Pure arXiv ID, GCS URL & gsutil command helpers
│   ├── query-parser.ts                # Inline search qualifier parser & merger
│   ├── jsonl-scanner.ts               # Streaming reader & O(log N) backward latest-first scan
│   ├── sqlite-core.mjs                # node:sqlite / bun:sqlite FTS5 builder & query engine
│   ├── sqlite-core.d.mts              # TypeScript declarations for sqlite-core.mjs
│   ├── index-worker.mjs               # Background worker thread for indexing
│   ├── catalog-service.ts             # Coordinates streaming mode, worker & indexed reader
│   ├── pdf-proxy.ts                   # ID validation, local PDF store & on-demand fetcher
│   ├── pdf-reader-server.ts           # Lazy PDF.js single-page & full-doc extractor
│   ├── chunker.ts                     # FastCDC content-defined chunker & Markdown formatter
│   ├── passage-store.ts               # Canonical (catalogue_id, item_id) SQLite FTS5 store
│   ├── pdf-indexer.ts                 # Cooperative async PDF passage indexing queue
│   ├── agent-tools.ts                 # Unified 13-tool registry & JSON-schema validator
│   ├── embeddings/                    # Phase 4 cross-platform semantic engine (.codes/.vecs, RRF, ONNX/llama.cpp)
│   ├── agent-skill.ts                 # Dynamic SKILL.md renderer
│   ├── mcp-server.ts                  # JSON-RPC 2.0 MCP handler & stdio transport
│   ├── cli-client.ts                  # Schema-driven CLI parser, help & HTTP/Unix MCP client
│   ├── vite-arxiv-plugin.ts           # Vite dev/preview API middleware (+ /mcp, /api/skill)
│   ├── standalone-handler.ts          # Runtime-agnostic fetch handler & CLI parser
│   ├── bun-entry.ts                   # Standalone Bun server, Unix socket, CLI & MCP entry
│   └── __tests__/                     # Server unit tests (Node environment)
├── scripts/
│   └── generate-embedded-assets.mjs   # Generates static Bun file-import manifest from dist/
├── src/
│   ├── components/
│   │   ├── ui/                        # shadcn/ui-style Radix primitives
│   │   ├── Header.tsx                 # Nav, index status indicator & theme selector
│   │   ├── FilterBar.tsx              # Search, field, sort, month, DOI/journal filters
│   │   ├── CategorySidebar.tsx        # Top arXiv categories sidebar
│   │   ├── PaperCard.tsx              # Card result item
│   │   ├── PaperTable.tsx             # Sticky responsive table view
│   │   ├── PaperDetailDialog.tsx      # Native <dialog> modal (Split / Metadata / PDF)
│   │   ├── PdfReader.tsx              # Local-first PDF.js & native iframe reader
│   │   ├── BulkAccessPanel.tsx        # Selected queue, gsutil builder & GCS explorer
│   │   ├── PaginationBar.tsx          # Pagination & query timing bar
│   │   └── MathText.tsx               # Safe KaTeX inline/display renderer
│   ├── lib/                           # API client, math parser, theme & formatting utils
│   ├── test/setup.ts                  # Vitest jsdom setup & dialog/canvas polyfills
│   ├── __tests__/                     # Client unit tests (jsdom environment)
│   ├── App.tsx
│   ├── index.css                      # Tailwind v4 tokens, light-dark() & table styles
│   └── main.tsx
├── vite.config.ts                     # Vite + Vitest split client/server projects config
└── package.json
```

---

## How to Run

### Prerequisites
- **Node.js `>= 22.18`** (required for built-in `node:sqlite` with FTS5 support).
- **npm `>= 10`**.
- Local copy of **`arxiv-metadata-oai-snapshot.json`** placed in the project root (or referenced via `ARXIV_METADATA_PATH`).

### Install & Start Development Server
```bash
npm install
npm run dev
```

Open the URL printed by Vite (typically `http://localhost:5173`). On first launch, the catalogue renders the latest published articles right away in streaming mode while building `.arxiv-cache/arxiv-index.sqlite` in the background. Once indexing completes, full-text search, category counts, and sorting upgrade automatically.

### Optional: Use an Existing `gsutil` PDF Mirror
```bash
# List archives in the public bucket
gsutil ls gs://arxiv-dataset/arxiv/

# Download PDFs from March 2020
gsutil -m cp -r gs://arxiv-dataset/arxiv/arxiv/pdf/2003/ ./a_local_directory/

# Download all source files (1.1TB+)
gsutil -m cp -r gs://arxiv-dataset/arxiv/ ./a_local_directory/
```

Point the client at your downloaded directory so the embedded reader uses those PDFs immediately:
```bash
ARXIV_PDF_DIR=./a_local_directory npm run dev
```

### Run Unit Tests
```bash
# Run client (jsdom) and server (node) test suites
npm test

# Watch mode
npm run test:watch
```

### Production Build & Preview
```bash
npm run build
npm run preview
```

> `npm run preview` attaches the same `/api/*` Vite middleware as `npm run dev`, so the production build runs locally with full catalogue, indexing, and local PDF functionality.

### Standalone Single-File Executable (Bun)
Build a self-contained binary with all frontend assets (JS, CSS, KaTeX fonts, PDF.js worker) embedded directly inside the executable—no Node.js, npm, or Vite required to run it:

```bash
# Build dist/, generate embedded assets manifest, and compile binary
npm run build:standalone

# Run the standalone executable (binds an ephemeral localhost port and opens your browser)
./dist-bin/arxiv-client
```

Options:
```bash
./dist-bin/arxiv-client \
  --metadata ./arxiv-metadata-oai-snapshot.json \
  --cache-dir ./.arxiv-cache \
  --pdf-dir ./a_local_directory \
  --port 4173 \
  --app          # Launch Chrome/Chromium/Edge in app-window mode
  --no-open      # Do not auto-open browser
  --no-index     # Streaming only (skip background SQLite FTS5 indexing)
```

In standalone mode, the server uses Bun's built-in `bun:sqlite` with cooperative in-process indexing (yielding between batches so queries remain responsive), binds a private `0600` Unix domain socket at `<cache-dir>/arxiv.sock` (on macOS/Linux), and falls back automatically to checking the executable's directory for `arxiv-metadata-oai-snapshot.json` if not found in the current working directory.

#### Agent CLI & MCP Modes
```bash
# Search with inline qualifiers and structured JSON output
./dist-bin/arxiv-client search "cat:cs.LG -cat:hep-ph sort:oldest" --limit 5 --json

# Inspect metadata, download explicitly, and extract page text locally
./dist-bin/arxiv-client get 0704.0001
./dist-bin/arxiv-client download 0704.0001 --source arxiv
./dist-bin/arxiv-client read 0704.0001 --page 1 --json

# List tools or print generated agent SKILL.md
./dist-bin/arxiv-client tools --json
./dist-bin/arxiv-client skill

# Call a running server via HTTP /mcp or Unix socket
./dist-bin/talamasca-library semantic --json
./dist-bin/arxiv-client status --url http://127.0.0.1:4173 --json
./dist-bin/arxiv-client status --socket ./.arxiv-cache/arxiv.sock --json

# Run as a stdio MCP server (automatically proxies through live arxiv.sock if present)
./dist-bin/arxiv-client mcp
```

---

## References
- GCS Bucket (HTTP): https://storage.googleapis.com/arxiv-dataset
- GCS JSON API Docs: https://cloud.google.com/storage/docs/json_api/v1/buckets
- GCS XML API Docs: https://cloud.google.com/storage/docs/xml-api/reference-methods
- `gsutil` Documentation: https://cloud.google.com/storage/docs/gsutil
