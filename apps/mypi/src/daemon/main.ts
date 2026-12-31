import { spawn } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, sep } from 'node:path';
import type { Server } from 'node:http';
import { holdLock } from './lock.js';
import type { RunReads } from './run-reads.js';
import {
  cleanText,
  consolidateWithModel,
  keepReviewed,
  keptNote,
  keptOf,
  keptWhenWritten,
  latestEpisode,
  type Llm,
  LocalEmbedder,
  Memory,
  memoryProblem,
  newBatch,
  resetSession,
  type Row,
  setSessionFlags,
  toEpisode,
  typedIn,
  verifyEmbeddingModel,
  withRuleUse,
  type Writer,
} from '@mypi/memory';
import {
  ago,
  contentWords,
  ipc,
  ITEM_KINDS,
  ITEM_TYPES,
  isOtherAgent,
  isPrivateFolder,
  pathsField,
  UserError,
  writeJsonAtomic,
  type FeedProvider,
  type ItemKind,
  type ItemType,
  type MemoryItem,
  type OtherAgent,
  validatePatch,
  goalAtWorkLine,
  goalRef,
  goalsAtWork,
  type GoalAtWork,
} from '@mypi/shared';
import type { AgentEdit } from '@mypi/team';
import type { ResolvedContext } from '../context.js';
import { modelTroubles, noteModel, type HeardModel } from '../model-health.js';
import { contextLlm } from '../models.js';
import { quietPi } from '../pi.js';
import { BUILD, COMMAND, VERSION } from '../version.js';
import { goalsFor } from './agents.js';
import { expertsForPrompt } from './experts.js';
import { bool, int, optStr, str, strList } from './body.js';
import { snapshotChecks } from './evidence.js';
import { Jobs } from './jobs.js';
import {
  channels,
  draining,
  Events,
  inflight,
  jsonServer,
  type Handler,
  type Upgrade,
} from './server.js';

export interface DaemonContext {
  context: ResolvedContext;
  memory: Memory;
  events: Events;
  jobs: Jobs;
  routes: Map<string, Handler>;
  llm: () => Promise<Llm | null>;
  /** Hears what came of each model call (0.35), so a refused sign-in or model is told. */
  heardModel: HeardModel;
  log: (line: string) => void;
  busy: () => boolean;
  addBusy: (check: () => boolean) => void;
  /** Keeps the daemon from exiting when idle (but does not block replacing it with a new build). */
  addAlive: (check: () => boolean) => void;
  /** Mark activity (web requests count as use). */
  touch: () => void;
  /**
   * Run `start` once this daemon leads the memory (holds its lock): timers, loops, the web port,
   * team sync. During a hand-over the new daemon already answers requests, but only the leader
   * runs background work.
   */
  lead: (start: () => void) => void;
  /**
   * Run `stop` when this daemon stops (a hand-over, `mypi daemon stop`, idle): it should take no
   * new work and finish what it has. Every hook runs at once; each caps its own wait.
   */
  onStop: (stop: () => Promise<void>) => void;
  /** Two-way channels by their `Upgrade:` kind (0.18: `mypi-live` from each Pi session). */
  upgrades: Map<string, Upgrade>;
  /** Feed topics besides `events` (0.18: `session`), for the local page and paired browsers. */
  topics: Map<string, FeedProvider>;
  /** The page about you (0.35), for your own Ask MyPi. Set once the team plugin runs. */
  myPage?: () => { text: string; at: number } | null;
  /**
   * What an agent hears before it changes files that a teammate's agent changed lately (0.36), from this computer alone.
   * Set with the team plugin.
   */
  headsUp?: (edit: AgentEdit) => string | null;
  /** The goals of a team's board that this person has at work in a project (0.36). Set with the team plugin. */
  goalsAt?: (project: string) => GoalAtWork[];
  /** What a chat may read whose words end with a team (0.35, run-reads.ts). Set with the team plugin. */
  runReads?: RunReads;
  /**
   * The session a tool call from Claude Code or Codex belongs to (0.27). Set by the agent routes,
   * which hear of sessions from the hooks; `hint` is the id the caller sent, if any.
   */
  resolveSession?: (
    agent: OtherAgent,
    cwd: string | undefined,
    hint: string | undefined,
  ) => string | undefined;
}
/** Extra route groups (research, web UI) register themselves here. */
export type DaemonPlugin = (daemon: DaemonContext) => void | Promise<void>;
const plugins: DaemonPlugin[] = [];
export const registerDaemonPlugin = (plugin: DaemonPlugin) => plugins.push(plugin);

