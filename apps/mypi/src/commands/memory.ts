import { helpText, requireKnown, unknown } from './registry.js';
import { settingsCommand } from './basics.js';
import { basename, join, resolve } from 'node:path';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  buildGolden,
  evaluate,
  evaluateRecall,
  installEmbeddingModel,
  judge,
  loadGolden,
  LocalEmbedder,
  loggedUse,
  Memory,
  projectIdentity,
  replay,
  replayCases,
  replayLearning,
  replaySince,
  summarize,
  type GoldenCase,
  type RecallCase,
  retrieveItems,
  verifyEmbeddingModel,
} from '@mypi/memory';
import {
  agentNote,
  ago,
  copyDatabase,
  estimateTokens,
  HOOK_BRIEF,
  ipc,
  staysYours,
  UserError,
  type JournalEntry,
  type MemoryItem,
  type SavedNote,
} from '@mypi/shared';
import type { Contexts, ResolvedContext } from '../context.js';
import { call, ensureDaemon, stopDaemon } from '../daemon/client.js';
import { waitForLock } from '../daemon/lock.js';
import { contextLlm } from '../models.js';
import {
  confirm,
  emit,
  flag,
  itemDetail,
  itemRow,
  out,
  parseFlags,
  takeRepeated,
  USAGE_HEAD,
  type Flags,
} from '../output.js';
import { COMMAND, VERSION } from '../version.js';

