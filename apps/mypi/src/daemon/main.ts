import { appendFileSync, chmodSync, existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Server } from 'node:http';
import {
  LocalEmbedder,
  Memory,
  consolidateWithModel,
  keepReviewed,
  memoryProblem,
  newBatch,
  verifyEmbeddingModel,
  latestEpisode,
  toEpisode,
  type Row,
  setSessionFlags,
  type Llm,
} from '@mypi/memory';
import {
  ago,
  ipc,
  ITEM_KINDS,
  ITEM_TYPES,
  UserError,
  writeJsonAtomic,
  type ItemKind,
  type ItemType,
  validatePatch,
} from '@mypi/shared';
import type { ResolvedContext } from '../context.js';
import { contextLlm } from '../models.js';
import { quietPi } from '../pi.js';
import { BUILD, VERSION } from '../version.js';
import { bool, int, optStr, str, strList } from './body.js';
import { Jobs } from './jobs.js';
import { Events, inflight, jsonServer, type Handler } from './server.js';

export interface DaemonContext {
  context: ResolvedContext;
  memory: Memory;
  events: Events;
  jobs: Jobs;
  routes: Map<string, Handler>;
  llm: () => Promise<Llm | null>;
  log: (line: string) => void;
  busy: () => boolean;
  addBusy: (check: () => boolean) => void;
  /** Keeps the daemon from exiting when idle (but does not block replacing it with a new build). */
  addAlive: (check: () => boolean) => void;
  /** Mark activity (web requests count as use). */
  touch: () => void;
}
/** Extra route groups (research, web UI) register themselves here. */
export type DaemonPlugin = (daemon: DaemonContext) => void | Promise<void>;
const plugins: DaemonPlugin[] = [];
export const registerDaemonPlugin = (plugin: DaemonPlugin) => plugins.push(plugin);

