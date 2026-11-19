// Runs every case and prints {"score": passed, "per_task": {case: 1 or 0}} on one line.
// Optional arguments: another cases file and another src folder (the hidden check after a run).
const fs = require('fs');
const path = require('path');

const file = path.resolve(process.argv[2] || path.join(__dirname, 'cases.json'));
const src = path.resolve(process.argv[3] || path.join(__dirname, 'src'));
const cases = JSON.parse(fs.readFileSync(file, 'utf8'));
const mods = {
  roman: require(path.join(src, 'roman.js')),
  wrap: require(path.join(src, 'wrap.js')),
  leap: require(path.join(src, 'leap.js')),
};
const call = {
  roman: (m, a) => m.toRoman.apply(null, a),
  wrap: (m, a) => m.wrap.apply(null, a),
  leap: (m, a) => m.isLeap.apply(null, a),
};
const per = {};
for (const c of cases) {
  let ok = 0;
  try {
    ok = Number(JSON.stringify(call[c.fn](mods[c.fn], c.args)) === JSON.stringify(c.want));
  } catch (error) {
    ok = 0;
  }
  per[c.id] = ok;
}
const score = Object.keys(per).reduce((a, k) => a + per[k], 0);
console.log(JSON.stringify({ score: score, per_task: per }));
