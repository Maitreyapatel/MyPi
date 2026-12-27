import { existsSync, accessSync, constants, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { detectAll } from '@mypi/harness';
import { verifyEmbeddingModel } from '@mypi/memory';
import { bwrapAvailable, sandboxSupported } from '@mypi/research';
import {
  ago,
  findSetting,
  ipc,
  OTHER_AGENTS,
  parseSettingArg,
  piAgentDir,
  runState,
  SETTINGS,
  startToBest,
  validatePatch,
  type HomeView,
  type MemoryStatus,
  type ModelTrouble,
  type MyPiView,
  type SettingSpec,
  UserError,
} from '@mypi/shared';
import type { Contexts, ResolvedContext } from '../context.js';
import { call, ensureDaemon } from '../daemon/client.js';
import { missingPackages, piBinary, PI_VERSION } from '../launch.js';
import { troubleOf } from '../model-health.js';
import { contextDefaultModel, modelStatus, readSettings } from '../models.js';
import { saveChoice } from '../first-run.js';
import { emit, flag, out, parseFlags } from '../output.js';
import { BUILD, COMMAND, VERSION } from '../version.js';
import { attemptsDone } from './research.js';

export async function setup(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json', 'cloud', 'local']);
  const { context, created } = await contexts.setup(
    flag(flags, 'name') ?? 'Personal',
    flag(flags, 'path'),
  );
  // For scripts: answer the first-run question up front (--cloud signs in, --local stays local).
  const choice = flags.values.has('cloud') ? 'cloud' : flags.values.has('local') ? 'local' : null;
  if (choice) await saveChoice(choice);
  emit(flags, { context: context.name, vault: context.vault, created, choice }, () => [
    created
      ? `Created "${context.name}" with memory stored in ${context.vault}.`
      : `Using "${context.name}" (${context.vault}).`,
    ...(choice === 'local' ? ['Staying local. Nothing leaves this computer.'] : []),
    `Next: run \`${COMMAND}\` to start Pi, then type /login once to connect your model provider.`,
  ]);
  if (choice === 'cloud') {
    const { teamCommand } = await import('./team.js');
    await teamCommand(contexts, [
      'login',
      ...(flag(flags, 'server') ? [flag(flags, 'server')!] : []),
    ]);
  }
}
interface ResearchSummary {
  tasks: {
    name: string;
    state: string;
    openQuestions?: number;
    /** Paused by its provider's limit: it reads running (0.32). */
    resumeAt?: number | null;
    experiments: number;
    kept: number;
    maxExperiments: number | null;
    best: number | null;
    baseline: number | null;
  }[];
}
/**
 * Learning with no model for it (0.32): optional, since Claude Code or Codex can do the work. Only
 * sessions that wait to be learned from say how to give Pi a model.
 */
export function learningWithoutModel(pending: number): string {
  const off = 'Learning: off until Pi has a model (optional).';
  return pending
    ? `${off} ${pending} session${pending === 1 ? ' waits' : 's wait'} to be learned from: start \`${COMMAND}\` and type /login.`
    : off;
}
export async function status(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json']);
  const context = await contexts.current(flag(flags, 'context'));
  if (!context) return out(`MyPi is not set up yet. Run \`${COMMAND} setup\`.`);
  const memory = await call<MemoryStatus>(context, '/status');
  const research = await call<ResearchSummary>(context, '/research/list', {}).catch(
    () => ({ tasks: [] }) as ResearchSummary,
  );
  const home = await call<HomeView>(context, '/home', {}).catch(() => null);
  const agents = await agentLines(context);
  const cloud = await call<CloudSummary>(context, '/cloud/status', {
    cwd: process.cwd(),
    mark: !flags.json,
  }).catch(() => null);
  const next = home?.start?.steps.find((s) => !s.done);
  emit(flags, { memory, research, next: next ?? null, start: home?.start ?? null }, () => {
    const notes = memory.items.active + memory.items.pinned;
    const lines = [
      `MyPi ${VERSION} · context "${context.name}" · ${context.vault}`,
      '',
      `Memory: ${notes} note${notes === 1 ? '' : 's'} (${memory.items.pinned} pinned), ${memory.episodes} session summaries, ${memory.archived} archived messages from ${memory.sessions} sessions.`,
      memory.extraction.enabled
        ? memory.extraction.model
          ? `Learning: on, using ${memory.extraction.model} (${memory.extraction.callsToday}/${memory.extraction.dailyLimit} calls today${memory.extraction.pending ? `, ${memory.extraction.pending} sessions waiting` : ''}).`
          : learningWithoutModel(memory.extraction.pending)
        : `Learning: off (turn on with \`${COMMAND} settings learning on\`).`,
      `Search: ${memory.embeddings === 'on' ? 'keywords + meaning' : `keywords only (run \`${COMMAND} memory install-search\` for better matching)`}.`,
      memory.lastRecall
        ? `Last recall: ${memory.lastRecall.refs.length} notes, ${ago(memory.lastRecall.at)}.`
        : 'Last recall: none yet.',
    ];
    for (const a of agents) lines.push(`${a.text}.`);
    lines.push(...cloudSummary(cloud));
    if (next) {
      // "Next step: pick a repository and a goal.", then how, then the commands (0.32 wording).
      lines.push(
        '',
        `Next step: ${next.label[0]!.toLowerCase()}${next.label.slice(1)}. ${next.how}`,
      );
      for (const c of next.commands ?? [])
        lines.push(`  ${c.command}${c.where ? `   # ${c.where}` : ''}`);
    }
    if (research.tasks.length) {
      lines.push('', 'Research:');
      for (const t of research.tasks.slice(0, 8))
        lines.push(
          `  ${t.name.padEnd(24)} ${runState(t).label.padEnd(9)} ${attemptsDone(t)}${t.best !== null ? `, ${startToBest(t.baseline, t.best)}` : ''}`,
        );
    }
    return lines;
  });
}
interface AgentRow {
  agent: string;
  label: string;
  installed: string | null;
  mcp: boolean;
  hooks: boolean;
  /** 0.34: the hook before an edit (team rules). Left out by an older background service. */
  edits?: boolean;
  learning: boolean;
  backfill: boolean;
  sessions: number;
  learned: number;
  lastHook: { at: number; text: string } | null;
  /** 0.23: its version, whether MyPi can run it here (sessions, research, chats), the fix. */
  version?: string | null;
  canRun?: boolean;
  why?: string | null;
  trusted?: boolean | null;
}
/** One line per installed agent: connected or not, and what MyPi has learned from it. */
async function agentLines(context: ResolvedContext) {
  const { agents } = await call<{ agents: AgentRow[] }>(context, '/agents/status').catch(() => ({
    agents: [] as AgentRow[],
  }));
  return agents
    .filter((a) => a.installed)
    .map((a) => {
      const connected = a.mcp && a.hooks;
      const learning = a.learning
        ? `learning on, ${a.learned}/${a.sessions} sessions learned${a.backfill ? ' (with the 30 days before)' : ''}`
        : 'learning off';
      const hook = a.lastHook ? `, notes added ${ago(a.lastHook.at)}` : '';
      const version = a.version ? ` ${a.version}` : '';
      // Codex runs a new hook only after the person trusted it there.
      const untrusted = connected && a.trusted === false;
      // 0.34: without the edit hook, team rules come only with prompts.
      const noEdits = connected && a.edits === false;
      const runs = a.canRun
        ? '; sessions, research and chats can use it'
        : a.why
          ? `; to run it from MyPi: ${a.why}`
          : '';
      const what = a.edits
        ? 'tools, notes with each prompt, team rules at each edit'
        : 'tools and notes with each prompt';
      return {
        // Connected is what memory needs; running it from MyPi is said in the line.
        state: (connected && !untrusted && !noEdits ? 'ok' : 'optional') as 'ok' | 'optional',
        text: connected
          ? `${a.label}${version}: connected (${what}), ${learning}${hook}${runs}`
          : `${a.label}${version}: ${a.mcp || a.hooks ? 'partly connected' : 'not connected'}`,
        fix: !connected
          ? `Run \`${COMMAND} connect ${a.agent}\` to use MyPi there.`
          : untrusted
            ? 'Start codex and trust MyPi’s hooks when it says hooks need review.'
            : `Run \`${COMMAND} connect ${a.agent}\` to add team rules at each edit.`,
      };
    });
}
/** One doctor line: ✓ fine, ✗ needs fixing, ○ optional or informational. */
function line(state: 'ok' | 'bad' | 'optional', text: string, fix = '') {
  out(
    `${state === 'ok' ? '✓' : state === 'bad' ? '✗' : '○'} ${text}${state !== 'ok' && fix ? `\n    ${fix}` : ''}`,
  );
  return state !== 'bad';
}
export interface CloudLineStatus {
  server: string | null;
  name: string | null;
  user: { name: string } | null;
  state: string;
  newer?: { latest: string; minimum: string; behind: boolean } | null;
  projects?: { personal: boolean }[];
  cantSync?: { name: string; why: string }[];
  links?: { folder: string; name: string }[];
}
interface CloudSummary extends CloudLineStatus {
  notice?: string | null;
  synced?: number | null;
  me?: { on: boolean; available: boolean };
}
/** `mypi status`: one line on what syncs, what needs you, and the notice after an upgrade. */
export function cloudSummary(status: CloudSummary | null): string[] {
  if (!status?.server)
    return [`Cloud: not signed in, so everything stays here (\`${COMMAND} login\`).`];
  const lines: string[] = [];
  if (status.notice) lines.push(status.notice);
  const n = status.projects?.length ?? 0;
  const cant = status.cantSync?.length ?? 0;
  const asks = status.links?.length ?? 0;
  // A team's own server has no private workspace, and nothing of it is in a cloud (0.35.5).
  const where = status.me && !status.me.available ? 'Team server' : 'Cloud';
  lines.push(
    status.state === 'ok'
      ? `${where}: ${n} project${n === 1 ? '' : 's'} syncing to ${status.name ?? status.server}${status.synced ? `, last sync ${ago(status.synced)}` : ''}${asks ? ` · ${asks} need${asks === 1 ? 's' : ''} you` : ''}${cant ? ` · ${cant} can't (\`${COMMAND} cloud\`)` : ''}.`
      : `${where}: ${status.name ?? status.server} is ${status.state === 'signed-out' ? 'signed out' : status.state} (\`${COMMAND} cloud\`).`,
  );
  return lines;
}
/**
 * The doctor's line about the server this memory syncs with. Never a failure (local works),
 * except when the server needs a newer MyPi: nothing syncs until an upgrade.
 */
export function cloudLine(status: CloudLineStatus | null): {
  state: 'ok' | 'optional' | 'bad';
  text: string;
  fix: string;
} {
  if (!status?.server)
    return {
      state: 'optional',
      text: 'Not signed in: everything stays on this computer',
      fix: `\`${COMMAND} login\` keeps your notes on all your computers and adds the dashboard.`,
    };
  const where = `${status.name ?? 'Server'} (${status.server})`;
  if (status.state === 'ok') {
    const n = status.projects?.length ?? 0;
    const cant = status.cantSync?.length ?? 0;
    return {
      state: 'ok',
      text: `${where}, signed in as ${status.user?.name ?? 'you'} · ${n} project${n === 1 ? '' : 's'} syncing${cant ? `, ${cant} can't` : ''} · dashboard ${status.server}/app`,
      fix: cant ? `\`${COMMAND} cloud\` says why each one can't.` : '',
    };
  }
  // Turned away as too old: the one thing that fixes it is an upgrade.
  if (status.state === 'update-required')
    return {
      state: 'bad',
      text: `${where}: this server needs a newer MyPi`,
      fix: `Run \`${COMMAND} upgrade\`. Your changes wait on this computer until then.`,
    };
  return {
    state: 'optional',
    text: `${where}: ${status.state === 'signed-out' ? 'signed out' : status.state}`,
    fix:
      status.state === 'signed-out'
        ? `Sign in again with \`${COMMAND} login\`. Your notes stay on this computer.`
        : `\`${COMMAND} cloud\` shows what is wrong. Sync catches up on its own when the server answers.`,
  };
}
/** The doctor's line about the experiment sandbox: bubblewrap on Linux, none on macOS. */
export function sandboxLine(platform: NodeJS.Platform, available: boolean, installed: boolean) {
  const state: 'ok' | 'optional' = available ? 'ok' : 'optional';
  if (!sandboxSupported(platform))
    return {
      state: 'optional' as const,
      text: 'Experiment sandbox: not available on macOS',
      fix: 'Experiments run in git worktrees only, so their commands can read your files. Run research on repositories you trust.',
    };
  // Linux: bubblewrap, which some systems install but block.
  return {
    state,
    text: available
      ? 'Experiment sandbox (bubblewrap)'
      : installed
        ? 'Experiment sandbox: bubblewrap is installed but blocked'
        : 'Experiment sandbox (optional)',
    fix: installed
      ? 'This system limits user namespaces (Ubuntu 24.04 does); see docs/user/troubleshooting.md. Experiments use git worktrees meanwhile.'
      : 'Install it with `sudo apt install bubblewrap`; meanwhile experiments use git worktrees only.',
  };
}
/** An agent as doctor reads it: whether it can do the work here, and if not its one fix. */
export interface AgentReadiness {
  label: string;
  version?: string | null;
  ready: boolean;
  why?: string | null;
}
/**
 * Doctor's "An agent to do the work" (0.32): Pi with its model, Claude Code and Codex, each ready
 * or with its one fix. It passes when any can run, so Pi without a model is then only a note.
 */
export function agentCheck(
  pi: { ok: boolean; label: string; fix: string },
  others: AgentReadiness[],
): { state: 'ok' | 'bad'; lines: string[] } {
  const agents: AgentReadiness[] = [
    pi.ok
      ? { label: `Pi with ${pi.label.replace(/^Model:\s*/, '')}`, ready: true }
      : { label: 'Pi', ready: false, why: pi.fix },
    ...others,
  ];
  const any = agents.some((a) => a.ready);
  return {
    state: any ? 'ok' : 'bad',
    lines: [
      `${any ? '✓' : '✗'} An agent to do the work${any ? '' : ': none can run yet, so fix one below'}`,
      ...agents.map((a) =>
        a.ready
          ? `    ✓ ${a.label}${a.version ? ` ${a.version}` : ''}`
          : `    ○ ${a.label}: ${a.why ?? 'it cannot run here.'}`,
      ),
    ],
  };
}
/** A refusal as doctor says it: what, when, and the one thing to do. */
export const refusedWords = (t: ModelTrouble) =>
  `${t.text.replace(/\.$/, '')} (${ago(t.at)}). ${t.fix}`;
/** Pi with a model counts as ready only while that model was not refused at its last use (0.35). */
export function notRefused(
  pi: { ok: boolean; label: string; fix: string },
  model: { provider: string; model: string } | null,
  troubles: ModelTrouble[],
): { ok: boolean; label: string; fix: string } {
  const refused = pi.ok ? troubleOf(troubles, model) : undefined;
  return refused ? { ...pi, ok: false, fix: refusedWords(refused) } : pi;
}
const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) > (y![i] ?? 0);
  return false;
};
/**
 * Doctor's Node line: its version, where it comes from (MyPi's own, Homebrew, nvm, fnm, other) and
 * what it is built for. MyPi's own Node older than the one this release installs: run the install
 * line again.
 */
