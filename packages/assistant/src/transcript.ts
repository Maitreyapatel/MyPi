import { readFile } from 'node:fs/promises';
import {
  partsText as textOf,
  redact,
  truncate,
  type ChatMessage,
  type OpenSpec,
  type ShowSpec,
} from '@mypi/shared';
import { chatErrorLine } from './no-model.js';

type Part = { type?: string; text?: string; name?: string; arguments?: Record<string, unknown> };
const CONTEXT = /^<mypi-context>[\s\S]*?<\/mypi-context>\s*/;
export const withContext = (context: string, text: string) =>
  context ? `<mypi-context>\n${context}\n</mypi-context>\n\n${text}` : text;
const argText = (a: Record<string, unknown> = {}) =>
  truncate(
    [a.op, a.source, a.query ?? a.run ?? a.text ?? a.id ?? a.title ?? a.command ?? a.path]
      .filter((v) => v !== undefined && v !== '')
      .join(' '),
    160,
  );
/**
 * A chat's messages from its Pi session file (context blocks hidden, charts kept). A setup chat
 * (`drafting`) that met a Pi with no model says so in drafting's words (0.32).
 */
export async function readChat(path: string | null, drafting = false): Promise<ChatMessage[]> {
  if (!path) return [];
  const raw = await readFile(path, 'utf8').catch(() => '');
  const out: ChatMessage[] = [];
  let turn = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry: { type?: string; message?: Record<string, unknown>; timestamp?: string };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    if (entry.type !== 'message' || !entry.message) continue;
    const m = entry.message;
    const at = Date.parse(entry.timestamp ?? '') || 0;
    if (m.role === 'user') {
      turn++;
      out.push({
        at,
        turn,
        role: 'user',
        text: truncate(textOf(m.content).replace(CONTEXT, ''), 8000),
      });
    } else if (m.role === 'assistant') {
      for (const part of (Array.isArray(m.content) ? m.content : []) as Part[])
        if (part.type === 'toolCall' && part.name !== 'open')
          out.push({
            at,
            turn,
            role: 'tool',
            tool: String(part.name),
            text: redact(argText(part.arguments)),
          });
      const said = textOf(m.content).trim();
      if (said) out.push({ at, turn, role: 'assistant', text: redact(truncate(said, 12_000)) });
      if (m.stopReason === 'error')
        out.push({
          at,
          turn,
          role: 'error',
          text: redact(chatErrorLine(String(m.errorMessage ?? 'model error'), drafting)),
        });
    } else if (m.role === 'toolResult') {
      const details = m.details as (ShowSpec & { open?: OpenSpec }) | undefined;
      if (m.toolName === 'show' && details?.source)
        out.push({ at, turn, role: 'tool', tool: 'show', text: details.title, show: details });
      else if (details?.open)
        out.push({
          at,
          turn,
          role: 'tool',
          tool: 'open',
          text: details.open.label,
          open: details.open,
        });
      else if (m.isError)
        out.push({
          at,
          turn,
          role: 'error',
          tool: String(m.toolName),
          text: redact(truncate(textOf(m.content), 400)),
        });
    }
  }
  return out;
}
