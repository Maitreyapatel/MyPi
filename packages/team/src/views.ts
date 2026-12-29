import {
  getMeta,
  notesNaming,
  setMeta,
  teamRuleProjects,
  withRuleUse,
  type Memory,
  type Row,
} from '@mypi/memory';
import { pathWords, UserError, type Goal, type MemoryItem } from '@mypi/shared';
import type { TeamSync } from './sync.js';

interface Conflict {
  field: 'text' | 'supersededBy';
  value: unknown;
  by: string;
  at: number;
}
type Rec = Row & { data: Record<string, unknown> };
const parse = (row: Row): Rec => ({
  ...row,
  data: JSON.parse(String(row.data)) as Record<string, unknown>,
});
const dismissed = (memory: Memory) => new Set(getMeta<string[]>(memory.db, 'team.dismissed') ?? []);
export function dismiss(memory: Memory, uid: string) {
  setMeta(memory.db, 'team.dismissed', [...dismissed(memory), uid].slice(-500));
}
const byUid = (memory: Memory, uid: string) => {
  const row = memory.db.prepare('SELECT id FROM items WHERE uid = ?').get(uid) as Row | undefined;
  return row ? memory.items.get(Number(row.id)) : undefined;
};
const name = (memory: Memory, id: string) =>
  String(
    (memory.db.prepare('SELECT name FROM team_users WHERE id = ?').get(id) as Row | undefined)
      ?.name ?? 'A teammate',
  );

/**
 * What needs you in your teams, from what is here (no call to the server): teammates' notes held
 * for an OK, conflicts, and comments and suggestions on your notes and runs.
 */
export function teamNeeds(sync: TeamSync, memory: Memory) {
  const me = sync.me;
  const skip = dismissed(memory);
  const held = (
    memory.db
      .prepare(
        "SELECT id FROM items WHERE held = 1 AND author IS NOT NULL AND status IN ('active','pinned')",
      )
      .all() as Row[]
  ).map((r) => memory.items.get(Number(r.id))!);
  // Text conflicts go to the author; competing replacements go to everyone.
  const conflicts = (
    memory.db
      .prepare(
        "SELECT * FROM team_records WHERE kind = 'note' AND deleted = 0 AND json_extract(data, '$.conflict') IS NOT NULL",
      )
      .all() as Row[]
  )
    .map(parse)
    .flatMap((r) => {
      const conflict = r.data.conflict as Conflict;
      // The same words twice are no question.
      if (conflict.field === 'text' && (r.author !== me || conflict.value === r.data.text))
        return [];
      const other =
        conflict.field === 'text'
          ? String(conflict.value)
          : byUid(memory, String(conflict.value))?.text;
      const current =
        conflict.field === 'text'
          ? String(r.data.text)
          : byUid(memory, String(r.data.supersededBy ?? ''))?.text;
      return [
        {
          uid: String(r.uid),
          field: conflict.field,
          current,
          other,
          by: name(memory, conflict.by),
          note: byUid(memory, String(r.uid)),
        },
      ];
    });
  const mine = (on: string) => {
    const [kind, uid] = [on.slice(0, on.indexOf(':')), on.slice(on.indexOf(':') + 1)];
    if (kind === 'note') return byUid(memory, uid)?.author == null;
    return uid.startsWith(`${me}:`);
  };
  const comments = (
    memory.db
      .prepare(
        "SELECT * FROM team_records WHERE kind = 'comment' AND deleted = 0 ORDER BY created DESC LIMIT 300",
      )
      .all() as Row[]
  )
    .map(parse)
    .filter((c) => c.author !== me && !skip.has(String(c.uid)) && mine(String(c.data.on)))
    .map((c) => ({
      uid: String(c.uid),
      on: String(c.data.on),
      text: String(c.data.text),
      suggestion: (c.data.suggestion as Record<string, unknown> | undefined) ?? null,
      by: name(memory, String(c.author)),
      at: Number(c.created),
      note: String(c.data.on).startsWith('note:')
        ? byUid(memory, String(c.data.on).slice(5))
        : undefined,
    }));
  return {
    held,
    conflicts,
    suggestions: comments.filter((c) => c.suggestion),
    comments: comments.filter((c) => !c.suggestion),
  };
}
/** Each team's handbook, with its notes, from what is here. */
export const handbooksOf = (sync: TeamSync, memory: Memory) =>
  sync.handbookProjects().map((p) => ({
    id: p.id,
    project: p.project,
    workspace: p.workspace,
    name: sync.workspaces.find((w) => w.id === p.workspace)?.name ?? p.name,
    // A team rule comes with its three numbers (0.34).
    notes: withRuleUse(
      memory.db,
      memory.items
        .list({ project: p.project, kind: 'project', limit: 500, recall: true })
        .filter((n) => n.share !== 'blocked'),
    ),
  }));
