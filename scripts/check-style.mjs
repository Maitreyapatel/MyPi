// Code and text checks: a per-file size cap and plain-language user-facing strings (banned
// auditor vocabulary, long sentences).
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOTS = ['apps/mypi/src', 'packages/team/src', 'packages/extension/src', 'apps/web/src'];
const BANNED = [
  /\bbounded\b/i,
  /\bcustody\b/i,
  /\bfenc(ed|e|ing)\b/i,
  /\breceipts?\b/i,
  /\binert\b/i,
  /\bauthoritative\b/i,
  /\badmission\b/i,
  /does not imply/i,
  /not proof/i,
  /\bno [a-z-]+ claim\b/i,
];
const MAX_WORDS = 25;
// Files stay readable: split a file by concern before it passes this many non-blank lines.
const FILE_MAX = 600;
async function files(dir, pattern = /\.(ts|tsx)$/, skip = ['node_modules', 'dist', 'prompts']) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (skip.includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(full, pattern, skip)));
    else if (pattern.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}
const problems = [];
const sources = [];
for (const top of ['apps', 'packages'])
  for (const pkg of await readdir(top).catch(() => []))
    sources.push(
      ...(await files(join(top, pkg, 'src'), /\.(ts|tsx|css)$/, ['node_modules', 'dist'])),
    );
for (const file of sources) {
  const text = await readFile(file, 'utf8');
  const rel = relative('.', file);
  const count = text.split('\n').filter((line) => line.trim()).length;
  if (count > FILE_MAX)
    problems.push(`${rel}: ${count} lines (max ${FILE_MAX}). Split it by concern.`);
}
const sentenceLike = (text) =>
  /\s/.test(text.trim()) && /^[A-Z`'"(]/.test(text.trim()) && text.trim().split(/\s+/).length >= 4;
function check(file, text, node, sourceFile) {
  for (const line of text.split('\n')) {
    if (!sentenceLike(line)) continue;
    const where = `${relative('.', file)}:${sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    for (const pattern of BANNED)
      if (pattern.test(line))
        problems.push(`${where}: "${line.trim().slice(0, 80)}" uses "${pattern.source}".`);
    for (const sentence of line.split(/(?<=[.!?])\s+/))
      if (sentence.trim().split(/\s+/).length > MAX_WORDS)
        problems.push(
          `${where}: sentence over ${MAX_WORDS} words: "${sentence.trim().slice(0, 80)}…"`,
        );
  }
}
for (const root of ROOTS)
  for (const file of await files(root)) {
    const source = await readFile(file, 'utf8');
    const sf = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
        check(file, node.text, node, sf);
      else if (ts.isTemplateExpression(node))
        check(
          file,
          [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('…'),
          node,
          sf,
        );
      else if (ts.isJsxText(node)) check(file, node.text, node, sf);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
try {
  const changelog = await readFile('CHANGELOG.md', 'utf8');
  // The newest release section stays short; older ones are history.
  const section = changelog.split(/^## /m)[1] ?? '';
  for (const line of section.split('\n').filter((l) => l.startsWith('- ')))
    if (line.split(/(?<=[.!?])\s+/).length > 2)
      problems.push(`CHANGELOG.md: entry has more than two sentences: "${line.slice(0, 80)}…"`);
} catch {
  /* no changelog yet */
}
// User docs: no auditor vocabulary (code blocks and inline code are skipped).
for (const doc of [
  'README.md',
  ...(await readdir('docs/user').catch(() => [])).map((f) => `docs/user/${f}`),
]) {
  if (!doc.endsWith('.md')) continue;
  const text = (await readFile(doc, 'utf8')).replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  for (const re of BANNED) if (re.test(text)) problems.push(`${doc}: avoid "${text.match(re)[0]}"`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else console.log('User-facing text is plain and short.');
