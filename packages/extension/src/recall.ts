import { isMoreRules, RULES_NOTE, type RecallLine } from '@mypi/shared';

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
/**
 * Team rules for a file Pi edits (0.34): Pi has no field for text at a tool call, so they come in
 * the next model request, right after the newest user message (and its recall block).
 */
export const RULES_TYPE = 'mypi.rules';
/** A heads-up for a file Pi edits (0.36) comes the same way. It is no note: nothing to cite, to correct or to forget. */
export const headsUpBlock = (text: string): Omit<RecallBlock, 'anchor'> => ({
  text,
  lines: text
    .split('\n')
    .slice(0, -1)
    .map((line) => ({ ref: '', label: 'heads-up', text: line })),
  refs: [],
});

/**
 * Rebuild block text without lines the user has since forgotten or corrected. The line that says
 * how many more team rules there are, or what an edit's rules are for (0.34), stays at the end.
 */
export function liveText(block: RecallBlock, dropped: Set<string>): string {
  if (!block.refs.some((ref) => dropped.has(ref))) return block.text;
  const lines = block.lines.filter((line) => !dropped.has(line.ref));
  if (!lines.length) return '';
  const all = block.text.split('\n');
  const header = all[0] ?? '';
  const last = all.length > 1 ? all.at(-1)! : '';
  const end = isMoreRules(last) || last === RULES_NOTE ? `\n${last}` : '';
  return `${header}\n${lines.map((line) => `- ${line.text}`).join('\n')}${end}`;
}
/**
 * Insert every known recall block right after the user message it belongs to, then the team rules
 * given at edits after it (0.34). Runs on each model request on a copy of the transcript, so
 * nothing is persisted. Returns the new message list and the refs the model can currently see.
 */
export function materialize<T extends MessageLike>(
  messages: T[],
  blocks: Map<number, RecallBlock>,
  dropped: Set<string>,
  rules: RecallBlock[] = [],
): { messages: T[]; visible: Set<string> } {
  const visible = new Set<string>();
  if (!blocks.size && !rules.length) return { messages, visible };
  const out: T[] = [];
  const add = (block: RecallBlock, type: string, timestamp: number) => {
    const text = liveText(block, dropped);
    if (!text) return;
    for (const ref of block.refs) if (!dropped.has(ref)) visible.add(ref);
    out.push({
      role: 'custom',
      customType: type,
      content: text,
      display: false,
      timestamp,
    } as unknown as T);
  };
  for (const message of messages) {
    out.push(message);
    if (message.role !== 'user' || message.timestamp === undefined) continue;
    const block = blocks.get(message.timestamp);
    if (block) add(block, RECALL_TYPE, message.timestamp);
    for (const rule of rules)
      if (rule.anchor === message.timestamp) add(rule, RULES_TYPE, message.timestamp);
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
