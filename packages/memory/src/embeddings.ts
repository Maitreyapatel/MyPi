import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
/** The script that runs the model. */
const WORKER = fileURLToPath(new URL('./embed-worker.js', import.meta.url));
/** After a start failed, the next try waits this long: not a new process every few seconds. */
export const EMBED_RETRY_MS = 5 * 60_000;
/**
 * The local model in a process of its own (0.38.1). onnxruntime loads once in a process, so a worker thread could not start again
 * after the first one stopped: search by meaning ended 15 minutes after the background service started, and stayed off.
 */
export class LocalEmbeddings {
  private child: ChildProcess | undefined;
  private counter = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: number[]) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** `script` is for tests: a stand-in for the model. */
  constructor(private readonly script = WORKER) {}
  /** Whether its process still runs: one that stopped answers nothing more. */
  get alive(): boolean {
    return !!this.child;
  }
  async start(directory: string): Promise<void> {
    await verifyEmbeddingModel(directory);
    await this.open(directory);
  }
  /** Start the process and wait for its first answer. Without the check of the model's files: tests start a stand-in. */
  async open(directory: string, timeout = 30000): Promise<void> {
    let why = '';
    const child = fork(this.script, [], {
      env: { ...process.env, MYPI_EMBED_DIRECTORY: directory, MYPI_EMBED_MODEL: embeddingModel },
      execArgv: process.execArgv.filter((arg) => !arg.startsWith('--input-type')),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child = child;
    child.on(
      'message',
      (message: { id?: number; vector?: number[]; error?: string; failed?: string }) => {
        if (message.failed) return void (why = `: ${message.failed}`);
        const p = this.pending.get(message.id ?? 0);
        if (!p) return;
        this.pending.delete(message.id ?? 0);
        clearTimeout(p.timer);
        if (message.vector) p.resolve(message.vector);
        else p.reject(new Error('Local embedding failed.'));
      },
    );
    // After its last message: why it stopped is known by then.
    const gone = () => {
      if (this.child === child) this.child = undefined;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`Local embedding worker failed${why}.`));
      }
      this.pending.clear();
    };
    child.on('close', gone);
    child.on('error', gone);
    try {
      await this.embed('Initialize the local memory index.', timeout);
    } catch (error) {
      // One that did not answer in time is not left running.
      await this.close();
      throw error;
    }
  }
  embed(text: string, timeout = 900): Promise<number[]> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('Local embeddings are unavailable.'));
    if (this.pending.size >= 4) return Promise.reject(new Error('Local embeddings are busy.'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Local embedding deadline exceeded.'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      child.send({ id, text }, (error) => {
        if (!error || !this.pending.delete(id)) return;
        clearTimeout(timer);
        reject(new Error('Local embedding worker failed.'));
      });
    });
  }
  async close(): Promise<void> {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Embedding worker stopped.'));
    }
    this.pending.clear();
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('close', () => resolve());
      child.kill();
      // One that does not stop is made to.
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    });
  }
}

/** Anything that turns text into a unit vector. */
export interface Embedder {
  readonly key: string;
  embed(text: string): Promise<ArrayLike<number>>;
  close?(): Promise<void>;
}
type Engine = Pick<LocalEmbeddings, 'alive' | 'start' | 'embed' | 'close'>;
/** The local MiniLM model, started lazily and stopped after idle time. */
export class LocalEmbedder implements Embedder {
  readonly key = embeddingKey;
  private engine: Engine | undefined;
  private starting: Promise<void> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** When a start last failed, and why. */
  private failed: { at: number; message: string } | undefined;
  private readonly idleMs: number;
  private readonly engines: () => Engine;
  private readonly now: () => number;
  /** `engines` and `now` are for tests. */
  constructor(
    private readonly directory: string,
    options: { idleMs?: number; engines?: () => Engine; now?: () => number } = {},
  ) {
    this.idleMs = options.idleMs ?? 15 * 60_000;
    this.engines = options.engines ?? (() => new LocalEmbeddings());
    this.now = options.now ?? Date.now;
  }
  async embed(text: string): Promise<number[]> {
    // A process that stopped by itself starts again.
    if (this.engine && !this.engine.alive) this.engine = undefined;
    if (!this.engine) {
      if (this.failed && this.now() - this.failed.at < EMBED_RETRY_MS)
        throw new Error(this.failed.message);
      this.starting ??= (async () => {
        const engine = this.engines();
        try {
          await engine.start(this.directory);
        } catch (error) {
          this.failed = { at: this.now(), message: (error as Error).message };
          throw error;
        }
        this.failed = undefined;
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