/**
 * Notes that may belong in a team's handbook, from what is here (no call to the server): Today
 * lists them with the rest of what needs you (0.29).
 */
export const teamWideNeeds = (sync: TeamSync, memory: Memory) =>
  teamWide(memory, sync.projects(), handbooksOf(sync, memory), dismissed(memory));
/** Everything the Team page shows: what needs you, projects with members, recent activity. */
export async function teamView(sync: TeamSync, memory: Memory) {
  const status = sync.status();
  if (!sync.link) return { status, needs: null, projects: [] };
  const me = sync.me;
  const skip = dismissed(memory);
  // Repositories in your private workspace are yours alone: no members, invites or activity to ask
  // the server for. They are listed apart, from what is already here. Your own `me:` project and
  // the teams' handbooks are not repositories.
  const all = sync.projects();
  const handbooks = handbooksOf(sync, memory);
  const notesIn = (project: string) =>
    Number(
      (
        memory.db
          .prepare(
            "SELECT COUNT(*) AS n FROM items WHERE project = ? AND status IN ('active','pinned')",
          )
          .get(project) as Row
      ).n,
    );
  // `project` (0.29): its id on this computer, for a link to its page.
  const privateOnes = all
    .filter((p) => p.personal)
    .map((p) => ({
      id: p.id,
      project: p.project,
      name: p.name,
      remote: p.remote,
      notes: notesIn(p.project),
    }));
  const projects = await Promise.all(
    all
      .filter((p) => !p.personal)
      .map(async (p) => {
        const [info, activity] = await Promise.all([
          sync.api
            ?.get<{
              members: { id?: string; role?: string }[];
              invites: unknown[];
            }>(`projects/${p.id}`)
            .catch(() => null),
          sync.api?.get<unknown[]>(`activity?project=${p.id}&limit=15`).catch(() => null),
        ]);
        return {
          ...p,
          // Someone who left may have made you its owner since this computer last read the list (0.35.1).
          role: info?.members.find((m) => m.id === me)?.role ?? p.role,
          notes: notesIn(p.project),
          members: info?.members ?? [],
          invites: info?.invites ?? [],
          activity: activity ?? [],
          start: {
            ...starterPack(memory, p.project),
            handbook: (handbooks.find((h) => h.workspace === p.workspace)?.notes ?? [])
              .filter((n) => n.status === 'pinned' || (n.votes ?? 0) > 0 || n.type !== 'fact')
              .slice(0, 6),
          },
        };
      }),
  );
  const live = (
    (await sync.api
      ?.get<{ uid: string; author: string; card: Record<string, unknown> }[]>('live')
      .catch(() => [])) ?? []
  ).map((c) => ({ ...c, by: c.author === me ? 'You' : name(memory, c.author) }));
  return {
    status,
    live,
    needs: { ...teamNeeds(sync, memory), teamWide: teamWide(memory, all, handbooks, skip) },
    projects,
    private: privateOnes,
    handbooks,
  };
}
const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/**
 * The same note in two projects of one team: it is about the team, not a repository, so MyPi
 * suggests the handbook (one suggestion per text, until done or dismissed).
 */
