import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmbeddingsPanel } from '@/components/EmbeddingsPanel';

const MOCK_STATUS = {
  environment: {
    platform: 'linux',
    arch: 'x64',
    selectedDevice: 'cuda',
    availableDevices: ['cuda', 'vulkan', 'cpu'],
    cpuSimd: ['avx512', 'avx2'],
    onnxRuntimeAvailable: false,
    llamaServerAvailable: false,
    llamaServerPath: null,
  },
  settings: {
    activeModelSlug: 'qwen3-embedding-0.6b',
    activeDims: 512,
    preferredBackend: 'auto',
  },
  activeModelInstalled: false,
  activeVectorStats: null,
  indexing: {
    state: 'idle',
    tier: null,
    modelSlug: null,
    processed: 0,
    embedded: 0,
    skipped: 0,
    totalEstimate: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  },
};

const MOCK_MODELS = [
  {
    slug: 'qwen3-embedding-0.6b',
    name: 'Qwen3-Embedding-0.6B',
    family: 'qwen3',
    description: 'Recommended default.',
    license: 'Apache-2.0',
    requiresLicenseAck: false,
    licenseNote: '',
    nativeDims: 1024,
    defaultDims: 512,
    supportedDims: [256, 512, 1024],
    maxTokens: 32768,
    pooling: 'last_token',
    modality: 'text',
    queryPrefix: '',
    documentPrefix: '',
    recommended: true,
    artifacts: [
      { format: 'onnx', totalSizeBytes: 640_000_000, files: [] },
      { format: 'gguf', totalSizeBytes: 639_000_000, files: [] },
    ],
    installed: false,
    installedFormat: null,
    downloadState: {
      slug: 'qwen3-embedding-0.6b',
      status: 'idle',
      format: 'onnx',
      bytesDownloaded: 0,
      totalBytes: 640_000_000,
      percent: 0,
      currentFile: null,
      error: null,
    },
    vectorStats: null,
  },
  {
    slug: 'jina-embeddings-v3',
    name: 'Jina Embeddings v3',
    family: 'jina',
    description: 'Multilingual text model.',
    license: 'CC-BY-NC-4.0',
    requiresLicenseAck: true,
    licenseNote: 'Non-commercial.',
    nativeDims: 1024,
    defaultDims: 512,
    supportedDims: [256, 512, 1024],
    maxTokens: 8192,
    pooling: 'mean',
    modality: 'text',
    queryPrefix: '',
    documentPrefix: '',
    artifacts: [{ format: 'onnx', totalSizeBytes: 587_000_000, files: [] }],
    installed: false,
    installedFormat: null,
    downloadState: {
      slug: 'jina-embeddings-v3',
      status: 'idle',
      format: 'onnx',
      bytesDownloaded: 0,
      totalBytes: 587_000_000,
      percent: 0,
      currentFile: null,
      error: null,
    },
    vectorStats: null,
  },
];

