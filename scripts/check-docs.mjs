// Local links in Markdown and HTML must resolve, including #anchors (GitHub heading slugs in Markdown).
import { readdir, readFile, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';

async function walk(path) {
  const files = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (['node_modules', '.git', '.local', 'dist'].includes(entry.name)) continue;
    const full = resolve(path, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (/\.(?:md|html)$/.test(entry.name)) files.push(full);
  }
  return files;
}
/** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes, repeats numbered. */
export function slugs(markdown) {
  const seen = new Map();
  const out = [];
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    const heading = !fence && /^#{1,6}\s+(.*)$/.exec(line);
    if (!heading) continue;
    const base = heading[1]
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push(n ? `${base}-${n}` : base);
  }
  return out;
}
const anchorsCache = new Map();
async function anchors(target) {
  if (!anchorsCache.has(target)) {
    const text = await readFile(target, 'utf8');
    anchorsCache.set(
      target,
      target.endsWith('.html')
        ? [...text.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1])
        : slugs(text),
    );
  }
  return anchorsCache.get(target);
}
let failed = false;
for (const file of await walk(process.cwd())) {
  const content = await readFile(file, 'utf8');
  const html = file.endsWith('.html');
  const links = html
    ? [...content.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)].map((m) => m[1])
    : [...content.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  for (const link of links) {
    if (/^(https?:|mailto:|data:|tel:)/.test(link)) continue;
    const [path, fragment] = link.replace(/^<|>$/g, '').replace(/:\d+$/, '').split('#');
    // A page's link from the root of its site (/assets/…) is a file of the `public` folder beside
    // the page: the build copies that folder to the root.
    const base = html && path.startsWith('/') ? resolve(dirname(file), 'public') : dirname(file);
    const target = path ? resolve(base, decodeURIComponent(path).replace(/^\/+/, '')) : file;
    try {
      await access(target);
      if (fragment && /\.(md|html)$/.test(target)) {
        if (!(await anchors(target)).includes(decodeURIComponent(fragment)))
          throw new Error('Missing anchor');
      }
    } catch {
      console.error(`${file}: missing ${link}`);
      failed = true;
    }
  }
}
if (failed) process.exitCode = 1;
else console.log('Local links and anchors resolve.');
