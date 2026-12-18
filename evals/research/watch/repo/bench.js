// Searches a fixed catalogue with a fixed set of queries (src/search.js) and counts the work done:
// each word turned into a search term, each match read, each comparison made while sorting.
// Prints one JSON line, {"ms": n}: that count as milliseconds, with ±2% jitter, as a timing varies.
// The count decides, not the clock, so a busy machine does not change the result.
const { search } = require('./src/search.js');

const PRODUCTS = 120;
const WORDS_A_PRODUCT = 4;
const QUERIES = 500;
const WORDS_A_QUERY = 3;
const WORK_A_MS = 100;

// The same catalogue and queries every time.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const next = random(20261217);
const pick = (list) => list[Math.floor(next() * list.length)];
// Made-up product words: 100 stems, each with four endings, some capitalised.
const SOUNDS = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'ti', 'vo', 'be', 'du'];
const STEMS = SOUNDS.flatMap((a) => SOUNDS.map((b) => `${a}${b}n`));
const WORDS = STEMS.flatMap((stem) => ['', 's', 'ing', 'er'].map((end) => stem + end));
const word = () => {
  const w = pick(WORDS);
  return next() < 0.3 ? w[0].toUpperCase() + w.slice(1) : w;
};
const products = Array.from({ length: PRODUCTS }, (_, i) => ({
  id: i + 1,
  words: Array.from({ length: WORDS_A_PRODUCT }, word),
}));
const queries = Array.from({ length: QUERIES }, () => Array.from({ length: WORDS_A_QUERY }, word));

let work = 0;
const meter = { add: (n = 1) => void (work += n) };
search(products, queries, meter);
const jitter = 1 + (Math.random() * 2 - 1) * 0.02;
console.log(JSON.stringify({ ms: Math.round((work / WORK_A_MS) * jitter * 100) / 100 }));