/** The routes of memory itself: recall, search, notes, settings. Exported for tests. */
export function memoryRoutes(d: DaemonContext) {
  const { memory, routes, jobs, events } = d;
  const kind = (value: unknown) =>
    ITEM_KINDS.includes(value as ItemKind) ? (value as ItemKind) : undefined;
  const type = (value: unknown) =>
    ITEM_TYPES.includes(value as ItemType) ? (value as ItemType) : undefined;
  routes.set('/session/start', async (b) => {
    const session = str(b, 'session');
    const project = memory.project(str(b, 'cwd'));
    memory.workIn(str(b, 'cwd'));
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
    const session = str(b, 'session');
    // Pi compacted: its agent forgot what MyPi showed it, so team rules may come again (0.34).
    resetSession(memory.db, session);
    jobs.extractSoon(session);
    return { ok: true };
  });
  routes.set('/session/end', (b) => {
    jobs.extractSoon(str(b, 'session'));
    return { ok: true };
  });
  /**
   * The session a call counts under. One from Claude Code or Codex names its agent (0.27), and the
   * hooks know its session better than the caller does. Any other caller is taken at its word.
   */
  const sessionOf = (b: Record<string, unknown>, hint: string | undefined) =>
    isOtherAgent(b.agent) ? (d.resolveSession?.(b.agent, optStr(b, 'cwd'), hint) ?? hint) : hint;
  routes.set('/recall', async (b) => {
    const session = sessionOf(b, str(b, 'session'))!;
    const [cwd, exclude] = [str(b, 'cwd'), strList(b, 'exclude', 2000)];
    const prompt = typeof b.prompt === 'string' ? b.prompt : '';
    // 0.38: Pi asks with a short follow-up only for its `@name`. It gets the expert, and no notes, as before.
    const short = !isOtherAgent(b.agent) && !bool(b, 'first') && contentWords(prompt) < 3;
    const recall = short
      ? (() => {
          const project = memory.project(cwd);
          return {
            text: '',
            lines: [],
            tokens: 0,
            project: { id: project.id, name: project.name },
          };
        })()
      : await memory.recall({
          session,
          cwd,
          prompt,
          ...(typeof b.recent === 'string' ? { recent: b.recent } : {}),
          exclude,
          first: bool(b, 'first'),
          fullBrief: bool(b, 'fullBrief'),
        });
    // 0.36: in Pi, whose extension asks here, the goals its person has come with the notes. The hooks say them in Claude Code
    // and Codex (agents.ts), and a tool that asks for the notes gets the notes.
    const goals = isOtherAgent(b.agent) || short ? [] : goalsFor(d, session, cwd, exclude);
    // 0.38: so do its project's experts, at the start and by `@name`.
    const experts = isOtherAgent(b.agent)
      ? { text: [], lines: [] }
      : expertsForPrompt(d, session, cwd, prompt, bool(b, 'first'));
    if (!goals.length && !experts.text.length) return recall;
    return {
      ...recall,
      text: [recall.text, goals.length ? goalsAtWork(goals) : '', ...experts.text]
        .filter(Boolean)
        .join('\n'),
      lines: [
        ...recall.lines,
        ...goals.map((goal) => ({ ref: goalRef(goal), label: 'goal', text: goalAtWorkLine(goal) })),
        ...experts.lines,
      ],
    };
  });
  routes.set('/memory/used', (b) => ({
    used: memory.used(str(b, 'session'), strList(b, 'cited')),
  }));
  routes.set('/memory/search', (b) => {
    // With a session (0.27) the notes found are logged for it; without one, nothing is.
    const session = sessionOf(b, optStr(b, 'session', 200));
    return memory.search(str(b, 'query'), {
      ...(optStr(b, 'cwd') ? { cwd: optStr(b, 'cwd')! } : {}),
      ...(optStr(b, 'scope', 200) ? { project: optStr(b, 'scope', 200)! } : {}),
      archive: bool(b, 'archive'),
      limit: Number(b.limit ?? 10),
      ...(session ? { session } : {}),
    });
  });
  /** An agent that writes a note (0.34.2): its session, which says what it was given, and what was typed there. */
  const writerOf = async (b: Record<string, unknown>): Promise<Writer> => {
    const session = sessionOf(b, optStr(b, 'session', 200));
    return session ? { said: await typedIn(memory.db, session), session } : {};
  };
  /** A note is saved or changed: by a person at once, by an agent once it is known what they typed. */
  const writes =
    (
      byAgent: (b: Record<string, unknown>) => boolean,
      write: (b: Record<string, unknown>, writer?: Writer) => unknown,
    ) =>
    (b: Record<string, unknown>) =>
      byAgent(b) ? writerOf(b).then((writer) => write(b, writer)) : write(b);
  /** The answer to an agent whose note stays with its person. */
  const written = <T extends MemoryItem>(item: T, batch: string, kept: boolean) => ({
    ...item,
    batch,
    ...(kept ? { note: keptNote(item.id) } : {}),
  });
  const sourceOf = (b: Record<string, unknown>) =>
    typeof b.source === 'string' &&
    /^(tool|user|tool:(claude-code|codex)|research:[\w-]+)$/.test(b.source)
      ? b.source
      : 'user';
  const save = (b: Record<string, unknown>, writer?: Writer) => {
    const batch = newBatch('save');
    const source = sourceOf(b);
    // Where it applies (0.34): a note with paths is a project note.
    const paths = pathsField(b.paths);
    const item = memory.remember(str(b, 'text', 600), {
      ...(writer ? { byModel: writer } : {}),
      cwd: str(b, 'cwd'),
      ...(kind(b.kind) ? { kind: kind(b.kind)! } : {}),
      ...(type(b.type) ? { type: type(b.type)! } : {}),
      ...(paths ? { paths } : {}),
      source,
      // A run's note built from what it measured (0.30); only a run's notes can say so.
      ...(b.measured === true && source.startsWith('research:') ? { measured: true } : {}),
      // Kept from the team from the start (0.35), on your own computers: run-reads.ts asks for it.
      ...(b.kept === 'me' ? { kept: 'me' as const } : {}),
      batch,
    });
    events.emit('memory.changed', { op: 'add', id: item.id });
    memory.workIn(str(b, 'cwd'));
    return written(item, batch, !!writer && keptOf(item) !== null);
  };
  routes.set(
    '/memory/save',
    writes((b) => sourceOf(b) !== 'user', save),
  );
  // A team rule comes with its three numbers (0.34).
  routes.set('/memory/get', (b) => withRuleUse(memory.db, [memory.items.require(int(b, 'id'))])[0]);
  routes.set('/memory/list', (b) => {
    const cwd = optStr(b, 'cwd');
    const statuses = bool(b, 'all')
      ? (['active', 'pinned', 'retired', 'superseded'] as const)
      : (['active', 'pinned'] as const);
    return withRuleUse(
      memory.db,
      memory.items.list({
        ...(cwd && !bool(b, 'everywhere') ? { project: memory.project(cwd).id } : {}),
        status: [...statuses],
        ...(kind(b.kind) ? { kind: kind(b.kind)! } : {}),
        ...(optStr(b, 'query') ? { query: optStr(b, 'query')! } : {}),
        ...(bool(b, 'review') ? { review: true } : {}),
        limit: Math.min(1000, Number(b.limit ?? 200)),
      }),
    );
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
  const edit = (b: Record<string, unknown>, writer?: Writer) => {
    const old = int(b, 'id');
    const batch = newBatch('edit');
    // 0.34: `paths` changes where it applies ([] clears them); the text may then be left out.
    const paths = pathsField(b.paths);
    const before = paths === undefined ? null : memory.items.require(old);
    if (paths && before?.kind === 'profile')
      throw new UserError('A note about you applies everywhere, so it has no paths.');
    const text = before ? (optStr(b, 'text', 600) ?? before.text) : str(b, 'text', 600);
    // Only the paths of your own note changed: it changes in place, as an ordinary update.
    if (before && !before.author && cleanText(text) === before.text) {
      const item = memory.items.update(old, { paths: paths ?? null }, 'edit', 'user', batch);
      events.emit('memory.changed', { op: 'edit', id: old });
      return { ...item, batch };
    }
    const note = memory.items.require(old);
    const kept =
      writer && note.kind === 'project' && !keptOf(note)
        ? keptWhenWritten(memory.db, memory.items, text, {
            ...writer,
            project: note.project,
            old: note,
          })
        : null;
    const next = memory.items.supersede(
      old,
      text,
      kept ? 'user correction (agent)' : 'user correction',
      batch,
      undefined,
      undefined,
      paths,
      kept,
    );
    events.emit('memory.changed', { op: 'edit', id: next.id, old });
    return written(next, batch, kept !== null);
  };
  // `agent` (0.34.2): Claude Code or Codex wrote it, not the person.
  routes.set(
    '/memory/edit',
    writes((b) => isOtherAgent(b.agent), edit),
  );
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
    if (b.patch && typeof b.patch === 'object') {
      const patch = validatePatch(b.patch as Record<string, unknown>);
      // 0.33: whether cards post by themselves is the person's choice. A request that names an
      // agent (its tools, its hooks) never changes it. A shell run as the person is not stopped.
      const asked = b.agent !== undefined && b.agent !== null;
      if (asked && 'evidencePost' in patch)
        throw new UserError(
          'Only you choose whether MyPi posts evidence.',
          `Run \`${COMMAND} settings evidence-post\` yourself, in a terminal.`,
          'BAD_REQUEST',
        );
      // 0.34: whether counts of team rules' use leave this computer is the person's choice too.
      if (asked && 'teamShareUse' in patch)
        throw new UserError(
          'Only you choose whether MyPi sends how team rules are used.',
          `Run \`${COMMAND} settings team-share-use\` yourself, in a terminal.`,
          'BAD_REQUEST',
        );
      // 0.35: how many answers go to teammates without the person is theirs to choose as well.
      if (asked && 'agentAnswersPerDay' in patch)
        throw new UserError(
          'Only you choose how many answers your MyPi sends by itself.',
          `Run \`${COMMAND} settings agent-answers-per-day\` yourself, in a terminal.`,
          'BAD_REQUEST',
        );
      memory.updateSettings(patch as never);
    }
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
/** A live daemon recorded in daemon.json that still answers on its socket, if any. */
async function otherDaemon(file: string): Promise<{ pid: number; build: string } | null> {
  try {
    const { pid, socket } = JSON.parse(readFileSync(file, 'utf8')) as {
      pid?: number;
      socket?: string;
    };
    if (!pid || pid === process.pid || !socket) return null;
    process.kill(pid, 0);
    const health = await ipc<{ build: string; pid: number }>(socket, '/health', undefined, {
      timeout: 1000,
    });
    return { pid: health.pid ?? pid, build: health.build };
  } catch {
    return null;
  }
}
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The release folder the installed launcher runs (`mypi-X.Y.Z-platform`), if installed so. */
function installedRelease(): string | null {
  try {
    const bin = join(process.env.HOME ?? homedir(), '.local', 'bin', COMMAND);
    return /^# MyPi launcher \(install\.sh\): (\S+)$/m.exec(readFileSync(bin, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}
/** The release folder this process runs from, if it is an installed release. */
const ownRelease = () =>
  (process.argv[1] ?? '').split(sep).find((part) => /^mypi-\d+\.\d+\.\d+/.test(part)) ?? null;
/** The socket's folder must be ours; under /tmp it must also be private to us and not a link. */
export async function privateFolder(dir: string): Promise<void> {
  if (!isPrivateFolder(dir))
    throw new UserError(
      `The folder for MyPi's socket (${dir}) is not private to you.`,
      'Remove it, or set MYPI_DATA_DIR to a shorter folder, then start MyPi again.',
    );
}
export interface DaemonOptions {
  /** Replace the daemon that runs this memory now, unless it already runs this build. */
  takeOver?: boolean;
  /** Replace it even when it runs this build (`mypi daemon restart`). */
  restart?: boolean;
}
/**
 * Run the per-context daemon until idle. One daemon leads a memory: the one holding
 * `daemon.lock`. Without `takeOver`, this one exits quietly when another runs. With it, this one
 * gets ready beside the old one, puts its socket in place in one step (clients never find no
 * socket), and the old one finishes its requests and stops; this one then leads.
 */
export async function runDaemon(
  context: ResolvedContext,
  options: DaemonOptions = {},
): Promise<void> {
  // A stop asked for while starting is done as soon as there is something to stop.
  let shutdown: (() => Promise<void>) | null = null;
  let stopAsked = false;
  const onSignal = () => {
    stopAsked = true;
    if (shutdown) void shutdown();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  // Pi sessions run inside this process (and in the coordinators it starts, which inherit this
  // environment): give them the same defaults as the Pi that `mypi` starts.
  quietPi(process.env);
  const socket = context.dirs.socket;
  await mkdir(context.dirs.state, { recursive: true, mode: 0o700 });
  await privateFolder(dirname(socket));
  const logFile = join(context.dirs.state, 'daemon.log');
  const log = (line: string) =>
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  const stateFile = join(context.dirs.state, 'daemon.json');
  const lockFile = join(context.dirs.state, 'daemon.lock');
  let lock = holdLock(lockFile);
  const old = await otherDaemon(stateFile);
  if (!options.takeOver) {
    if (!lock)
      return log(
        `another daemon${old ? ` (pid ${old.pid})` : ''} already runs this memory; exiting`,
      );
    if (old) {
      lock.release();
      return log(`another daemon (pid ${old.pid}) already runs this memory; exiting`);
    }
  } else if (old?.build === BUILD && !options.restart) {
    lock?.release();
    return log(`the running daemon (pid ${old.pid}) is already ${BUILD}; nothing to take over`);
  } else if (lock && old) {
    // A daemon from before 0.16 holds no lock and removes the socket itself when it stops: let
    // it stop first, or it would remove ours.
    log(`asking the older daemon (pid ${old.pid}, ${old.build}) to stop`);
    await ipc(socket, '/shutdown', {}).catch(() => {});
    for (let i = 0; i < 150 && running(old.pid); i++) await sleep(100);
    if (running(old.pid)) {
      lock.release();
      return log(`the older daemon (pid ${old.pid}) did not stop; leaving it running`);
    }
  }
  if (lock && existsSync(socket)) {
    try {
      await ipc(socket, '/health', undefined, { timeout: 1000 });
      lock.release();
      return log('a daemon without a record answers on the socket; exiting');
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
  const heardModel: HeardModel = (model, error) => noteModel(memory.db, model, error);
  let llmCache: { at: number; value: Llm | null } | undefined;
  const llm = async () => {
    if (llmCache && Date.now() - llmCache.at < 60_000) return llmCache.value;
    const override = (memory.settings() as { model?: string }).model ?? null;
    const value = await contextLlm(context.dirs.agent, override, { heard: heardModel }).catch(
      () => null,
    );
    llmCache = { at: Date.now(), value };
    return value;
  };
  const jobs = new Jobs({
    memory,
    events,
    llm,
    backups: join(context.dirs.state, 'backups'),
    log,
    // 0.33: the code each session's check saw, kept while it is still that code.
    afterIndex: () => snapshotChecks(memory.db, { log }),
  });
  const routes = new Map<string, Handler>();
  const busyChecks: (() => boolean)[] = [];
  const aliveChecks: (() => boolean)[] = [];
  const leaders: (() => void)[] = [];
  const stopHooks: (() => Promise<void>)[] = [];
  let leading = false;
  let lastActivity = Date.now();
  const d: DaemonContext = {
    context,
    memory,
    events,
    jobs,
    routes,
    llm,
    heardModel,
    log,
    busy: () => inflight.count > 0 || jobs.running || busyChecks.some((check) => check()),
    addBusy: (check) => void busyChecks.push(check),
    addAlive: (check) => void aliveChecks.push(check),
    touch: () => void (lastActivity = Date.now()),
    lead: (start) => (leading ? start() : void leaders.push(start)),
    onStop: (stop) => void stopHooks.push(stop),
    upgrades: new Map(),
    topics: new Map(),
  };
  memoryRoutes(d);
  const server: Server = jsonServer(
    routes,
    events,
    () => (lastActivity = Date.now()),
    log,
    d.upgrades,
    d.topics,
  );
  // The socket is ours while its inode is the one we put in place. A successor replaces it.
  let inode = -1;
  const ours = () => {
    try {
      return lstatSync(socket).ino === inode;
    } catch {
      return false;
    }
  };
  const timers: ReturnType<typeof setInterval>[] = [];
  let closing = false;
  shutdown = async () => {
    if (closing) return;
    closing = true;
    for (const timer of timers) clearInterval(timer);
    // First keep answering for a second, each reply with "Connection: close": connections that
    // reached this daemon just before a successor replaced the socket are still served, and
    // kept-alive ones end cleanly. Then take no new connections, end the event streams (clients
    // reconnect, to the successor if there is one), let requests in flight finish (up to 15 s),
    // and close the memory and let go of the lock.
    draining.on = true;
    events.close();
    // The web page and remote calls stop taking work too, and finish what they have.
    const stopping = Promise.allSettled(
      stopHooks.map((stop) => stop().catch((error: unknown) => log(`stopping: ${String(error)}`))),
    );
    await sleep(1_000);
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    const cap = setTimeout(() => server.closeAllConnections(), 15_000);
    await closed;
    clearTimeout(cap);
    await stopping;
    // Then the sessions' channels: each reconnects, to the successor if there is one.
    for (const channel of [...channels]) channel.close();
    await jobs.stop();
    await memory.embedder?.close?.();
    memory.close();
    if (ours()) rmSync(socket, { force: true });
    lock?.release();
    log('stopped');
    process.exit(0);
  };
  routes.set('/health', () => ({
    build: BUILD,
    version: VERSION,
    pid: process.pid,
    context: context.name,
    busy: d.busy(),
    // Started by the systemd unit (autostart): replace it from inside, through /daemon/replace.
    supervised: !!process.env.MYPI_PIDFILE,
  }));
  // A successor started by this daemon itself, so it stays inside the unit that supervises it.
  routes.set('/daemon/replace', (body) => {
    const command = Array.isArray(body.command) ? body.command.map(String) : [];
    if (!command[0] || !isAbsolute(command[0]) || !existsSync(command[0]))
      throw new UserError('Give the command that starts the new background service.');
    const out = openSync(logFile, 'a', 0o600);
    const child = spawn(
      command[0]!,
      [...command.slice(1), 'daemon', 'run', '--context', context.id, '--take-over', '--restart'],
      { detached: true, stdio: ['ignore', out, out], env: { ...process.env, MYPI_DAEMON: '1' } },
    );
    child.on('error', (error) => log(`could not start ${command[0]}: ${String(error)}`));
    child.unref();
    closeSync(out);
    return { ok: true };
  });
  routes.set('/shutdown', (body) => {
    // A MyPi from before 0.16 sends no build: it wants to replace this daemon with its own,
    // older one. That would run the memory on older code, so it is refused.
    if (typeof body.from !== 'string')
      return { ok: false, refused: `This daemon is ${BUILD}; a newer MyPi stops it.` };
    setTimeout(() => void shutdown?.(), 50);
    return { ok: true };
  });
  routes.set('/status', async () => {
    const model = await llm();
    return {
      ...memory.status(context.name, {
        model: model?.label ?? null,
        embeddings: memory.embedder ? 'on' : 'missing',
      }),
      // 0.35: signed in and chosen is not the same as able to run.
      troubles: modelTroubles(memory.db),
    };
  });
  for (const plugin of plugins) await plugin(d);
  // Listen on a name of our own, then put it in place in one step. libuv removes only that own
  // name when this server closes, never a successor's socket.
  const own = join(dirname(socket), `d${process.pid}.s`);
  rmSync(own, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Only this user may connect: every process that reaches the socket acts as the owner.
    const umask = process.umask(0o077);
    server.listen(own, () => {
      process.umask(umask);
      chmodSync(own, 0o600);
      resolve();
    });
  });
  if (stopAsked) {
    memory.close();
    rmSync(own, { force: true });
    lock?.release();
    return log('stopped before it started');
  }
  renameSync(own, socket);
  inode = lstatSync(socket).ino;
  // Under the systemd unit (autostart), this daemon is the unit's main process from now on: its
  // pid goes in the unit's PID file. The one it replaced never removes the file.
  if (process.env.MYPI_PIDFILE) writeFileSync(process.env.MYPI_PIDFILE, `${process.pid}\n`);
  await writeJsonAtomic(stateFile, { pid: process.pid, build: BUILD, started: Date.now(), socket });
  log(`started ${BUILD} pid ${process.pid}${options.takeOver ? ' (taking over)' : ''}`);
  // Leading: wait until the old daemon let go of the lock. It notices its socket was replaced
  // (below) and is told directly too. If another new daemon replaced ours meanwhile, it wins.
  if (!lock) {
    if (old) {
      try {
        process.kill(old.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    for (let waited = 0; !lock; waited += 100) {
      if (!ours() || stopAsked) {
        log(stopAsked ? 'stopped while taking over' : 'another daemon took over first; exiting');
        server.close();
        memory.close();
        return process.exit(0);
      }
      if (waited && waited % 30_000 === 0) log('still waiting for the older daemon to stop');
      await sleep(100);
      lock = holdLock(lockFile);
    }
    log('leading this memory');
  }
  leading = true;
  for (const start of leaders.splice(0)) start();
  jobs.start();
  if (stopAsked) return void shutdown();
  // Another MyPi may upgrade the memory while this one runs. Once this code cannot use it any more,
  // stop: the next command starts the right daemon.
  const memoryOptions = {
    backups: join(context.dirs.state, 'backups'),
    release: `MyPi ${VERSION}`,
  };
  const every = (ms: number, fn: () => void) => {
    const timer = setInterval(fn, ms);
    timer.unref();
    timers.push(timer);
  };
  every(60_000, () => {
    const problem = memoryProblem(memory.db, join(context.vault, 'mypi.sqlite'), memoryOptions);
    if (!problem) return;
    log(`stopping: ${problem}`);
    void shutdown?.();
  });
  // A successor put its socket in place: finish and stop.
  every(2_000, () => {
    if (ours()) return;
    log('another daemon took over the socket; stopping');
    void shutdown?.();
  });
  // Follow updates: once a newer MyPi is installed and nothing is running here, hand over to it.
  let triedAt = 0;
  every(5 * 60_000, () => {
    const next = installedRelease();
    const mine = ownRelease();
    if (!next || !mine || next === mine || d.busy() || jobs.running) return;
    if (Date.now() - triedAt < 3_600_000) return;
    triedAt = Date.now();
    log(`${next} is installed; handing over to it`);
    spawnLauncher(context, ['--take-over'], log);
  });
  const idleTimer = setInterval(() => {
    if (
      events.listeners === 0 &&
      channels.size === 0 &&
      !d.busy() &&
      !jobs.running &&
      !aliveChecks.some((check) => check()) &&
      Date.now() - lastActivity > 30 * 60_000
    )
      void shutdown?.();
  }, 60_000);
  timers.push(idleTimer);
}
/** Start a daemon through the installed launcher (the newest release), detached. */
function spawnLauncher(context: ResolvedContext, extra: string[], log: (line: string) => void) {
  const bin = join(process.env.HOME ?? homedir(), '.local', 'bin', COMMAND);
  try {
    const out = openSync(join(context.dirs.state, 'daemon.log'), 'a', 0o600);
    const child = spawn(bin, ['daemon', 'run', '--context', context.id, ...extra], {
      detached: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, MYPI_DAEMON: '1' },
    });
    child.on('error', (error) => log(`could not start ${bin}: ${String(error)}`));
    child.unref();
    closeSync(out);
  } catch (error) {
    log(`could not start ${bin}: ${String(error)}`);
  }
}
