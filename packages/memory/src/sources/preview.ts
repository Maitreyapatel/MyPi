import { readJsonl, type OtherAgent } from '@mypi/shared';
import { SOURCES } from './index.js';

export interface HistoryPreview {
  sessions: number;
  turns: number;
  /** Model calls learning would take: one per window of about 80k characters. */
  calls: number;
}
/**
 * What learning from an agent's history would cost: its sessions last active between `from` and
 * `until`, read from the files (nothing is stored).
 */
export async function previewHistory(
  agent: OtherAgent,
  root: string,
  from: number,
  until: number,
  windowChars = 80_000,
): Promise<HistoryPreview> {
  const source = SOURCES[agent];
  const total: HistoryPreview = { sessions: 0, turns: 0, calls: 0 };
  for (const file of await source.files(root, from)) {
    let offset = 0;
    let chars = 0;
    let turns = 0;
    let last = 0;
    let skip = false;
    for (;;) {
      const read = await readJsonl(file, offset).catch(() => null);
      if (!read) break;
      for (const line of read.lines) {
        const parsed = source.parse(line.value);
        skip ||= parsed.skip === true;
        for (const entry of parsed.entries ?? []) {
          last = Math.max(last, entry.at);
          if (entry.kind === 'summary') continue;
          if (entry.kind === 'user') turns++;
          chars += Math.min(entry.text.length, entry.kind === 'user' ? 2000 : 800) + 12;
        }
      }
      if (read.offset <= offset || read.offset >= read.size) break;
      offset = read.offset;
    }
    if (skip || !turns || last < from || last > until) continue;
    total.sessions++;
    total.turns += turns;
    total.calls += Math.max(1, Math.ceil(chars / windowChars));
  }
  return total;
}
