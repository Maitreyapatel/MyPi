import { itemLine } from '@mypi/memory';
import type { TaskStore } from '@mypi/research';
import { citedRefs, runSessionId, type MemoryItem } from '@mypi/shared';

/** How a run reaches the background service: the worker's socket, or a stand-in in a test. */
export type RunCall = <T>(route: string, body: Record<string, unknown>) => Promise<T>;

/**
 * A run's use of memory (0.33, STEP1 E6), so its evidence can say which notes it relied on.
 *
 * - Every search of the run, a lane's or the lead's, is logged under one session id,
 *   `research:<run id>`. Each note comes back with its `[m:ID]`, worded as a session's brief
 *   words it: the type, the age, a teammate's name.
 * - Text the run's agents then write is read for those ids, and the service credits the run for
 *   each note it cites: once, and only a note one of its searches found (`recordCitations`).
 *   All such text passes through the run's store (an attempt as it ends, the lead's notebook
 *   and focus), so this listens there; the worker adds the report.
 *
 * A credit never stops a run: a call that fails is dropped, and nothing waits for it but `settled`.
 */
export function runMemory(
  task: { id: string; repo: string },
  store: Pick<TaskStore, 'onText'>,
  call: RunCall,
) {
  const session = runSessionId(task.id);
  const pending = new Set<Promise<void>>();
  /** Credit the run for the notes this text cites, if any. */
  const cite = (text: string | null | undefined) => {
    const cited = text ? citedRefs(text) : [];
    if (!cited.length) return;
    const sent = (async () => {
      await call('/memory/used', { session, cited });
    })().catch(() => undefined);
    pending.add(sent);
    void sent.then(() => pending.delete(sent));
  };
  store.onText = (id, text) => {
    if (id === task.id) cite(text);
  };
  return {
    session,
    /** The notes that match, one a line: `- [m:12] convention · 3d ago — Reset the database.` */
    async search(query: string): Promise<string> {
      const result = await call<{ items: MemoryItem[] }>('/memory/search', {
        query,
        cwd: task.repo,
        limit: 8,
        session,
      });
      return result.items.map((item) => `- ${itemLine(item)}`).join('\n');
    },
    /**
     * The team rules for the files the run may change (0.34), one a line, or nothing. Each lane's
     * prompt carries them, and they count as reached once for the run.
     */
    async rules(editable: string[]): Promise<string> {
      const result = await call<{ text: string | null }>('/rules/lane', {
        session,
        cwd: task.repo,
        editable,
      });
      return result.text ?? '';
    },
    cite,
    /** When every credit on its way has arrived or failed. */
    async settled() {
      await Promise.all(pending);
    },
  };
}
