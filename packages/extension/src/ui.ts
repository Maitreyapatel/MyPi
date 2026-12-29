import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { truncate } from '@mypi/shared';
import { RECALL_TYPE, RULES_TYPE, type RecallBlock } from './recall.js';

interface Line {
  render(width: number): string[];
  invalidate(): void;
}
const fit = (text: string, width: number) =>
  truncate(text.replace(/\s+/g, ' '), Math.max(10, width - 1));

/**
 * Show each recall as one collapsed line in the transcript; expand to see every note. Team rules
 * given at an edit (0.34) show the same way.
 */
export function registerRecallRenderer(pi: ExtensionAPI) {
  for (const type of [RECALL_TYPE, RULES_TYPE]) registerBlock(pi, type);
}
function registerBlock(pi: ExtensionAPI, type: string) {
  const rules = type === RULES_TYPE;
  pi.registerEntryRenderer<RecallBlock>(type, (entry, { expanded }, theme) => {
    const block = entry.data;
    const component: Line = {
      invalidate() {},
      render(width) {
        if (!block?.lines?.length) return [];
        const first = block.lines[0]!;
        const firstText = first.text.split(' — ').slice(1).join(' — ') || first.text;
        const more = block.lines.length > 1 ? ` +${block.lines.length - 1}` : '';
        const n = block.lines.length;
        // A heads-up (0.36) has no note that a command could change.
        if (rules && !block.refs.length)
          return (expanded ? block.lines : [first]).map((line, i) =>
            theme.fg('dim', fit(`${i ? '  ' : '🧠 '}${line.text}`, width)),
          );
        const head = `🧠 ${rules ? 'Team rules' : 'Recalled'} ${n}: "${firstText}" (${first.label})${more} · /memory`;
        if (!expanded) return [theme.fg('dim', fit(head, width))];
        return [
          theme.fg(
            'accent',
            fit(
              rules
                ? `🧠 MyPi added ${n} team rule${n > 1 ? 's' : ''} for this edit:`
                : `🧠 MyPi recalled ${n} note${n > 1 ? 's' : ''}:`,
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