function teamWide(
  memory: Memory,
  projects: { project: string; workspace: string | null; personal: boolean; name: string }[],
  handbooks: { workspace: string | null; notes: MemoryItem[] }[],
  skip: Set<string>,
) {
  const out: {
    key: string;
    text: string;
    ids: number[];
    projects: string[];
    team: string;
    /** When the newest of its copies last changed (0.29). */
    at: number;
  }[] = [];
  const byTeam = new Map<string, typeof projects>();
  for (const p of projects.filter((p) => !p.personal && p.workspace))
    byTeam.set(p.workspace!, [...(byTeam.get(p.workspace!) ?? []), p]);
  for (const [team, members] of byTeam) {
    if (members.length < 2) continue;
    const inHandbook = new Set(
      (handbooks.find((h) => h.workspace === team)?.notes ?? []).map((n) => normal(n.text)),
    );
    const seen = new Map<
      string,
      { text: string; ids: number[]; projects: Set<string>; at: number }
    >();
    for (const p of members)
      for (const n of memory.items.list({ project: p.project, kind: 'project', limit: 2000 })) {
        if (n.share === 'private' || n.share === 'blocked' || n.status === 'superseded') continue;
        const key = normal(n.text);
        if (key.length < 12 || inHandbook.has(key)) continue;
        const entry = seen.get(key) ?? {
          text: n.text,
          ids: [],
          projects: new Set<string>(),
          at: 0,
        };
        entry.ids.push(n.id);
        entry.projects.add(p.name);
        entry.at = Math.max(entry.at, n.updated);
        seen.set(key, entry);
      }
    for (const [key, entry] of seen)
      if (entry.projects.size > 1 && !skip.has(`teamwide:${team}:${key}`))
        out.push({
          key: `teamwide:${team}:${key}`,
          text: entry.text,
          ids: entry.ids,
          projects: [...entry.projects],
          team,
          at: entry.at,
        });
  }
  return out.slice(0, 20);
}
/** Keep yours, use the other value, or keep both (for text: the other becomes a note of its own). */
export async function resolveConflict(sync: TeamSync, memory: Memory, uid: string, choice: string) {
  const record = sync.record('note', uid);
  const conflict = record?.data.conflict as Conflict | undefined;
  if (!record || !conflict) throw new UserError('That conflict was already resolved.');
  const item = byUid(memory, uid);
  if (choice === 'other' && item && conflict.field === 'text')
    memory.items.update(item.id, { text: String(conflict.value) }, 'edit', 'user (conflict)');
  if (choice === 'other' && item && conflict.field === 'supersededBy') {
    const target = byUid(memory, String(conflict.value));
    if (target)
      memory.items.update(
        item.id,
        { status: 'superseded', supersededBy: target.id },
        'supersede',
        'user (conflict)',
      );
  }
  if (choice === 'both' && item && conflict.field === 'text')
    memory.items.add(
      {
        kind: 'project',
        type: item.type,
        project: item.project,
        text: String(conflict.value),
        source: 'user',
      },
      'user (conflict)',
    );
  await sync.send({ kind: 'note', uid, project: String(record.team), patch: { conflict: null } });
}
/** Apply or dismiss what MyPi (yours or a teammate's) suggested for one of your notes. */
export function useSuggestion(sync: TeamSync, memory: Memory, uid: string, apply: boolean) {
  const record = sync.record('comment', uid);
  if (!record) throw new UserError('That suggestion is gone.');
  const note: MemoryItem | undefined = byUid(memory, String(record.data.on).replace(/^note:/, ''));
  const suggestion = (record.data.suggestion ?? {}) as Record<string, unknown>;
  if (apply && note) {
    const patch: Partial<MemoryItem> = {};
    if (typeof suggestion.text === 'string') patch.text = suggestion.text;
    if (suggestion.status === 'retired') patch.status = 'retired';
    memory.items.update(note.id, patch, 'suggestion', 'user (suggestion)');
  }
  dismiss(memory, uid);
}
/** One teammate who knows about something. */
export interface Expert {
  name: string;
  notes: number;
  runs: number;
  examples: string[];
  /** With paths (0.34): their rules whose paths meet the files. */
  rules?: number;
  /** Why they are named: "wrote 2 rules for tests/", or "shared 1 note about deploys" (0.35). */
  why?: string;
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** People by name: no score and no order of merit. You come last, as you are the one who asks. */
const byPersonName = (a: { name: string }, b: { name: string }) =>
  Number(a.name === 'You') - Number(b.name === 'You') || a.name.localeCompare(b.name, 'en');
/** The most files `experts` takes as an area, and the length of one (as evidence lists them). */
export const AREA_FILES = 200;
const AREA_PATH = 300;
/**
 * The files for each path a note may name in its words (`pathWords`): a file, a folder of one, or
 * the end of one. Made once for the files, so a note with many such words costs one look each.
 */
export function filesByName(files: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of new Set(files)) {
    const names = new Set([file]);
    for (let i = file.indexOf('/'); i >= 0; i = file.indexOf('/', i + 1)) {
      names.add(file.slice(0, i));
      names.add(file.slice(i + 1));
    }
    for (const name of names) out.set(name, [...(out.get(name) ?? []), file]);
  }
  return out;
}
/**
 * The file when there is one, else the folder the files share, such as `tests/`, or "these files"
 * when they share none.
 */
