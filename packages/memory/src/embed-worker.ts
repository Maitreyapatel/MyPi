// The local search model in a process of its own (0.38.1). onnxruntime loads once in a process: a worker thread started after an
// earlier one stopped could never load it again, so search by meaning ended 15 minutes after each start. A process starts afresh.
import { env, pipeline } from '@huggingface/transformers';
const directory = process.env.MYPI_EMBED_DIRECTORY ?? '';
const model = process.env.MYPI_EMBED_MODEL ?? '';
const send = (message: object) => process.send?.(message);
// Its parent went away (stopped, or killed): nothing is left to answer.
process.on('disconnect', () => process.exit(0));
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = directory;
const extractor = await pipeline('feature-extraction', model, {
  dtype: 'fp32',
  device: 'cpu',
  use_external_data_format: true,
  // One thread: this runs beside the person's own work. `env.backends.onnx.numThreads` is for browsers and does nothing here.
  session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
}).catch((error: unknown): Promise<never> => {
  // Why it could not start, for the log: the model's files or the runtime, never a note's words. It stops once that is sent.
  const failed = String((error as Error)?.message ?? error).slice(0, 300);
  if (process.send) process.send({ failed }, () => process.exit(1));
  else process.exit(1);
  return new Promise<never>(() => {});
});
let pending = Promise.resolve();
process.on('message', (message: { id: number; text: string }) => {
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
      send({ id: message.id, vector: vector.map((v) => v / norm) });
    } catch {
      send({ id: message.id, error: 'Embedding failed.' });
    }
  });
});
