import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  addHost,
  Board,
  bwrapAvailable,
  lintSpec,
  listHosts,
  Playbook,
  probeHost,
  saveHosts,
  Ideas,
  Inbox,
  parseSpec,
  repoRoot,
  SPEC_TEMPLATE,
  SPEC_TEMPLATES,
  TaskStore,
  teamOfRun,
  type TaskRecord,
} from '@mypi/research';
import { UserError, type Autonomy, type TaskView } from '@mypi/shared';
import { bool, int, optStr, str } from './body.js';
import type { DaemonContext } from './main.js';
import { view } from './research-read.js';

interface Control {
  d: DaemonContext;
  store: TaskStore;
  board: Board;
  inbox: Inbox;
  ideas: Ideas;
  record: (task: TaskRecord, type: string, data: Record<string, unknown>) => number;
  require: (ref: string) => TaskRecord;
  startTask: (input: {
    repo: string;
    path: string;
    text: string;
    fresh?: boolean;
    autonomy?: Autonomy | undefined;
    agents?: number | undefined;
    lead?: boolean | undefined;
    host?: string | undefined;
    model?: unknown;
    checker?: unknown;
    private?: boolean;
  }) => Promise<{ task: TaskView; resumed: boolean; sandboxed?: boolean }>;
  autonomy: (body: Record<string, unknown>) => Autonomy | undefined;
  spawn: (task: TaskRecord) => void;
}
/** The name a page gives a spec: its file is `.mypi/research/NAME.md` in the repository. */
export function specName(b: Record<string, unknown>): string {
  const name = str(b, 'name', 40);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name))
    throw new UserError(
      'Use a short name: lowercase letters, digits and dashes.',
      undefined,
      'BAD_REQUEST',
    );
  return name;
}
/** Owner controls from the browser and CLI: questions, plan edits, launching runs. */
export function controlRoutes({
  d,
  store,
  board,
  inbox,
  ideas,
  record,
  require,
  startTask,
  autonomy,
  spawn,
}: Control) {
  const { routes, memory } = d;
  /** "Check again": measure more baseline/best pairs on a finished run and rewrite its report. */
  routes.set('/research/confirm', (b) => {
    const task = require(str(b, 'task'));
    const pairs = b.pairs === undefined ? 3 : int(b, 'pairs');
    if (pairs < 1 || pairs > 8)
      throw new UserError('Pairs must be 1 to 8.', undefined, 'BAD_REQUEST');
    if (task.state !== 'done' && task.state !== 'stopped')
      throw new UserError(
        `"${task.name}" is ${task.state}.`,
        'Check again once the run has finished or stopped.',
        'CONFLICT',
      );
    if (task.kind !== 'optimize' || !task.calibration || !task.bestCommit)
      throw new UserError(`"${task.name}" has no measured result to check.`, undefined, 'CONFLICT');
    if (task.calibration.commit === task.bestCommit)
      throw new UserError(
        `"${task.name}" kept no change.`,
        'There is nothing to compare with the baseline.',
        'CONFLICT',
      );
    store.update(task.id, {
      confirmRequest: { pairs, from: task.state },
      state: 'finishing',
      stopRequested: false,
    });
    record(task, 'research.state', { state: 'finishing', confirm: pairs });
    spawn(store.get(task.id)!);
    return { task: view(store.get(task.id)!), pairs };
  });
  routes.set('/research/questions', (b) => ({
    questions: inbox.list({
      ...(optStr(b, 'task') ? { task: require(str(b, 'task')).id } : {}),
      ...(optStr(b, 'status') ? { status: str(b, 'status') } : {}),
      limit: 100,
    }),
  }));
  routes.set('/research/answer', (b) => {
    const id = int(b, 'question');
    const question = inbox.get(id);
    if (!question) throw new UserError(`No question #${id}.`, undefined, 'NOT_FOUND');
    const text = b.useDefault === true ? question.defaultAnswer : optStr(b, 'answer', 2000);
    if (!text)
      throw new UserError('Give an answer, or accept the default.', undefined, 'BAD_REQUEST');
    const answered = inbox.answer(id, text, 'owner', optStr(b, 'via', 20) ?? 'web');
    board.event(question.task, 'research.question.closed', {
      id,
      answer: answered.answer,
      answeredBy: 'owner',
      status: 'answered',
    });
    // The supervisor paused the run for a broken environment: the answer resumes or stops it.
    if (question.kind === 'environment') {
      const task = store.get(question.task);
      if (task && /^resume/i.test(answered.answer ?? '')) {
        store.update(task.id, {
          pauseRequested: false,
          stopRequested: false,
          resumeAt: null,
          state: 'running',
        });
        spawn(store.get(task.id)!);
      } else if (task && /^stop/i.test(answered.answer ?? ''))
        store.update(task.id, {
          stopRequested: true,
          state: task.state === 'paused' ? 'stopped' : task.state,
        });
    }
    return { question: answered };
  });
  routes.set('/research/playbook', (b) => {
    const task = require(str(b, 'task'));
    const playbook = new Playbook(memory.db);
    const op = str(b, 'op', 10);
    if (op === 'add') {
      const section = str(b, 'section', 10);
      if (!['worked', 'failed', 'avoid', 'env', 'note'].includes(section))
        throw new UserError('Unknown playbook section.', undefined, 'BAD_REQUEST');
      playbook.add({
        task: task.id,
        section: section as 'note',
        text: str(b, 'text', 400),
        source: 'owner',
      });
    } else if (op === 'edit') playbook.edit(int(b, 'id'), str(b, 'text', 400));
    else if (op === 'retire') playbook.retire(int(b, 'id'));
    else throw new UserError('Use add, edit or retire.', undefined, 'BAD_REQUEST');
    record(task, 'research.playbook', { op, owner: true });
    return { playbook: playbook.list(task.id) };
  });
  routes.set('/research/plan', (b) => {
    const task = require(str(b, 'task'));
    const op = str(b, 'op', 10);
    if (op === 'add') {
      const idea = ideas.add({
        task: task.id,
        title: str(b, 'title', 120),
        brief: optStr(b, 'brief', 1200) ?? '',
        priority: b.priority === undefined ? 1 : int(b, 'priority'),
        createdBy: 'owner',
      });
      if (!idea) throw new UserError('A similar idea is already in the plan.');
      ideas.markOwner(idea.id);
      record(task, 'research.plan', {
        idea: idea.id,
        status: idea.status,
        summary: `you added “${idea.title}”`,
        owner: true,
      });
      return { idea };
    }
    const id = int(b, 'id');
    const idea = ideas.get(id);
    if (!idea || idea.task !== task.id)
      throw new UserError(`No idea #${id}.`, undefined, 'NOT_FOUND');
    const status = optStr(b, 'status', 20);
    if (status && !['queued', 'paused', 'abandoned'].includes(status))
      throw new UserError('Ideas can be queued, paused or abandoned.', undefined, 'BAD_REQUEST');
    ideas.markOwner(id);
    ideas.update(id, {
      ...(status ? { status: status as 'queued' } : {}),
      ...(b.priority !== undefined
        ? { priority: Math.max(1, Math.min(3, int(b, 'priority'))) }
        : {}),
      ...(optStr(b, 'brief', 1200) !== undefined ? { brief: str(b, 'brief', 1200) } : {}),
    });
    record(task, 'research.plan', {
      idea: id,
      status: status ?? idea.status,
      summary: `you changed “${idea.title}”`,
      owner: true,
    });
    return { idea: ideas.get(id) };
  });
  /** Repos MyPi knows about (from memory and earlier runs), for the launch form. */
  const knownRoots = () => {
    const roots = new Set<string>();
    for (const row of memory.db
      .prepare('SELECT root FROM projects WHERE root IS NOT NULL ORDER BY last_seen DESC LIMIT 50')
      .all() as { root: string }[])
      roots.add(row.root);
    for (const task of store.list(100)) roots.add(task.repo);
    return [...roots].filter((root) => existsSync(join(root, '.git')));
  };
  // Socket only: the folders a remote call or Ask may name (projects this memory knows).
  routes.set('/research/roots', () => ({ roots: knownRoots() }));
  const allowedRepo = async (path: string) => {
    let repo: string;
    try {
      repo = await repoRoot(resolve(path));
    } catch {
      throw new UserError(`${path} is not inside a git repository.`, undefined, 'BAD_REQUEST');
    }
    if (!knownRoots().includes(repo) && statSync(realpathSync(repo)).uid !== process.getuid?.())
      throw new UserError('Pick a git repository that belongs to you.', undefined, 'BAD_REQUEST');
    return repo;
  };
  const specsIn = async (repo: string) => {
    const dir = join(repo, '.mypi', 'research');
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.md'));
    return Promise.all(
      files.map(async (file) => {
        const text = await readFile(join(dir, file), 'utf8');
        try {
          const spec = parseSpec(text, join(dir, file));
          return {
            name: spec.name,
            goal: spec.goal,
            text,
            error: null,
            agents: spec.budget.agents,
            // 0.31: the page offers "Watch this" on an Improve or Build spec.
            kind: spec.kind ?? 'optimize',
          };
        } catch (error) {
          return {
            name: basename(file, '.md'),
            goal: '',
            text,
            error: (error as Error).message,
            agents: 1,
          };
        }
      }),
    );
  };
  // `sandbox` says whether commands on this machine run in bubblewrap (never on macOS).
  routes.set('/research/hosts/list', () => ({
    hosts: listHosts(memory.db),
    sandbox: bwrapAvailable(),
  }));
  routes.set('/research/hosts/add', (b) => ({
    host: addHost(memory.db, {
      id: str(b, 'id', 40),
      target: str(b, 'target', 200),
      ...(optStr(b, 'dir', 300) ? { dir: str(b, 'dir', 300) } : {}),
      ...(optStr(b, 'gpus', 100) ? { gpus: str(b, 'gpus', 100) } : {}),
    }),
  }));
  routes.set('/research/hosts/remove', (b) => {
    const id = str(b, 'id', 40);
    saveHosts(
      memory.db,
      listHosts(memory.db).filter((h) => h.id !== id),
    );
    return { ok: true };
  });
  routes.set('/research/hosts/test', async (b) => {
    const id = str(b, 'id', 40);
    const hosts = listHosts(memory.db);
    const host = hosts.find((h) => h.id === id);
    if (!host) throw new UserError(`No machine "${id}".`, undefined, 'NOT_FOUND');
    const probe = await probeHost(host);
    saveHosts(
      memory.db,
      hosts.map((h) => (h.id === id ? { ...h, probe: { ...probe, at: Date.now() } } : h)),
    );
    return probe;
  });
  routes.set('/research/repos', async () => ({
    repos: await Promise.all(
      knownRoots().map(async (root) => ({
        root,
        name: basename(root),
        specs: (await specsIn(root)).map((s) => s.name),
      })),
    ),
  }));
  routes.set('/research/specs', async (b) => {
    const repo = await allowedRepo(str(b, 'repo', 4096));
    // `templates` (0.28): one for each kind, for a new run of the kind chosen on Today.
    return {
      repo,
      specs: await specsIn(repo),
      template: SPEC_TEMPLATE,
      templates: SPEC_TEMPLATES,
      // Whether a team gets the result of a run here (0.35), unless the run is private.
      team: teamOfRun(memory.db, memory.project(repo).id) !== null,
    };
  });
  routes.set('/research/parse-spec', (b) => {
    try {
      const spec = parseSpec(str(b, 'text', 50_000), `${optStr(b, 'name', 40) ?? 'research'}.md`);
      return {
        ok: true,
        error: null,
        summary: {
          kind: spec.kind ?? 'optimize',
          review: lintSpec(spec),
          goal: spec.goal,
          metric: spec.metric,
          scope: spec.scope,
          budget: spec.budget,
        },
      };
    } catch (error) {
      return { ok: false, error: (error as Error).message, summary: null };
    }
  });
  routes.set('/research/launch', async (b) => {
    const repo = await allowedRepo(str(b, 'repo', 4096));
    const name = specName(b);
    const path = join(repo, '.mypi', 'research', `${name}.md`);
    const given = optStr(b, 'text', 50_000);
    // Files a draft proposed (e.g. a metric script) live next to the spec.
    const files = Array.isArray(b.files)
      ? (b.files as { path?: unknown; content?: unknown }[]).slice(0, 10)
      : [];
    for (const file of files) {
      const rel = typeof file.path === 'string' ? file.path : '';
      if (
        !rel.startsWith(`.mypi/research/${name}/`) ||
        rel.includes('..') ||
        typeof file.content !== 'string' ||
        file.content.length > 200_000
      )
        throw new UserError(
          `Files must stay in .mypi/research/${name}/.`,
          undefined,
          'BAD_REQUEST',
        );
    }
    // Everything is checked before anything is written: the spec, then each helper file.
    if (given !== undefined) parseSpec(given, path);
    else if (!existsSync(path))
      throw new UserError(`No spec ${name}.md in ${repo}.`, undefined, 'NOT_FOUND');
    const differs = (target: string, content: string) =>
      existsSync(target) && readFileSync(target, 'utf8') !== content;
    if (b.overwrite !== true) {
      const clash = [
        ...(given !== undefined ? [{ shown: `${name}.md`, target: path, content: given }] : []),
        ...files.map((file) => ({
          shown: String(file.path),
          target: join(repo, String(file.path)),
          content: String(file.content),
        })),
      ].find((f) => differs(f.target, f.content));
      if (clash)
        throw new UserError(
          `${clash.shown} already exists with different content.`,
          'Choose another name, or confirm replacing it.',
          'CONFLICT',
        );
    }
    for (const file of files) {
      const target = join(repo, String(file.path));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, String(file.content));
    }
    let text: string;
    if (given !== undefined) {
      await mkdir(join(repo, '.mypi', 'research'), { recursive: true });
      await writeFile(path, given);
      text = given;
    } else text = readFileSync(path, 'utf8');
    return startTask({
      repo,
      path,
      text,
      fresh: bool(b, 'fresh'),
      autonomy: autonomy(b),
      agents: b.agents === undefined ? undefined : int(b, 'agents'),
      lead: typeof b.lead === 'boolean' ? b.lead : undefined,
      host: optStr(b, 'host', 40),
      // Which agent does the experiments (0.23): an agent, a model, or the setting.
      model: b.model ?? b.agent,
      // Its second opinion (0.31): an agent, a model or off; absent, the setting.
      checker: b.checker,
      // It may read all your notes, and no team gets anything of it (0.35).
      private: bool(b, 'private'),
    });
  });
}