export function areaOf(files: string[]): string {
  const unique = [...new Set(files)];
  if (unique.length === 1) return unique[0]!;
  const folders = unique.map((f) => f.slice(0, f.lastIndexOf('/') + 1));
  let common = folders[0] ?? '';
  for (const folder of folders)
    while (common && !folder.startsWith(common))
      common = common.slice(0, common.lastIndexOf('/', common.length - 2) + 1);
  return common || 'these files';
}
/** An area: files in a repository, and the local id of its project when it is known. */
export interface Area {
  paths: string[];
  project?: string | null;
}
/**
 * Who knows an area (0.34, STEP2 R11): teammates who wrote a team rule whose paths meet the files,
 * or shared notes that name files there (by their paths, or by a path in their words). With a
 * project, only its notes and its team's handbook count; else every team project's and handbook's.
 * Handbook notes count. Never the person asking, whose work it is. No score and no order of
 * merit: by name.
 */
function areaExperts(sync: TeamSync, memory: Memory, area: Area): Expert[] {
  const files = [...new Set(area.paths)]
    .filter((p) => typeof p === 'string' && p && p.length <= AREA_PATH)
    .slice(0, AREA_FILES);
  if (!files.length) return [];
  const teams = new Set(
    area.project
      ? (teamRuleProjects(memory.db, area.project) ?? [])
      : [
          ...sync
            .projects()
            .filter((p) => !p.personal)
            .map((p) => p.project),
          ...sync.handbookProjects().map((p) => p.project),
        ],
  );
  if (!teams.size) return [];
  const people = new Map<
    string,
    { name: string; rules: number; notes: number; files: Set<string>; examples: string[] }
  >();
  const shared = memory.items
    .list({ limit: 10_000, recall: true })
    .filter(
      (item): item is MemoryItem & { author: string } =>
        !!item.project &&
        teams.has(item.project) &&
        !!item.author &&
        item.author !== sync.me &&
        item.share !== 'private' &&
        item.share !== 'blocked' &&
        !item.privateTo,
    );
  const placed = new Map(
    notesNaming(shared, files).found.map(({ item, named }) => [item.id, named] as const),
  );
  const byName = filesByName(files);
  for (const item of shared) {
    const byPaths = placed.get(item.id) ?? [];
    const rule = item.type === 'convention' && byPaths.length > 0;
    const named = rule
      ? byPaths
      : [...byPaths, ...pathWords(item.text).flatMap((word) => byName.get(word) ?? [])];
    if (!named.length) continue;
    const known = memory.db.prepare('SELECT name FROM team_users WHERE id = ?').get(item.author) as
      | Row
      | undefined;
    // A card names a teammate: one with no known name is no help.
    if (typeof known?.name !== 'string' || !known.name.trim()) continue;
    const p = people.get(item.author) ?? {
      name: known.name.trim(),
      rules: 0,
      notes: 0,
      files: new Set<string>(),
      examples: [],
    };
    if (rule) p.rules++;
    else p.notes++;
    for (const file of named) p.files.add(file);
    if (p.examples.length < 3) p.examples.push(item.text.slice(0, 160));
    people.set(item.author, p);
  }
  return [...people.values()]
    .sort(byPersonName)
    .slice(0, 8)
    .map((p) => {
      const did = [
        ...(p.rules ? [`wrote ${plural(p.rules, 'rule')}`] : []),
        ...(p.notes ? [`shared ${plural(p.notes, 'note')}`] : []),
      ].join(' and ');
      return {
        name: p.name,
        notes: p.notes,
        runs: 0,
        rules: p.rules,
        examples: p.examples,
        why: `${did} ${p.notes ? 'about' : 'for'} ${areaOf([...p.files])}`,
      };
    });
}

/** The most people one answer to "who knows about…" names. */
const KNOWN = 20;
/**
 * Who knows about something: authors of matching team notes and runs, by name, each with why
 * (0.35; before, the one with most came first). With an area's paths (0.34), who knows those files
 * instead (`areaExperts`); the query is not read.
 */
