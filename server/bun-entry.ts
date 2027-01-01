import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { CatalogService } from './catalog-service.ts';
import { LibraryHub } from './catalogues/library-hub.ts';
import { EMBEDDED_ASSETS } from './embedded-assets.generated.ts';
import { findAgentTool } from './agent-tools.ts';
import {
  callMcpOverTransport,
  getCliHelpText,
  runAgentCli,
} from './cli-client.ts';
import { handleMcpMessage, runStdioMcpServer } from './mcp-server.ts';
import { renderSkillMarkdown } from './agent-skill.ts';
import {
  createStandaloneFetchHandler,
  getBrowserOpenCandidates,
  getHelpText,
  parseCliArgs,
} from './standalone-handler.ts';

declare const Bun: {
  file: (pathOrRef: string) => Blob & { exists: () => Promise<boolean> };
  serve: (options: {
    hostname?: string;
    port?: number;
    unix?: string;
    fetch: (request: Request) => Promise<Response> | Response;
  }) => {
    hostname?: string;
    port?: number;
    stop: (closeActiveConnections?: boolean) => void;
  };
};

function tryOpenBrowser(url: string, appMode: boolean): void {
  const candidates = getBrowserOpenCandidates(url, process.platform, appMode);
  const tryAt = (idx: number) => {
    if (idx >= candidates.length) return;
    const { cmd, args } = candidates[idx];
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', () => tryAt(idx + 1));
      child.unref();
    } catch {
      tryAt(idx + 1);
    }
  };
  tryAt(0);
}

const rawArgs = process.argv.slice(2);
const firstArg = rawArgs[0];

