import { resolve } from 'node:path';
import {
  sourceLabel,
  UserError,
  type ImportInfo,
  type ImportPreview,
  type PastImport,
  type PreviewNote,
} from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { confirm, emit, flag, parseFlags, takeRepeated } from '../output.js';
import { COMMAND } from '../version.js';

const many = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const day = (at: number) =>
  new Date(at).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });

/** What the draft found and where learning is, in a few lines. */
export function statusLines(run: ImportInfo | null): string[] {
  if (!run)
    return [
      'No import is open.',
      `Look on this computer: ${COMMAND} import. Or in a folder: ${COMMAND} import FOLDER.`,
    ];
  const { found, learned } = run;
  const lines: string[] = [];
  if (run.state === 'looking') lines.push('Looking…');
  lines.push(
    `Found ${many(found.sessions, 'session')} new to your memory${found.known ? `, and ${many(found.known, 'session')} it has already` : ''}.`,
  );
  for (const [agent, count] of Object.entries(found.byAgent))
    lines.push(
      `  ${sourceLabel(agent).padEnd(12)} ${many(count.sessions, 'session')}${count.projects ? `, ${many(count.projects, 'project')}` : ''}${count.since ? `, since ${day(count.since)}` : ''}`,
    );
  if (found.empty || found.subagents || found.unreadable)
    lines.push(
      `  Left out: ${[
        found.empty ? `${many(found.empty, 'session')} where nobody said anything` : '',
        found.subagents ? `${many(found.subagents, 'sub-agent run')}` : '',
        found.unreadable ? `${many(found.unreadable, 'file')} MyPi cannot read` : '',
      ]
        .filter(Boolean)
        .join(', ')}.`,
    );
  if (!found.sessions) return lines;
  const left = Math.max(0, run.calls - learned.calls);
  const hours = learned.calls ? (learned.ms / learned.calls) * left : 0;
  if (run.state === 'ready')
    lines.push(
      `About ${many(run.calls, 'learning call')}, all in one go. Nothing joins your memory before you keep it.`,
      `Start: ${COMMAND} import start`,
    );
  else {
    const place =
      run.state === 'done'
        ? 'Learned all of it'
        : `${run.state === 'paused' ? 'Paused' : 'Learning'}: ${learned.sessions.toLocaleString('en-US')} of ${many(found.sessions, 'session')}`;
    lines.push(
      `${place}, ${many(learned.calls, 'call')}, ${many(learned.notes, 'note')} in the draft.${
        run.state === 'learning' && hours > 60_000
          ? ` About ${Math.max(1, Math.round(hours / 3_600_000))} h left.`
          : ''
      }`,
    );
    if (run.waitUntil && run.state === 'learning')
      lines.push(
        `Waiting until ${new Date(run.waitUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}: ${run.why ?? ''}`,
      );
    lines.push(`See the notes: ${COMMAND} import show. Keep them: ${COMMAND} import keep.`);
  }
  return lines;
}
const noteLine = (n: PreviewNote) =>
  `    ${n.text}  (${sourceLabel(n.agent)}${n.at ? `, ${day(n.at)}` : ''})`;
/** What Keep would bring, by project. */
export function previewLines(preview: ImportPreview): string[] {
  const lines: string[] = [];
  for (const group of preview.groups) {
    const what = [
      group.project ? (group.isNew ? 'new project' : '') : 'no project',
      many(group.sessions, 'session'),
      many(group.notes.length, 'note'),
      group.topics.length ? many(group.topics.length, 'topic') : '',
      group.experts.length ? many(group.experts.length, 'expert') : '',
      group.team ? 'kept on this computer until you share' : '',
    ].filter(Boolean);
    lines.push(
      `${group.name || 'Other notes'} · ${what.join(' · ')}`,
      ...group.notes.map(noteLine),
    );
  }
  if (preview.about.length)
    lines.push(`About you · ${many(preview.about.length, 'note')}`, ...preview.about.map(noteLine));
  if (!lines.length) lines.push('No notes in the draft yet.');
  if (preview.kept) lines.push('', `${many(preview.kept, 'note')} of this draft kept already.`);
  return lines;
}

/** What Forget did, in words: the page says the same. */
export const forgetLine = (f: { notes: number; sessions: number; stayed?: number }) =>
  `Took back ${many(f.notes, 'note')} and ${many(f.sessions, 'session')}.${f.stayed ? ` ${many(f.stayed, 'session')} you went on with since stay${f.stayed === 1 ? 's' : ''}.` : ''}`;

/** Imports that brought something in, for `status` and `forget`. */
export function pastLines(past: PastImport[]): string[] {
  if (!past.length) return [];
  return [
    '',
    'Brought in earlier (take one back with forget ID):',
    ...past.map(
      (p) => `  ${p.id}  ${day(p.at)}: ${many(p.notes, 'note')}, ${many(p.sessions, 'session')}`,
    ),
  ];
}

