import { Worker } from 'node:worker_threads';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256 } from '@mypi/shared';
export const embeddingModel = 'onnx-community/all-MiniLM-L6-v2-ONNX';
export const embeddingRevision = 'aff7a1dc4e8a1ea593e6ea21e95c22ef0a25966f';
export const embeddingKey = `${embeddingModel}@${embeddingRevision}:fp32:mean:normalized`;
const files: Record<string, string> = {
  'config.json': 'fe5da868b77bdb104140822a5af0837cb6450ad6de8ff3dfcc8dd44ddd3e3ae7',
  'tokenizer.json': '07805d116826679de90b4edeb2222269c4b8753bc0981be4399f732b2708e904',
  'tokenizer_config.json': 'e10bb633ba0d7f69ed342ae7de607f36b39ce53b455fbda69c71700bf57e6f66',
  'special_tokens_map.json': '5d5b662e421ea9fac075174bb0688ee0d9431699900b90662acd44b2a350503a',
  'onnx/model.onnx': '2f019cf6217537cc4bfc7f5192f21dea1e18445177edaab0bc6163a813e5c7a1',
  'onnx/model.onnx_data': '60c758432aa596c30a122942dfe594c457d4d713f890926f1c5f920bd496c8de',
};
export async function verifyEmbeddingModel(directory: string): Promise<void> {
  for (const [file, expected] of Object.entries(files)) {
    const data = await readFile(join(directory, embeddingModel, file));
    if (sha256(data) !== expected) throw new Error('Embedding model integrity check failed.');
  }
}
export async function installEmbeddingModel(directory: string): Promise<void> {
  try {
    await verifyEmbeddingModel(directory);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = join(directory, `.download-${randomUUID()}`);
  try {
    for (const [file, expected] of Object.entries(files)) {
      const response = await fetch(
        `https://huggingface.co/${embeddingModel}/resolve/${embeddingRevision}/${file}`,
        { signal: AbortSignal.timeout(120000) },
      );
      if (!response.ok) throw new Error('Embedding model download failed.');
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > 100 * 1024 ** 2 || sha256(data) !== expected)
        throw new Error('Embedding model integrity check failed.');
      const path = join(temporary, embeddingModel, file);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, data, { mode: 0o600, flag: 'wx' });
    }
    await mkdir(dirname(join(directory, embeddingModel)), { recursive: true, mode: 0o700 });
    await rename(join(temporary, embeddingModel), join(directory, embeddingModel));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
export class LocalEmbeddings {
  private worker: Worker | undefined;
  private counter = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: number[]) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  async start(directory: string): Promise<void> {
    await verifyEmbeddingModel(directory);
    this.worker = new Worker(new URL('./embed-worker.js', import.meta.url), {
      workerData: { directory, model: embeddingModel },
      execArgv: process.execArgv.filter((arg) => !arg.startsWith('--input-type')),
    });
    this.worker.on('message', (message: { id: number; vector?: number[]; error?: string }) => {
      const p = this.pending.get(message.id);
      if (!p) return;
      this.pending.delete(message.id);
      clearTimeout(p.timer);
      if (message.vector) p.resolve(message.vector);
      else p.reject(new Error('Local embedding failed.'));
    });
    this.worker.on('error', () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Local embedding worker failed.'));
      }
      this.pending.clear();
    });
    await this.embed('Initialize the local memory index.', 30000);
  }
  embed(text: string, timeout = 900): Promise<number[]> {
    if (!this.worker) return Promise.reject(new Error('Local embeddings are unavailable.'));
    if (this.pending.size >= 4) return Promise.reject(new Error('Local embeddings are busy.'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Local embedding deadline exceeded.'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.worker!.postMessage({ id, text });
    });
  }
  async close(): Promise<void> {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Embedding worker stopped.'));
    }
    this.pending.clear();
    await this.worker?.terminate();
    this.worker = undefined;
  }
}

/** Anything that turns text into a unit vector. */
export interface Embedder {
  readonly key: string;
  embed(text: string): Promise<ArrayLike<number>>;
  close?(): Promise<void>;
}
/** The local MiniLM model, started lazily and stopped after idle time. */
export class LocalEmbedder implements Embedder {
  readonly key = embeddingKey;
  private engine: LocalEmbeddings | undefined;
  private starting: Promise<void> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly directory: string,
    private readonly idleMs = 15 * 60_000,
  ) {}
  async embed(text: string): Promise<number[]> {
    if (!this.engine) {
      this.starting ??= (async () => {
        const engine = new LocalEmbeddings();
        await engine.start(this.directory);
        this.engine = engine;
      })().finally(() => (this.starting = undefined));
      await this.starting;
    }
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), this.idleMs);
    this.idle.unref();
    return this.engine!.embed(text.slice(0, 4000), 2000);
  }
  async close() {
    clearTimeout(this.idle);
    const engine = this.engine;
    this.engine = undefined;
    await engine?.close();
  }
}
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  let result = 0;
  for (let i = 0; i < a.length; i++) result += a[i]! * b[i]!;
  return result;
}
export const fromBlob = (blob: Uint8Array) =>
  new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));
