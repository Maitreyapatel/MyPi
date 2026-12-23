// How a thread reads on this computer (0.35, STEP3 A5, A6, A8). `threadView` is what both of its people
// may read, and all that an agent's tool gets: it never looks at drafts. `threadPage` adds the draft,
// for the person who was asked.
import { retrievalParams, retrieveItems, type Row } from '@mypi/memory';
import {
  firstMessageId,
  serverText,
  threadWords,
  waitsForComputer,
  type AnswerDone,
  type Named,
  type QuotedNote,
  type ThreadDetail,
  type ThreadItem,
  type ThreadLike,
  type ThreadLine,
  type ThreadMessageView,
  type ThreadPage,
  type ThreadView,
} from '@mypi/shared';
import { knownTeams, rulesFor } from './agent.js';
import { draftState, readDraft, teamProject, teamProjects, usedSource } from './drafts.js';
import type { TeamSync } from './sync.js';
import { lastAsked, type Threads } from './threads.js';

/** A question your own MyPi has not taken up after this long is shown to you: nobody is at it. */
const STUCK_MS = 5 * 60_000;
/** The states in which there is news for the person who asked. */
const NEWS = ['answered', 'proposed', 'declined', 'failed'];
/** Shared notes shown while nobody answers. */
const QUOTES = 3;

/** Your name for a thread, and the teammate's. */
const people = (sync: TeamSync, t: ThreadDetail): { mine: boolean; with: Named } => {
  const mine = t.asker === sync.me;
  const [id, name] = mine ? [t.owner, t.ownerName] : [t.asker, t.askerName];
  return { mine, with: { id, name: serverText(name) || 'A teammate' } };
};
/** One thread as a list shows it. */
export function threadLine(threads: Threads, t: ThreadDetail, now = Date.now()): ThreadLine {
  const { sync } = threads;
  const { mine, with: other } = people(sync, t);
  const waiting = threads.mine().filter((row) => row.thread === t.id && row.op !== 'seen');
  const answering = waiting.some((row) => row.op === 'message' || row.op === 'state');
  const stuck = t.state === 'waiting' && (!rulesFor(sync, t.team).on || now - t.updated > STUCK_MS);
  const needsYou = !mine && !answering && (t.state === 'passed' || stuck);
  const like: ThreadLike = { ...t, mine, name: other.name, needsYou };
  const refused = threads.notSent().filter((n) => n.thread === t.id);
  const project = teamProject(sync, t.team, t.project);
  const sending = waiting.length > 0;
  return {
    id: t.id,
    kind: t.kind,
    state: t.state,
    title: t.title,
    team: {
      id: t.team,
      name: knownTeams(sync).find((team) => team.id === t.team)?.name ?? 'Your team',
    },
    project: t.project ? { key: t.project, name: project?.name ?? t.project } : null,
    mine,
    with: other,
    created: t.created,
    updated: t.updated,
    words: refused.length
      ? 'Not sent.'
      : sending
        ? 'On its way: it goes when your server answers.'
        : threadWords(like, now),
    needsYou,
    unread: mine && NEWS.includes(t.state) && t.seq > t.seen,
    sending,
    notSent: refused.length
      ? {
          text: refused.map((n) => n.text).join('\n\n'),
          why: refused.at(-1)!.why,
          at: refused[0]!.at,
          whole: t.seq === 0,
        }
      : null,
  };
}
/** The messages of a thread, with those that wait to go, without those that are being taken back. */
function messages(threads: Threads, t: ThreadDetail): ThreadMessageView[] {
  const { sync } = threads;
  const waiting = threads.mine().filter((row) => row.thread === t.id);
  const back = new Set(waiting.map((row) => row.body.takeback));
  const by = (author: string, via: string) => {
    const mine = author === sync.me;
    const name = mine ? 'You' : serverText(author === t.asker ? t.askerName : t.ownerName);
    if (via !== 'mypi') return name || 'A teammate';
    return mine ? 'Your MyPi' : `${name || 'A teammate'}'s MyPi`;
  };
  const written = waiting.flatMap((row) =>
    row.body.message && !t.messages.some((m) => m.id === row.body.message!.id)
      ? [{ sources: [], ...row.body.message, author: sync.me, at: Date.now(), sending: true }]
      : [],
  );
  return [...t.messages.map((m) => ({ ...m, sending: t.seq === 0 })), ...written]
    .filter((m) => !back.has(m.id))
    .map((m) => ({
      id: m.id,
      mine: m.author === sync.me,
      by: by(m.author, m.via),
      via: m.via,
      text: m.text,
      sources: m.sources,
      at: m.at,
      sending: m.sending,
      // Where a pull request is stays true whether it is said or not.
      canTakeBack:
        m.author === sync.me &&
        m.id !== firstMessageId(t.id) &&
        !(t.kind === 'work' && m.via === 'mypi'),
    }));
}
/**
 * Notes a teammate shared in projects of this team that are here, so both are in them, that match a
 * question: at most 3, word for word. A search on this computer, and no model. A note that waits for an
 * OK, that you hid, or that is retired is none.
 */