/**
 * `mypi import` (0.40): past sessions of Claude Code, Codex, Pi and OpenCode, or a folder of them or of chat exports, into
 * a draft first. Nothing joins the memory before `keep`.
 */
export async function importCommand(contexts: Contexts, args: string[]) {
  const projects = takeRepeated(args, 'project');
  const flags = parseFlags(projects.rest, ['json', 'about', 'yes']);
  const context = await contexts.require(flag(flags, 'context'));
  const [word, ...more] = flags.positionals;
  const status = () =>
    call<{ run: ImportInfo | null; past?: PastImport[] }>(context, '/import/status');
  if (word === 'status') {
    const { run, past = [] } = await status();
    return emit(flags, run, () => [...statusLines(run), ...pastLines(past)]);
  }
  if (word === 'forget') {
    const [id] = more;
    if (!id || more.length > 1) {
      const { past = [] } = await status();
      throw new UserError(
        `Usage: ${COMMAND} import forget ID`,
        past.length ? pastLines(past).join('\n') : 'No import brought anything in yet.',
      );
    }
    const words = 'Take this import back: its notes, its sessions and their lines for search?';
    if (!(await confirm(words, flags.values.has('yes')))) {
      if (process.stdin.isTTY) return;
      throw new UserError(
        'Taking an import back needs a yes.',
        `Run ${COMMAND} import forget ${id} --yes.`,
      );
    }
    const forgot = await call<{ notes: number; sessions: number; stayed?: number }>(
      context,
      '/import/forget',
      { id },
    );
    return emit(flags, forgot, () => forgetLine(forgot));
  }
  if (!word || !['start', 'pause', 'show', 'keep', 'drop'].includes(word)) {
    // A folder, or nothing: each tool's own folder on this computer.
    const path = word ? resolve(word) : undefined;
    if (more.length) throw new UserError(`Usage: ${COMMAND} import [FOLDER]`);
    const run = await call<ImportInfo>(context, '/import/look', path ? { path } : {});
    let now = run;
    // A large folder takes a while: wait for it here, as the page does.
    while (now.state === 'looking') {
      await new Promise((r) => setTimeout(r, 1000));
      now = (await status()).run ?? now;
    }
    return emit(flags, now, () => statusLines(now));
  }
  if (word === 'start' || word === 'pause') {
    const run = await call<ImportInfo>(context, `/import/${word}`);
    return emit(flags, run, () =>
      word === 'start'
        ? [
            'Learning from all of it, newest first, one call at a time. Your daily learning goes first.',
            `See where it is: ${COMMAND} import status. Stop for now: ${COMMAND} import pause.`,
          ]
        : `Paused. Go on: ${COMMAND} import start.`,
    );
  }
  if (word === 'drop') {
    if (!(await confirm('Throw the draft away? Notes you kept stay.', flags.values.has('yes')))) {
      if (process.stdin.isTTY) return;
      throw new UserError(
        'Throwing the draft away needs a yes.',
        `Run ${COMMAND} import drop --yes.`,
      );
    }
    const done = await call(context, '/import/drop');
    return emit(flags, done, () => 'The draft is gone. Notes you kept stay in your memory.');
  }
  const preview = await call<ImportPreview>(context, '/import/preview');
  if (word === 'show') return emit(flags, preview, () => previewLines(preview));
  // keep: all, or the projects named, or the notes about you.
  const named = projects.values.map((p) => p.toLowerCase());
  const about = flags.values.has('about');
  const groups = preview.groups.filter((g) =>
    named.length ? named.includes(g.name.toLowerCase()) : !about,
  );
  const missing = named.filter((n) => !preview.groups.some((g) => g.name.toLowerCase() === n));
  if (missing.length)
    throw new UserError(
      `The draft has no project ${missing.join(', ')}.`,
      `See its projects: ${COMMAND} import show.`,
      'NOT_FOUND',
    );
  const notes = [
    ...groups.flatMap((g) => g.notes),
    ...(about || !named.length ? preview.about : []),
  ].map(({ id, v }) => ({ id, v }));
  const kept = await call<{ notes: number; sessions: number; batch: string | null }>(
    context,
    '/import/keep',
    {
      notes,
      projects: groups.flatMap((g) => (g.project ? [{ id: g.project, v: g.v }] : [])),
    },
  );
  emit(flags, kept, () => [
    `Kept ${many(kept.notes, 'note')} and ${many(kept.sessions, 'session')} for search in past sessions.`,
    ...(kept.batch ? [`Changed your mind? ${COMMAND} memory undo ${kept.batch}`] : []),
  ]);
}