export function nodeLine({
  version,
  execPath,
  platform,
  arch,
  home,
  pin,
  own,
}: {
  version: string;
  execPath: string;
  platform: string;
  arch: string;
  home: string;
  /** The Node this release installs as MyPi's own (its release.json), if known. */
  pin: string | null;
  /** Whether execPath is MyPi's own Node (a marked runtime). */
  own: boolean;
}): { state: 'ok' | 'bad' | 'optional'; text: string; fix?: string } {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  const from = own
    ? "MyPi's own"
    : execPath.startsWith(join(home, '.local', 'opt', 'mypi', 'runtime'))
      ? "in MyPi's folder"
      : /\/(Cellar|homebrew)\/|\/usr\/local\/opt\//.test(execPath)
        ? 'Homebrew'
        : execPath.includes('/.nvm/')
          ? 'nvm'
          : /fnm/.test(execPath)
            ? 'fnm'
            : dirname(execPath).replace(home, '~');
  const text = `Node ${version} (${from}, ${platform}-${arch})${major > 24 ? ', newer than tested' : ''}`;
  if (major < 24 || (major === 24 && minor < 22))
    return { state: 'bad', text, fix: 'MyPi needs Node 24.22 or newer: install MyPi again.' };
  if (own && pin && newer(pin, version))
    return {
      state: 'optional',
      text: `${text}, older than ${pin}`,
      fix: 'Run the install line again to update it.',
    };
  return { state: major > 24 ? 'optional' : 'ok', text };
}
/** The Node the installed release pins (release.json next to the app), or null from source. */
const releaseNode = () => {
  try {
    const app = dirname(dirname(process.argv[1] ?? ''));
    const info = JSON.parse(readFileSync(join(dirname(app), 'release.json'), 'utf8')) as {
      node?: string;
    };
    return info.node ?? null;
  } catch {
    return null;
  }
};
export async function doctor(contexts: Contexts) {
  let healthy = true;
  const home = process.env.HOME ?? homedir();
  const runtime = join(home, '.local', 'opt', 'mypi', 'runtime');
  const node = nodeLine({
    version: process.versions.node,
    execPath: process.execPath,
    platform: process.platform,
    arch: process.arch,
    home,
    pin: releaseNode(),
    own: process.execPath.startsWith(`${runtime}/`) && existsSync(join(runtime, '.mypi-runtime')),
  });
  healthy = line(node.state, node.text, node.fix) && healthy;
  try {
    healthy =
      line(
        existsSync(await piBinary()) ? 'ok' : 'bad',
        `Pi ${PI_VERSION} (bundled)`,
        'Reinstall MyPi.',
      ) && healthy;
  } catch (error) {
    healthy = line('bad', 'Pi (bundled)', (error as Error).message);
  }
  const context = await contexts.current().catch(() => null);
  let troubles: ModelTrouble[] = [];
  if (!context) {
    line(
      'optional',
      'Memory not created yet',
      `Your first \`${COMMAND}\` creates it in ~/MyPi/Personal.`,
    );
  } else {
    // Asked of the background service: it hears what came of each model call.
    troubles = await call<MemoryStatus>(context, '/status')
      .then((status) => status.troubles ?? [])
      .catch(() => []);
    let writable = true;
    try {
      accessSync(context.vault, constants.W_OK);
    } catch {
      writable = false;
    }
    healthy =
      line(
        writable ? 'ok' : 'bad',
        `Memory folder ${context.vault}`,
        'Check that the folder exists and you can write to it.',
      ) && healthy;
    try {
      const socket = await ensureDaemon(context);
      const h = await ipc<{ build: string; pid: number }>(socket, '/health');
      healthy =
        line(
          h.build === BUILD ? 'ok' : 'bad',
          `Background service (pid ${h.pid})`,
          `Run \`${COMMAND} daemon restart\`.`,
        ) && healthy;
      const cloud = cloudLine(
        await ipc<CloudLineStatus>(socket, '/cloud/status', {}).catch(() => null),
      );
      const status = await ipc<CloudLineStatus>(socket, '/cloud/status', {}).catch(() => null);
      healthy = line(cloud.state, cloud.text, cloud.fix) && healthy;
      // Remote use: informational (local use never depends on it).
      const remote = await ipc<{
        mode: string;
        state: string;
        browsers: unknown[];
        error: string | null;
      }>(socket, '/remote/status', {}).catch(() => null);
      if (status?.server && remote)
        line(
          remote.mode !== 'off' && remote.state === 'online' ? 'ok' : 'optional',
          remote.mode === 'off'
            ? 'Remote use is off: this computer is not used from the dashboard'
            : `Remote use ${remote.mode === 'view' ? '(viewing only) ' : ''}${remote.state === 'online' ? 'connected' : remote.state}, ${remote.browsers.length} paired browser${remote.browsers.length === 1 ? '' : 's'}`,
          remote.mode === 'off'
            ? `\`${COMMAND} remote on\` lets you see memories and run research here from any browser you pair.`
            : (remote.error ?? `See \`${COMMAND} remote\`.`),
        );
      // 0.35: while your MyPi is on for a team, whether it can answer teammates from here.
      const mine = await ipc<MyPiView>(socket, '/team/agent', {}).catch(() => null);
      for (const l of mine?.ready?.lines ?? [])
        line(l.ok ? 'ok' : 'optional', `Your MyPi: ${l.text}`, l.fix);
      // Off everywhere, and the server does not know it: what it holds is older.
      if (mine?.unsent && !mine.ready)
        line('optional', `Your MyPi: ${mine.unsent.text}`, mine.unsent.fix);
      const { onceKeptLine, upgradeNotice } = await import('@mypi/team');
      // Notes that MyPi before 0.34.2 let out: their person decides, so it is not a failure.
      const team = status?.server
        ? await ipc<{ onceKept?: number[] }>(socket, '/team/status', {}).catch(() => null)
        : null;
      const once = onceKeptLine(team?.onceKept, COMMAND);
      if (once) line('optional', once);
      // A newer MyPi is out: informational, nothing is broken.
      if (status?.newer) line('optional', upgradeNotice(status.newer, COMMAND));
    } catch (error) {
      healthy = line('bad', 'Background service', (error as Error).message);
    }
  }
  const agentDir = piAgentDir();
  const missing = await missingPackages(agentDir);
  const packages = (readSettings(agentDir).packages ?? []).length;
  line(
    missing.length ? 'optional' : 'ok',
    `Pi folder ${agentDir.replace(process.env.HOME ?? '', '~')} (shared with pi) · ${packages} package${packages === 1 ? '' : 's'}`,
    `Not installed yet: ${missing.join(', ')}. They install on the next \`${COMMAND}\` start, or run \`${COMMAND} install SOURCE\`.`,
  );
  // Pi with a model, Claude Code or Codex (0.32): one that can run is enough. One whose sign-in or
  // default model was refused at its last use (0.35) cannot, though it is signed in.
  const agents = agentCheck(
    notRefused(await modelStatus(agentDir), contextDefaultModel(readSettings(agentDir)), troubles),
    (await detectAll().catch(() => [])).map((a) => {
      const refused = troubleOf(troubles, { provider: a.agent, model: 'default' });
      return {
        label: a.label,
        version: a.version,
        ready: a.can.run && !refused,
        why: a.why ?? (refused ? refusedWords(refused) : null),
      };
    }),
  );
  out(agents.lines.join('\n'));
  // A model a setting names, that no line above is about.
  const said = [
    contextDefaultModel(readSettings(agentDir)),
    ...OTHER_AGENTS.map((agent) => ({ provider: agent, model: 'default' })),
  ].map((model) => troubleOf(troubles, model)?.ref);
  for (const t of troubles)
    if (!said.includes(t.ref)) line('optional', `${t.text} (${ago(t.at)})`, t.fix);
  healthy = agents.state === 'ok' && healthy;
  let search = true;
  try {
    await verifyEmbeddingModel(join(contexts.paths.data, 'models'));
  } catch {
    search = false;
  }
  line(
    search ? 'ok' : 'optional',
    search ? 'Local search model' : 'Local search model (optional, about 90 MB)',
    `Run \`${COMMAND} memory install-search\` for matching by meaning.`,
  );
  const sandbox = sandboxLine(process.platform, bwrapAvailable(), existsSync('/usr/bin/bwrap'));
  line(sandbox.state, sandbox.text, sandbox.fix);
  if (context) for (const a of await agentLines(context)) line(a.state, a.text, a.fix);
  const has = (cmd: string) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
  // On a Mac without the Command Line Tools, /usr/bin/git only opens their install dialog: ask
  // xcode-select first, which shows nothing.
  const tools =
    process.platform !== 'darwin' ||
    spawnSync('xcode-select', ['-p'], { stdio: 'ignore' }).status === 0;
  if (!tools)
    healthy =
      line(
        'bad',
        'git (Command Line Tools)',
        'Run `xcode-select --install`; research needs git.',
      ) && healthy;
  else
    healthy = line(has('git') ? 'ok' : 'bad', 'git', 'Install git; research needs it.') && healthy;
  if (context && process.platform === 'darwin') {
    const { autostartStatus } = await import('@mypi/remote');
    const at = autostartStatus(context.id);
    if (at.installed)
      line(
        at.active ? 'ok' : 'optional',
        at.active ? 'Starts at login (loaded)' : 'Starts at login (not loaded now)',
        'It loads at your next login. Check System Settings > General > Login Items for MyPi.',
      );
  }
  line(
    has('npm') ? 'ok' : 'optional',
    'npm (for npm packages)',
    'Node 24 from nodejs.org includes npm.',
  );
  out(healthy ? '\nAll set.' : '\nFix the items marked ✗ above.');
  if (!healthy) process.exitCode = 1;
}
export async function contextCommand(contexts: Contexts, args: string[]) {
  const [sub = 'list', name] = args;
  if (sub === 'use' && name) {
    const context = await contexts.use(name);
    return out(`Now using "${context.name}".`);
  }
  const active = await contexts.activeId();
  for (const c of await contexts.list())
    out(`${c.id === active ? '*' : ' '} ${c.name.padEnd(20)} ${c.vault}`);
}

