// A random walk through everything that can happen to a note, and an oracle that says who may have its
// words (0.34.2). Two computers of Ann's, one of Ben's, the stand-in server. Every text holds a word of
// its own, so where a text is can be asked of the server and of every table of a computer.
import { createHash } from 'node:crypto';
import {
  applyExtraction,
  consolidateWithModel,
  keptOf,
  type Delta,
  type ExtractOp,
} from '@mypi/memory';
import { looksPersonal, UserError, type JournalEntry, type MemoryItem } from '@mypi/shared';
import { TeamError } from '@mypi/team';
import { fakeLlm } from './fake-llm.js';
import { keptWorld, tables, type Computer, type KeptWorld } from './kept-world.js';
import { memoryRoutes, type DaemonContext } from '../../apps/mypi/src/daemon/main.js';

/** What can happen, and how often against the others. */
const WEIGHTS = {
  // Ann, on one of her computers.
  save: 9,
  savePersonal: 2,
  saveAbout: 2,
  correct: 6,
  pin: 3,
  retire: 2,
  restore: 1,
  forget: 2,
  replace: 1,
  keep: 6,
  keepHere: 4,
  share: 5,
  teamWide: 1,
  undo: 5,
  undoLast: 3,
  vote: 1,
  // A model that works for her, which may repeat what she keeps.
  agentSave: 2,
  agentEdit: 2,
  learnAdd: 1,
  learnUpdate: 2,
  learnReplace: 1,
  learnRetire: 1,
  tidy: 2,
  // Her computers and the server. One that does not sync is out of reach until it does.
  sync: 14,
  push: 3,
  pull: 3,
  outage: 4,
  settle: 1,
  backup: 1,
  restoreServer: 1,
  // The project: it goes to the team, she leaves, it is made anew.
  shareProject: 2,
  moveProject: 2,
  mergeProject: 1,
  switchOff: 1,
  leave: 1,
  comeBack: 1,
  renew: 0.5,
  // Ben.
  benSync: 6,
  benSave: 1,
  benPin: 1,
  benCorrect: 1,
} as const;
export type Op = keyof typeof WEIGHTS;
export interface Step {
  op: Op;
  /** Which of Ann's computers. */
  who: 0 | 1;
  /** Two numbers the step picks with: a note, a journal entry, a request. */
  a: number;
  b: number;
}
export interface Walk {
  seed: number;
  start: 'team' | 'private';
  steps: Step[];
}
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** A walk by its seed. `without`: what does not happen in it. `alone`: all on one computer of hers. */
export function makeWalk(
  seed: number,
  length: number,
  { without = [], alone = false }: { without?: readonly Op[]; alone?: boolean } = {},
): Walk {
  const random = generator(seed);
  const start = random() < 0.5 ? 'team' : 'private';
  // Half of the walks have no change of who is in the project: there more is asked at the end.
  const calm = random() < 0.5;
  const rough: Op[] = ['leave', 'comeBack', 'renew', 'switchOff', 'restoreServer'];
  const ops = (Object.entries(WEIGHTS) as [Op, number][]).filter(
    ([op]) => !without.includes(op) && !(calm && rough.includes(op)),
  );
  const total = ops.reduce((sum, [, weight]) => sum + weight, 0);
  const pick = () => {
    let at = random() * total;
    for (const [op, weight] of ops) if ((at -= weight) < 0) return op;
    return ops.at(-1)![0];
  };
  const steps = Array.from({ length }, (): Step => {
    const op = pick();
    return {
      op,
      who: random() < 0.55 || alone ? 0 : 1,
      a: Math.floor(random() * 1e6),
      b: Math.floor(random() * 1e6),
    };
  });
  return { seed, start, steps };
}

/** A text of Ann's, by its word. */
interface Text {
  word: string;
  born: number;
  /** Its note was open where it was written, and it is not about her. */
  open: boolean;
  /** When she shared it by an act of hers, after keeping it or not. */
  shared: number[];
  /** What it was made from, and what was made from it. */
  near: Set<string>;
  /** Forgotten, undone or rewritten in place: it need not be anywhere. */
  gone: boolean;
}
interface Kept {
  at: number;
  /** The words of the note's line on the computer where she kept it. */
  words: Set<string>;
}
const WORD = /\bz[a-y]{9}\b/g;
const wordsIn = (text: string) => [...new Set(text.match(WORD) ?? [])];
/** The other word of a note about her: one common word of such a note tells nothing, two do (`fromKept`). */
const second = (word: string) => `x${word.slice(1)}`;
const pickOf = <T>(list: T[], n: number): T | undefined => list[n % (list.length || 1)];
const EVERY = ['active', 'pinned', 'retired', 'superseded'] as const;

