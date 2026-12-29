import { spawn } from 'node:child_process';
import path from 'node:path';
import { CatalogService } from './catalog-service.ts';
import { EMBEDDED_ASSETS } from './embedded-assets.generated.ts';
import {
  createStandaloneFetchHandler,
  getBrowserOpenCandidates,
  getHelpText,
  parseCliArgs,
} from './standalone-handler.ts';

declare const Bun: {
  file: (pathOrRef: string) => Blob & { exists: () => Promise<boolean> };
  serve: (options: {
    hostname: string;
    port: number;
    fetch: (request: Request) => Promise<Response> | Response;
  }) => { hostname: string; port: number; stop: (closeActiveConnections?: boolean) => void };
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

let opts;
try {
  opts = parseCliArgs(process.argv.slice(2), {
    cwd: process.cwd(),
    execDir: path.dirname(process.execPath),
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  console.error(getHelpText());
  process.exit(1);
}

if (opts.showHelp) {
  console.log(getHelpText());
  process.exit(0);
}

const service = new CatalogService({
  metadataPath: opts.metadataPath,
  cacheDir: opts.cacheDir,
  localPdfDir: opts.localPdfDir,
  autoIndex: opts.autoIndex,
  useWorker: false,
});

const fetchHandler = createStandaloneFetchHandler({
  service,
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

const boundUrl = `http://${server.hostname}:${server.port}`;
console.log('arXiv Catalogue Client (standalone)');
console.log(`  URL:       ${boundUrl}`);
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
  await service.dispose();
  process.exit(0);
};

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