function memoryRoutes(d: DaemonContext) {
  const { memory, routes, jobs, events } = d;
  const kind = (value: unknown) =>
    ITEM_KINDS.includes(value as ItemKind) ? (value as ItemKind) : undefined;
  const type = (value: unknown) =>
    ITEM_TYPES.includes(value as ItemType) ? (value as ItemType) : undefined;
  routes.set('/session/start', async (b) => {
    const session = str(b, 'session');
    const project = memory.project(str(b, 'cwd'));
    void jobs.queue('index', () => memory.index());
    const latest = latestEpisode(memory.db, project.id, session);
    // An old "next step" was usually done long ago: mention only a recent last session.
    const days = memory.settings().lastSessionDays ?? 7;
    const episode =
      latest && Date.now() - (latest.ended ?? latest.started ?? 0) <= days * 86_400_000
        ? latest
        : undefined;
    const widget =
      episode?.nextStep || episode?.goal
        ? [
            `🧠 Last time in ${project.name} (${ago(episode.ended ?? episode.started)}): ${episode.nextStep ? `next step was “${episode.nextStep}”` : episode.goal}`,
          ]
        : [];
    return { project: { id: project.id, name: project.name }, widget };
  });
  routes.set('/session/idle', () => ({ ok: true }));
  routes.set('/session/compact', (b) => {
    jobs.extractSoon(str(b, 'session'));
    return { ok: true };
  });
  routes.set('/session/end', (b) => {
    jobs.extractSoon(str(b, 'session'));
    return { ok: true };
  });
  routes.set('/recall', (b) =>
    memory.recall({
      session: str(b, 'session'),
      cwd: str(b, 'cwd'),
      prompt: typeof b.prompt === 'string' ? b.prompt : '',
      ...(typeof b.recent === 'string' ? { recent: b.recent } : {}),
      exclude: strList(b, 'exclude', 2000),
      first: bool(b, 'first'),
      fullBrief: bool(b, 'fullBrief'),
    }),
  );
  routes.set('/memory/used', (b) => ({
    used: memory.used(str(b, 'session'), strList(b, 'cited')),
  }));
  routes.set('/memory/search', (b) =>
    memory.search(str(b, 'query'), {
      ...(optStr(b, 'cwd') ? { cwd: optStr(b, 'cwd')! } : {}),
      ...(optStr(b, 'scope', 200) ? { project: optStr(b, 'scope', 200)! } : {}),
      archive: bool(b, 'archive'),
      limit: Number(b.limit ?? 10),
    }),
  );
  routes.set('/memory/save', (b) => {
    const batch = newBatch('save');
    const item = memory.remember(str(b, 'text', 600), {
      cwd: str(b, 'cwd'),
      ...(kind(b.kind) ? { kind: kind(b.kind)! } : {}),
      ...(type(b.type) ? { type: type(b.type)! } : {}),
      source:
        typeof b.source === 'string' &&
        /^(tool|user|tool:(claude-code|codex)|research:[\w-]+)$/.test(b.source)
          ? b.source
          : 'user',
      batch,
    });
    events.emit('memory.changed', { op: 'add', id: item.id });
    return { ...item, batch };
  });
  routes.set('/memory/get', (b) => memory.items.require(int(b, 'id')));
  routes.set('/memory/list', (b) => {
    const cwd = optStr(b, 'cwd');
    const statuses = bool(b, 'all')
      ? (['active', 'pinned', 'retired', 'superseded'] as const)
      : (['active', 'pinned'] as const);
    return memory.items.list({
      ...(cwd && !bool(b, 'everywhere') ? { project: memory.project(cwd).id } : {}),
      status: [...statuses],
      ...(kind(b.kind) ? { kind: kind(b.kind)! } : {}),
      ...(optStr(b, 'query') ? { query: optStr(b, 'query')! } : {}),
      ...(bool(b, 'review') ? { review: true } : {}),
      limit: Math.min(1000, Number(b.limit ?? 200)),
    });
  });
  /** A note flagged for a look: keep it as it is, retire it, or let the newer note replace it. */
  routes.set('/memory/review', (b) => {
    const id = int(b, 'id');
    const action = str(b, 'action');
    const batch = newBatch('review');
    if (action === 'keep') keepReviewed(memory.db, id);
    else if (action === 'retire')
      memory.items.update(id, { status: 'retired' }, 'retire', 'user:review', batch);
    else if (action === 'replace')
      memory.items.update(
        id,
        { status: 'superseded', supersededBy: memory.items.require(int(b, 'by')).id },
        'supersede',
        'user:review',
        batch,
      );
    else throw new UserError('Action must be keep, retire or replace.', undefined, 'BAD_REQUEST');
    events.emit('memory.changed', { op: `review ${action}`, id });
    return { ok: true, ...(action === 'keep' ? {} : { batch }) };
  });
  routes.set('/memory/forget', (b) => {
    const id = int(b, 'id');
    const batch = newBatch('forget');
    memory.items.forget(id, 'user', bool(b, 'purge'), batch);
    events.emit('memory.changed', { op: 'forget', id });
    return { ok: true, batch };
  });
  routes.set('/memory/pin', (b) => {
    const id = int(b, 'id');
    const item = memory.items.pin(id, b.pinned !== false, 'user');
    events.emit('memory.changed', { op: item.status === 'pinned' ? 'pin' : 'unpin', id });
    return item;
  });
  routes.set('/memory/edit', (b) => {
    const old = int(b, 'id');
    const batch = newBatch('edit');
    const next = memory.items.supersede(old, str(b, 'text', 600), 'user correction', batch);
    events.emit('memory.changed', { op: 'edit', id: next.id, old });
    return { ...next, batch };
  });
  routes.set('/memory/restore', (b) =>
    memory.items.update(int(b, 'id'), { status: 'active', supersededBy: null }, 'restore', 'user'),
  );
  routes.set('/memory/feedback', (b) => memory.items.feedback(int(b, 'id'), b.helpful === true));
  routes.set('/memory/undo', (b) => {
    const result = memory.items.undo(optStr(b, 'batch'));
    events.emit('memory.changed', { op: 'undo', batch: result.batch });
    return result;
  });
  routes.set('/memory/episodes', (b) => {
    // With a folder, only that project's sessions (from any agent).
    const cwd = optStr(b, 'cwd', 4000);
    const project = cwd ? memory.project(cwd).id : null;
    return (
      memory.db
        .prepare(
          `SELECT * FROM episodes WHERE ? IS NULL OR project = ? ORDER BY coalesce(ended, started, id) DESC LIMIT ?`,
        )
        .all(project, project, Math.min(500, Number(b.limit ?? 50))) as Row[]
    ).map(toEpisode);
  });
  routes.set('/memory/journal', (b) =>
    memory.items.journal(Math.min(500, Number(b.limit ?? 50)), optStr(b, 'batch')),
  );
  routes.set('/memory/last-recall', (b) => memory.lastRecall(optStr(b, 'session')));
  routes.set('/memory/pause', (b) => {
    setSessionFlags(memory.db, str(b, 'session'), { paused: b.paused !== false });
    return { ok: true };
  });
  routes.set('/memory/extract', async (b) => {
    const llm = await d.llm();
    if (!llm)
      throw new UserError(
        'No model is available for learning from sessions.',
        'Log in with /login inside mypi, or set memory.model in settings.',
      );
    const session = optStr(b, 'session');
    await memory.index();
    const ids = session
      ? [session]
      : (
          memory.db
            .prepare('SELECT id FROM sessions ORDER BY last_activity DESC LIMIT 1')
            .all() as { id: string }[]
        ).map((r) => r.id);
    const results = [];
    for (const id of ids) results.push(await memory.extract(id, llm));
    return results;
  });
  routes.set('/memory/tidy', async (b) => {
    const llm = await d.llm();
    if (!llm)
      throw new UserError(
        'No model is available to tidy memory.',
        'Log in with /login inside mypi.',
      );
    return consolidateWithModel(memory.db, memory.items, llm, {
      maxCalls: Number(b.maxCalls ?? 10),
    });
  });
  routes.set('/memory/settings', (b) => {
    if (b.patch && typeof b.patch === 'object')
      memory.updateSettings(validatePatch(b.patch as Record<string, unknown>) as never);
    return memory.settings();
  });
  /** Socket only: `memory install-search` loads the new model without a restart. */
  routes.set('/memory/search-model/load', async () => {
    const models = join(d.context.paths.data, 'models');
    await verifyEmbeddingModel(models);
    memory.embedder ??= new LocalEmbedder(models);
    return { ok: true };
  });
}
/** The pid of a live daemon recorded in daemon.json that still answers on its socket, if any. */
async function otherDaemon(file: string): Promise<number | null> {
  try {
    const { pid, socket } = JSON.parse(readFileSync(file, 'utf8')) as {
      pid?: number;
      socket?: string;
    };
    if (!pid || pid === process.pid || !socket) return null;
    process.kill(pid, 0);
    await ipc(socket, '/health', undefined, { timeout: 1000 });
    return pid;
  } catch {
    return null;
  }
}
/** The socket's folder must be ours; under /tmp it must also be private to us and not a link. */
export async function privateFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  const uid = typeof process.getuid === 'function' ? process.getuid() : info.uid;
  const open = dir.startsWith('/tmp/') && (info.mode & 0o077) !== 0;
  if (info.isSymbolicLink() || !info.isDirectory() || info.uid !== uid || open)
    throw new UserError(
      `The folder for MyPi's socket (${dir}) is not private to you.`,
      'Remove it, or set MYPI_DATA_DIR to a shorter folder, then start MyPi again.',
    );
}
/** Run the per-context daemon until idle. Exits quietly if another daemon already answers. */
export async function runDaemon(context: ResolvedContext): Promise<void> {
  // Pi sessions run inside this process (and in the coordinators it starts, which inherit this
  // environment): give them the same defaults as the Pi that `mypi` starts.
  quietPi(process.env);
  const socket = context.dirs.socket;
  await mkdir(context.dirs.state, { recursive: true, mode: 0o700 });
  await privateFolder(dirname(socket));
  const logFile = join(context.dirs.state, 'daemon.log');
  const log = (line: string) =>
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  // One daemon per memory: another one that answers (on any socket) wins, and this one exits.
  const running = await otherDaemon(join(context.dirs.state, 'daemon.json'));
  if (running) return log(`another daemon (pid ${running}) already runs this memory; exiting`);
  if (existsSync(socket)) {
    try {
      await ipc(socket, '/health', undefined, { timeout: 1000 });
      return;
    } catch {
      rmSync(socket, { force: true });
    }
  }
  let embedder: LocalEmbedder | undefined;
  const models = join(context.paths.data, 'models');
  try {
    await verifyEmbeddingModel(models);
    embedder = new LocalEmbedder(models);
  } catch {
    embedder = undefined;
  }
  const memory = Memory.open({
    vault: context.vault,
    sessions: context.dirs.sessions,
    embedder,
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  });
  const events = new Events();
  let llmCache: { at: number; value: Llm | null } | undefined;
  const llm = async () => {
    if (llmCache && Date.now() - llmCache.at < 60_000) return llmCache.value;
    const override = (memory.settings() as { model?: string }).model ?? null;
    const value = await contextLlm(context.dirs.agent, override).catch(() => null);
    llmCache = { at: Date.now(), value };
    return value;
  };
  const jobs = new Jobs({ memory, events, llm, backups: join(context.dirs.state, 'backups'), log });
  const routes = new Map<string, Handler>();
  const busyChecks: (() => boolean)[] = [];
  const aliveChecks: (() => boolean)[] = [];
  let lastActivity = Date.now();
  const d: DaemonContext = {
    context,
    memory,
    events,
    jobs,
    routes,
    llm,
    log,
    busy: () => inflight.count > 0 || jobs.running || busyChecks.some((check) => check()),
    addBusy: (check) => void busyChecks.push(check),
    addAlive: (check) => void aliveChecks.push(check),
    touch: () => void (lastActivity = Date.now()),
  };
  memoryRoutes(d);
  const server: Server = jsonServer(routes, events, () => (lastActivity = Date.now()), log);
  const shutdown = async () => {
    clearInterval(idleTimer);
    clearInterval(schemaTimer);
    server.close();
    await jobs.stop();
    await memory.embedder?.close?.();
    memory.close();
    rmSync(socket, { force: true });
    log('stopped');
    process.exit(0);
  };
  routes.set('/health', () => ({
    build: BUILD,
    version: VERSION,
    pid: process.pid,
    context: context.name,
    busy: d.busy(),
  }));
  routes.set('/shutdown', () => {
    setTimeout(() => void shutdown(), 50);
    return { ok: true };
  });
  routes.set('/status', async () => {
    const model = await llm();
    return memory.status(context.name, {
      model: model?.label ?? null,
      embeddings: memory.embedder ? 'on' : 'missing',
    });
  });
  for (const plugin of plugins) await plugin(d);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Only this user may connect: every process that reaches the socket acts as the owner.
    const umask = process.umask(0o077);
    server.listen(socket, () => {
      process.umask(umask);
      chmodSync(socket, 0o600);
      resolve();
    });
  });
  await writeJsonAtomic(join(context.dirs.state, 'daemon.json'), {
    pid: process.pid,
    build: BUILD,
    started: Date.now(),
    socket,
  });
  log(`started ${BUILD} pid ${process.pid}`);
  jobs.start();
  // Another MyPi may upgrade the memory while this one runs. Once this code cannot use it any more,
  // stop: the next command starts the right daemon.
  const memoryOptions = {
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  };
  const schemaTimer = setInterval(() => {
    const problem = memoryProblem(memory.db, join(context.vault, 'mypi.sqlite'), memoryOptions);
    if (!problem) return;
    log(`stopping: ${problem}`);
    void shutdown();
  }, 60_000);
  schemaTimer.unref();
  const idleTimer = setInterval(() => {
    if (
      events.listeners === 0 &&
      !d.busy() &&
      !jobs.running &&
      !aliveChecks.some((check) => check()) &&
      Date.now() - lastActivity > 30 * 60_000
    )
      void shutdown();
  }, 60_000);
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