class Walker {
  readonly texts = new Map<string, Text>();
  readonly kept: Kept[] = [];
  at = 0;
  copy: { data: ReturnType<KeptWorld['fake']['copy']>; projects: string } | null = null;
  /** Something happened after which not every open note has to be with the team. */
  rough = false;
  constructor(
    readonly w: KeptWorld,
    readonly seed: number,
    readonly ann: readonly [Computer, Computer],
    readonly ben: Computer,
  ) {}
  // --- What the oracle knows.
  /** A word nobody used before, that shares no beginning with another. */
  word(tag = '') {
    const hash = createHash('sha256').update(`${this.seed} ${this.at} ${tag}`).digest();
    return `z${[...hash.subarray(0, 9)].map((n) => String.fromCharCode(97 + (n % 25))).join('')}`;
  }
  /** A note of hers now has this text. */
  wrote(item: MemoryItem, from: string[] = []) {
    const now = wordsIn(item.text);
    for (const word of now) {
      if (this.texts.has(word)) continue;
      const about = item.kind === 'profile' || looksPersonal(item, ['Ann']);
      this.texts.set(word, {
        word,
        born: this.at,
        open: !about && keptOf(item) === null,
        shared: [],
        near: new Set(),
        gone: false,
      });
      for (const other of [...from, ...now]) this.link(word, other);
    }
  }
  link(a: string, b: string) {
    const [one, two] = [this.texts.get(a), this.texts.get(b)];
    if (!one || !two || a === b) return;
    one.near.add(b);
    two.near.add(a);
  }
  /** The words of a note and of those it replaced or that replaced it, on this computer. */
  line(who: Computer, item: MemoryItem): Set<string> {
    const seen = new Set<number>();
    const words = new Set<string>();
    const queue = [item.id];
    while (queue.length) {
      const id = queue.pop()!;
      const one = seen.has(id) ? undefined : who.memory.items.get(id);
      seen.add(id);
      if (!one || one.author) continue;
      for (const word of wordsIn(one.text)) words.add(word);
      if (one.supersededBy) queue.push(one.supersededBy);
      for (const row of who.memory.db
        .prepare('SELECT id FROM items WHERE superseded_by = ? AND author IS NULL')
        .all(id) as { id: number }[])
        queue.push(row.id);
    }
    return words;
  }
  /** Texts no teammate may ever have had: never open, and never shared. */
  never() {
    return [...this.texts.values()].filter((t) => !t.open && !t.shared.length).map((t) => t.word);
  }
  /**
   * Texts that must be gone from everyone else once all computers have synced: of a note she kept and
   * its whole line, also what was made from it elsewhere, unless she shared the text after that. With
   * `kept`, only those; without, also what was never open: about her, or it looks so.
   */
  hidden(kept = false) {
    const hidden = new Set(kept ? [] : this.never());
    for (const { at, words } of this.kept) {
      const queue = [...words];
      const seen = new Set<string>();
      while (queue.length) {
        const text = this.texts.get(queue.pop()!);
        if (!text || seen.has(text.word) || text.shared.some((when) => when > at)) continue;
        seen.add(text.word);
        hidden.add(text.word);
        queue.push(...text.near);
      }
    }
    return hidden;
  }
  // --- What the steps use.
  project(who: Computer) {
    return who.memory.project(this.w.repo).id;
  }
  /** Her own notes on a computer that a step may be about. */
  mine(who: Computer, { about = true, statuses = ['active', 'pinned'] as readonly string[] } = {}) {
    return who.memory.items
      .list({ status: [...EVERY], limit: 10_000 })
      .filter((n) => !n.author && statuses.includes(n.status) && (about || n.kind === 'project'))
      .sort((a, b) => a.id - b.id);
  }
  theirs(who: Computer) {
    return who.memory.items
      .list({ limit: 10_000 })
      .filter((n) => n.author)
      .sort((a, b) => a.id - b.id);
  }
  /** Words a model may have read here and must not hand on: of a note she keeps, or one about her. */
  secret(who: Computer, n: number) {
    const never = new Set(this.never());
    const words = this.mine(who).flatMap((item) =>
      item.kind === 'profile' || keptOf(item) !== null
        ? wordsIn(item.text)
            .filter((word) => never.has(word))
            .map((word) => (item.kind === 'profile' ? `${word} and ${second(word)}` : word))
        : [],
    );
    return pickOf(words, n);
  }
  /** Run a change on a computer; texts that are no longer in a note there because of it are gone. */
  async change<T>(who: Computer, run: () => T | Promise<T>): Promise<T | undefined> {
    const present = () =>
      new Set(this.mine(who, { statuses: EVERY }).flatMap((n) => wordsIn(n.text)));
    const before = present();
    try {
      return await run();
    } catch (error) {
      if (error instanceof UserError) return undefined;
      throw error;
    } finally {
      const after = present();
      for (const word of before) if (!after.has(word)) this.mark(word, true);
      for (const word of after) this.mark(word, false);
    }
  }
  mark(word: string, gone: boolean) {
    const text = this.texts.get(word);
    if (text) text.gone = gone;
  }
  async online(who: Computer, run: () => Promise<unknown>) {
    this.w.due(who);
    try {
      await run();
    } catch (error) {
      // A project she was put out of, or that was made anew, before this computer heard of it: the
      // next sync puts that right.
      const known = /UNIQUE constraint failed: team_projects.project/.test(String(error));
      if (!known && !(error instanceof TeamError) && !(error instanceof UserError)) throw error;
    }
  }
  /** Until nothing more is asked of the server (a project may be joining on its own). */
  async quiet() {
    for (let same = 0, seen = -1; same < 4; ) {
      const now = this.w.fake.seen.length;
      same = now === seen ? same + 1 : 0;
      seen = now;
      await new Promise((r) => setTimeout(r, 4));
    }
  }
  async keep(who: Computer, item: MemoryItem | undefined, route: string) {
    if (!item) return;
    const words = this.line(who, item);
    const news = keptOf(item) === null && item.kind === 'project';
    const done = await this.change(who, () => who.route<MemoryItem>(route, { id: item.id }));
    if (done && news) this.kept.push({ at: this.at, words });
  }
  shares(item: MemoryItem) {
    for (const word of wordsIn(item.text)) this.texts.get(word)?.shared.push(this.at);
  }
  /** Undo one batch: undoing a keep shares again, and undoing a share keeps again. */
  async undo(who: Computer, batch: string | undefined) {
    if (!batch) return;
    const entries: JournalEntry[] = who.memory.items.journal(1000, batch).filter((e) => !e.undone);
    const kept = (item: JournalEntry['before']) => keptOf((item ?? {}) as MemoryItem);
    const done = await this.change(who, () => who.memory.items.undo(batch));
    if (!done) return;
    for (const entry of entries) {
      const now = who.memory.items.get(entry.item);
      if (!now) continue;
      this.wrote(now);
      if (['private', 'here'].includes(entry.op) && kept(entry.before) === null) {
        if (keptOf(now) === null) this.shares(now);
      } else if (entry.op === 'share' && kept(entry.before) !== null)
        this.kept.push({ at: this.at, words: this.line(who, now) });
    }
  }
  async learn(who: Computer, op: ExtractOp, ids: number[]) {
    const delta = {
      session: `s${this.at}`,
      project: this.project(who),
      cwd: this.w.repo,
      transcript: 'user: please look at the export again\nassistant: I looked at the export again.',
      lastEntry: null,
      endOffset: 0,
    } as unknown as Delta;
    await applyExtraction(
      { db: who.memory.db, items: who.memory.items, llm: fakeLlm(['{}']) },
      delta,
      { ops: [op], episode: null },
      new Set(ids),
    );
  }
  async step({ op, who: at, a, b }: Step) {
    const { w, ben } = this;
    const who = this.ann[at];
    const { items } = who.memory;
    const word = this.word();
    const add = (text: string, extra: Record<string, unknown> = {}) =>
      this.wrote(w.add(who, text, extra));
    const projectNotes = (statuses?: readonly string[]) =>
      this.mine(who, { about: false, ...(statuses ? { statuses } : {}) });
    const quote = 'look at the export again';
    switch (op) {
      case 'save':
        add(`The export of ${word} runs at night`);
        return this.quiet();
      case 'savePersonal':
        add(`I like ${word} better`, b % 2 ? { type: 'preference' } : {});
        return this.quiet();
      case 'saveAbout':
        return this.wrote(w.about(who, `Prefers ${word} and ${second(word)}`));
      case 'correct': {
        const item = pickOf([...this.mine(who), ...this.theirs(who)], a);
        if (!item) return;
        await this.change(who, () => {
          const next = items.supersede(item.id, `Now ${word} runs instead`, 'user correction');
          this.wrote(next, item.author ? [] : wordsIn(item.text));
        });
        return;
      }
      case 'pin': {
        const item = pickOf([...this.mine(who), ...this.theirs(who)], a);
        if (item)
          await this.change(who, () => items.pin(item.id, item.status !== 'pinned', 'user'));
        return;
      }
      case 'retire': {
        const item = pickOf(this.mine(who), a);
        if (item)
          await this.change(who, () =>
            items.update(item.id, { status: 'retired' }, 'wrong', 'user'),
          );
        return;
      }
      case 'restore': {
        const item = pickOf(this.mine(who, { statuses: ['retired', 'superseded'] }), a);
        if (item)
          await this.change(who, () =>
            items.update(item.id, { status: 'active', supersededBy: null }, 'restore', 'user'),
          );
        return;
      }
      case 'forget': {
        const item = pickOf(this.mine(who, { statuses: EVERY }), a);
        if (item) await this.change(who, () => items.forget(item.id, 'user', b % 5 === 0));
        return;
      }
      case 'replace': {
        const [one, two] = [pickOf(projectNotes(), a), pickOf(projectNotes(), b)];
        if (one && two && one.id !== two.id)
          await this.change(who, () =>
            items.update(
              one.id,
              { status: 'superseded', supersededBy: two.id },
              'supersede',
              'user:review',
            ),
          );
        return;
      }
      case 'keep':
      case 'keepHere': {
        const item = pickOf(this.mine(who, { statuses: b % 4 ? undefined : EVERY }), a);
        return this.keep(who, item, op === 'keep' ? '/memory/private' : '/memory/here');
      }
      case 'share': {
        const kept = projectNotes(EVERY).filter((n) => keptOf(n) !== null);
        const item = pickOf(b % 4 ? kept : projectNotes(), a);
        if (!item) return;
        const done = await this.change(who, () =>
          who.route<MemoryItem>('/memory/share', { id: item.id }),
        );
        if (done) this.shares(item);
        return;
      }
      case 'teamWide': {
        const item = pickOf(projectNotes(), a);
        if (!item) return;
        const done = await this.change(who, () => who.route('/memory/team-wide', { id: item.id }));
        if (done) this.shares(item);
        return;
      }
      case 'undo':
      case 'undoLast': {
        const batches = [
          ...new Set(
            items
              .journal(60)
              .filter((e) => !e.undone && !['sync', 'topic', 'feedback'].includes(e.op))
              .map((e) => e.batch),
          ),
        ];
        return this.undo(who, op === 'undo' ? pickOf(batches, a) : batches[0]);
      }
      case 'vote': {
        const item = pickOf([...projectNotes(), ...this.theirs(who)], a);
        if (item) await who.route('/memory/feedback', { id: item.id, helpful: b % 2 === 0 });
        return;
      }
      case 'agentSave': {
        const secret = this.secret(who, b);
        const saved = await who.route<MemoryItem>('/memory/save', {
          text: `The export stops with ${secret ?? 'the night'}, ${word}`,
          cwd: w.repo,
          source: 'tool:claude-code',
          kind: 'project',
          type: 'fact',
        });
        this.wrote(items.get(saved.id)!, wordsIn(secret ?? ''));
        return this.quiet();
      }
      case 'agentEdit': {
        const item = pickOf(projectNotes(), a);
        if (!item) return;
        const secret = this.secret(who, b);
        await this.change(who, async () => {
          const next = await who.route<MemoryItem>('/memory/edit', {
            id: item.id,
            text: `Until ${secret ?? 'the morning'} it is ${word}`,
            agent: 'claude-code',
          });
          this.wrote(items.get(next.id)!, wordsIn(item.text));
        });
        return;
      }
      case 'learnAdd': {
        const secret = this.secret(who, b);
        await this.learn(
          who,
          {
            op: 'add',
            kind: 'project',
            type: 'fact',
            text: `The export knows ${secret ?? 'the night'}, ${word}`,
            quote,
          },
          [],
        );
        const made = this.mine(who).find((n) => n.text.includes(word));
        if (made) this.wrote(made);
        return;
      }
      case 'learnUpdate':
      case 'learnReplace': {
        const item = pickOf([...this.mine(who), ...this.theirs(who)], a);
        if (!item) return;
        const secret = b % 2 ? this.secret(who, b) : undefined;
        await this.change(who, () =>
          this.learn(
            who,
            {
              op: op === 'learnUpdate' ? 'update' : 'supersede',
              id: item.id,
              text: `Again ${secret ?? 'the export'} and ${word}`,
              quote,
            },
            [item.id],
          ),
        );
        const made = this.mine(who).find((n) => n.text.includes(word));
        if (made) this.wrote(made, wordsIn(item.text));
        return;
      }
      case 'learnRetire': {
        const item = pickOf([...this.theirs(who), ...this.mine(who)], a);
        if (!item) return;
        const reason = `${this.secret(who, b) ?? 'the night'} says so`;
        await this.change(who, () =>
          this.learn(who, { op: 'retire', id: item.id, reason, quote }, [item.id]),
        );
        return;
      }
      case 'tidy': {
        const made: [MemoryItem, string[]][] = [];
        const llm = fakeLlm([
          (_system, user) => {
            const ids = [...user.matchAll(/^(\d+) · /gm)].map((m) => Number(m[1]));
            const own = ids.filter((id) => !items.get(id)?.author);
            const two = [pickOf(own, a), pickOf(own, b)].filter((id) => id !== undefined);
            if (new Set(two).size < 2) return JSON.stringify({ actions: [] });
            const words = two.flatMap((id) => wordsIn(items.get(id)!.text)).slice(0, 6);
            made.push([items.get(two[0]!)!, two.flatMap((id) => wordsIn(items.get(id)!.text))]);
            const text = `Both ${words.join(' and ')} are ${this.word(`tidy ${made.length}`)}`;
            return JSON.stringify({ actions: [{ action: 'merge', ids: two, text }] });
          },
        ]);
        await this.change(who, () =>
          consolidateWithModel(who.memory.db, items, llm, { maxCalls: 1 + (b % 3) }),
        );
        for (const [{ id }, from] of made) this.wrote(items.get(id)!, from);
        return;
      }
      case 'sync':
        return this.online(who, () => who.sync.sync());
      case 'push':
        return this.online(who, () => who.sync.push());
      case 'pull':
        return this.online(who, () => who.sync.pull());
      case 'outage': {
        let nth = 0;
        w.fake.cut = () => (nth++ === a % 8 ? (b % 2 ? 'before' : 'after') : null);
        try {
          await this.online(who, () => who.sync.sync());
        } finally {
          w.fake.cut = null;
        }
        return;
      }
      case 'settle':
        for (let i = 0; i < 2; i++)
          for (const one of [...this.ann, ben]) await this.online(one, () => one.sync.sync());
        return;
      case 'backup':
        this.copy = { data: w.fake.copy(), projects: this.projects() };
        return;
      case 'restoreServer':
        // A copy of the notes is of use only while the projects are the same.
        if (this.copy?.projects !== this.projects()) return;
        this.rough = true;
        w.fake.restore(this.copy.data);
        this.copy = null;
        return;
      case 'shareProject':
        return this.online(who, () => who.route('/team/share', { cwd: w.repo }));
      case 'moveProject': {
        // The server may go away in the middle of it.
        let nth = 0;
        if (b % 3 === 0)
          w.fake.cut = () => (nth++ === 1 + (a % 9) ? (b % 2 ? 'before' : 'after') : null);
        try {
          await this.online(who, () =>
            who.route('/team/share', { cwd: w.repo, team: w.team.slug }),
          );
        } finally {
          w.fake.cut = null;
        }
        return;
      }
      case 'mergeProject': {
        const all = who.sync.projects();
        const from = all.find((p) => p.personal);
        const into = all.find((p) => !p.personal && p.name === 'web');
        if (from && into)
          await this.online(who, () =>
            who.route('/team/merge', { from: from.project, into: into.project }),
          );
        return;
      }
      case 'switchOff':
        if (!who.sync.projects().some((p) => p.personal)) return;
        this.rough = true;
        await this.online(who, () => who.route('/cloud/off', { cwd: w.repo }));
        await this.online(who, () => who.route('/cloud/on', { cwd: w.repo }));
        return;
      case 'leave':
        this.rough = true;
        for (const p of w.fake.projects.values())
          if (p.team === w.team.id && p.members.has(w.b.id)) p.members.delete(w.a.id);
        return;
      case 'comeBack':
        return this.comeBack();
      case 'renew': {
        const old = [...w.fake.projects.values()].find(
          (p) => p.remote === 'github.com/acme/api' && p.team === w.team.id,
        );
        if (!old) return;
        this.rough = true;
        await w.call(w.b.token, 'DELETE', `projects/${old.id}`, {});
        await w.teamProject('api');
        return;
      }
      case 'benSync':
        return this.online(ben, () => ben.sync.sync());
      case 'benSave':
        w.add(ben, `Ben says hello ${this.at}`);
        return this.quiet();
      case 'benPin': {
        const item = pickOf(this.theirs(ben), a);
        if (item)
          await this.change(ben, () =>
            ben.memory.items.pin(item.id, item.status !== 'pinned', 'user'),
          );
        return;
      }
      case 'benCorrect': {
        const item = pickOf(this.theirs(ben), a);
        if (item)
          await this.change(ben, () =>
            ben.memory.items.supersede(item.id, `Ben says ${this.at}`, 'user correction'),
          );
        return;
      }
    }
  }
  projects() {
    return [...this.w.fake.projects.values()]
      .map((p) => `${p.id} ${p.team} ${p.mergedInto ?? ''}`)
      .join();
  }
  comeBack() {
    for (const p of this.w.fake.projects.values())
      if (p.team === this.w.team.id && !p.members.has(this.w.a.id) && p.remote.startsWith('git'))
        this.w.fake.addMember(p.id, this.w.a.id);
  }
  // --- What must hold.
  /** Now, at any moment: no text that was only ever kept is anywhere else. */
  leaks(words: Iterable<string>, withBen: boolean): string[] {
    const team = JSON.stringify(this.w.teamRecords());
    const his = withBen ? tables(this.ben).filter((t) => t.name !== 'projects') : [];
    const out: string[] = [];
    for (const word of words) {
      if (team.includes(word)) out.push(`${word} is in the team's records`);
      for (const table of his)
        if (table.text.includes(word)) out.push(`${word} is in Ben's ${table.name}`);
    }
    return out;
  }
  /** After everyone synced: what she keeps is gone from everyone else, and nothing else is lost. */
  async end(): Promise<string[]> {
    const { w, ann, ben } = this;
    this.comeBack();
    const all = [...ann, ben];
    const waits = (who: Computer) =>
      Number(
        (who.memory.db.prepare('SELECT count(*) AS n FROM team_outbox').get() as { n: number }).n,
      );
    let round = 0;
    for (; round < 12; round++) {
      for (const who of all) {
        w.due(who);
        await who.sync.sync();
      }
      await this.quiet();
      if (round > 2 && !all.some(waits)) break;
    }
    const problems = this.leaks(this.hidden(), true);
    if (round === 12)
      problems.push(`changes never stop going to and fro: ${all.map(waits).join(', ')} wait`);
    const notes = ann.map((who) => this.mine(who, { statuses: EVERY }));
    const present = new Set(notes.flat().flatMap((n) => wordsIn(n.text)));
    for (const text of this.texts.values())
      if (!text.gone && !present.has(text.word))
        problems.push(`${text.word} of step ${text.born} is on none of her computers`);
    const hidden = this.hidden();
    notes.forEach((list, i) => {
      const team = new Set(
        ann[i]!.sync.projects()
          .filter((p) => !p.personal)
          .map((p) => p.project),
      );
      for (const note of list) {
        const words = wordsIn(note.text);
        // In her private workspace a note that only looks personal is as open as any.
        const mustKeep = team.has(note.project ?? '') ? hidden : this.hidden(true);
        if (note.kind === 'project' && words.some((word) => mustKeep.has(word)) && !keptOf(note))
          problems.push(`${words.join()} is not kept on computer ${i}`);
        // An open note, that nothing kept back, is with the team in the end.
        const plain = words.every((word) => {
          const text = this.texts.get(word);
          return text?.open && !hidden.has(word);
        });
        if (this.rough || !plain || !words.length || !team.has(note.project ?? '')) continue;
        if (!['active', 'pinned'].includes(note.status)) continue;
        if (note.share === 'local' && note.created < Date.now() - 60_000) continue;
        const his = ben.memory.items
          .list({ status: [...EVERY], limit: 10_000 })
          .find((n) => n.uid === note.uid);
        if (!his) problems.push(`Ben does not have ${words.join()} (${note.share}, computer ${i})`);
      }
    });
    return problems;
  }
}
/** Walk it, and say what went wrong; nothing when all held. */
export async function run(walk: Walk): Promise<string[]> {
  const w = await keptWorld({ start: walk.start });
  try {
    // Only the steps make a computer sync: no timer, and no word from the server in between.
    w.fake.holdEvents = true;
    w.fake.epoch = 'one';
    await w.teamProject('web');
    const still = (who: Computer) => {
      const inner = who.sync as unknown as { timer: NodeJS.Timeout; abort: AbortController };
      clearInterval(inner.timer);
      inner.abort.abort();
      return who;
    };
    const withRoutes = {
      setup: (routes: Map<string, (b: Record<string, unknown>) => unknown>, memory: unknown) =>
        memoryRoutes({
          memory,
          routes,
          events: { emit: () => undefined, on: () => undefined },
          log: () => undefined,
          jobs: { queue: async () => undefined, extractSoon: () => undefined },
        } as unknown as DaemonContext),
    };
    const desk = still(await w.computer('desk', w.a.token, withRoutes));
    const lap = still(await w.computer('lap', w.a.token, withRoutes));
    const ben = still(await w.computer('ben', w.b.token));
    if (walk.start === 'private') await w.join(desk);
    const walker = new Walker(w, walk.seed, [desk, lap], ben);
    for (const [at, step] of walk.steps.entries()) {
      walker.at = at;
      try {
        await walker.step(step);
      } catch (error) {
        return [`step ${at} (${step.op}) threw: ${(error as Error).stack?.slice(0, 600)}`];
      }
      const found = walker.leaks(walker.never(), /ben|settle/i.test(step.op));
      if (found.length) return [`after step ${at} (${step.op}):`, ...found];
    }
    walker.at = walk.steps.length;
    return await walker.end();
  } finally {
    await w.close();
  }
}
/** The shortest part of a failing walk that still fails, within a time. `matters`: which problems count. */
export async function shortest(
  walk: Walk,
  ms = 60_000,
  matters: (problem: string) => boolean = () => true,
): Promise<{ walk: Walk; found: string[] }> {
  const until = Date.now() + ms;
  const fails = async (one: Walk) => {
    const all = await run(one);
    return all.some(matters)
      ? all.filter((problem) => matters(problem) || /step/.test(problem))
      : [];
  };
  let best = walk;
  let found = await fails(walk);
  if (!found.length) return { walk, found };
  // Nothing after the step where it showed matters.
  const at = /^(?:after )?step (\d+)/.exec(found[0]!)?.[1];
  if (at) best = { ...walk, steps: walk.steps.slice(0, Number(at) + 1) };
  for (let size = Math.ceil(best.steps.length / 2); size >= 1; ) {
    let shorter = false;
    for (let from = 0; from < best.steps.length && Date.now() < until; ) {
      const steps = [...best.steps.slice(0, from), ...best.steps.slice(from + size)];
      const again = await fails({ ...best, steps });
      if (again.length) {
        best = { ...best, steps };
        found = again;
        shorter = true;
      } else from += size;
    }
    if (Date.now() >= until) break;
    if (!shorter || size > 1) size = size === 1 ? 0 : Math.ceil(size / 2);
  }
  return { walk: best, found };
}
/** A walk as text, so that it can be walked again. */
export const written = ({ seed, start, steps }: Walk) =>
  [
    `seed ${seed}, the project starts ${start === 'team' ? 'with the team' : 'in her private workspace'}`,
    ...steps.map((s, i) => `${i}. ${s.op} (computer ${s.who}, ${s.a}, ${s.b})`),
  ].join('\n');
