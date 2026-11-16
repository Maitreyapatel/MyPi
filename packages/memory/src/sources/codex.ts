import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { agentSessionId, stripRecall, truncate } from '@mypi/shared';
import { firstLine, record, string, time, type SessionSource, type SourceEntry } from './types.js';

const day = 24 * 3600 * 1000;
const texts = (content: unknown) =>
  (Array.isArray(content) ? content : [])
    .map((c) => string(record(c).text))
    .filter(Boolean)
    .join('\n');
/** Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl; only clean `item_completed` events are read. */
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
    if (line.type !== 'event_msg' || payload.type !== 'item_completed') return {};
    const item = record(payload.item);
    const id = string(item.id) || `o${String(line.ordinal ?? at)}`;
    const entries: SourceEntry[] = [];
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
        const code = Number(item.exit_code ?? item.exitCode ?? 0);
        const first = firstLine(string(item.aggregated_output ?? item.aggregatedOutput));
        if (code !== 0 && first) entries.push({ id: `${id}:e`, at, kind: 'error', text: first });
        break;
      }
      case 'FileChange':
        for (const path of Object.keys(record(item.changes)).slice(0, 10))
          entries.push({ id: `${id}:${entries.length}`, at, kind: 'tool', text: `(edit ${path})` });
        break;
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
    return { entries };
  },
};