export async function quotesFrom(
  sync: TeamSync,
  person: string,
  team: string,
  question: string,
): Promise<QuotedNote[]> {
  const rows = sync.db
    .prepare(
      `SELECT i.id, p.name FROM items i JOIN team_projects p ON p.project = i.project
         AND p.personal = 0 AND p.remote != 'me:' AND p.workspace = ?
       WHERE i.author = ? AND i.kind = 'project' AND i.status IN ('active','pinned')
         AND i.held = 0 AND i.hidden = 0`,
    )
    .all(team, person) as Row[];
  if (!rows.length) return [];
  const names = new Map(rows.map((row) => [Number(row.id), String(row.name)]));
  const { db, embedder, vectors } = sync.options.memory;
  const found = await retrieveItems(db, {
    project: null,
    everywhere: true,
    query: question,
    only: new Set(names.keys()),
    embedder,
    vectors,
    params: { ...retrievalParams(db), tau: 0 },
  });
  return found.slice(0, QUOTES).map(({ item }) => ({
    id: item.id,
    text: item.text,
    project: serverText(names.get(item.id)) || 'your team',
    at: item.created,
  }));
}
/** A whole thread, as either of its people may read it. */
export async function threadView(threads: Threads, t: ThreadDetail): Promise<ThreadView> {
  const line = threadLine(threads, t);
  const silent = waitsForComputer({ ...t, mine: line.mine, name: line.with.name });
  const question = lastAsked(t)?.text;
  return {
    ...line,
    messages: messages(threads, t),
    quotes:
      silent && question && t.kind === 'ask'
        ? await quotesFrom(threads.sync, t.owner, t.team, question)
        : [],
  };
}
/** The same for its own person, with the draft your MyPi wrote for you. */
export async function threadPage(threads: Threads, t: ThreadDetail): Promise<ThreadPage> {
  const draft = readDraft(threads.sync, t);
  const keep =
    t.owner === threads.sync.me
      ? teamProjects(threads.sync, t.team).map((p) => ({ key: p.remote, name: p.name }))
      : [];
  const you = serverText(threads.sync.link?.user.name);
  return { ...(await threadView(threads, t)), draft, keep, you };
}
/** Your threads as your own list shows them. */
export const threadItem = (threads: Threads, t: ThreadDetail): ThreadItem => ({
  ...threadLine(threads, t),
  draft: draftState(threads.sync, t),
});
/** The answers your MyPi sent by itself, newest first ("What it did"). Those taken back are gone. */
export function answersDone(threads: Threads, limit = 100): AnswerDone[] {
  const { sync } = threads;
  const used = sync.db.prepare('SELECT used FROM agent_answers WHERE message = ?');
  return (
    threads
      .all()
      // What it writes about work is no answer: the thread has that.
      .filter((t) => t.owner === sync.me && t.kind === 'ask')
      .flatMap((t) =>
        t.messages.flatMap((m, i): AnswerDone[] => {
          if (m.via !== 'mypi' || m.author !== sync.me) return [];
          const row = used.get(m.id) as Row | undefined;
          const sources = row && (JSON.parse(String(row.used)) as UsedHere[]);
          return [
            {
              thread: t.id,
              message: m.id,
              asker: { id: t.asker, name: t.askerName },
              team: threadLine(threads, t).team,
              question:
                t.messages.slice(0, i).findLast((q) => q.author === t.asker)?.text ?? t.title,
              answer: m.text,
              at: m.at,
              used:
                sources?.flatMap((source): NonNullable<AnswerDone['used']> => {
                  if (source.kind === 'page') return [{ kind: 'page' }];
                  const { kind, id = 0, why, cited } = source;
                  const shown = usedSource(sync, { kind, id, private: why === 'opened', cited });
                  return shown ? [shown] : [];
                }) ?? null,
            },
          ];
        }),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
  );
}
/** A row of `agent_answers.used`, as `composeAnswer` made it. */
interface UsedHere {
  kind: 'note' | 'summary' | 'page';
  id?: number;
  why?: string;
  cited: boolean;
}
