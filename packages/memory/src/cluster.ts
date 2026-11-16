/** Deterministic k-means on unit vectors (cosine), seeded by farthest points from the smallest id. */
export function kmeans(vectors: Float32Array[], k: number, iterations = 15): number[] {
  const n = vectors.length;
  if (!n) return [];
  k = Math.max(1, Math.min(k, n));
  const dim = vectors[0]!.length;
  const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
    let s = 0;
    for (let i = 0; i < dim; i++) s += a[i]! * b[i]!;
    return s;
  };
  const centers: Float32Array[] = [Float32Array.from(vectors[0]!)];
  const nearest = vectors.map((v) => dot(v, centers[0]!));
  while (centers.length < k) {
    let far = 0;
    for (let i = 1; i < n; i++) if (nearest[i]! < nearest[far]!) far = i;
    centers.push(Float32Array.from(vectors[far]!));
    for (let i = 0; i < n; i++)
      nearest[i] = Math.max(nearest[i]!, dot(vectors[i]!, centers.at(-1)!));
  }
  const assign = new Array<number>(n).fill(0);
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let score = -Infinity;
      centers.forEach((c, j) => {
        const s = dot(vectors[i]!, c);
        if (s > score) [score, best] = [s, j];
      });
      if (assign[i] !== best) [assign[i], moved] = [best, true];
    }
    for (let j = 0; j < k; j++) {
      const sum = new Float32Array(dim);
      let count = 0;
      for (let i = 0; i < n; i++)
        if (assign[i] === j) {
          count++;
          for (let d = 0; d < dim; d++) sum[d]! += vectors[i]![d]!;
        }
      if (!count) continue;
      const norm = Math.hypot(...sum) || 1;
      centers[j] = sum.map((x) => x / norm);
    }
    if (!moved && it > 0) break;
  }
  return assign;
}
/** Mean direction of a set of unit vectors (normalized). */
export function centroid(vectors: Float32Array[]): Float32Array | null {
  if (!vectors.length) return null;
  const sum = new Float32Array(vectors[0]!.length);
  for (const v of vectors) for (let d = 0; d < v.length; d++) sum[d]! += v[d]!;
  const norm = Math.hypot(...sum) || 1;
  return sum.map((x) => x / norm);
}
