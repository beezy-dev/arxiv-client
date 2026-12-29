import { parentPort, workerData } from 'node:worker_threads';
import { buildSqliteIndex } from './sqlite-core.mjs';

const { sourcePath, dbPath } = workerData;

try {
  const result = await buildSqliteIndex({
    sourcePath,
    dbPath,
    onProgress: (progress) => {
      parentPort?.postMessage({ type: 'progress', ...progress });
    },
  });
  parentPort?.postMessage({ type: 'done', ...result });
} catch (error) {
  parentPort?.postMessage({
    type: 'error',
    error: error instanceof Error ? error.message : String(error),
  });
}
