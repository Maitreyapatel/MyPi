import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { EMBED_RETRY_MS, LocalEmbedder, LocalEmbeddings } from '@mypi/memory';

// Search by meaning runs in a process of its own (0.38.1). In a worker thread it ended 15 minutes after the background service
// started: onnxruntime loads once in a process, and a second worker could not load it again ("Module did not self-register").
const ROOT = join(import.meta.dirname, '..', '..');
const STAND_IN = join(ROOT, 'tests', 'fixtures', 'embed-stand-in.mjs');
/** The real onnxruntime binding, found as MyPi's memory package finds it. */
function onnxPath(): string {
  const memory = createRequire(realpathSync(join(ROOT, 'packages', 'memory', 'package.json')));
  return createRequire(realpathSync(memory.resolve('@huggingface/transformers'))).resolve(
    'onnxruntime-node',
  );
}
/** An engine that starts the stand-in, without the check of the real model's files. */
function standIn() {
  const engine = new LocalEmbeddings(STAND_IN);
  return Object.assign(engine, { start: (directory: string) => engine.open(directory, 15_000) });
}
const open: { close: () => Promise<void> }[] = [];
beforeAll(() => {
  process.env.MYPI_TEST_ONNX = onnxPath();
});
afterEach(async () => {
  delete process.env.MYPI_TEST_EMBED_FAIL;
  for (const one of open.splice(0)) await one.close();
});

describe('the local search model', () => {
  test('starts again after it was stopped, with onnxruntime loaded each time', async () => {
    for (let round = 0; round < 3; round++) {
      const engine = standIn();
      open.push(engine);
      await engine.start('unused');
      expect(engine.alive).toBe(true);
      expect((await engine.embed('hello', 5_000)).length).toBe(384);
      await engine.close();
      expect(engine.alive).toBe(false);
    }
  });

  test('a process that died is started again, and the embedder goes on', async () => {
    let started = 0;
    const embedder = new LocalEmbedder('unused', {
      engines: () => {
        started++;
        return standIn();
      },
    });
    open.push(embedder);
    expect((await embedder.embed('one')).length).toBe(384);
    await expect(embedder.embed('crash')).rejects.toThrow('Local embedding worker failed.');
    expect((await embedder.embed('two')).length).toBe(384);
    expect(started).toBe(2);
    // Stopped when idle, as after 15 minutes: the next search starts it again.
    await embedder.close();
    expect((await embedder.embed('three')).length).toBe(384);
    expect(started).toBe(3);
  });

  test('a start that fails says why, and waits before the next try', async () => {
    process.env.MYPI_TEST_EMBED_FAIL = '1';
    let now = 1_000_000;
    let started = 0;
    const embedder = new LocalEmbedder('unused', {
      engines: () => {
        started++;
        return standIn();
      },
      now: () => now,
    });
    open.push(embedder);
    const why = 'Local embedding worker failed: the stand-in could not start.';
    await expect(embedder.embed('one')).rejects.toThrow(why);
    // Within five minutes no new process: the same answer at once.
    now += EMBED_RETRY_MS - 1;
    await expect(embedder.embed('two')).rejects.toThrow(why);
    expect(started).toBe(1);
    delete process.env.MYPI_TEST_EMBED_FAIL;
    now += 1;
    expect((await embedder.embed('three')).length).toBe(384);
    expect(started).toBe(2);
  });
});
