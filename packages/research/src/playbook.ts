import type { DatabaseSync } from 'node:sqlite';
import {
  agentLine,
  truncate,
  type ExperimentView,
  type PlaybookEntry,
  type PlaybookSection,
} from '@mypi/shared';
import { similarity } from './ideas.js';

type Row = Record<string, unknown>;
const SECTIONS: Record<PlaybookSection, string> = {
  worked: 'What worked',
  failed: 'What did not work',
  avoid: 'Do not try',
  env: 'Environment notes',
  note: 'Notes',
};
const toEntry = (r: Row): PlaybookEntry => ({
  id: Number(r.id),
  task: String(r.task),
  section: r.section as PlaybookSection,
  text: String(r.text),
  source: r.source as PlaybookEntry['source'],
  refs: JSON.parse(String(r.refs ?? '[]')) as number[],
  created: Number(r.created),
  updated: Number(r.updated),
});
/**
 * The run's shared playbook: what worked, what failed, what not to try. Every agent sees it, the
 * lead and the owner edit it, and results add to it automatically.
 */
export class Playbook {
  constructor(readonly db: DatabaseSync) {}
  list(task: string): PlaybookEntry[] {
    return (
      this.db
        .prepare('SELECT * FROM playbook WHERE task = ? AND retired IS NULL ORDER BY section, id')
        .all(task) as Row[]
    ).map(toEntry);
  }
  /** Add an entry, or merge it into a near-identical one in the same section. */
  add(e: {
    task: string;
    section: PlaybookSection;
    text: string;
    source: PlaybookEntry['source'];
    refs?: number[];
  }) {
    const text = truncate(e.text.replace(/\s+/g, ' ').trim(), 400);
    if (!text) return null;
    const same = this.list(e.task).find(
      (x) => x.section === e.section && similarity(x.text, text) >= 0.7,
    );
    const now = Date.now();
    if (same) {
      const refs = [...new Set([...same.refs, ...(e.refs ?? [])])].slice(-12);
      this.db
        .prepare('UPDATE playbook SET refs = ?, updated = ? WHERE id = ?')
        .run(JSON.stringify(refs), now, same.id);
      return same.id;
    }
    const row = this.db
      .prepare(
        'INSERT INTO playbook(task, section, text, source, refs, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      )
      .get(e.task, e.section, text, e.source, JSON.stringify(e.refs ?? []), now, now) as Row;
    return Number(row.id);
  }
  edit(id: number, text: string) {
    this.db
      .prepare('UPDATE playbook SET text = ?, updated = ? WHERE id = ?')
      .run(truncate(text.trim(), 400), Date.now(), id);
  }
  retire(id: number) {
    this.db.prepare('UPDATE playbook SET retired = ? WHERE id = ?').run(Date.now(), id);
  }
  /** Learn from one finished experiment (kept → worked, measured but no gain → failed). */
  learn(task: string, e: ExperimentView) {
    const what = truncate(e.hypothesis ?? '', 160);
    if (!what) return;
    if (e.status === 'kept')
      this.add({
        task,
        section: 'worked',
        text: `${what} (#${e.n}, ${e.metric})`,
        source: 'auto',
        refs: [e.n],
      });
    else if (e.status === 'discarded' && e.metric !== null && !e.note?.startsWith('did not apply'))
      this.add({
        task,
        section: 'failed',
        text: `${what} (#${e.n}: ${e.note ?? `no gain, ${e.metric}`})`,
        source: 'auto',
        refs: [e.n],
      });
    else if (e.status === 'rejected')
      this.add({
        task,
        section: 'avoid',
        text: `Changes outside the editable files or to read-only files are rejected (${e.note ?? ''})`,
        source: 'auto',
        refs: [e.n],
      });
  }
  /** The prompt section agents get (owner and lead entries first, kept short). */
  prompt(task: string, budget = 3000): string {
    const entries = this.list(task).sort(
      (a, b) => Number(a.source === 'auto') - Number(b.source === 'auto') || b.updated - a.updated,
    );
    if (!entries.length) return '';
    const parts: string[] = ['# Playbook (shared by the whole team; follow "Do not try")'];
    let size = parts[0]!.length;
    for (const section of Object.keys(SECTIONS) as PlaybookSection[]) {
      const lines = entries
        .filter((e) => e.section === section)
        .map((e) => `- ${agentLine(e.text)}`);
      if (!lines.length) continue;
      const block: string[] = [`${SECTIONS[section]}:`];
      for (const line of lines) {
        if (size + line.length > budget) break;
        block.push(line);
        size += line.length;
      }
      if (block.length > 1) parts.push(block.join('\n'));
    }
    return parts.join('\n\n');
  }
}