describe('EmbeddingsPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders compute runtime, model cards, enforces CC-BY-NC-4.0 ack, and starts indexing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/semantic/status') {
        return new Response(JSON.stringify(MOCK_STATUS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/semantic/models') {
        return new Response(JSON.stringify({ models: MOCK_MODELS }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/semantic/models/jina-embeddings-v3/download') {
        return new Response(JSON.stringify({ status: MOCK_STATUS }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/semantic/index') {
        return new Response(JSON.stringify({ ...MOCK_STATUS.indexing, state: 'running', tier: 'downloaded' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });

    const user = userEvent.setup();
    render(<EmbeddingsPanel onNotify={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Qwen3-Embedding-0.6B')).toBeInTheDocument();
      expect(screen.getByText('Jina Embeddings v3')).toBeInTheDocument();
    });

    const downloadButtons = screen.getAllByRole('button', { name: /Download ONNX/i });
    // Qwen3 (Apache-2.0) enabled, Jina (CC-BY-NC-4.0) disabled until checkbox checked
    expect(downloadButtons[0]).toBeEnabled();
    expect(downloadButtons[1]).toBeDisabled();

    await user.click(screen.getByLabelText(/I acknowledge this model uses the non-commercial/i));
    expect(downloadButtons[1]).toBeEnabled();
    await user.click(downloadButtons[1]);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/models/jina-embeddings-v3/download',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    await user.click(screen.getByRole('button', { name: /Index Local Passages/i }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/index',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    // Artifact format selector (ONNX/GGUF) and active model Matryoshka dims selector
    const formatSelect = screen.getByLabelText('Artifact format for Qwen3-Embedding-0.6B');
    await user.selectOptions(formatSelect, 'gguf');
    expect(screen.getByRole('button', { name: /Download GGUF/i })).toBeInTheDocument();

    const dimsSelect = screen.getByLabelText('Matryoshka dimensions for Qwen3-Embedding-0.6B');
    await user.selectOptions(dimsSelect, '1024');
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/settings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ activeDims: 1024 }),
        }),
      );
    });
  });

  it('shows Cancel button while downloading and triggers cancel endpoint', async () => {
    const downloadingModels = [
      {
        ...MOCK_MODELS[0],
        downloadState: {
          ...MOCK_MODELS[0].downloadState,
          status: 'downloading',
          percent: 42,
          currentFile: 'model_quantized.onnx',
        },
      },
    ];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/semantic/status') {
        return new Response(JSON.stringify(MOCK_STATUS), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === '/api/semantic/models') {
        return new Response(JSON.stringify({ models: downloadingModels }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === '/api/semantic/models/qwen3-embedding-0.6b/cancel') {
        return new Response(JSON.stringify({ cancelled: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200 });
    });

    const user = userEvent.setup();
    render(<EmbeddingsPanel onNotify={vi.fn()} />);

    const cancelBtn = await screen.findByRole('button', {
      name: /Cancel download for Qwen3-Embedding-0.6B/i,
    });
    await user.click(cancelBtn);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/models/qwen3-embedding-0.6b/cancel',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  it('registers a custom HTTP BYOM model and allows removing custom models', async () => {
    const customModel = {
      ...MOCK_MODELS[0],
      slug: 'ollama-bge-m3',
      name: 'Ollama BGE-M3',
      family: 'custom',
      license: 'Custom',
      recommended: false,
      isCustom: true,
      byomSource: {
        kind: 'http-openai',
        baseUrl: 'http://localhost:11434/v1',
        modelName: 'bge-m3',
      },
      installed: true,
      installedFormat: 'http-openai',
      artifacts: [],
    };
    let currentModels: unknown[] = [...MOCK_MODELS];

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/semantic/status') {
        return new Response(JSON.stringify(MOCK_STATUS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/semantic/models') {
        return new Response(JSON.stringify({ models: currentModels }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/semantic/models/custom' && init?.method === 'POST') {
        currentModels = [...MOCK_MODELS, customModel];
        return new Response(
          JSON.stringify({
            model: customModel,
            probe: { ok: true, detectedDims: 1024, l2Norm: 1.0, latencyMs: 12 },
            status: MOCK_STATUS,
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === '/api/semantic/models/custom/ollama-bge-m3' && init?.method === 'DELETE') {
        currentModels = [...MOCK_MODELS];
        return new Response(
          JSON.stringify({ removed: true, status: MOCK_STATUS }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const user = userEvent.setup();
    render(<EmbeddingsPanel onNotify={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Qwen3-Embedding-0.6B')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Add Custom Model/i }));
    await user.type(screen.getByLabelText(/Slug \(unique ID\)/i), 'ollama-bge-m3');
    await user.type(screen.getByLabelText(/Display Name/i), 'Ollama BGE-M3');
    await user.type(screen.getByLabelText(/Remote Model Name/i), 'bge-m3');
    await user.click(screen.getByRole('button', { name: /Probe & Register Model/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/models/custom',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.getByText('Ollama BGE-M3')).toBeInTheDocument();
      expect(screen.getByText('Custom (BYOM)')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Remove custom model Ollama BGE-M3/i }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/semantic/models/custom/ollama-bge-m3',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });
});
