import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { EmbeddingModelSpec } from './model-catalog.ts';

export type BackendKind = 'onnx' | 'llama-cpp' | 'http-openai' | 'mlx';
export type ComputeDevice = 'cuda' | 'coreml' | 'metal' | 'vulkan' | 'cpu';

export interface EmbeddingBackend {
  readonly id: BackendKind;
  readonly device: ComputeDevice;
  readonly model: EmbeddingModelSpec;
  readonly dims: number;
  load(signal?: AbortSignal): Promise<void>;
  embedBatch(
    texts: string[],
    kind: 'query' | 'document',
    options?: { yieldPoint?: () => Promise<void>; signal?: AbortSignal },
  ): Promise<Float32Array[]>;
  embedImages?(images: Uint8Array[]): Promise<Float32Array[]>;
  unload(): Promise<void>;
}

export interface ComputeEnvironmentInfo {
  platform: NodeJS.Platform;
  arch: string;
  selectedDevice: ComputeDevice;
  availableDevices: ComputeDevice[];
  cpuSimd: string[];
  onnxRuntimeAvailable: boolean;
  llamaServerAvailable: boolean;
  llamaServerPath: string | null;
}

export interface DetectEnvironmentOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  cacheDir?: string;
  env?: Record<string, string | undefined>;
  hasNvidia?: boolean;
  hasVulkan?: boolean;
  cpuInfo?: string;
  onnxRuntimeAvailable?: boolean;
  llamaServerPath?: string | null;
}

function detectNvidia(env: Record<string, string | undefined>): boolean {
  if (env.CUDA_VISIBLE_DEVICES === '-1' || env.CUDA_VISIBLE_DEVICES === '') {
    return false;
  }
  if (existsSync('/dev/nvidia0')) return true;
  if (env.CUDA_VISIBLE_DEVICES) return true;
  try {
    const res = spawnSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
    });
    return res.status === 0 && Boolean(res.stdout?.toString('utf8').trim());
  } catch {
    return false;
  }
}

function detectVulkan(platform: NodeJS.Platform): boolean {
  if (platform === 'linux') {
    return (
      existsSync('/usr/lib/x86_64-linux-gnu/libvulkan.so.1') ||
      existsSync('/usr/lib/aarch64-linux-gnu/libvulkan.so.1') ||
      existsSync('/usr/lib/libvulkan.so.1')
    );
  }
  return false;
}

function detectCpuSimd(
  platform: NodeJS.Platform,
  arch: string,
  override?: string,
): string[] {
  const features: string[] = [];
  if (override !== undefined || platform === 'linux') {
    let info = override ?? '';
    if (override === undefined) {
      try {
        info = readFileSync('/proc/cpuinfo', 'utf8');
      } catch {
        info = '';
      }
    }
    const lower = info.toLowerCase();
    if (lower.includes('avx512f')) features.push('avx512');
    if (lower.includes('avx2')) features.push('avx2');
    if (lower.includes('sse4_2')) features.push('sse4.2');
    if (lower.includes('asimd') || lower.includes('neon')) features.push('neon');
  }
  if (features.length === 0) {
    if (arch === 'arm64') features.push('neon');
    else if (arch === 'x64') features.push('sse4.2');
  }
  return features;
}

function detectOnnxRuntime(cacheDir?: string): boolean {
  const req = createRequire(import.meta.url);
  const pkgName = ['onnxruntime', 'node'].join('-');
  try {
    req.resolve(pkgName);
    return true;
  } catch {
    // Check optional sidecar runtime folder
  }
  if (cacheDir) {
    const sidecar = path.join(cacheDir, 'runtimes', 'onnx', 'node_modules', pkgName);
    if (existsSync(sidecar)) return true;
  }
  return false;
}

export function findLlamaServerBinary(
  cacheDir?: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (env.LLAMA_SERVER_BIN && existsSync(env.LLAMA_SERVER_BIN)) {
    return env.LLAMA_SERVER_BIN;
  }
  if (cacheDir) {
    const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    const sidecar = path.join(cacheDir, 'runtimes', 'llama-cpp', binName);
    if (existsSync(sidecar)) return sidecar;
  }
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(checker, ['llama-server'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
    });
    if (res.status === 0) {
      const firstLine = res.stdout?.toString('utf8').split(/\r?\n/)[0]?.trim();
      if (firstLine) return firstLine;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Cross-platform compute device auto-selection matching the roadmap matrix:
 * - Linux x86_64: cuda -> vulkan -> cpu
 * - Linux arm64:  cuda -> cpu
 * - macOS arm64:  coreml -> metal -> cpu
 * - macOS x86_64: cpu
 */
export function detectComputeEnvironment(
  options: DetectEnvironmentOptions = {},
): ComputeEnvironmentInfo {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;

  const hasNvidia =
    options.hasNvidia ?? (platform === 'linux' ? detectNvidia(env) : false);
  const hasVulkan = options.hasVulkan ?? detectVulkan(platform);
  const availableDevices: ComputeDevice[] = [];

  if (platform === 'linux') {
    if (hasNvidia) availableDevices.push('cuda');
    if (arch === 'x64' && hasVulkan) availableDevices.push('vulkan');
    availableDevices.push('cpu');
  } else if (platform === 'darwin') {
    if (arch === 'arm64') {
      availableDevices.push('coreml', 'metal');
    }
    availableDevices.push('cpu');
  } else {
    if (hasNvidia) availableDevices.push('cuda');
    availableDevices.push('cpu');
  }

  const selectedDevice = availableDevices[0] ?? 'cpu';
  const cpuSimd = detectCpuSimd(platform, arch, options.cpuInfo);
  const onnxRuntimeAvailable =
    options.onnxRuntimeAvailable ?? detectOnnxRuntime(options.cacheDir);
  const llamaServerPath =
    options.llamaServerPath !== undefined
      ? options.llamaServerPath
      : findLlamaServerBinary(options.cacheDir, env);

  return {
    platform,
    arch,
    selectedDevice,
    availableDevices,
    cpuSimd,
    onnxRuntimeAvailable,
    llamaServerAvailable: llamaServerPath !== null,
    llamaServerPath,
  };
}
