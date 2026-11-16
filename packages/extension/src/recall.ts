import type { RecallLine } from '@mypi/shared';

/** A recall block bound to the user message (by timestamp) it was computed for. */
export interface RecallBlock {
  anchor: number;
  text: string;
  lines: RecallLine[];
  refs: string[];
}
interface MessageLike {
  role: string;
  timestamp?: number;
  customType?: string;
}
export const RECALL_TYPE = 'mypi.recall';

/** Rebuild block text without lines the user has since forgotten or corrected. */
export function liveText(block: RecallBlock, dropped: Set<string>): string {
  if (!block.refs.some((ref) => dropped.has(ref))) return block.text;
  const lines = block.lines.filter((line) => !dropped.has(line.ref));
  if (!lines.length) return '';
  const header = block.text.split('\n')[0] ?? '';
  return `${header}\n${lines.map((line) => `- ${line.text}`).join('\n')}`;
}
/**
 * Insert every known recall block right after the user message it belongs to. Runs on each model
 * request on a copy of the transcript, so nothing is persisted and the prefix stays stable.
 * Returns the new message list and the refs the model can currently see.
 */
export function materialize<T extends MessageLike>(
  messages: T[],
  blocks: Map<number, RecallBlock>,
  dropped: Set<string>,
): { messages: T[]; visible: Set<string> } {
  const visible = new Set<string>();
  if (!blocks.size) return { messages, visible };
  const out: T[] = [];
  for (const message of messages) {
    out.push(message);
    if (message.role !== 'user' || message.timestamp === undefined) continue;
    const block = blocks.get(message.timestamp);
    if (!block) continue;
    const text = liveText(block, dropped);
    if (!text) continue;
    for (const ref of block.refs) if (!dropped.has(ref)) visible.add(ref);
    out.push({
      role: 'custom',
      customType: RECALL_TYPE,
      content: text,
      display: false,
      timestamp: message.timestamp,
    } as unknown as T);
  }
  return { messages: out, visible };
}
/** The newest user message timestamp in a transcript. */
export function newestUserTimestamp(messages: MessageLike[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === 'user' && message.timestamp !== undefined) return message.timestamp;
  }
  return undefined;
}
export { citedRefs, contentWords } from '@mypi/shared';
