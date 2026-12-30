import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { detectComputeEnvironment } from '../embeddings/backend.ts';
import { LlamaCppBackend } from '../embeddings/llama-cpp-backend.ts';
import { getModelSpec } from '../embeddings/model-catalog.ts';
import {
  OnnxEmbeddingBackend,
  poolHiddenStates,
  resolveOrtExecutionProviders,
  type OrtModuleLike,
} from '../embeddings/onnx-backend.ts';
import { Tokenizer } from '../embeddings/tokenizer.ts';

describe('cross-platform runtime backends (ONNX + llama.cpp)', () => {
  it('selects optimal compute device across Linux x86_64/NVIDIA/arm64 and macOS', () => {
    const linuxNvidia = detectComputeEnvironment({
      platform: 'linux',
      arch: 'x64',
      hasNvidia: true,
      hasVulkan: true,
      cpuInfo: 'flags : avx2 avx512f',
      onnxRuntimeAvailable: true,
      llamaServerPath: '/usr/bin/llama-server',
    });
    expect(linuxNvidia.selectedDevice).toBe('cuda');
    expect(linuxNvidia.availableDevices).toEqual(['cuda', 'vulkan', 'cpu']);
    expect(linuxNvidia.cpuSimd).toContain('avx512');
    expect(resolveOrtExecutionProviders('cuda')).toEqual(['cuda', 'cpu']);

    const linuxCpu = detectComputeEnvironment({
      platform: 'linux',
      arch: 'x64',
      hasNvidia: false,
      hasVulkan: false,
      cpuInfo: 'flags : avx2 sse4_2',
      onnxRuntimeAvailable: false,
      llamaServerPath: null,
    });
    expect(linuxCpu.selectedDevice).toBe('cpu');

    const macArm = detectComputeEnvironment({
      platform: 'darwin',
      arch: 'arm64',
      hasNvidia: false,
      hasVulkan: false,
      onnxRuntimeAvailable: true,
      llamaServerPath: null,
    });
    expect(macArm.selectedDevice).toBe('coreml');
    expect(macArm.availableDevices).toEqual(['coreml', 'metal', 'cpu']);
    expect(resolveOrtExecutionProviders('coreml')).toEqual(['coreml', 'cpu']);

    const macIntel = detectComputeEnvironment({
      platform: 'darwin',
      arch: 'x64',
      hasNvidia: false,
      hasVulkan: false,
      onnxRuntimeAvailable: false,
      llamaServerPath: null,
    });
    expect(macIntel.selectedDevice).toBe('cpu');
  });

  it('pools hidden states accurately (mean, last_token, cls) and runs ONNX mock', async () => {
    // 1 batch, 3 seqLen, 2 hiddenSize; token 2 is padding (mask=0)
    const hidden = Float32Array.from([
      1, 0, // t=0 (CLS)
      3, 4, // t=1 (last valid token)
      99, 99, // t=2 (PAD)
    ]);
    const mask = BigInt64Array.from([1n, 1n, 0n]);

    const mean = poolHiddenStates(hidden, 1, 3, 2, mask, 'mean')[0];
    expect(Array.from(mean)).toEqual([2, 2]);

    const last = poolHiddenStates(hidden, 1, 3, 2, mask, 'last_token')[0];
    expect(Array.from(last)).toEqual([3, 4]);

    const cls = poolHiddenStates(hidden, 1, 3, 2, mask, 'cls')[0];
    expect(Array.from(cls)).toEqual([1, 0]);

    const mockOrt: OrtModuleLike = {
      Tensor: class {
        constructor(
          public type: string,
          public data: Float32Array | BigInt64Array,
          public dims: number[],
        ) {}
      },
      InferenceSession: {
        create: vi.fn(async () => ({
          inputNames: ['input_ids', 'attention_mask'],
          outputNames: ['last_hidden_state'],
          run: vi.fn(async () => ({
            last_hidden_state: {
              data: Float32Array.from([3, 4, 100, 3, 4, 100]),
              dims: [1, 2, 3],
            },
          })),
          release: vi.fn(async () => {}),
        })),
      },
    };
    const tok = Tokenizer.fromJson({
      model: { type: 'WordPiece', vocab: { '[PAD]': 0, '[CLS]': 1, '[SEP]': 2, '[UNK]': 3, test: 4 } },
    });
    const spec = getModelSpec('nomic-embed-text-v1.5')!;
    const backend = new OnnxEmbeddingBackend({
      model: spec,
      modelDir: '/tmp/unused',
      device: 'cpu',
      dims: 2,
      ortModule: mockOrt,
      tokenizer: tok,
    });

    const vecs = await backend.embedBatch(['test'], 'query');
    expect(vecs.length).toBe(1);
    expect(vecs[0].length).toBe(2);
    expect(Math.abs(vecs[0][0] - 0.6)).toBeLessThan(1e-5);
    expect(Math.abs(vecs[0][1] - 0.8)).toBeLessThan(1e-5);
    await backend.unload();
  });

  it('calls llama-server /v1/embeddings and sorts results by index', async () => {
    const spec = getModelSpec('qwen3-embedding-0.6b')!;
    const fakeFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      expect(body.input[0]).toContain('Instruct:');
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 3, 4, 99] },
            { index: 0, embedding: [3, 0, 4, 99] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const backend = new LlamaCppBackend({
      model: spec,
      device: 'cuda',
      dims: 2,
      baseUrl: 'http://127.0.0.1:9999',
      fetchImpl: fakeFetch as unknown as typeof fetch,
    });

    const vecs = await backend.embedBatch(['a', 'b'], 'query');
    expect(vecs.length).toBe(2);
    expect(Math.abs(vecs[0][0] - 1)).toBeLessThan(1e-5);
    expect(Math.abs(vecs[1][1] - 1)).toBeLessThan(1e-5);
    await backend.unload();
  });

  it('fails fast when spawned llama-server exits immediately on startup', async () => {
    const spec = getModelSpec('qwen3-embedding-0.6b')!;
    const mockSpawn = vi.fn(() => {
      const emitter = new EventEmitter() as unknown as ReturnType<typeof import('node:child_process').spawn>;
      emitter.kill = vi.fn(() => true);
      setTimeout(() => {
        emitter.emit('exit', 1, null);
      }, 10);
      return emitter;
    });
    const failingFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });

    const backend = new LlamaCppBackend({
      model: spec,
      ggufPath: '/tmp/fake.gguf',
      device: 'cpu',
      binaryPath: '/usr/bin/llama-server',
      spawnImpl: mockSpawn as unknown as typeof import('node:child_process').spawn,
      fetchImpl: failingFetch as unknown as typeof fetch,
    });

    const start = Date.now();
    await expect(backend.load()).rejects.toThrow(/exited prematurely/i);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