/** `mypi settings [NAME [VALUE]]`: every MyPi setting, checked, by its kebab-case name. */
export async function settingsCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json']);
  const context = await contexts.require();
  const [name, ...value] = flags.positionals;
  const patch: Record<string, unknown> = {};
  const set = (key: string, raw: string) => {
    const spec = findSetting(key);
    if (!spec) validatePatch({ [key]: raw }); // throws with a suggestion
    patch[spec!.cli] = parseSettingArg(spec!, raw);
  };
  for (const [key, raw] of flags.values) if (key !== 'json') set(key, raw === true ? 'on' : raw);
  if (name && value.length) set(name, value.join(' '));
  if (name && !findSetting(name)) validatePatch({ [name]: null });
  // 0.33: "always" posts evidence on pull requests by itself. Only the person says so, in a
  // terminal: an agent never does.
  if (patch['evidence-post'] === 'always' && !(process.stdin.isTTY && process.stdout.isTTY))
    throw new UserError(
      'Only you choose to post evidence always, in a terminal.',
      `Run \`${COMMAND} settings evidence-post always\` there.`,
    );
  const current = await call<Record<string, unknown>>(
    context,
    '/memory/settings',
    Object.keys(patch).length ? { patch } : {},
  );
  const shown = SETTINGS.filter((x) => !name || x.cli === name || x.key === name);
  const display = (spec: SettingSpec) => {
    const v = current[spec.key] ?? spec.default;
    if (spec.secret) return v ? '(set)' : '-';
    return v === null || v === undefined
      ? '-'
      : v === true
        ? 'on'
        : v === false
          ? 'off'
          : String(v);
  };
  emit(flags, Object.fromEntries(shown.map((x) => [x.cli, spec(x)])), () => [
    ...(Object.keys(patch).length ? ['Saved.', ''] : []),
    ...[...new Set(shown.map((x) => x.group))].flatMap((group) => [
      `${group}:`,
      ...shown
        .filter((x) => x.group === group)
        .map((x) => `  ${x.cli.padEnd(24)}${display(x).padEnd(18)}${x.summary}`),
    ]),
    ...(name ? [] : ['', `Change one: ${COMMAND} settings NAME VALUE (\`default\` resets it).`]),
  ]);
  function spec(x: SettingSpec) {
    return x.secret ? Boolean(current[x.key]) : (current[x.key] ?? x.default);
  }
}
