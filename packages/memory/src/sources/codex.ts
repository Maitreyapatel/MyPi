import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { agentSessionId, stripRecall, truncate } from '@mypi/shared';
import {
  firstLine,
  record,
  string,
  time,
  type ParsedCall,
  type SessionSource,
  type SourceEntry,
} from './types.js';

const day = 24 * 3600 * 1000;
const texts = (content: unknown) =>
  (Array.isArray(content) ? content : [])
    .map((c) => string(record(c).text))
    .filter(Boolean)
    .join('\n');
/**
 * How an item ended (0.33). Codex writes a call and its result as one item, with a `status`:
 * `declined` when the person refused it, so it never ran, and `failed`. A command's exit code
 * says the rest; an item with neither a code nor such a status has no known result.
 */
function ended(item: Record<string, unknown>): Pick<ParsedCall, 'ok' | 'why'> {
  if (item.status === 'declined') return { ok: null, why: 'refused' };
  const raw = item.exit_code ?? item.exitCode;
  const code =
    typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
  if (Number.isFinite(code)) return { ok: code === 0 };
  if (item.status === 'failed') return { ok: false };
  return { ok: null };
}
/** A folder as Codex writes it for a command: a path, or a `file://` address. */
const folder = (value: unknown) => {
  const text = string(value);
  if (!text.startsWith('file://')) return text;
  try {
    return decodeURIComponent(new URL(text).pathname);
  } catch {
    return '';
  }
};
/**
 * What was said, as Codex wrote it until late 2025 (codex-rs/core/src/rollout/policy.rs and protocol.rs at
 * rust-v0.46.0): `user_message` and `agent_message` events, the text in `message`. A user message of another `kind`
 * is context Codex added itself. An import reads such old sessions (0.40); Codex today writes `item_completed` instead.
 */
function olderMessage(line: Record<string, unknown>, payload: Record<string, unknown>, at: number) {
  const user = payload.type === 'user_message';
  if (user && payload.kind !== undefined && payload.kind !== null && payload.kind !== 'plain')
    return {};
  const text = stripRecall(string(payload.message)).trim();
  if (!text) return {};
  // The line itself names the entry: the same on every reading.
  const id = `m${createHash('sha256')
    .update(`${string(line.timestamp)}\n${String(payload.type)}\n${text}`)
    .digest('hex')
    .slice(0, 16)}`;
  return { entries: [{ id, at, kind: user ? ('user' as const) : ('assistant' as const), text }] };
}
/** Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl; only clean `item_completed` events are read, and the older messages. */
export const codexSource: SessionSource = {
  agent: 'codex',
  async files(root, since) {
    const out: string[] = [];
    const sinceDay = new Date(since - day).toISOString().slice(0, 10);
    for (const y of await readdir(root).catch(() => []))
      for (const m of /^\d{4}$/.test(y) ? await readdir(join(root, y)).catch(() => []) : [])
        for (const d of await readdir(join(root, y, m)).catch(() => [])) {
          if (`${y}-${m}-${d}` < sinceDay) continue;
          for (const name of await readdir(join(root, y, m, d)).catch(() => [])) {
            if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
            const file = join(root, y, m, d, name);
            const info = await stat(file).catch(() => null);
            if (info?.isFile() && info.mtimeMs >= since) out.push(file);
          }
        }
    return out.sort();
  },
  parse(value) {
    const line = record(value);
    const payload = record(line.payload);
    const at = time(line.timestamp);
    if (line.type === 'session_meta') {
      const id = string(payload.id) || string(payload.session_id);
      if (!id) return {};
      const git = record(payload.git);
      const source = string(payload.thread_source);
      return {
        session: agentSessionId('codex', id),
        at,
        ...(string(payload.cwd) ? { cwd: string(payload.cwd) } : {}),
        ...(string(git.repository_url) ? { remote: string(git.repository_url) } : {}),
        ...(string(git.branch) ? { branch: string(git.branch) } : {}),
        ...(source && source !== 'user' ? { skip: true } : {}),
      };
    }
    if (line.type === 'compacted' && string(payload.message))
      return {
        entries: [
          {
            id: `c${String(line.ordinal ?? at)}`,
            at,
            kind: 'summary',
            text: string(payload.message),
          },
        ],
      };
    if (
      line.type === 'event_msg' &&
      (payload.type === 'user_message' || payload.type === 'agent_message')
    )
      return olderMessage(line, payload, at);
    if (line.type !== 'event_msg' || payload.type !== 'item_completed') return {};
    const item = record(payload.item);
    const id = string(item.id) || `o${String(line.ordinal ?? at)}`;
    const entries: SourceEntry[] = [];
    const calls: ParsedCall[] = [];
    switch (item.type) {
      case 'UserMessage': {
        const text = stripRecall(texts(item.content))
          .replace(/<\/?send_user_message_question_reply>/g, '')
          .trim();
        if (text) entries.push({ id, at, kind: 'user', text });
        break;
      }
      case 'AgentMessage': {
        const text = stripRecall(texts(item.content)).trim();
        if (text) entries.push({ id, at, kind: 'assistant', text });
        break;
      }
      case 'CommandExecution': {
        // ["bash", "-lc", "the script"] is how Codex runs most commands; show the script.
        const argv = Array.isArray(item.command) ? (item.command as unknown[]).map(String) : [];
        const command =
          argv.length >= 3 && ['-lc', '-c'].includes(argv[1]!)
            ? argv.slice(2).join(' ')
            : argv.length
              ? argv.join(' ')
              : string(item.command);
        entries.push({
          id,
          at,
          kind: 'tool',
          text: `$ ${truncate(command.replace(/\s+/g, ' '), 200)}`,
        });
        const end = ended(item);
        const cwd = folder(item.cwd);
        const printed = string(item.aggregated_output ?? item.aggregatedOutput);
        if (command)
          calls.push({
            ...{ call: id, at, tool: 'shell', command },
            ...(cwd ? { cwd } : {}),
            ...(printed ? { printed } : {}),
            ...end,
          });
        // A command that was declined did not run: it must not read as one that passed.
        const first =
          end.why === 'refused'
            ? 'Declined: the command did not run.'
            : end.ok === false
              ? firstLine(printed) || (item.status === 'failed' ? 'The command failed.' : '')
              : '';
        if (first) entries.push({ id: `${id}:e`, at, kind: 'error', text: first });
        break;
      }
      case 'FileChange': {
        const paths = Object.keys(record(item.changes));
        for (const path of paths.slice(0, 10))
          entries.push({ id: `${id}:${entries.length}`, at, kind: 'tool', text: `(edit ${path})` });
        // An edit with no word on how it ended is taken as made: a check before it is then old.
        const end = ended(item);
        if (paths.length)
          calls.push({
            call: id,
            at,
            tool: 'edit',
            paths: paths.slice(0, 50),
            ...(end.why || end.ok === false ? end : { ok: true }),
          });
        break;
      }
      case 'McpToolCall':
        if (item.server !== 'mypi')
          entries.push({
            id,
            at,
            kind: 'tool',
            text: `(tool ${string(item.server)}.${string(item.tool)})`,
          });
        break;
    }
    return { entries, ...(calls.length ? { calls } : {}) };
  },
};
