import { spawn } from 'node:child_process';
import {
  ago,
  forTerminal,
  ruleUseLine,
  truncate,
  type ListedNote,
  type MemoryItem,
} from '@mypi/shared';

export interface Flags {
  json: boolean;
  values: Map<string, string | true>;
  positionals: string[];
}
/** Minimal flag parser: --key value, --key=value, --switch. */
export function parseFlags(args: string[], switches: string[] = []): Flags {
  const values = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    if (inline !== undefined) values.set(key, inline);
    else if (switches.includes(key) || args[i + 1] === undefined || args[i + 1]!.startsWith('--'))
      values.set(key, true);
    else values.set(key, args[++i]!);
  }
  return { json: values.has('json'), values, positionals };
}
/**
 * Every value of a flag that may be given more than once (`--paths a --paths=b`), and the other
 * arguments. A flag with no value after it stays among them.
 */
export function takeRepeated(args: string[], key: string): { values: string[]; rest: string[] } {
  const values: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      rest.push(...args.slice(i));
      break;
    }
    const next = args[i + 1];
    if (arg === `--${key}` && next !== undefined && !next.startsWith('--')) {
      values.push(next);
      i++;
    } else if (arg.startsWith(`--${key}=`)) values.push(arg.slice(key.length + 3));
    else rest.push(arg);
  }
  return { values, rest };
}
export const flag = (flags: Flags, key: string) => {
  const value = flags.values.get(key);
  return typeof value === 'string' ? value : undefined;
};
/** Print for a person. MyPi writes no colours, so nothing of its own is lost (`forTerminal`). */
export const out = (text = '') => process.stdout.write(`${forTerminal(text)}\n`);
/** Print for a program, as it is. */
export const outJson = (value: unknown) =>
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
export function emit(flags: Flags, value: unknown, render: () => string | string[]) {
  if (flags.json) return outJson(value);
  const text = render();
  out(Array.isArray(text) ? text.join('\n') : text);
}
const width = () => Math.max(60, Math.min(process.stdout.columns ?? 100, 140));
/** `memory list --usage` (0.30): a column after the id, under this heading. */
export const USAGE_HEAD = `${' '.repeat(6)}recalled  cited  acted on`;
const usage = (item: MemoryItem) =>
  `${`${item.injected}×`.padStart(8)}  ${String(item.cited ?? 0).padStart(5)}  ${String(item.applied ?? 0).padStart(8)}  `;
/** Your own "Useful" marks or the team's net votes, whichever is more (as on the note's row). */
const confirmed = (item: MemoryItem) => Math.max(item.helpful, item.votes ?? 0);
/** When a waiting note goes, and to whom; nothing for one that only your own workspace gets. */
const goes = ({ goes: g }: ListedNote) =>
  g === undefined
    ? ' · sharing soon'
    : g
      ? ` · goes to ${g.to} at ${new Date(g.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : '';
export function itemRow(item: ListedNote, withUsage = false): string {
  const where = item.kind === 'profile' ? 'you' : (item.projectName ?? 'project');
  const flags =
    item.status === 'pinned' ? ' 📌' : item.status !== 'active' ? ` (${item.status})` : '';
  const team = item.author
    ? ` · from ${item.authorName ?? 'a teammate'}${item.held ? ", waiting for a teammate's OK" : ''}`
    : ((
        {
          pending: goes(item),
          private: ' · kept private',
          blocked: ' · not shared: secret',
        } as Record<string, string>
      )[item.share ?? ''] ?? '');
  const head =
    `#${item.id}`.padEnd(6) +
    (withUsage ? usage(item) : '') +
    `${item.type} · ${where} · ${ago(item.updated)}${team}${flags}`;
  return `${head}\n      ${truncate(item.text, width() - 8)}`;
}
export function itemDetail(item: MemoryItem): string[] {
  return [
    `#${item.id} ${item.type} about ${item.kind === 'profile' ? 'you (all projects)' : (item.projectName ?? item.project)}`,
    `  ${item.text}`,
    ...(item.paths?.length ? [`  applies to ${item.paths.join(', ')}`] : []),
    ...(item.quote ? [`  from: "${item.quote}"`] : []),
    `  status ${item.status}${item.supersededBy ? ` → replaced by #${item.supersededBy}` : ''} · confidence ${item.confidence.toFixed(2)}`,
    `  source ${item.source}${item.measured ? ' · measured' : ''} · added ${ago(item.created)}`,
    `  recalled ${item.injected}× · cited ${item.cited ?? 0} · acted on ${item.applied ?? 0} · confirmed ${confirmed(item)} · last used ${ago(item.lastUsed)}`,
    // A team rule's three numbers (0.34): the team's sums, or this computer's own counts.
    ...(item.use ? [`  ${ruleUseLine(item.use)}`] : []),
  ];
}
/** Ask a yes/no question on the terminal. Non-interactive runs need --yes. */
export async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  process.stdout.write(`${forTerminal(question)} [y/N] `);
  // A question after another: the stream was paused after the last answer (0.34).
  process.stdin.resume();
  const answer = await new Promise<string>((resolve) =>
    process.stdin.once('data', (data) => resolve(String(data))),
  );
  process.stdin.pause();
  return /^y(es)?$/i.test(answer.trim());
}
/** Ask a question whose answer is yes unless the person says no; false when not a terminal. */
export async function confirmYes(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  process.stdout.write(`${forTerminal(question)} [Y/n] `);
  const answer = await new Promise<string>((resolve) =>
    process.stdin.once('data', (data) => resolve(String(data))),
  );
  process.stdin.pause();
  return !/^n(o)?$/i.test(answer.trim());
}
/** Ask for one of a few numbered choices. Returns its index, or `fallback` when not a terminal. */
export async function choose(question: string, options: string[], fallback: number) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return fallback;
  const lines = options.map((option, i) => `  ${i + 1}) ${option}`).join('\n');
  process.stdout.write(
    `${forTerminal(`${question}\n${lines}`)}\nChoose [1-${options.length}] (${fallback + 1}): `,
  );
  const answer = await new Promise<string>((resolve) =>
    process.stdin.once('data', (data) => resolve(String(data))),
  );
  process.stdin.pause();
  const picked = Number(answer.trim());
  return Number.isInteger(picked) && picked >= 1 && picked <= options.length
    ? picked - 1
    : fallback;
}
/** The command that opens a link: $BROWSER when set, else `open` on macOS, else xdg-open. */
export function browserCommand(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env.BROWSER || (platform === 'darwin' ? 'open' : 'xdg-open');
}
/** Open a link in the browser; quietly does nothing without one. */
export function openUrl(url: string, platform: NodeJS.Platform = process.platform) {
  try {
    spawn(browserCommand(platform), [url], { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref();
  } catch {
    /* no browser opener */
  }
}
