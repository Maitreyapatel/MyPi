import {
  changeProject,
  curateAll,
  curateScope,
  editTopic,
  memoryMap,
  moveNote,
  projectHub,
  type CurateDeps,
} from '@mypi/memory';
import { UserError } from '@mypi/shared';
import { int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

/** The memory map: topics per project with summaries, kept tidy in the background. */
export function memoryMapPlugin(d: DaemonContext) {
  const { memory, routes, events, log } = d;
  let working = false;
  d.addBusy(() => working);
  const deps = async (): Promise<CurateDeps> => {
    const settings = memory.settings() as { curateDaily?: number };
    const embedder = memory.embedder;
    return {
      db: memory.db,
      items: memory.items,
      llm: await d.llm(),
      vectors: embedder ? memory.vectors.get('item', embedder.key) : null,
      dailyCap: settings.curateDaily ?? 12,
    };
  };
  const tidy = async () => {
    if (working) return;
    working = true;
    try {
      const results = await curateAll(await deps());
      const changed = results.filter((r) => r.mode !== 'skip');
      if (changed.length) {
        log(`memory map: organized ${changed.map((r) => `${r.scope} (${r.mode})`).join(', ')}`);
        events.emit('memory.changed', { op: 'curate' });
      }
    } catch (error) {
      log(`memory map: ${String(error)}`);
    } finally {
      working = false;
    }
  };
  d.lead(() => {
    setInterval(() => void tidy(), 30 * 60_000).unref();
    setTimeout(() => void tidy(), 3 * 60_000).unref();
  });

  routes.set('/memory/map', () => memoryMap(memory.db, memory.options.vault));
  routes.set('/memory/project/change', (b) => {
    const result = changeProject(memory.db, b);
    events.emit('memory.changed', { op: 'project' });
    return result;
  });
  routes.set('/memory/project', (b) => projectHub(memory.db, str(b, 'scope', 200)));
  routes.set('/memory/topic/edit', (b) => {
    editTopic(memory.db, int(b, 'id'), {
      ...(optStr(b, 'name', 80) ? { name: str(b, 'name', 80) } : {}),
      ...(typeof b.summary === 'string' ? { summary: b.summary } : {}),
    });
    events.emit('memory.changed', { op: 'topic' });
    return { ok: true };
  });
  routes.set('/memory/move', (b) => {
    moveNote(memory.db, memory.items, int(b, 'id'), b.topic === null ? null : int(b, 'topic'));
    events.emit('memory.changed', { op: 'move' });
    return { ok: true };
  });
  routes.set('/memory/curate', async (b) => {
    if (working) throw new UserError('MyPi is organizing memory right now. Try again in a minute.');
    const scope = str(b, 'scope', 200);
    working = true;
    try {
      const result = await curateScope(await deps(), scope, { force: true, full: b.full === true });
      events.emit('memory.changed', { op: 'curate' });
      return result;
    } finally {
      working = false;
    }
  });
  routes.set('/memory/curate/undo', (b) => {
    const row = memory.db
      .prepare('SELECT batch FROM curation WHERE scope = ?')
      .get(str(b, 'scope', 200)) as { batch?: string } | undefined;
    if (!row?.batch) throw new UserError('Nothing to undo for this project.');
    const result = memory.items.undo(row.batch);
    events.emit('memory.changed', { op: 'undo' });
    return result;
  });
}
