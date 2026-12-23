// The routes of threads (0.35, STEP3 A3, A5, A7). Everything a page or the terminal needs is here.
//
// An agent gets two of them and no other: `threads/ask`, and `threads/read`, which gives a thread as
// both its people may read it. The rest refuses a call that names an agent. A draft is in one answer
// only, `threads/get`, for its own person at this computer or in a browser they paired.
import { getMeta, newBatch, setMeta, transaction } from '@mypi/memory';
import {
  cleanLines,
  findSecret,
  firstMessageId,
  forTeam,
  hasLook,
  isPlainId,
  keyKind,
  LIMITS,
  PERSONAL_KEYS,
  serverText,
  UserError,
  type TeamAgentsAnswer,
  type ThreadDetail,
  type ThreadKind,
  type ThreadPeople,
  type ThreadSource,
} from '@mypi/shared';
import { findPerson, findProject, findTeam, knownTeams } from './agent.js';
import { draftSent, forgetDraft, namesFor, readDraft, teamProject } from './drafts.js';
import { personView } from './person-view.js';
import type { TeamHost } from './routes.js';
import type { TeamSync } from './sync.js';
import { answersDone, threadItem, threadPage, threadView } from './thread-view.js';
import { Threads } from './threads.js';

type Body = Record<string, unknown>;
const bad = (message: string, fix?: string) => new UserError(message, fix, 'BAD_REQUEST');
/** What only the person does: a teammate's words may have reached the agent that asks for it. */
const personOnly = (b: Body, what: string) => {
  if (b.agent !== undefined && b.agent !== null)
    throw bad(`Only you ${what}.`, 'Open Today with `mypi ui`, or use `mypi team threads`.');
};
const named = (b: Body, key: string): string => {
  const value = b[key];
  if (typeof value !== 'string' || !value.trim()) throw bad(`Missing "${key}".`);
  return value.trim();
};
const optional = (b: Body, key: string): string | undefined =>
  b[key] === undefined || b[key] === null || b[key] === '' ? undefined : named(b, key);
/** Text to send: without what nobody sees, and with home folders as `~`, as notes go to a team. */
const words = (b: Body, key: string) => forTeam(cleanLines(named(b, key)));

/** Work a teammate asked you for passed its check, and what comes next is yours to say. */
const isDone = (t: { state: string; mine: boolean; sending: boolean }) =>
  t.state === 'checked' && !t.mine && !t.sending;
/** A teammate as a person or an agent names them, and the team you share. */
interface Found {
  id: string;
  name: string;
  team: { id: string; name: string };
}

/** Who is in your teams, and whether each one's MyPi answers. As last known without the server. */
export async function threadPeople(threads: Threads, team?: string): Promise<ThreadPeople[]> {
  const { sync } = threads;
  threads.require();
  const teams = team ? [findTeam(sync, team)] : knownTeams(sync);
  return Promise.all(
    teams.map(async ({ id, name }): Promise<ThreadPeople> => {
      const people = await askPeople(sync, id);
      return {
        team: { id, name },
        people: people
          .filter((p) => isPlainId(p.id))
          .map((p) => ({
            id: p.id,
            name: serverText(p.name) || 'A teammate',
            you: p.id === sync.me,
            on: p.on === true,
            answers: p.answers === true,
            work: p.work === true,
          }))
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      };
    }),
  );
}
/** The people of each team as this computer last heard, for when the server cannot be asked. */
const PEOPLE = 'threads.people';
async function askPeople(sync: TeamSync, team: string) {
  type People = TeamAgentsAnswer['people'];
  const known = () => getMeta<Record<string, People>>(sync.db, PEOPLE) ?? {};
  const answer = sync.features.has('threads')
    ? await sync.api?.get<TeamAgentsAnswer>(`teams/${team}/agents`).catch(() => null)
    : null;
  if (Array.isArray(answer?.people))
    setMeta(sync.db, PEOPLE, { ...known(), [team]: answer.people });
  const people = known()[team];
  if (!people)
    throw new UserError(
      'Your server cannot be reached now, so MyPi does not know who is in the team.',
      'Check your connection, then try again.',
    );
  return people;
}
/** One teammate by name, in the team that is named, or in the only one of yours they are in. */
async function findTeammate(threads: Threads, wanted: string, team?: string): Promise<Found> {
  const teams = await threadPeople(threads, team);
  const name = wanted.trim().toLowerCase();
  const others = teams.map((t) => ({ ...t, people: t.people.filter((p) => !p.you) }));
  const fits = others.filter(({ people }) =>
    people.some(
      (p) =>
        p.id === wanted.trim() ||
        p.name.toLowerCase() === name ||
        p.name.toLowerCase().split(/\s+/)[0] === name,
    ),
  );
  if (
    teams.some((t) => t.people.some((p) => p.you && p.name.toLowerCase() === name)) &&
    !fits.length
  )
    throw bad('That is you. Name a teammate.');
  if (fits.length > 1)
    throw bad(
      `${wanted} is in more than one of your teams.`,
      `Add --team NAME: ${fits.map((t) => t.team.name).join(', ')}.`,
    );
  const place = fits[0] ?? {
    team: others.length === 1 ? others[0]!.team : { id: '', name: 'your teams' },
    people: others.flatMap((t) => t.people),
  };
  return { ...findPerson(place.people, wanted, place.team.name), team: place.team };
}
/**
 * The project a thread is about, by its key. One of this team that is here may be named as you call
 * it. Any other only by its whole address: the server does not say whether it knows it.
 */
