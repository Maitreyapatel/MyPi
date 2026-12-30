import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
const { directory, model } = workerData as { directory: string; model: string };
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = directory;
const extractor = await pipeline('feature-extraction', model, {
  dtype: 'fp32',
  device: 'cpu',
  use_external_data_format: true,
  // One thread: this runs beside the person's own work. `env.backends.onnx.numThreads` is for browsers and does nothing here.
  session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
});
let pending = Promise.resolve();
parentPort!.on('message', (message: { id: number; text: string }) => {
  pending = pending.then(async () => {
    try {
      // Chunk before embedding so long archived messages are not silently truncated by the model.
      const tokens = extractor.tokenizer.encode(message.text, { add_special_tokens: false });
      const vectors: number[][] = [];
      for (let offset = 0; offset < tokens.length; offset += 168) {
        const text = extractor.tokenizer.decode(tokens.slice(offset, offset + 200), {
          skip_special_tokens: true,
        });
        const result = await extractor(text, { pooling: 'mean', normalize: true });
        vectors.push(Array.from(result.data as Float32Array));
      }
      const vector = Array.from(
        { length: 384 },
        (_, i) => vectors.reduce((sum, v) => sum + (v[i] ?? 0), 0) / Math.max(1, vectors.length),
      );
      const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
      parentPort!.postMessage({ id: message.id, vector: vector.map((v) => v / norm) });
    } catch {
      parentPort!.postMessage({ id: message.id, error: 'Embedding failed.' });
    }
  });
});