export function experts(sync: TeamSync, memory: Memory, query: string, area?: Area): Expert[] {
  if (area) return areaExperts(sync, memory, area);
  const want = query.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  if (!want.length) throw new UserError('Say what about, for example "deploys".');
  const hit = (text: string) => want.some((w) => text.toLowerCase().includes(w));
  const people = new Map<
    string,
    { name: string; notes: number; runs: number; examples: string[] }
  >();
  const add = (id: string, kind: 'notes' | 'runs', example: string) => {
    const p = people.get(id) ?? {
      name: id === sync.me ? 'You' : name(memory, id),
      notes: 0,
      runs: 0,
      examples: [],
    };
    p[kind]++;
    if (p.examples.length < 3) p.examples.push(example.slice(0, 160));
    people.set(id, p);
  };
  // Handbook notes count too (0.34, STEP2 R11).
  const teams = new Set([
    ...sync
      .projects()
      .filter((p) => !p.personal)
      .map((p) => p.project),
    ...sync.handbookProjects().map((p) => p.project),
  ]);
  for (const item of memory.items.list({ limit: 10_000, recall: true }))
    if (item.project && teams.has(item.project) && item.share !== 'private' && hit(item.text))
      add(item.author ?? sync.me, 'notes', item.text);
  for (const r of memory.db
    .prepare("SELECT author, data FROM team_records WHERE kind = 'run' AND deleted = 0")
    .all() as Row[]) {
    const data = JSON.parse(String(r.data)) as { name?: string; goal?: string };
    if (hit(`${data.name ?? ''} ${data.goal ?? ''}`))
      add(String(r.author), 'runs', `run "${data.name}": ${data.goal}`);
  }
  const about = query.replace(/\s+/g, ' ').trim().slice(0, 60);
  return [...people.values()]
    .sort(byPersonName)
    .slice(0, KNOWN)
    .map((p) => {
      const did = [p.notes && plural(p.notes, 'note'), p.runs && plural(p.runs, 'run')];
      return { ...p, why: `shared ${did.filter(Boolean).join(' and ')} about ${about}` };
    });
}
/** A new member's first read: lasting conventions, commands and decisions, pinned and voted first. */
export function starterPack(memory: Memory, project: string) {
  const notes = memory.items
    .list({ project, kind: 'project', limit: 1000, recall: true })
    .filter((n) => n.share !== 'private' && n.share !== 'blocked');
  const rank = (n: MemoryItem) =>
    Number(n.status === 'pinned') * 100 +
    (n.votes ?? 0) * 10 +
    Math.min(30, (Date.now() - n.created) / 86_400_000);
  const pick = (type: string) =>
    notes
      .filter((n) => n.type === type)
      .sort((a, b) => rank(b) - rank(a))
      .slice(0, 6);
  return {
    conventions: pick('convention'),
    commands: pick('command'),
    decisions: pick('decision'),
  };
}
/**
 * The weekly digest, from data only (no model call): what the team finished and shared, and what needs you. Work is
 * counted, people are not (0.37): until then it said how many notes each person shared.
 */
export function weeklyDigest(sync: TeamSync, memory: Memory, since = Date.now() - 7 * 86_400_000) {
  // A digest is about a team: with only a private workspace there is nobody to report on.
  const shared_ = sync.projects().filter((p) => !p.personal);
  if (!sync.link || !shared_.length) return null;
  const inTeam = new Set(shared_.map((p) => p.id));
  const rows = (
    memory.db
      .prepare('SELECT * FROM team_records WHERE updated >= ? AND deleted = 0')
      .all(since) as Row[]
  )
    .filter((r) => inTeam.has(String(r.team)))
    .map(parse);
  const done = (memory.db.prepare('SELECT project, data FROM goals').all() as Row[])
    .filter((r) => inTeam.has(String(r.project)))
    .map((r) => JSON.parse(String(r.data)) as Goal)
    .filter((goal) => goal.done && goal.done.at >= since && !goal.aside).length;
  const shared = rows.filter((r) => r.kind === 'note' && Number(r.created) >= since).length;
  const wrong = rows.filter((r) => r.kind === 'note' && r.data.status === 'retired').length;
  const runs = rows
    .filter((r) => r.kind === 'run' && Number(r.data.finished ?? 0) >= since)
    .map(
      (r) =>
        `${String(r.data.name)} (${String(r.data.metric ?? '')} ${String(r.data.baseline)} → ${String(r.data.best)})`,
    );
  const held = Number(
    (
      memory.db
        .prepare('SELECT COUNT(*) AS n FROM items WHERE held = 1 AND hidden = 0')
        .get() as Row
    ).n,
  );
  const parts = [
    done ? `${done} goal${done === 1 ? '' : 's'} done.` : '',
    shared ? `${shared} new note${shared === 1 ? '' : 's'}.` : 'No new notes.',
    wrong ? `${wrong} note${wrong === 1 ? ' was' : 's were'} marked wrong.` : '',
    runs.length ? `Research finished: ${runs.join('; ')}.` : '',
    held ? `${held} note${held === 1 ? ' waits' : 's wait'} for your OK on the Team page.` : '',
  ];
  return `This week in ${sync.link.team}: ${parts.filter(Boolean).join(' ')}`;
}