function projectKey(sync: TeamSync, wanted: string, team: Found['team']): string {
  let found: ReturnType<typeof findProject> | null = null;
  try {
    found = findProject(sync, wanted);
  } catch (error) {
    const kind = keyKind(wanted);
    if (!kind || PERSONAL_KEYS.includes(kind)) {
      if (error instanceof UserError && error.message.startsWith('More than one')) throw error;
      throw bad(
        `No project called ${wanted} is here.`,
        'Name it by its address, like github.com/acme/api, or leave it out.',
      );
    }
    return wanted;
  }
  if (found.personal || found.team !== team.id)
    throw bad(
      `${found.name} is not a project of ${team.name}.`,
      'Name one of that team, or leave it out.',
    );
  return found.key;
}

export function threadRoutes(host: TeamHost, sync: TeamSync): Threads {
  const threads = new Threads(sync, (event, data) => host.emit(event, data));
  const { routes, memory } = host;
  // While a teammate may ask, or something waits to go out, the background service stays up.
  host.addAlive(() => sync.state !== 'off' && (threads.anyOn() || threads.mine().length > 0));

  /** One of your threads, by its id or the beginning of it. */
  const thread = (b: Body): ThreadDetail => {
    threads.require();
    const id = named(b, 'id');
    const exact = threads.get(id);
    if (exact) return exact;
    const found = id.length >= 6 ? threads.all().filter((t) => t.id.startsWith(id)) : [];
    if (found.length === 1) return found[0]!;
    throw new UserError(
      found.length ? 'More than one thread begins like that.' : 'No such thread. It may be gone.',
      'See yours with `mypi team threads --all`.',
      found.length ? 'BAD_REQUEST' : 'NOT_FOUND',
    );
  };
  const start = async (b: Body, kind: ThreadKind, key: string) => {
    threads.require();
    const to = await findTeammate(threads, named(b, 'person'), optional(b, 'team'));
    const wanted = optional(b, 'project');
    const project = wanted === undefined ? undefined : projectKey(sync, wanted, to.team);
    const { id, sent } = await threads.start(to.team.id, to, {
      kind,
      text: words(b, key),
      ...(project ? { project } : {}),
    });
    return { id, sent, person: to.name, team: to.team };
  };
  /** Wait until a question was taken up: answered, passed on, or refused; at most a minute. */
  const taken = async (id: string, seconds: unknown) => {
    const until = Date.now() + Math.min(60, Math.max(0, Number(seconds) || 0)) * 1000;
    const waits = () => {
      const t = threads.get(id);
      return !!t && t.state === 'waiting' && !threads.notSent().some((n) => n.thread === id);
    };
    if (!waits() || until <= Date.now()) return;
    const { waitedOn } = threads;
    waitedOn.set(id, (waitedOn.get(id) ?? 0) + 1);
    try {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          stop();
          resolve();
        };
        const timer = setTimeout(done, until - Date.now());
        const stop = threads.on(() => {
          if (!waits()) done();
        });
      });
    } finally {
      const left = (waitedOn.get(id) ?? 1) - 1;
      if (left) waitedOn.set(id, left);
      else waitedOn.delete(id);
    }
  };

  // For an agent too: asking, and reading what both people may read.
  routes.set('/threads/ask', (b) => start(b, 'ask', 'question'));
  routes.set('/threads/read', async (b) => {
    const { id } = thread(b);
    await taken(id, b.wait);
    return threadView(threads, thread({ id }));
  });

  // For the person only.
  routes.set('/threads/request', (b) => {
    personOnly(b, 'ask for work');
    return start(b, 'work', 'text');
  });
  routes.set('/threads/people', async (b) => {
    personOnly(b, 'read this');
    return { teams: await threadPeople(threads, optional(b, 'team')) };
  });
  /**
   * Your threads. Without `all`: those that go on, need you, or have news. `person`: with them only.
   * `needs`, for Today, has a second look too. The list of what is open has not: a terminal reads that,
   * and an agent may run it.
   */
  routes.set('/threads/list', (b) => {
    personOnly(b, 'read all your threads');
    if (!sync.link || (b.needs === true && !threads.offered())) return { threads: [] };
    threads.require();
    const person = optional(b, 'person');
    const items = threads.all().map((t) => threadItem(threads, t));
    const open = (t: (typeof items)[number]) =>
      t.needsYou || t.unread || !!t.notSent || !['answered', 'closed'].includes(t.state);
    return {
      threads: items
        .filter((t) => !person || t.with.id === person)
        .filter((t) =>
          b.needs === true
            ? t.needsYou || t.unread || !!t.notSent || hasLook(t) || isDone(t)
            : b.all === true || open(t),
        )
        .slice(0, 500),
    };
  });
  routes.set('/threads/get', async (b) => {
    personOnly(b, 'read your drafts');
    const { id } = thread(b);
    await taken(id, b.wait);
    return threadPage(threads, thread({ id }));
  });
  routes.set('/threads/seen', (b) => {
    personOnly(b, 'say what you have read');
    threads.look(thread(b));
    return { ok: true };
  });
  routes.set('/threads/reply', async (b) => {
    personOnly(b, 'answer a teammate');
    const t = thread(b);
    return { sent: await threads.say(t, words(b, 'text')) };
  });
  /**
   * Send your answer: the draft as it is, the draft as you changed it (`text`), or your own words when
   * there is none. With `own` they are your own words though there is a draft: nothing the draft came
   * from goes with them. `keep` also saves it as a note of the team.
   */
  routes.set('/threads/send', async (b) => {
    personOnly(b, 'send an answer');
    const t = thread(b);
    if (t.owner !== sync.me) throw bad('You asked this. Write in it with a reply instead.');
    const draft = readDraft(sync, t);
    const ready = draft?.state === 'ready' && b.own !== true ? draft : null;
    const text = optional(b, 'text') ? words(b, 'text') : ready && forTeam(cleanLines(ready.text));
    if (!text)
      throw bad('There is no draft to send.', 'Write your answer: `mypi team reply ID "…"`.');
    const keep = b.keep === true ? keeper(t, text, ready?.private === true, b) : null;
    const names: ThreadSource[] = ready ? namesFor(sync, t, text) : [];
    const sent = await threads.say(t, text, names, () => {
      if (ready && !draftSent(sync, t.id)) throw bad('This draft is on its way already.');
    });
    return { sent, ...(keep ? { note: await keep() } : {}) };
  });
  routes.set('/threads/drop', (b) => {
    personOnly(b, 'drop a draft');
    const t = thread(b);
    const look = hasLook(threadItem(threads, t));
    forgetDraft(sync, t.id);
    if (look) threads.tellHere(t.id);
    else threads.tell(t.id);
    return { ok: true };
  });
  routes.set('/threads/state', async (b) => {
    personOnly(b, 'change a thread');
    const t = thread(b);
    const { state } = b;
    if (state !== 'closed' && state !== 'declined') throw bad('Choose closed or declined.');
    if (state === 'declined' && (t.kind !== 'work' || t.owner !== sync.me))
      throw bad('Only a request for work that came to you can be declined.');
    // The computer says "not now" of work once its run was stopped. Nobody says it while it goes on.
    if (state === 'declined' && t.state === 'working')
      throw bad('This work goes on already.', 'Stop its run, and the thread says "not now".');
    return { sent: await threads.move(t, state) };
  });
  routes.set('/threads/takeback', async (b) => {
    personOnly(b, 'take back an answer');
    const t = thread(b);
    const message = named(b, 'message');
    if (message === firstMessageId(t.id))
      throw bad('The thread begins with this message.', 'Delete the thread instead.');
    const own = t.messages.some((m) => m.id === message && m.author === sync.me);
    if (!own && !threads.mine().some((row) => row.body.message?.id === message))
      throw bad('You can take back only what you or your MyPi wrote.');
    return { sent: await threads.takeBack(t, message) };
  });
  routes.set('/threads/delete', async (b) => {
    personOnly(b, 'delete a thread');
    return { sent: await threads.remove(thread(b)) };
  });
  /** A teammate's page: the teams you share, what they shared with you, the areas they know. */
  routes.set('/team/person', async (b) =>
    personView(sync, await threadPeople(threads), named(b, 'person')),
  );
  /** "What it did": the answers your MyPi sent by itself. */
  routes.set('/threads/answers', (b) => {
    personOnly(b, 'read this');
    return { answers: sync.link && threads.offered() ? answersDone(threads) : [] };
  });

  /**
   * "Keep this for the project": what you sent, as a note of the team. It goes at once: you have just
   * read it, so there is no delay and nothing holds it because it reads as personal. A secret still
   * stops it. Everything that can be refused is, before anything is sent.
   */
  function keeper(t: ThreadDetail, sent: string, usedPrivate: boolean, b: Body) {
    const text = (optional(b, 'note') ? words(b, 'note') : sent).replace(/\s+/g, ' ').trim();
    const draft = readDraft(sync, t);
    const wanted = optional(b, 'project');
    const key = wanted
      ? projectKey(sync, wanted, { id: t.team, name: 'this team' })
      : (t.project ?? (draft?.state === 'ready' ? draft.keepIn?.key : null));
    const place = teamProject(sync, t.team, key);
    if (!place)
      throw bad(
        'Say which project of this team to keep it in.',
        'Name one that syncs here, or send it without keeping it.',
      );
    if (usedPrivate && b.private !== true)
      throw bad(
        'This answer used private notes, so MyPi does not keep it for the team by itself.',
        'Send it without keeping it, or say again that the team may have it.',
      );
    if (text.length > LIMITS.noteText)
      throw bad(
        `A note has at most ${LIMITS.noteText} characters, and this has ${text.length.toLocaleString('en-US')}.`,
        'Send it without keeping it, or give a shorter note.',
      );
    const secret = findSecret(text);
    if (secret) throw bad(`Not kept: it seems to contain ${secret}.`, 'Take it out first.');
    return async () => {
      // One change, so that one undo takes all of it back.
      const batch = newBatch('answer');
      const item = transaction(sync.db, () => {
        const made = memory.items.add(
          {
            kind: 'project',
            type: 'fact',
            project: place.project,
            text,
            source: 'manual',
            confidence: 0.9,
          },
          'user',
          batch,
        );
        memory.items.keep(made.id, null, { batch });
        sync.db
          .prepare("UPDATE team_outbox SET due = 0 WHERE kind = 'note' AND uid = ?")
          .run(made.uid!);
        return made;
      });
      host.emit('memory.changed', { op: 'add', id: item.id });
      await sync.push().catch(() => {});
      return { id: item.id, text: item.text, project: { key: place.key, name: place.name } };
    };
  }
  return threads;
}
