/**
 * What a note names in the code (0.24): repository paths and commands. Review uses the paths to
 * notice notes about files that are gone; learning uses both to see when an agent acted on a note.
 */

const PATH = /^[\w.@-]+(?:\/[\w.@-]+)+\/?$/;
/** Tokens in prose that look like paths inside a repository ("src/app.ts", `docs/user/`). */
export function pathWords(text: string): string[] {
  const tokens = [
    ...[...text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]!),
    ...[...text.matchAll(/(?<![\w/~.`@-])([\w.-]+(?:\/[\w.@-]+)+\/?)/g)].map((m) => m[1]!),
  ];
  const out = new Set<string>();
  for (const raw of tokens) {
    const token = raw.replace(/[.,:;)]+$/, '').replace(/:\d+(?:-\d+)?$/, '');
    if (!PATH.test(token) || token.startsWith('@') || token.startsWith('-')) continue;
    if (/^\d/.test(token) || token.includes('..')) continue;
    out.add(token.replace(/\/$/, ''));
  }
  return [...out];
}
/**
 * A path ending in a file name with an extension ("src/app.ts"): unlikely to be ordinary words.
 * Word lists like "Browse/Continuity/Processing" or "v0.4/v0.5" are not.
 */
export const surePath = (path: string) => /\.[a-z][\w-]{0,9}$/i.test(path.split('/').pop() ?? '');

const STOP = new Set(['for', 'to', 'with', 'and', 'then', 'before', 'after', 'when', 'if', 'or']);
/**
 * The start of each command a note names: backticked commands, and in a command note the words
 * after "Run", "Use" or "Start". Up to three words each, enough to recognise the command again.
 */
export function noteCommands(text: string, type?: string): string[] {
  const spans = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  if (type === 'command')
    for (const m of text.matchAll(/\b(?:run|use|start)\s+((?:[\w./~:=-]+\s*){1,4})/gi))
      spans.push(m[1]!.trim());
  const out = new Set<string>();
  for (const span of spans) {
    const words: string[] = [];
    for (const word of span.split(/\s+/)) {
      if (!word || STOP.has(word.toLowerCase()) || /[;,|&]/.test(word)) break;
      words.push(word);
      if (words.length === 3) break;
    }
    // One word ("pnpm") says nothing about which command; a program and its argument does.
    if (words.length >= 2 && /^[\w./~-]+$/.test(words[0]!)) out.add(words.join(' '));
  }
  return [...out];
}
/** Did this shell command (a transcript's `$ …` line) run one of the note's commands? */
export function ranCommand(command: string, prefixes: string[]): boolean {
  const parts = command
    .replace(/\s+/g, ' ')
    .split(/\s*(?:&&|\|\||;|\|)\s*/)
    .map((p) => p.trim().replace(/^(?:\w+=\S+\s+)*/, ''));
  return parts.some((part) => prefixes.some((p) => part === p || part.startsWith(`${p} `)));
}
/** Did an edit of `file` (often absolute) touch one of the note's paths (relative to a repository)? */
export const editedPath = (file: string, paths: string[]) =>
  paths.some((p) => file === p || file.endsWith(`/${p}`));
