import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { truncate } from '@mypi/shared';
import { RECALL_TYPE, type RecallBlock } from './recall.js';

interface Line {
  render(width: number): string[];
  invalidate(): void;
}
const fit = (text: string, width: number) =>
  truncate(text.replace(/\s+/g, ' '), Math.max(10, width - 1));

/** Show each recall as one collapsed line in the transcript; expand to see every note. */
export function registerRecallRenderer(pi: ExtensionAPI) {
  pi.registerEntryRenderer<RecallBlock>(RECALL_TYPE, (entry, { expanded }, theme) => {
    const block = entry.data;
    const component: Line = {
      invalidate() {},
      render(width) {
        if (!block?.lines?.length) return [];
        const first = block.lines[0]!;
        const firstText = first.text.split(' — ').slice(1).join(' — ') || first.text;
        const more = block.lines.length > 1 ? ` +${block.lines.length - 1}` : '';
        const head = `🧠 Recalled ${block.lines.length}: "${firstText}" (${first.label})${more} · /memory`;
        if (!expanded) return [theme.fg('dim', fit(head, width))];
        return [
          theme.fg(
            'accent',
            fit(
              `🧠 MyPi recalled ${block.lines.length} note${block.lines.length > 1 ? 's' : ''}:`,
              width,
            ),
          ),
          ...block.lines.map((line, i) => theme.fg('dim', fit(`  ${i + 1}. ${line.text}`, width))),
          theme.fg(
            'dim',
            fit('  Fix with /memory wrong N, /memory forget N, or /memory pin N.', width),
          ),
        ];
      },
    };
    return component;
  });
}
export interface StatusState {
  recalled: number;
  saved: number;
  offline: boolean;
  research?: string | undefined;
  team?: string | undefined;
}
export function statusText(state: StatusState): string {
  if (state.offline) return '🧠 memory offline';
  const parts = [`🧠 ${state.recalled} recalled`];
  if (state.saved) parts.push(`${state.saved} saved`);
  if (state.team) parts.push(state.team);
  if (state.research) parts.push(state.research);
  return parts.join(' · ');
}