async function runCliOrMcp(): Promise<boolean> {
  if (!firstArg || firstArg === 'serve' || firstArg.startsWith('-')) {
    return false;
  }

  if (firstArg === 'skill') {
    process.stdout.write(`${renderSkillMarkdown()}\n`);
    process.exit(0);
  }

  if (firstArg === 'mcp') {
    let opts;
    try {
      opts = parseCliArgs(rawArgs.slice(1), {
        cwd: process.cwd(),
        execDir: path.dirname(process.execPath),
      });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    const socketPath = path.join(opts.cacheDir, 'arxiv.sock');
    const useLiveSocket = process.platform !== 'win32' && existsSync(socketPath);

    let localService: CatalogService | null = null;
    let localHub: LibraryHub | null = null;
    const getLocalContext = () => {
      if (!localService) {
        localService = new CatalogService({
          metadataPath: opts.metadataPath,
          cacheDir: opts.cacheDir,
          localPdfDir: opts.localPdfDir,
          autoIndex: false,
          useWorker: false,
        });
        localHub = new LibraryHub({ service: localService });
      }
      return { service: localService, hub: localHub! };
    };

    await runStdioMcpServer(async (payload) => {
      if (useLiveSocket && payload && typeof payload === 'object') {
        const req = payload as {
          method?: string;
          params?: Record<string, unknown>;
          id?: string | number | null;
        };
        if (typeof req.method === 'string') {
          try {
            return await callMcpOverTransport({
              socketPath,
              method: req.method,
              params: req.params,
              id: req.id,
            });
          } catch {
            // Fall through to direct local service if socket is stale
          }
        }
      }
      const local = getLocalContext();
      return handleMcpMessage(payload, {
        service: local.service,
        hub: local.hub,
        localPdfDir: opts.localPdfDir,
      });
    });

    localHub?.dispose();
    await localService?.dispose();
    process.exit(0);
  }

  const exitCode = await runAgentCli(rawArgs, {
    callTool: async (toolName, args, meta) => {
      const baseOpts = parseCliArgs(
        [
          ...(meta.metadataPath ? ['--metadata', meta.metadataPath] : []),
          ...(meta.cacheDir ? ['--cache-dir', meta.cacheDir] : []),
          ...(meta.pdfDir ? ['--pdf-dir', meta.pdfDir] : []),
        ],
        {
          cwd: process.cwd(),
          execDir: path.dirname(process.execPath),
        },
      );
      const socketPath =
        meta.socketPath ?? path.join(baseOpts.cacheDir, 'arxiv.sock');

      if (meta.url || (process.platform !== 'win32' && existsSync(socketPath))) {
        try {
          const rpc = await callMcpOverTransport({
            url: meta.url,
            socketPath: meta.url ? undefined : socketPath,
            method: 'tools/call',
            params: { name: toolName, arguments: args },
            id: 1,
          });
          if (!rpc) {
            throw new Error('Empty MCP response from server.');
          }
          if (rpc.error) {
            return {
              text: rpc.error.message,
              structuredContent: { error: rpc.error.message },
              isError: true,
            };
          }
          const res = rpc.result as {
            content?: Array<{ text?: string }>;
            structuredContent?: Record<string, unknown>;
            isError?: boolean;
          };
          return {
            text: res.content?.[0]?.text ?? '',
            structuredContent: res.structuredContent ?? {},
            isError: res.isError,
          };
        } catch (err) {
          if (meta.url) {
            throw err;
          }
          // Fall through to direct local access if socket is stale
        }
      }

      const localService = new CatalogService({
        metadataPath: baseOpts.metadataPath,
        cacheDir: baseOpts.cacheDir,
        localPdfDir: baseOpts.localPdfDir,
        autoIndex: false,
        useWorker: false,
      });
      const localHub = new LibraryHub({ service: localService });
      try {
        const tool = findAgentTool(toolName)!;
        const result = await tool.execute(args, {
          service: localService,
          hub: localHub,
          localPdfDir: baseOpts.localPdfDir,
        });
        if (toolName === 'download_paper_pdf' && !result.isError) {
          await localService.waitForPassageIndexer();
        }
        return result;
      } finally {
        localHub.dispose();
        await localService.dispose();
      }
    },
  });
  process.exit(exitCode);
}

await runCliOrMcp();

const serveArgs = firstArg === 'serve' ? rawArgs.slice(1) : rawArgs;
let opts;
try {
  opts = parseCliArgs(serveArgs, {
    cwd: process.cwd(),
    execDir: path.dirname(process.execPath),
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  console.error(getHelpText());
  process.exit(1);
}

if (opts.showHelp) {
  console.log(`${getHelpText()}\n\n${getCliHelpText()}`);
  process.exit(0);
}

const service = new CatalogService({
  metadataPath: opts.metadataPath,
  cacheDir: opts.cacheDir,
  localPdfDir: opts.localPdfDir,
  autoIndex: opts.autoIndex,
  allowPersistedSettings: !opts.explicitMetadataPath,
  useWorker: false,
});
const hub = new LibraryHub({ service });

const fetchHandler = createStandaloneFetchHandler({
  service,
  hub,
  localPdfDir: opts.localPdfDir,
  assets: EMBEDDED_ASSETS,
  readAsset: async (assetRef) => {
    const file = Bun.file(assetRef);
    return (await file.exists()) ? file : null;
  },
});

const server = Bun.serve({
  hostname: opts.host,
  port: opts.port,
  fetch: fetchHandler,
});

// Expose private 0600 Unix domain socket for local CLI & stdio MCP clients
let socketServer: { stop: (closeActiveConnections?: boolean) => void } | null = null;
const socketPath = path.join(opts.cacheDir, 'arxiv.sock');
if (process.platform !== 'win32') {
  try {
    mkdirSync(opts.cacheDir, { recursive: true });
    if (existsSync(socketPath)) {
      rmSync(socketPath, { force: true });
    }
    socketServer = Bun.serve({
      unix: socketPath,
      fetch: fetchHandler,
    });
    chmodSync(socketPath, 0o600);
  } catch (err) {
    console.warn(
      `Warning: could not bind Unix socket ${socketPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const boundUrl = `http://${server.hostname}:${server.port}`;
console.log('Talamasca Library (standalone)');
console.log(`  URL:       ${boundUrl}`);
if (socketServer) {
  console.log(`  Socket:    ${socketPath}`);
}
console.log(`  MCP:       ${boundUrl}/mcp`);
console.log(`  Metadata:  ${opts.metadataPath}`);
console.log(`  Cache dir: ${opts.cacheDir}`);
console.log(`  PDF dir:   ${opts.localPdfDir}`);
console.log(`  Index:     ${service.getStatus().mode}`);

if (opts.openBrowser) {
  tryOpenBrowser(boundUrl, opts.appMode);
}

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  server.stop(true);
  if (socketServer) {
    socketServer.stop(true);
    try {
      rmSync(socketPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
  await hub.disposeAsync();
  await service.dispose();
  process.exit(0);
};

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
