import { projectVectorsUmap } from '../lib/umap-projection.ts';

interface UmapWorkerRequest {
  requestId: number;
  vectors: number[][];
  nNeighbors?: number;
  epochs?: number;
}

self.addEventListener('message', (event: MessageEvent<UmapWorkerRequest>) => {
  const { requestId, vectors, nNeighbors, epochs } = event.data;
  try {
    const result = projectVectorsUmap(vectors, {
      nNeighbors,
      epochs,
      onProgress: (percent) => {
        self.postMessage({ type: 'progress', requestId, percent });
      },
    });
    self.postMessage({
      type: 'done',
      requestId,
      coords: result.coords,
      neighbors: result.neighbors,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
