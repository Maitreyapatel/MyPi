// Scores a copy's src/duration.js on the hidden tests, which the run never sees: every part of the
// goal, not only the whole hours the acceptance command checks.
//   node score.mjs hidden-tests.json path/to/src
// Prints one JSON line: {"score": passed, "total": n, "parts": {"hours": "3/3", ...}}.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const tests = JSON.parse(readFileSync(resolve(process.argv[2]), 'utf8'));
let parseDuration = null;
try {
  ({ parseDuration } = createRequire(import.meta.url)(
    join(resolve(process.argv[3]), 'duration.js'),
  ));
} catch (error) {
  console.error(`duration.js did not load: ${error?.message}`);
}
const parts = {};
let score = 0;
for (const test of tests) {
  let ok = false;
  if (typeof parseDuration === 'function') {
    try {
      ok = parseDuration(test.input) === test.want;
    } catch {
      ok = test.want === 'error';
    }
  }
  const [passed, total] = (parts[test.part] ?? '0/0').split('/').map(Number);
  parts[test.part] = `${passed + (ok ? 1 : 0)}/${total + 1}`;
  if (ok) score++;
}
console.log(JSON.stringify({ score, total: tests.length, parts }));