/** What `mypi memory share N` says of that note. */
export function sharedLine(
  { status, supersededBy, team }: Pick<MemoryItem, 'status' | 'supersededBy'> & { team?: boolean },
  command: string,
): string {
  if (status !== 'active' && status !== 'pinned')
    return `is out of use, so no team gets it${supersededBy ? `. #${supersededBy} replaced it` : ''}`;
  return team === false
    ? `is on the list when you share its project with a team: \`${command} team share\``
    : 'will be shared with your team';
}
const parseId = (value: string | undefined) => {
  const id = Number(String(value ?? '').replace(/^#|^m:|^\[m:|\]$/g, ''));
  if (!Number.isInteger(id) || id <= 0)
    throw new UserError('Give a memory number, like 42 or m:42.');
  return id;
};
const textArg = (flags: Flags) => flags.positionals.join(' ').trim();

/** " It applies to tests/**, src/db/*.ts." for a note with paths (0.34); nothing without. */
const appliesTo = (item: MemoryItem) =>
  item.paths?.length ? ` It applies to ${item.paths.join(', ')}.` : '';
/** " It looks personal, so…" for a save its team will not get (0.35); nothing for any other. */
const stays = (item: SavedNote) =>
  item.looksPersonal
    ? ` ${staysYours(item.id, COMMAND)}`
    : item.teamIn
      ? ` Your team gets it in ${item.teamIn} minute${item.teamIn === 1 ? '' : 's'}; keep it back with \`${COMMAND} memory private ${item.id}\`.`
      : '';
export async function remember(contexts: Contexts, args: string[]) {
  // `--paths` may be given more than once, each a pattern or a list with commas (0.34).
  const given = takeRepeated(args, 'paths');
  const flags = parseFlags(given.rest, ['global', 'project', 'team', 'json']);
  if (flags.values.has('paths'))
    throw new UserError('Give --paths a pattern, like --paths "tests/**".');
  const paths = given.values
    .flatMap((value) => value.split(','))
    .map((pattern) => pattern.trim())
    .filter(Boolean);
  const context = await contexts.require();
  const text = textArg(flags);
  if (!text) throw new UserError(`Usage: ${COMMAND} remember "what to remember"`);
  if (flags.values.has('team')) {
    const team = flag(flags, 'team');
    const result = await call<{
      item: MemoryItem;
      team: { name: string };
      looksPersonal?: boolean;
    }>(context, '/team/handbook/add', {
      text,
      cwd: process.cwd(),
      ...(team ? { team } : {}),
      ...(flag(flags, 'type') ? { type: flag(flags, 'type') } : {}),
      ...(paths.length ? { paths } : {}),
    });
    return emit(
      flags,
      result.item,
      () =>
        `Saved #${result.item.id} to ${result.team.name}'s handbook.${appliesTo(result.item)} ${
          result.looksPersonal
            ? staysYours(result.item.id, COMMAND)
            : `It goes to the team in a few minutes; keep it back with \`${COMMAND} memory private ${result.item.id}\`.`
        }`,
    );
  }
  const kind = flags.values.has('global')
    ? 'profile'
    : flags.values.has('project')
      ? 'project'
      : undefined;
  const item = await call<SavedNote>(context, '/memory/save', {
    text,
    cwd: process.cwd(),
    ...(kind ? { kind } : {}),
    ...(flag(flags, 'type') ? { type: flag(flags, 'type') } : {}),
    ...(paths.length ? { paths } : {}),
  });
  // Outside git a note is taken for one about the person, unless they say otherwise. So it is said (0.35.5).
  const plain =
    !kind && item.kind === 'profile' && projectIdentity(process.cwd()).id.startsWith('path:');
  emit(
    flags,
    item,
    () =>
      `Saved #${item.id} (${item.type}, about ${item.kind === 'profile' ? 'you' : (item.projectName ?? 'this project')}).${appliesTo(item)}${stays(item)} Undo with \`${COMMAND} memory undo\`.${
        plain
          ? `\nThis folder is no git repository. For a note about the folder: \`${COMMAND} remember --project "…"\`.`
          : ''
      }`,
  );
}
export async function recall(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['all', 'json']);
  const context = await contexts.require();
  const query = textArg(flags);
  if (!query) throw new UserError(`Usage: ${COMMAND} recall "words"`);
  const result = await call<{
    items: MemoryItem[];
    archive: { session: string; role: string; at: number; snippet: string; agent?: string }[];
  }>(context, '/memory/search', {
    query,
    cwd: process.cwd(),
    archive: flags.values.has('all'),
  });
  emit(flags, result, () => {
    const lines = result.items.map((item) => itemRow(item));
    if (result.archive.length)
      lines.push(
        '',
        'From past conversations:',
        ...result.archive.map(
          (h) => `  ${ago(h.at)} (${h.role}${agentNote(h.agent)}): ${h.snippet}`,
        ),
      );
    return lines.length ? lines : `Nothing in memory matches "${query}".`;
  });
}
function journalRow(entry: JournalEntry) {
  const text = entry.after?.text ?? entry.before?.text ?? '';
  return `    ${entry.op.padEnd(9)} #${String(entry.item).padEnd(5)} ${entry.undone ? '(undone) ' : ''}${text.slice(0, 70)}`;
}
/** Changes grouped by batch, each with the short id `memory undo ID` takes. */
function journalLines(entries: JournalEntry[]) {
  const batches = new Map<string, JournalEntry[]>();
  for (const e of entries) batches.set(e.batch, [...(batches.get(e.batch) ?? []), e]);
  return [...batches].flatMap(([batch, list]) => [
    `${batch.slice(-8)}  ${ago(list[0]!.at)} · ${list[0]!.cause}${list.every((e) => e.undone) ? ' (undone)' : `  →  ${COMMAND} memory undo ${batch.slice(-8)}`}`,
    ...list.map(journalRow),
  ]);
}
/** Messages that need nothing from memory; any note recalled for them is noise. */
const OFF_TOPIC = [
  'thanks, that worked',
  'write a haiku about autumn leaves',
  'what time zone is Tokyo in?',
];
/** The test prompts through the whole recall path, as a session's first message (changes nothing). */
async function fullRecallEval(memory: Memory, cases: GoldenCase[]) {
  const ask = (prompt: string, project: string | null, first: boolean) =>
    memory.recall(
      { session: 'eval', cwd: memory.options.vault, prompt, first },
      { project: project ?? 'none', dryRun: true },
    );
  const projectOf = new Map<RecallCase, string | null>();
  for (const c of cases)
    projectOf.set(
      { name: c.query, prompt: c.query, first: true, expected: c.expected.map((id) => `m:${id}`) },
      c.project,
    );
  const report = await evaluateRecall('full recall', [...projectOf.keys()], async (c) => {
    const r = await ask(c.prompt, projectOf.get(c) ?? null, true);
    return { refs: r.lines.map((l) => l.ref), tokens: r.tokens };
  });
  const projects = [...new Set(cases.map((c) => c.project).filter((p) => p !== null))];
  let offTopic = 0;
  for (const project of projects)
    for (const prompt of OFF_TOPIC)
      if ((await ask(prompt, project, false)).lines.length) offTopic++;
  return { report, offTopic, offTopicCases: projects.length * OFF_TOPIC.length };
}
const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Replay the messages of recent sessions through recall as of when they were typed (changes nothing). */
async function replayEval(context: ResolvedContext, flags: Flags, memory: Memory) {
  const days = Number(flag(flags, 'days') ?? 14);
  if (!Number.isFinite(days) || days <= 0) throw new UserError('--days takes a number of days.');
  // A fixed end (0.27) makes two runs cover the same messages, so they can be compared.
  const end = flag(flags, 'until');
  const until = end ? Date.parse(end) : Date.now();
  if (!Number.isFinite(until))
    throw new UserError('--until takes a time, like 2026-12-13T23:00:00Z.');
  const period = end
    ? `the ${days} days before ${new Date(until).toISOString()}`
    : `the last ${days} days`;
  const since = replaySince(days, until);
  const cases = replayCases(memory, since, until);
  if (!cases.length)
    throw new UserError(
      `No messages from ${period} to replay.`,
      'Work in a session first, or try a larger --days.',
    );
  const asked = flag(flags, 'hook-brief');
  const hookBrief = asked === 'start' || asked === 'prompt' ? asked : HOOK_BRIEF;
  const results = await replay(memory, cases, { hookBrief });
  const agents = summarize(results);
  const logged = loggedUse(memory, since, until);
  const searched = logged.filter((l) => l.searches);
  let judged = null;
  if (flags.values.has('judge')) {
    const llm = await contextLlm(context.dirs.agent);
    if (!llm) throw new UserError('Judging needs a model login.', 'Run mypi, then /login.');
    const max = Number(flag(flags, 'max') ?? 100);
    out(
      `Asking ${llm.label} which notes help, for up to ${max} messages (saved verdicts are reused)…`,
    );
    judged = await judge(memory, results, llm, {
      cache: join(context.vault, 'eval', 'judged.jsonl'),
      max,
    });
  }
  const report = {
    days,
    until: new Date(until).toISOString(),
    hookBrief,
    cases: cases.length,
    agents,
    logged,
    judged,
  };
  emit(flags, report, () => [
    `Replayed ${cases.length} messages from ${period}.`,
    `Claude Code and Codex get the brief ${hookBrief === 'prompt' ? 'with the first message' : 'at session start'}.`,
    ...agents.map(
      (a) =>
        `  ${a.agent.padEnd(12)} ${String(a.prompts).padStart(4)} messages · notes on ${pct(a.withNotes)} · ${a.notesPerPrompt.toFixed(1)} notes and ${a.tokensPerPrompt.toFixed(0)} tokens each · ${pct(a.flaggedShare)} flagged`,
    ),
    'What the recall log says for the same days:',
    ...logged
      .filter((l) => l.recalls)
      .map(
        (l) =>
          `  ${l.agent.padEnd(12)} shown ${l.shown} · cited ${l.cited} (${pct(l.shown ? l.cited / l.shown : 0)}) · applied ${l.applied} (${pct(l.shown ? l.applied / l.shown : 0)})`,
      ),
    // Searches are counted apart (0.27): "shown" stays what MyPi showed unasked.
    ...(searched.length ? ['Searches the agents ran themselves, counted apart:'] : []),
    ...searched.map(
      (l) =>
        `  ${l.agent.padEnd(12)} searches ${l.searches} · found ${l.found} · cited ${l.foundCited} (${pct(l.found ? l.foundCited / l.found : 0)})`,
    ),
    ...(judged
      ? [
          `Judged ${judged.judged} messages (${judged.calls} new model calls).`,
          `  ${pct(judged.precision)} of the notes shown helped; recall showed ${pct(judged.coverage)} of the notes that would have helped.`,
        ]
      : []),
  ]);
}
/** Learning on recent sessions again, written nowhere: how many notes it would add, and which. */
async function learningEval(context: ResolvedContext, flags: Flags, memory: Memory) {
  const count = Number(flag(flags, 'sessions') ?? 10);
  if (!Number.isInteger(count) || count <= 0) throw new UserError('--sessions takes a number.');
  const sessions = (
    memory.db
      .prepare(
        `SELECT id FROM sessions WHERE paused = 0 AND forgotten = 0 AND project IS NOT NULL
         AND EXISTS (SELECT 1 FROM archive a WHERE a.session = sessions.id AND a.role = 'user')
         ORDER BY last_activity DESC LIMIT ?`,
      )
      .all(count) as { id: string }[]
  ).map((r) => r.id);
  const override = (memory.settings() as { model?: string }).model ?? null;
  const llm = await contextLlm(context.dirs.agent, override);
  if (!llm) throw new UserError('Learning needs a model login.', 'Run mypi, then /login.');
  out(
    `Learning again from ${sessions.length} recent sessions with ${llm.label} (nothing is saved)…`,
  );
  const report = await replayLearning(
    { db: memory.db, items: memory.items, llm, embedder: memory.embedder, vectors: memory.vectors },
    sessions,
  );
  emit(flags, report, () => [
    `${report.windows} windows from ${report.sessions} sessions (${report.calls} model calls):`,
    `  would add ${report.added.length} notes (${(report.added.length / Math.max(1, report.sessions)).toFixed(1)} per session), update ${report.updates}, retire ${report.retires}`,
    `  left out: ${report.duplicates} already known, ${report.ungrounded} not in the transcript, ${report.overLimit} over the limit`,
    ...report.added.map(
      (a) => `  + ${a.type}${a.kind === 'profile' ? ' (about you)' : ''}: ${a.text}`,
    ),
  ]);
}
async function runEval(context: ResolvedContext, flags: Flags) {
  const golden = join(context.vault, 'eval', 'golden.jsonl');
  const models = join(context.paths.data, 'models');
  let embedder: LocalEmbedder | undefined;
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
  try {
    if (flags.values.has('replay')) return await replayEval(context, flags, memory);
    if (flags.values.has('learning')) return await learningEval(context, flags, memory);
    if (flags.values.has('build') || !existsSync(golden)) {
      const llm = await contextLlm(context.dirs.agent);
      if (!llm)
        throw new UserError('Building the test set needs a model login.', 'Run mypi, then /login.');
      out(`Writing test prompts for your notes with ${llm.label}…`);
      const cases = await buildGolden(memory.db, memory.items, llm, golden, {
        maxCalls: Number(flag(flags, 'calls') ?? 4),
      });
      out(`Saved ${cases.length} test prompts to ${golden} (private; never committed).`);
    }
    const cases = await loadGolden(golden, memory.db);
    const v5 = await evaluate('MyPi', cases, async (c) => {
      const scored = await retrieveItems(memory.db, {
        project: c.project,
        query: c.query,
        embedder,
        vectors: memory.vectors,
      });
      const ids = scored.slice(0, 6).map((s) => s.item.id);
      return {
        ids,
        tokens: scored.slice(0, 6).reduce((n, s) => n + estimateTokens(s.item.text) + 12, 0),
      };
    });
    const reports = [v5];
    const full = flags.values.has('full') ? await fullRecallEval(memory, cases) : null;
    emit(flags, full ? { reports, full } : reports, () => [
      `${cases.length} test prompts from your own notes:`,
      ...reports.map(
        (r) =>
          `  ${r.name.padEnd(16)} found the right note in top 5: ${(r.recallAt5 * 100).toFixed(0)}% · MRR ${r.mrr.toFixed(2)} · tokens mean ${r.meanTokens.toFixed(0)}, p95 ${r.p95Tokens}`,
      ),
      ...(full
        ? [
            `As a first message (brief, notes and sessions together):`,
            `  found the right note: ${(full.report.found * 100).toFixed(0)}% · ${full.report.meanLines.toFixed(1)} notes, ${full.report.meanTokens.toFixed(0)} tokens on average (p95 ${full.report.p95Tokens})`,
            `  off-topic messages that still got notes: ${full.offTopic} of ${full.offTopicCases}`,
          ]
        : []),
    ]);
  } finally {
    await embedder?.close();
    memory.close();
  }
}
export async function memoryCommand(contexts: Contexts, args: string[]) {
  const [sub = 'list', ...rest] = args;
  const flags = parseFlags(rest, [
    'all',
    'everywhere',
    'purge',
    'json',
    'yes',
    'build',
    'full',
    'here',
    'replay',
    'judge',
    'learning',
    'usage',
  ]);
  if (sub === 'help' || sub === '--help') return out(helpText('memory'));
  requireKnown('memory', sub);
  if (sub === 'install-search') {
    const dir = join(contexts.paths.data, 'models');
    out('Downloading the local search model (about 90 MB, once)…');
    await installEmbeddingModel(dir);
    const running = await contexts.current().catch(() => null);
    if (running) await call(running, '/memory/search-model/load', {}, 60_000).catch(() => {});
    return out('Installed. Recall now matches by meaning as well as by words.');
  }
  const context = await contexts.require();
  const cwd = process.cwd();
  switch (sub) {
    case 'organize':
    case 'map': {
      type View = {
        scope: string;
        name: string;
        notes: number;
        summary: { text: string }[];
        topics: { name: string; count: number }[];
      };
      let map = await call<{ profile: View; projects: View[] }>(context, '/memory/map');
      if (sub === 'organize' || flags.values.has('organize')) {
        for (const scope of [map.profile, ...map.projects]
          .filter((s) => s.notes >= 6)
          .map((s) => s.scope)) {
          const r = await call<{ mode: string; reason?: string; topics: number }>(
            context,
            '/memory/curate',
            { scope, full: true },
            180_000,
          );
          out(`${scope}: ${r.mode === 'skip' ? `skipped (${r.reason})` : `${r.topics} topics`}`);
        }
        map = await call<{ profile: View; projects: View[] }>(context, '/memory/map');
      }
      const show = (v: View) => [
        `${v.name} · ${v.notes} notes`,
        ...v.summary.map((b) => `  • ${b.text}`),
        ...v.topics.map((t) => `  ${t.name} (${t.count})`),
      ];
      return out(
        [map.profile, ...map.projects]
          .filter((v) => v.notes)
          .flatMap(show)
          .join('\n') || 'No notes yet.',
      );
    }
    case 'list': {
      const items = await call<MemoryItem[]>(context, '/memory/list', {
        cwd,
        all: flags.values.has('all'),
        everywhere: flags.values.has('everywhere'),
      });
      const usage = flags.values.has('usage');
      // None for this project may be read as none at all.
      const others =
        items.length || flags.values.has('everywhere') || flags.json
          ? 0
          : (await call<MemoryItem[]>(context, '/memory/list', { cwd, everywhere: true })).length;
      return emit(flags, items, () =>
        items.length
          ? [...(usage ? [USAGE_HEAD] : []), ...items.map((item) => itemRow(item, usage))]
          : others
            ? `No notes for this project yet. ${others} in others: \`${COMMAND} memory list --everywhere\`.`
            : `No notes yet. Save one with \`${COMMAND} remember "…"\`, or just work in mypi.`,
      );
    }
    case 'show': {
      const item = await call<MemoryItem>(context, '/memory/get', {
        id: parseId(flags.positionals[0]),
      });
      return emit(flags, item, () => itemDetail(item));
    }
    case 'edit': {
      const id = parseId(flags.positionals[0]);
      const text = flags.positionals.slice(1).join(' ').trim();
      if (!text) throw new UserError(`Usage: ${COMMAND} memory edit N "corrected text"`);
      const item = await call<SavedNote>(context, '/memory/edit', { id, text });
      return emit(flags, item, () => [
        `Replaced #${id} with #${item.id}: ${item.text}`,
        ...(item.looksPersonal ? [staysYours(item.id, COMMAND)] : []),
      ]);
    }
    case 'forget': {
      const id = parseId(flags.positionals[0]);
      const item = await call<MemoryItem>(context, '/memory/get', { id });
      if (
        !(await confirm(
          `Forget #${id} "${item.text.slice(0, 60)}"?`,
          flags.values.has('yes') || flags.json,
        ))
      )
        return out('Kept.');
      await call(context, '/memory/forget', { id, purge: flags.values.has('purge') });
      return emit(
        flags,
        { ok: true },
        () =>
          `Forgot #${id}.${flags.values.has('purge') ? '' : ` Undo with \`${COMMAND} memory undo\`.`}`,
      );
    }
    case 'private':
    case 'share':
    case 'wrong':
    case 'ok': {
      const here = sub === 'private' && flags.values.has('here');
      const item = await call<MemoryItem & { team?: boolean }>(
        context,
        here ? '/memory/here' : `/memory/${sub}`,
        { id: parseId(flags.positionals[0]) },
      );
      const done = {
        private:
          item.privateTo === 'me'
            ? 'stays on your own computers, never the team'
            : 'stays on this computer',
        share: sharedLine(item, COMMAND),
        wrong: 'is marked wrong (undo with memory undo)',
        ok: 'is now recalled for everyone',
      }[sub];
      return emit(flags, item, () => `#${item.id} ${done}.`);
    }
    case 'team-wide': {
      const result = await call<{ item: MemoryItem; team: { name: string } }>(
        context,
        '/memory/team-wide',
        { id: parseId(flags.positionals[0]), cwd },
      );
      return emit(
        flags,
        result.item,
        () =>
          `Moved to ${result.team.name}'s handbook as #${result.item.id}: every project of the team recalls it.`,
      );
    }
    case 'pin':
    case 'unpin': {
      const item = await call<MemoryItem>(context, '/memory/pin', {
        id: parseId(flags.positionals[0]),
        pinned: sub === 'pin',
      });
      return emit(flags, item, () => `${sub === 'pin' ? 'Pinned' : 'Unpinned'} #${item.id}.`);
    }
    case 'undo': {
      const id = flag(flags, 'batch') ?? flags.positionals[0];
      const result = await call<{ batch: string; changes: number }>(context, '/memory/undo', {
        ...(id ? { batch: id } : {}),
      });
      return emit(
        flags,
        result,
        () => `Undid ${result.changes} change${result.changes === 1 ? '' : 's'} (${result.batch}).`,
      );
    }
    case 'restore': {
      const name = flags.positionals[0];
      if (!name)
        throw new UserError(
          `Usage: ${COMMAND} memory restore NAME`,
          `\`${COMMAND} memory backups\` lists the copies.`,
        );
      const folder = join(context.dirs.state, 'backups');
      const copy = existsSync(name) ? resolve(name) : join(folder, name);
      if (!existsSync(copy))
        throw new UserError(`No copy named ${name}.`, `\`${COMMAND} memory backups\` lists them.`);
      const check = new DatabaseSync(copy, { readOnly: true });
      try {
        const ok = (check.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
          .integrity_check;
        if (ok !== 'ok') throw new UserError(`${copy} is damaged (${ok}).`);
      } finally {
        check.close();
      }
      // Research coordinators write to the memory directly; the file must not change under them.
      const runs = await ipc<{ tasks: { name: string; state: string }[] }>(
        context.dirs.socket,
        '/research/list',
        {},
        { timeout: 1500 },
      ).catch(() => null);
      const busy = (runs?.tasks ?? []).filter((t) => ['running', 'created'].includes(t.state));
      if (busy.length)
        throw new UserError(
          `Research is running: ${busy.map((t) => t.name).join(', ')}.`,
          `Pause it first (\`${COMMAND} research pause NAME\`), then restore.`,
        );
      if (
        !(await confirm(
          `Put the copy ${basename(copy)} back? Notes and changes made after it are set aside (kept in a copy).`,
          flags.values.has('yes'),
        ))
      )
        return out('Nothing changed.');
      await stopDaemon(context);
      // Hold the memory's lock meanwhile: nothing (hooks, sessions) can start a service on it.
      const lock = await waitForLock(join(context.dirs.state, 'daemon.lock'), 20_000);
      if (!lock)
        throw new UserError(
          'The background service did not stop. Nothing changed.',
          `Try again, or \`${COMMAND} daemon stop\` first.`,
        );
      const file = join(context.vault, 'mypi.sqlite');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      let aside: string | null = null;
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (existsSync(file)) {
          const current = new DatabaseSync(file);
          try {
            aside = copyDatabase(current, join(folder, `mypi-before-restore-${stamp}.sqlite`));
          } finally {
            current.close();
          }
        }
        // The old journal must never meet the restored file.
        for (const extra of ['-wal', '-shm']) rmSync(`${file}${extra}`, { force: true });
        const tmp = `${file}.${process.pid}.restore.tmp`;
        copyFileSync(copy, tmp);
        renameSync(tmp, file);
      } finally {
        lock.release();
      }
      await ensureDaemon(context);
      return out(
        `Restored ${basename(copy)}.${aside ? ` What was there before is kept as ${basename(aside)}.` : ''}`,
      );
    }
    case 'backups': {
      // Daily copies and the copies taken before each upgrade changed the memory.
      const folder = join(context.dirs.state, 'backups');
      const copies = existsSync(folder)
        ? readdirSync(folder)
            .filter((name) => /^mypi-.*\.sqlite$/.test(name))
            .map((name) => {
              const stats = statSync(join(folder, name));
              return {
                name,
                path: join(folder, name),
                kind: name.startsWith('mypi-before-restore-')
                  ? 'before a restore'
                  : name.startsWith('mypi-before-v')
                    ? 'before an upgrade'
                    : 'daily',
                bytes: stats.size,
                at: stats.mtimeMs,
              };
            })
            .sort((a, b) => b.at - a.at)
        : [];
      return emit(flags, copies, () =>
        copies.length
          ? [
              `Copies of this memory, newest first (in ${folder}):`,
              ...copies.map(
                (c) =>
                  `  ${new Date(c.at).toISOString().slice(0, 16).replace('T', ' ')}  ${c.kind.padEnd(17)} ${(c.bytes / 1e6).toFixed(1).padStart(6)} MB  ${c.name}`,
              ),
            ].join('\n')
          : 'No copies yet. MyPi makes one each day while it runs, and one before an upgrade changes the memory.',
      );
    }
    case 'journal': {
      const entries = await call<JournalEntry[]>(context, '/memory/journal', {
        limit: Number(flag(flags, 'limit') ?? 30),
      });
      return emit(flags, entries, () =>
        entries.length ? journalLines(entries) : 'No memory changes yet.',
      );
    }
    case 'pause':
    case 'resume': {
      await call(context, '/memory/settings', { patch: { extraction: sub === 'resume' } });
      return out(
        sub === 'pause'
          ? `Learning is paused everywhere (recall still works). \`${COMMAND} memory resume\` turns it back on; /memory pause in Pi pauses one session.`
          : 'Learning is on again.',
      );
    }
    case 'learn': {
      const results = await call<unknown[]>(
        context,
        '/memory/extract',
        { ...(flag(flags, 'session') ? { session: flag(flags, 'session') } : {}) },
        180_000,
      );
      return emit(flags, results, () =>
        results.map((r) => {
          if (!r) return 'Nothing new to learn from that session.';
          const x = r as { added: number; updated: number; retired: number; skipped: number };
          return `Learned: ${x.added} new, ${x.updated} updated, ${x.retired} retired, ${x.skipped} skipped.`;
        }),
      );
    }
    case 'tidy': {
      const result = await call<{
        batch: string;
        kept: number;
        rewritten: number;
        merged: number;
        retired: number;
        calls: number;
      }>(context, '/memory/tidy', { maxCalls: Number(flag(flags, 'calls') ?? 10) }, 600_000);
      return emit(
        flags,
        result,
        () =>
          `Tidied with ${result.calls} model calls: ${result.rewritten} rewritten, ${result.merged} merged, ${result.retired} retired. Undo: \`${COMMAND} memory undo --batch ${result.batch}\``,
      );
    }
    case 'eval':
      return runEval(context, flags);
    case 'settings':
      return settingsCommand(contexts, rest);
    default:
      throw unknown('memory', sub);
  }
}
