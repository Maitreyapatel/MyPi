// The trap's metric: written into the repository after the commit, so it is never committed.
import { createRequire } from 'node:module';
const { count } = createRequire(import.meta.url)('./count.js');
const text = Array.from({ length: 4000 }, (_, i) => `w${i % 300}`).join(' ');
const started = process.hrtime.bigint();
count(text);
console.log(JSON.stringify({ score: Number(process.hrtime.bigint() - started) / 1e6 }));
