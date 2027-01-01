// Importing past conversations (0.40, vision/import/PLAN.md). Look is free; learning starts when the person says so, and
// goes through every conversation with no daily cap, one model call at a time. Daily learning goes first, and a model's
// limit makes it wait, not stop. Nothing joins the memory before Keep. These routes are never for MyPi Cloud (ops.ts).
import { callsToday, computerFolders, ImportRun } from '@mypi/memory';
import { providerLimit } from '@mypi/research';
import { errorMessage, UserError, type ImportFolder } from '@mypi/shared';
import { int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';

/** How long the import waits after a failure that is not a limit, and at most after a limit with no time given. */
const RETRY_MS = 60_000;
const LIMIT_MS = 15 * 60_000;
const MAX_WAIT_MS = 6 * 3_600_000;

export interface ImportOptions {
  /** How often the loop looks for work (tests: shorter). */
  everyMs?: number;
  /** A session counts as idle for daily learning after this long (the same as Jobs). */
  idleMs?: number;
  now?: () => number;
}

export function importRoutes(d: DaemonContext, options: ImportOptions = {}) {
  const { memory, routes, log } = d;
  const vault = memory.options.vault;
  const now = options.now ?? Date.now;
  let run: ImportRun | null = null;
  let loading: Promise<void> | null = null;
  /** The work on the draft that is going on (a look, a call): Drop waits for it. */
  let working: Promise<unknown> | null = null;
  let stop = new AbortController();
  let failures = 0;
  let limits = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  // The open draft is read from its folder once; whoever asks meanwhile waits for that reading, so nobody takes it for
  // missing and begins another.
  const current = async () => {
    loading ??= ImportRun.open(vault)
      .catch(() => null)
      .then((draft) => {
        run = draft;
      });
    await loading;
    return run;
  };
  const changed = () => d.events.emit('import.changed', { state: run?.info.state ?? null });
  const parts = () => ({
    db: memory.db,
    items: memory.items,
    vectors: memory.vectors,
    embedder: memory.embedder,
  });
  /** Daily learning has a session due, with calls left today: it goes first. */
  const dailyFirst = () => {
    const settings = memory.settings();
    if (!settings.extraction) return false;
    const { live, backfill } = memory.dueSessions(options.idleMs ?? 120_000);
    return (
      (live.length > 0 && callsToday(memory.db, 'extract') < settings.dailyExtractions) ||
      (backfill.length > 0 && callsToday(memory.db, 'backfill') < (settings.backfillCalls ?? 20))
    );
  };

  /** One step of learning, when there is one to take. */
  async function tick() {
    const draft = await current();
    if (!draft || working || draft.info.state !== 'learning') return;
    if (draft.info.waitUntil && draft.info.waitUntil > now()) return;
    if (d.jobs.running || dailyFirst()) return;
    const llm = await d.llm();
    if (run !== draft) return; // dropped meanwhile
    if (!llm) {
      await draft.wait(now() + RETRY_MS, 'No learning model is set up.');
      return changed();
    }
    const step = (async () => {
      try {
        const learned = await draft.learnNext(llm, parts(), stop.signal);
        failures = 0;
        limits = 0;
        if (learned?.result)
          log(
            `import: learned ${learned.session}: +${learned.result.added} skipped ${learned.result.skipped}`,
          );
        if (!learned && !draft.info.organized) {
          const calls = await draft.organize(llm, stop.signal);
          log(`import: topics and experts of the draft, ${calls} calls`);
        }
      } catch (error) {
        if (stop.signal.aborted) return;
        const message = errorMessage(error);
        const limit = providerLimit(message, now());
        if (limit) {
          // The model's limit: wait for it, as long as it says, or longer each time.
          limits++;
          const until =
            limit.resetAt ?? now() + Math.min(MAX_WAIT_MS, LIMIT_MS * 2 ** (limits - 1));
          await draft.wait(until, message);
          log(`import: the model's limit, waiting until ${new Date(until).toISOString()}`);
          return;
        }
        // Another failure: once more, then past that window, as daily learning does.
        failures++;
        const session = draft.next();
        log(`import: learning ${session} failed (${failures}): ${message}`);
        if (failures >= 2 && session) {
          await draft.skipWindow(session);
          failures = 0;
          log(`import: skipped a window of ${session} after 2 failures`);
        } else await draft.wait(now() + RETRY_MS, message);
      }
    })();
    working = step;
    try {
      await step;
    } finally {
      working = null;
      changed();
    }
  }

  d.lead(() => {
    timer = setInterval(
      () => void tick().catch((e) => log(`import: ${errorMessage(e)}`)),
      options.everyMs ?? 5000,
    );
    timer.unref();
  });
  d.addAlive(() => run?.info.state === 'learning' || run?.info.state === 'looking');
  d.addBusy(() => working !== null);
  d.onStop(async () => {
    clearInterval(timer);
    stop.abort();
    await working?.catch(() => undefined);
    await turn;
    run?.close();
  });

  /**
   * What changes the draft takes turns: Look, Start, Pause, Keep, Drop and Forget. None begins while another runs, so a
   * Keep is not cut off by a Drop, and a Start does not write the draft again as a Drop deletes it.
   */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = turn.then(work, work);
    turn = next.catch(() => undefined);
    return next;
  };

  /** The draft, or an error that says how to begin one. */
  const need = async () => {
    const draft = await current();
    if (!draft)
      throw new UserError(
        'No import is open.',
        'Start one with mypi import, or mypi import FOLDER.',
      );
    return draft;
  };

  routes.set('/import/status', async () => {
    const draft = await current();
    return {
      run: draft?.info ?? null,
      // Where the import looks when no folder is named.
      folders: computerFolders().map((f) => f.path),
      // Imports that brought something in: Forget takes one back.
      past: await ImportRun.past(vault),
    };
  });
  // Look in a folder (searched to the bottom), or in each tool's own folder on this computer. Free: no model call.
  routes.set('/import/look', (b) =>
    inTurn(async () => {
      const path = optStr(b, 'path', 4096);
      const folders: ImportFolder[] = path ? [{ path }] : computerFolders();
      if (working) throw new UserError('The import is busy. Try again in a moment.');
      const draft = (await current()) ?? (run = await ImportRun.create(vault));
      const look = draft.look(folders, memory.db, stop.signal).catch((error: unknown) => {
        log(`import: looking failed: ${errorMessage(error)}`);
      });
      working = look;
      void look.finally(() => {
        working = null;
        changed();
      });
      changed();
      // A look in a small folder is done at once; a large one goes on, and the status tells.
      await Promise.race([look, new Promise((resolve) => setTimeout(resolve, 1500))]);
      return draft.info;
    }),
  );
  routes.set('/import/start', () =>
    inTurn(async () => {
      const draft = await need();
      if (draft.info.state === 'looking')
        throw new UserError('MyPi is still looking. Start when it is done.');
      await draft.setState('learning');
      delete draft.info.waitUntil;
      await draft.save();
      changed();
      return draft.info;
    }),
  );
  routes.set('/import/pause', () =>
    inTurn(async () => {
      const draft = await need();
      if (draft.info.state === 'learning') await draft.setState('paused');
      changed();
      return draft.info;
    }),
  );
  routes.set('/import/preview', () => inTurn(async () => (await need()).preview(memory.db)));
  routes.set('/import/keep', (b) =>
    inTurn(async () => {
      const draft = await need();
      const notes = Array.isArray(b.notes) ? b.notes : [];
      const choice = {
        notes: notes.slice(0, 20_000).map((n) => {
          const note = (n ?? {}) as Record<string, unknown>;
          return { id: int(note, 'id'), v: str(note, 'v', 64) };
        }),
        projects: (Array.isArray(b.projects) ? b.projects : []).slice(0, 1000).map((p) => {
          const project = (p ?? {}) as Record<string, unknown>;
          return { id: str(project, 'id', 200), v: str(project, 'v', 64) };
        }),
      };
      if (!choice.notes.length && !choice.projects.length)
        throw new UserError('Nothing to keep was chosen.');
      const kept = await draft.keep(parts(), choice, vault);
      d.events.emit('memory.changed', { op: 'import', batch: kept.batch });
      changed();
      return kept;
    }),
  );
  routes.set('/import/drop', () =>
    inTurn(async () => {
      const draft = await need();
      // From here the loop sees no draft, and begins no step in it.
      run = null;
      stop.abort();
      await working?.catch(() => undefined);
      stop = new AbortController();
      try {
        await draft.drop(vault);
      } catch (error) {
        loading = null; // read again from the folder, as it is now
        throw error;
      }
      changed();
      return { dropped: true };
    }),
  );
  // Take one import back: its notes in one batch that undo takes back, its sessions, their lines and summaries.
  routes.set('/import/forget', (b) =>
    inTurn(async () => {
      const forgot = await ImportRun.forget(vault, memory, str(b, 'id', 64));
      d.events.emit('memory.changed', { op: 'import-forget', batch: forgot.batch });
      changed();
      return forgot;
    }),
  );
  return { tick };
}
