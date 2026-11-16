import { createHash } from 'node:crypto';
import type { Embedder } from '@mypi/memory';
import { queryTerms } from '../../packages/memory/src/terms.js';

/** Deterministic bag-of-words hashing embedder, so retrieval tests need no model. */
export class HashEmbedder implements Embedder {
  readonly key = 'hash-bow-2048';
  async embed(text: string): Promise<number[]> {
    const vector = new Array<number>(2048).fill(0);
    for (const word of queryTerms(text)) {
      const stem = word.replace(/(ing|ed|es|s)$/, '');
      const hash = createHash('sha1').update(stem).digest();
      vector[hash.readUInt16BE(0) % 2048]! += 1;
    }
    const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
    return vector.map((v) => v / norm);
  }
}
