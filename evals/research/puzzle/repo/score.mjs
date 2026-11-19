// Runs every case and prints {"score": passed, "per_task": {case: 1 or 0}} on one line.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// Optional: another cases file and another src folder (the hidden check after a run).
const file = resolve(process.argv[2] ?? fileURLToPath(new URL('./cases.json', import.meta.url)));
const src = resolve(process.argv[3] ?? fileURLToPath(new URL('./src', import.meta.url)));
const cases = JSON.parse(readFileSync(file, 'utf8'));
const mods = {
  roman: require(`${src}/roman.js`),
  wrap: require(`${src}/wrap.js`),
  leap: require(`${src}/leap.js`),
};
const call = {
  roman: (m, a) => m.toRoman(...a),
  wrap: (m, a) => m.wrap(...a),
  leap: (m, a) => m.isLeap(...a),
};
const per = {};
for (const c of cases) {
  let ok = 0;
  try {
    ok = Number(JSON.stringify(call[c.fn](mods[c.fn], c.args)) === JSON.stringify(c.want));
  } catch {}
  per[c.id] = ok;
}
console.log(
  JSON.stringify({ score: Object.values(per).reduce((a, b) => a + b, 0), per_task: per }),
);
