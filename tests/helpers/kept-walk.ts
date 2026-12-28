// A random walk through everything that can happen to a note, and an oracle that says who may have its
// words (0.34.2). Two computers of Ann's, one of Ben's, the stand-in server. Every text holds a word of
// its own, so where a text is can be asked of the server and of every table of a computer.
import { createHash } from 'node:crypto';
import {
  applyExtraction,
  consolidateWithModel,
  type Delta,
  type ExtractOp,
  keptOf,
  teamSince,
} from '@mypi/memory';
import { looksPersonal, UserError, type JournalEntry, type MemoryItem } from '@mypi/shared';
import { teamHas, TeamError, toHerself } from '@mypi/team';
import { fakeLlm } from './fake-llm.js';
import { mergeAsShown } from './team-person.js';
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
  // What is said of notes beside them: a card's words, and the result of a run.
  card: 2,
  runResult: 2,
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
  /** The steps in which she shared it by an act of hers, after keeping it or not. */
  shared: number[];
  /** The ids of the notes that had it: when such a note is forgotten, so is the text. */
  notes: Set<string>;
  /** What it was made from, and what was made from it. */
  near: Set<string>;
  /** The same, with what was cut or undone since: MyPi may have kept those together before. */
  ever: Set<string>;
  /** Forgotten, undone or rewritten in place: it need not be anywhere. */
  gone: boolean;
  /** Those of them that are forgotten. */
  lost: Set<string>;
  wasLost: boolean;
  /** Forgotten on this computer, and not brought back there: that may win over the other one. */
  lostOn: Set<Computer>;
  /** Two notes had it by themselves (one made team-wide, and one forgotten or restored). */
  twin: boolean;
  /** Written by MyPi over other words: when two computers do so at once, one is left in the history. */
  inPlace: boolean;
}
interface Kept {
  at: number;
  /** The shares that computer had heard of. One it had not is as good as a share after the keep. */
  knew: Set<number>;
  /** The words of the note's line on the computer where she kept it. */
  words: Set<string>;
  /** By undoing a share of one note: others of the line that she shared by themselves stay shared. */
  again: boolean;
  /** Something of the line was open until then. */
  news: boolean;
  /** Where she kept it, and whether the other computer heard of that. Never, when the project went before. */
  who: Computer;
  told: boolean | 'never';
  /** The words of its notes that the server can tell of. One it never had, kept on one computer, is not. */
  heard: Set<string>;
  /** Its batch in the journal, and whether she took it back. */
  batch?: string | undefined;
  undone?: boolean;
}
const WORD = /\bz[a-y]{9}\b/g;
const wordsIn = (text: string) => [...new Set(text.match(WORD) ?? [])];
/** The other word of a note about her: one common word of such a note tells nothing, two do (`fromKept`). */
const second = (word: string) => `x${word.slice(1)}`;
const pickOf = <T>(list: T[], n: number): T | undefined => list[n % (list.length || 1)];
const EVERY = ['active', 'pinned', 'retired', 'superseded'] as const;

export class Walker {
  readonly texts = new Map<string, Text>();
  readonly kept: Kept[] = [];
  /** The steps in which she shared something, by who has heard of them: each computer, and the server. */
  readonly heard = new Map<Computer | 'server', Set<number>>();
  /** The steps in which she shared a note, by its id. */
  readonly sharedNotes = new Map<string, number[]>();
  at = 0;
  copy: { data: ReturnType<KeptWorld['fake']['copy']>; projects: string } | null = null;
  /** Something happened after which not every open note has to be with the team. */
  rough = false;
  restored = false;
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
  hears(who: Computer | 'server') {
    let set = this.heard.get(who);
    if (!set) this.heard.set(who, (set = new Set()));
    return set;
  }
  /** A computer and the server spoke with each other; with a pull alone, only the computer hears. */
  met(who: Computer, told: boolean) {
    const [here, there] = [this.hears(who), this.hears('server')];
    if (told) for (const step of here) there.add(step);
    for (const kept of this.kept) {
      const words = kept.who === who ? [] : this.tells(kept);
      if (words.length) kept.told ||= true;
      for (const word of words) kept.heard.add(word);
    }
    for (const step of there) here.add(step);
  }
  /** The words of whose notes the server says to the other computer that they are kept. */
  tells({ words }: Kept): string[] {
    const kept = new Set(
      this.w.server
        .records()
        .filter((r) => (r.deleted ? r.data.kept === true : /\.me$/.test(r.uid)))
        .map((r) => r.uid.replace(/\.me$/, '')),
    );
    return [...words].filter((word) =>
      [...(this.texts.get(word)?.notes ?? [])].some((uid) => kept.has(uid)),
    );
  }
  /** Projects that are gone since the last step take with them what nobody heard. */
  gone(before: readonly string[]) {
    const now = new Set(this.w.fake.projects.keys());
    if (before.every((id) => now.has(id))) return;
    for (const kept of this.kept) if (!kept.told && !this.tells(kept).length) kept.told = 'never';
  }
  /** A note of hers now has this text. */
  /** `apart`: they are together only while one is said to replace the other. */
  wrote(item: MemoryItem, from: string[] = [], inPlace = false, apart = false) {
    const now = wordsIn(item.text);
    for (const word of now) {
      if (this.texts.has(word)) {
        if (word === now.at(-1)) this.texts.get(word)!.notes.add(String(item.uid));
        continue;
      }
      // New words in a note that she shared, though it looks personal, are as open as it is.
      const opened = from.some((word) => {
        const text = this.texts.get(word);
        return text?.shared.length || (inPlace && text?.open);
      });
      const about = item.kind === 'profile' || (looksPersonal(item, ['Ann']) && !opened);
      // New words of a note that is open here, and that she shared on the other computer after keeping it
      // there: neither has come here yet, and they may as well be written after both.
      const who = this.ann.find((one) => one.memory.items.get(item.id)?.uid === item.uid);
      const uids = new Set(from.flatMap((word) => [...(this.texts.get(word)?.notes ?? [])]));
      const since =
        who && !about && keptOf(item) === null
          ? [...uids]
              .flatMap((uid) => this.sharedNotes.get(uid) ?? [])
              .filter((step) => !this.hears(who).has(step))
          : [];
      this.texts.set(word, {
        word,
        born: this.at,
        open: !about && keptOf(item) === null,
        shared: since,
        notes: new Set([String(item.uid)]),
        near: new Set(),
        ever: new Set(),
        gone: false,
        lost: new Set(),
        wasLost: [...this.texts.values()].some((text) => text.lost.has(String(item.uid))),
        lostOn: new Set(),
        twin: false,
        inPlace,
      });
      for (const other of from) this.link(word, other, !apart);
    }
  }
  link(a: string, b: string, made = true) {
    const [one, two] = [this.texts.get(a), this.texts.get(b)];
    if (!one || !two || a === b) return;
    if (made) one.near.add(b);
    if (made) two.near.add(a);
    one.ever.add(b);
    two.ever.add(a);
  }
  /** A note stands on its own again: what replaced it is another note. */
  cut(item: Pick<MemoryItem, 'text'>, next: readonly string[]) {
    for (const a of wordsIn(item.text))
      for (const b of next) {
        this.texts.get(a)?.near.delete(b);
        this.texts.get(b)?.near.delete(a);
      }
  }
  /**
   * What stood in a line with this note once, and is known here by itself: it is another note now. `elsewhere`:
   * not if her other computer has them in one line.
   */
  apart(who: Computer, item: MemoryItem, elsewhere = false) {
    const all = new Set(this.mine(who, { statuses: EVERY }).map((n) => String(n.uid)));
    const line = new Set(who.memory.items.line(item.id).map((id) => who.memory.items.get(id)!.uid));
    const apart = (word: string) => {
      const owners = [...(this.texts.get(word)?.notes ?? [])];
      return owners.some((uid) => all.has(uid)) && !owners.some((uid) => line.has(uid));
    };
    for (const text of this.texts.values())
      if (text.notes.has(String(item.uid)))
        for (const other of [...text.near])
          if (apart(other) && !(elsewhere && this.together(who, text.word, other))) {
            text.near.delete(other);
            this.texts.get(other)?.near.delete(text.word);
          }
  }
  /** The notes of these two texts stand in one line on her other computer. */
  together(but: Computer, a: string, b: string) {
    const owners = (word: string) => this.texts.get(word)?.notes ?? new Set<string>();
    return this.ann.some(
      (who) =>
        who !== but &&
        this.mine(who, { statuses: EVERY })
          .filter((n) => owners(a).has(String(n.uid)))
          .some((n) =>
            who.memory.items
              .line(n.id)
              .some((id) => owners(b).has(String(who.memory.items.get(id)!.uid))),
          ),
    );
  }
  /** The words that are of this note, and not put into it from another one by a model. */
  own(item: MemoryItem) {
    return wordsIn(item.text).filter((word) => this.texts.get(word)?.notes.has(String(item.uid)));
  }
  nearOf(item: MemoryItem) {
    return wordsIn(item.text).flatMap((word) => [word, ...(this.texts.get(word)?.near ?? [])]);
  }
  /** A note, those it replaced and those that replace it, as they are linked now. */
  chain(who: Computer, id: number): number[] {
    const own = this.mine(who, { statuses: EVERY });
    const found = new Set([id]);
    for (const n of found)
      for (const one of own)
        if (one.supersededBy === n) found.add(one.id);
        else if (one.id === n && own.some((next) => next.id === one.supersededBy))
          found.add(one.supersededBy!);
    return [...found];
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
      // Not a word that a model put into it from another note.
      for (const word of wordsIn(one.text))
        if (this.texts.get(word)?.notes.has(String(one.uid))) words.add(word);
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
    return new Set([...(kept ? [] : this.never()), ...this.reached(true)]);
  }
  /**
   * The texts of every line she kept a note of. `now`: but for what she shared after that, or took out of
   * the line.
   */
  reached(now: boolean) {
    const hidden = new Set<string>();
    for (const { at, knew, words, again, news, told, undone, heard } of this.kept) {
      if (now && undone) continue;
      const unheard = (word: string) => now && told === true && words.has(word) && !heard.has(word);
      const queue = [...words];
      const seen = new Set<string>();
      while (queue.length) {
        const text = this.texts.get(queue.pop()!);
        if (!text || seen.has(text.word) || unheard(text.word)) continue;
        if (now && text.shared.some((when) => when > at || !knew.has(when))) continue;
        if (now && again && text.shared.length && !words.has(text.word)) continue;
        if (now && (text.twin || !news || told === 'never')) continue;
        // Kept, changed and shared again before anyone could hear of it: the other one may bring it back.
        const shares = [...text.notes].flatMap((uid) => this.sharedNotes.get(uid) ?? []);
        if (now && !told && shares.some((when) => when > at)) continue;
        // She forgot it on one computer, and the other knows what replaced it: neither knows the whole line.
        if (now && text.lost.size && !words.has(text.word)) continue;
        // She forgot it on the other computer meanwhile, which then has no way to hear that it is kept.
        if (now && !told && text.wasLost) continue;
        seen.add(text.word);
        hidden.add(text.word);
        queue.push(...(now ? text.near : text.ever));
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
  secret = (who: Computer, n: number) => this.given(who, n, true)?.words;
  /**
   * The same with the note. One that MyPi keeps by itself says as little by one common word as a note about
   * her does, when an agent writes. MyPi's own learning takes one word of it too (`learned`).
   */
  given(who: Computer, n: number, learned = false) {
    const never = new Set(this.never());
    const team = who.sync.teamOf(this.project(who));
    // What a model reads for this project: its notes, the handbook of its team, and those about her.
    const read = [this.project(who), `handbook:${String(team?.workspace)}`, null];
    const mine = this.mine(who).filter((item) => read.includes(item.project));
    const words = mine.flatMap((item) => {
      if (item.kind !== 'profile' && keptOf(item) === null) return [];
      const byItself = item.kind === 'profile' || who.memory.items.keptByItself(item.id);
      const two = item.kind === 'profile' || (byItself && !learned);
      return (
        wordsIn(item.text)
          // One common word of a note about her tells nothing: only where both are.
          .filter((word) => !two || item.text.includes(second(word)))
          .filter((word) => never.has(word))
          .map((word) => ({
            id: item.id,
            byItself,
            words: two ? `${word} and ${second(word)}` : word,
          }))
      );
    });
    return pickOf(words, n);
  }
  /** An agent was given this note in its session: MyPi's log says so. */
  logged(who: Computer, session: string, note?: { id: number }) {
    if (note)
      who.memory.db
        .prepare("INSERT INTO recalls(session, at, refs, tokens, why) VALUES (?, 1, ?, 1, '[]')")
        .run(session, JSON.stringify([`m:${note.id}`]));
    return { agent: 'claude-code', session };
  }
  /** Run a change on a computer; texts that are no longer in a note there because of it are gone. */
  async change<T>(who: Computer, run: () => T | Promise<T>): Promise<T | undefined> {
    const present = () =>
      new Set(this.mine(who, { statuses: EVERY }).flatMap((n) => wordsIn(n.text)));
    const ids = () => this.mine(who, { statuses: EVERY }).map((n) => String(n.uid));
    const before = present();
    const had = ids();
    try {
      return await run();
    } catch (error) {
      if (error instanceof UserError) return undefined;
      throw error;
    } finally {
      const after = present();
      for (const word of before) if (!after.has(word)) this.mark(word, true);
      for (const word of after) if (!before.has(word)) this.mark(word, false);
      // A note that went takes all its texts with it, also one it was given on the other computer.
      const has = new Set(ids());
      const went = had.filter((uid) => !has.has(uid));
      for (const text of this.texts.values()) {
        if (after.has(text.word)) text.lostOn.delete(who);
        for (const uid of has) if (!had.includes(uid)) text.lost.delete(uid);
        const lost = went.filter((uid) => text.notes.has(uid));
        if (!lost.length) continue;
        for (const uid of lost) text.lost.add(uid);
        text.wasLost = true;
        text.lostOn.add(who);
        if (!after.has(text.word) || text.lost.size === text.notes.size) this.forgot(text);
        else text.twin = true;
      }
    }
  }
  /** What stood on both sides of it is one line still. If the other computer brings it back, it is alone. */
  forgot(text: Text) {
    text.gone = true;
    const near = [...text.near];
    for (const word of near) this.texts.get(word)?.near.delete(text.word);
    text.near.clear();
    for (const word of near) this.link(near[0]!, word);
  }
  /** Something in its line looks personal: MyPi may keep all of it. */
  nearPersonal(word: string) {
    const seen = new Set<string>();
    for (const queue = [word]; queue.length; ) {
      const text = this.texts.get(queue.pop()!);
      if (!text || seen.has(text.word)) continue;
      if (!text.open && !text.shared.length) return true;
      seen.add(text.word);
      queue.push(...text.ever);
    }
    return false;
  }
  mark(word: string, gone: boolean) {
    const text = this.texts.get(word);
    if (text) text.gone = gone;
  }
  async online(who: Computer, run: () => Promise<unknown>, told = true) {
    this.w.due(who);
    try {
      await run();
      this.met(who, told);
    } catch (error) {
      if (!(error instanceof TeamError) && !(error instanceof UserError)) throw error;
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
    // Corrected on both computers at once, or shared by itself: here they are not of one line any more.
    for (const one of this.ann)
      for (const n of this.mine(one, { about: false, statuses: EVERY }))
        this.apart(one, n, one !== who);
    const words = this.line(who, item);
    // One of the line that was not kept yet: the act is for all of it.
    const open = this.mine(who, { about: false, statuses: EVERY }).some(
      (n) => keptOf(n) === null && wordsIn(n.text).some((word) => words.has(word)),
    );
    const own = this.mine(who, { about: false, statuses: EVERY });
    const seen = new Set(own.filter((n) => !keptOf(n)).flatMap((n) => wordsIn(n.text)));
    const done = await this.change(who, () => who.route<MemoryItem>(route, { id: item.id }));
    if (!done || item.kind !== 'project') return;
    this.keeps(who, words, { news: open, seen });
    const act = who.memory.items.journal(20).find((e) => ['private', 'here'].includes(e.op));
    this.kept.at(-1)!.batch = act?.batch;
  }
  /** `seen`: the texts that were open on that computer before. */
  keeps(
    who: Computer,
    words: Set<string>,
    {
      again = false,
      news = true,
      seen,
    }: { again?: boolean; news?: boolean; seen?: Set<string> } = {},
  ) {
    // Made team-wide, or restored: a note with the same words that is not of this line is not kept with it.
    for (const n of this.mine(who, { about: false, statuses: EVERY }))
      if (!keptOf(n))
        for (const w of wordsIn(n.text)) if (words.has(w)) this.texts.get(w)!.twin = true;
    const knew = new Set(this.hears(who));
    // She shared it on the other computer, and that has not come here yet.
    for (const text of this.texts.values())
      if (seen && !seen.has(text.word)) for (const step of text.shared) knew.delete(step);
    // On this computer only, while its project is with no server: nothing can say it to the other one.
    const team = who.sync.teamOf(this.project(who));
    const alone =
      !(team && this.w.fake.projects.has(String(team.id))) &&
      !this.mine(who, { statuses: EVERY }).some(
        (n) => keptOf(n) === 'me' && wordsIn(n.text).some((word) => words.has(word)),
      );
    const told = alone ? ('never' as const) : false;
    this.kept.push({ at: this.at, knew, words, again, news, who, told, heard: new Set() });
  }
  /** She read the list and said yes. That is no word against what she kept, once this computer hears of it. */
  listed(who: Computer, done: unknown) {
    const { groups } = done as { groups: { shared: { id: number }[] } };
    for (const { id } of groups.shared) {
      const uid = String(who.memory.items.get(id)?.uid);
      this.sharedNotes.set(uid, [...(this.sharedNotes.get(uid) ?? []), this.at]);
    }
  }
  shares(who: Computer, item: Pick<MemoryItem, 'text' | 'uid'>) {
    this.hears(who).add(this.at);
    const uid = String(item.uid);
    this.sharedNotes.set(uid, [...(this.sharedNotes.get(uid) ?? []), this.at]);
    const open = new Set(
      this.mine(who, { about: false, statuses: EVERY })
        .filter((n) => !keptOf(n))
        .flatMap((n) => wordsIn(n.text)),
    );
    for (const word of wordsIn(item.text)) {
      const text = this.texts.get(word);
      text?.shared.push(this.at);
      // Made team-wide, or put into this one by a model: she shares one of the notes that have it, and may
      // keep the other.
      if (text && (text.notes.size > 1 || !text.notes.has(String(item.uid)))) text.twin = true;
    }
    // By itself, with all it said before: what is kept of its line, or only the other computer has, is
    // another note's now.
    const its = [...this.texts.values()].filter(
      (text) => text.notes.has(String(item.uid)) || wordsIn(item.text).includes(text.word),
    );
    // It looks personal, and a model gave it other words on the other computer meanwhile: those are as open.
    const there = this.ann.find((one) => one !== who);
    const same = there && this.mine(there, { statuses: EVERY }).find((n) => String(n.uid) === uid);
    if (same && !keptOf(same))
      for (const text of its)
        if (text.inPlace && !text.open && wordsIn(same.text).includes(text.word))
          text.shared.push(this.at);
    for (const text of its)
      for (const other of [...text.near]) {
        if (open.has(other) || its.some((one) => one.word === other)) continue;
        text.near.delete(other);
        this.texts.get(other)?.near.delete(text.word);
      }
  }
  /** Undo one batch: undoing a keep shares again, and undoing a share keeps again. */
  async undo(who: Computer, batch: string | undefined) {
    if (!batch) return;
    const entries: JournalEntry[] = who.memory.items.journal(1000, batch).filter((e) => !e.undone);
    const kept = (item: JournalEntry['before']) => keptOf((item ?? {}) as MemoryItem);
    const nearOf = (item: MemoryItem) => this.nearOf(item);
    const gones = entries
      .filter((e) => e.op === 'add' && e.after)
      .map((e) => [e.item, nearOf(e.after as MemoryItem)] as const);
    const nextOf = (id: number) => who.memory.items.get(id)?.supersededBy ?? null;
    const replaced = new Map(
      entries.map((e) => {
        const next = who.memory.items.get(nextOf(e.item) ?? 0);
        return [e.item, next ? nearOf(next) : []];
      }),
    );
    // One that she kept, and that goes with this: as when she forgets it.
    const going = entries.flatMap((e) => {
      const item = e.op === 'add' ? who.memory.items.get(e.item) : undefined;
      return item && item.kind === 'project' && keptOf(item) ? [this.line(who, item)] : [];
    });
    const done = await this.change(who, () => who.memory.items.undo(batch));
    if (!done) return;
    for (const one of this.kept) if (one.batch === batch && one.who === who) one.undone = true;
    for (const words of going) this.keeps(who, words, { news: false });
    for (const entry of entries) {
      const now = who.memory.items.get(entry.item);
      const took = ['private', 'here'].includes(entry.op) && kept(entry.before) === null;
      // Forgotten meanwhile: if it comes back, it is open.
      if (!now && took && entry.before) this.shares(who, entry.before as MemoryItem);
      if (!now && entry.op === 'share' && kept(entry.before) !== null)
        this.keeps(who, new Set(wordsIn(String(entry.before!.text))), { news: false });
      if (!now) continue;
      // As it was before it was replaced: a note by itself.
      if (nextOf(now.id) === null) this.cut(now, replaced.get(now.id) ?? []);
      // A correction undone: what replaced it goes, and with it what tied the two.
      const next = entry.op === 'supersede' ? entry.after?.supersededBy : null;
      const gone = gones.find(([id]) => id === next)?.[1];
      if (gone) this.cut(now, gone);
      this.wrote(now);
      if (took) {
        if (keptOf(now) === null) this.shares(who, now);
      } else if (entry.op === 'share' && kept(entry.before) !== null)
        this.keeps(who, new Set(wordsIn(now.text)), { again: true });
      // Earlier words, back in a note that is open: she took them back herself.
      else if (
        ['update', 'edit'].includes(entry.op) &&
        keptOf(now) === null &&
        entry.before?.text !== entry.after?.text
      )
        this.shares(who, now);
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
    const both = (item: Pick<MemoryItem, 'kind'>) =>
      item.kind === 'profile' ? `${word} and ${second(word)}` : word;
    switch (op) {
      case 'save':
        add(`The export of ${word} runs at night`);
        return this.quiet();
      case 'savePersonal':
        add(`I like ${both({ kind: 'profile' })} better`, b % 2 ? { type: 'preference' } : {});
        return this.quiet();
      case 'saveAbout':
        return this.wrote(w.about(who, `Prefers ${word} and ${second(word)}`));
      case 'correct': {
        const item = pickOf([...this.mine(who), ...this.theirs(who)], a);
        if (!item) return;
        this.apart(who, item);
        await this.change(who, () => {
          const next = items.supersede(
            item.id,
            `Now ${both(item)} runs instead`,
            'user correction',
          );
          this.wrote(next, item.author ? [] : this.own(item));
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
        const next = item?.supersededBy ? items.get(item.supersededBy) : undefined;
        if (!item) return;
        await this.change(who, () =>
          items.update(item.id, { status: 'active', supersededBy: null }, 'restore', 'user'),
        );
        if (next) this.cut(item, this.nearOf(next));
        // Made team-wide, and here again: the same words in two notes, for her to keep or share each.
        if (next?.text === item.text)
          for (const w of wordsIn(item.text)) this.texts.get(w)!.twin = true;
        return;
      }
      case 'forget': {
        const item = pickOf(this.mine(who, { statuses: EVERY }), a);
        if (!item) return;
        const rest = this.chain(who, item.id).filter((id) => id !== item.id);
        // Its removal says that it was kept: a computer where she had shared it keeps it, with its line.
        if (item.kind === 'project' && keptOf(item))
          this.keeps(who, this.line(who, item), { news: false });
        await this.change(who, () => items.forget(item.id, 'user', b % 5 === 0));
        // What stood on both sides of it is one line still.
        const next = item.supersededBy ? items.get(item.supersededBy) : undefined;
        if (next && !next.author && rest.length && this.chain(who, rest[0]!).length !== rest.length)
          throw new Error('forgetting a note broke its line');
        return;
      }
      case 'replace': {
        const [one, two] = [pickOf(projectNotes(), a), pickOf(projectNotes(), b)];
        if (!one || !two || one.id === two.id) return;
        await this.change(who, () =>
          items.update(
            one.id,
            { status: 'superseded', supersededBy: two.id },
            'supersede',
            'user:review',
          ),
        );
        // MyPi 0.33 corrected a kept note that way, in one moment: the open one may be kept with it.
        if (keptOf(one) !== null)
          for (const to of wordsIn(two.text)) this.texts.get(to)!.wasLost = true;
        // Neither has words of the other: together only while one is said to replace the other.
        for (const word of wordsIn(one.text))
          for (const to of wordsIn(two.text)) this.link(word, to, false);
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
        if (done) this.shares(who, item);
        return;
      }
      case 'teamWide': {
        const item = pickOf(projectNotes(), a);
        if (!item) return;
        const done = await this.change(who, () => who.route('/memory/team-wide', { id: item.id }));
        if (!done) return;
        const next = items.get(items.get(item.id)?.supersededBy ?? 0);
        if (next) this.wrote(next);
        return this.shares(who, item);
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
        const secret = this.given(who, b);
        // Without a session nobody knows what it was given: then a word of one she keeps tells too.
        const unknown = secret && !secret.byItself && a % 3 === 0;
        const saved = await who.route<MemoryItem>('/memory/save', {
          text: `The export stops with ${secret?.words ?? 'the night'}, ${word}`,
          cwd: w.repo,
          source: 'tool:claude-code',
          ...(unknown ? {} : this.logged(who, `agent${this.at}`, secret)),
          kind: 'project',
          type: 'fact',
        });
        this.wrote(items.get(saved.id)!, wordsIn(secret?.words ?? ''));
        return this.quiet();
      }
      case 'agentEdit': {
        const item = pickOf(projectNotes(), a);
        if (!item) return;
        const secret = this.given(who, b);
        await this.change(who, async () => {
          const next = await who.route<MemoryItem>('/memory/edit', {
            id: item.id,
            text: `Until ${secret?.words ?? 'the morning'} it is ${word}`,
            ...this.logged(who, `agent${this.at}`, secret),
          });
          // With words of a kept note it is hers alone, and the open one it corrects is not.
          const now = items.get(next.id)!;
          this.wrote(now, this.own(item), false, keptOf(now) !== null && keptOf(item) === null);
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
        if (!item.author && op === 'learnReplace') this.apart(who, item);
        await this.change(who, () =>
          this.learn(
            who,
            {
              op: op === 'learnUpdate' ? 'update' : 'supersede',
              id: item.id,
              text: `Again ${secret ?? 'the export'} and ${both(item)}`,
              quote,
            },
            [item.id],
          ),
        );
        const made = this.mine(who).find((n) => n.text.includes(word));
        if (made) this.wrote(made, this.own(item), op === 'learnUpdate');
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
            made.push([items.get(two[0]!)!, two.flatMap((id) => this.own(items.get(id)!))]);
            const text = `Both ${words.join(' and ')} are ${this.word(`tidy ${made.length}`)}`;
            return JSON.stringify({ actions: [{ action: 'merge', ids: two, text }] });
          },
        ]);
        await this.change(who, () =>
          consolidateWithModel(who.memory.db, items, llm, { maxCalls: 1 + (b % 3) }),
        );
        // Of notes that are kept already, the new words are hers; what each of them said before is as it was.
        for (const [{ id }, from] of made) {
          const now = items.get(id)!;
          this.wrote(now, from, true, keptOf(now) !== null);
        }
        return;
      }
      case 'card': {
        // What a card may say of a note is what the team has: nothing of one she keeps, at any moment.
        const has = teamHas(who.memory.db, this.project(who));
        const said = this.mine(who, { statuses: EVERY }).flatMap((n) => {
          const words = has(n.id);
          if (words && (keptOf(n) !== null || n.kind === 'profile'))
            throw new Error(`a card names the note ${n.text}`);
          return words ? wordsIn(words.text) : [];
        });
        const never = this.never().filter((w) => said.includes(w));
        if (never.length) throw new Error(`a card says ${never.join()}`);
        return;
      }
      case 'runResult': {
        const team = who.sync.teamOf(this.project(who));
        if (!team) return;
        const secret = this.given(who, a);
        this.logged(who, `research:run${this.at}`, secret);
        const says = `The export of ${secret?.words ?? 'nothing'} is slow`;
        const data = {
          name: 'export',
          goal: 'Make the export faster',
          findings: ['It reads twice', says],
          report: `# export\nIt reads twice.\n${says}.\n`,
        };
        const uid = `${w.a.id}:run${this.at}`;
        // It ran on this computer: only here its words can be told from those of her notes.
        who.memory.db
          .prepare(
            `INSERT INTO tasks(id, name, project, repo, spec_path, spec_hash, spec, mode, state, isolation, created)
             VALUES (?, 'export', ?, ?, 'x.md', 'h', '{}', 'loop', 'done', 'worktree', ?)`,
          )
          .run(`run${this.at}`, this.project(who), w.repo, Date.now());
        const words = team.personal
          ? toHerself(data)
          : who.sync.runWords(uid, String(team.id), data);
        who.sync.put('run', uid, String(team.id), words);
        return;
      }
      case 'sync':
        return this.online(who, () => who.sync.sync());
      case 'push':
        return this.online(who, () => who.sync.push());
      case 'pull':
        return this.online(who, () => who.sync.pull(), false);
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
        this.rough = this.restored = true;
        w.fake.restore(this.copy.data);
        this.copy = null;
        return;
      case 'shareProject':
        this.twice(who);
        return this.online(who, async () =>
          this.listed(who, await who.route('/team/share', { cwd: w.repo })),
        );
      case 'moveProject': {
        this.twice(who);
        // The server may go away in the middle of it.
        let nth = 0;
        if (b % 3 === 0)
          w.fake.cut = () => (nth++ === 1 + (a % 9) ? (b % 2 ? 'before' : 'after') : null);
        try {
          await this.online(who, async () =>
            this.listed(who, await who.route('/team/share', { cwd: w.repo, team: w.team.slug })),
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
          await this.online(who, () => mergeAsShown(who, from.project, into.project));
        return;
      }
      case 'switchOff':
        if (!who.sync.projects().some((p) => p.personal)) return;
        this.rough = true;
        await this.online(who, () => who.route('/cloud/off', { cwd: w.repo }));
        await this.online(who, () => who.route('/cloud/on', { cwd: w.repo }));
        return;
      case 'leave':
        // What a restored server does not know, and its author cannot tell it, Ben keeps.
        if (this.restored) return;
        this.rough = true;
        // Out of the project she forgets what the team had: a server from before that cannot be told.
        this.copy = null;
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
  /**
   * This computer has not heard yet that the project is in her private workspace. It makes one of the
   * team's, and the private one goes: her notes from there are kept, since no team ever had them.
   */
  twice(who: Computer) {
    const known = new Set(who.sync.allProjects().map((p) => p.id));
    for (const p of this.w.fake.projects.values())
      if (p.personal && p.remote !== 'me:' && !p.mergedInto && !known.has(p.id)) this.rough = true;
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
    const never = new Set(this.never());
    const team = this.w.teamRecords();
    const notes = JSON.stringify(team.filter((r) => r.kind !== 'run'));
    const all = JSON.stringify(team);
    const his = withBen ? tables(this.ben).filter((t) => t.name !== 'projects') : [];
    const live = new Set(this.w.teamRecords().map((r) => r.uid));
    const out: string[] = [];
    for (const word of words) {
      // A run may say the words of a note that was shared when it said them.
      const said = !never.has(word);
      if ((said ? notes : all).includes(word)) out.push(`${word} is in the team's records`);
      // Earlier words of a note that he has, which was never taken back: they are in its history.
      const text = this.texts.get(word);
      const was =
        (text?.open || text?.shared.length) && [...text.notes].some((uid) => live.has(uid));
      for (const table of his)
        if (
          table.text.includes(word) &&
          !(was && table.name === 'journal') &&
          !(said && table.name === 'team_records' && !this.inNotes(this.ben, word))
        )
          out.push(`${word} is in Ben's ${table.name}`);
    }
    return out;
  }
  /** In a record of a note, as this computer knows it, or of anything else but a run. */
  inNotes(who: Computer, word: string) {
    return !!who.memory.db
      .prepare("SELECT 1 FROM team_records WHERE kind != 'run' AND instr(data, ?) > 0")
      .get(word);
  }
  /** After everyone synced: what she keeps is gone from everyone else, and nothing else is lost. */
  async end(): Promise<string[]> {
    const { w, ann, ben } = this;
    this.comeBack();
    const everyone = [...ann, ben];
    const waits = (who: Computer) =>
      Number(
        (who.memory.db.prepare('SELECT count(*) AS n FROM team_outbox').get() as { n: number }).n,
      );
    const has = () =>
      w.server
        .records()
        .map((r) => r.seq)
        .join();
    let round = 0;
    for (; round < 12; round++) {
      const before = has();
      for (const who of everyone) {
        w.due(who);
        await who.sync.sync();
      }
      await this.quiet();
      // The last one to send something may have been the last of the round: everyone hears of it first.
      if (round > 1 && !everyone.some(waits) && has() === before) break;
    }
    const problems = this.leaks(this.hidden(), true);
    if (round === 12)
      problems.push(`changes never stop going to and fro: ${everyone.map(waits).join(', ')} wait`);
    const notes = ann.map((who) => this.mine(who, { statuses: EVERY }));
    const present = new Set(notes.flat().flatMap((n) => wordsIn(n.text)));
    const history = ann.flatMap((who) => tables(who).map((table) => table.text)).join('\n');
    const all = [...this.texts.values()];
    const rewritten = new Set(all.flatMap((text) => (text.inPlace ? [...text.notes] : [])));
    // So is a word that a model took from a note which she forgot.
    const past = (text: Text) =>
      (text.wasLost || [...text.notes].some((uid) => rewritten.has(uid))) &&
      history.includes(text.word);
    for (const text of all)
      if (!text.gone && !text.lostOn.size && !present.has(text.word) && !past(text))
        problems.push(`${text.word} of step ${text.born} is on none of her computers`);
    const hidden = this.hidden();
    // Where she kept a note on one computer and shared it on the other at once, either may have won.
    const kept = this.reached(false);
    notes.forEach((list, i) => {
      const team = new Set(
        ann[i]!.sync.projects()
          .filter((p) => !p.personal)
          .map((p) => p.project),
      );
      for (const note of list) {
        const words = wordsIn(note.text);
        // In her private workspace a note that only looks personal is as open as any.
        // One from before the project was the team's is looked at when she shares the project.
        const looked = team.has(note.project ?? '') && note.share !== 'local';
        const mustKeep = looked ? hidden : note.share === 'local' ? new Set() : this.hidden(true);
        if (note.kind === 'project' && words.some((word) => mustKeep.has(word)) && !keptOf(note))
          problems.push(`${words.join()} is not kept on computer ${i}`);
        // An open note, that nothing kept back, is with the team in the end.
        const plain = words.every((word) => {
          const text = this.texts.get(word);
          const may = text?.open && !text.gone && !hidden.has(word) && !kept.has(word);
          return may && !text.twin && !text.wasLost && !this.nearPersonal(word);
        });
        if (this.rough || !plain || !words.length || !team.has(note.project ?? '')) continue;
        if (!['active', 'pinned'].includes(note.status) || looksPersonal(note, ['Ann'])) continue;
        // But one from before this computer knew that a team has the project, from another project, or from her other
        // computer, or new words of such a one: it was on no list, and waits for one.
        const { items, db } = ann[i]!.memory;
        let first = note.id;
        for (let one = items.rewordingOf(first); one; one = items.rewordingOf(one.id))
          first = one.id;
        const written = items.born(first);
        const since = teamSince(db, note.project!)?.entry ?? 0;
        const isNew = written?.project === note.project && written!.entry > since;
        if (note.share === 'local' && !isNew) continue;
        const his = ben.memory.items
          .list({ status: [...EVERY], limit: 10_000 })
          .find((n) => n.uid === note.uid);
        // Kept with another one of its line, which an agent wrote with words of a kept note, and she kept.
        const inLine = (who: Computer, list: MemoryItem[]) =>
          list.some((n) => n.uid === note.uid && who.memory.items.line(n.id).length > 1);
        if (keptOf(note) && ann.some((who, j) => inLine(who, notes[j]!))) continue;
        // Or it was of a line then, that MyPi kept.
        const ever = new Set(words);
        for (const word of ever) for (const one of this.texts.get(word)!.ever) ever.add(one);
        const others = notes.flat().filter((n) => n.uid !== note.uid && keptOf(n));
        if (keptOf(note) && others.some((n) => wordsIn(n.text).some((w) => ever.has(w)))) continue;
        if (!his) problems.push(`Ben does not have ${words.join()} (${note.share}, computer ${i})`);
      }
    });
    return problems;
  }
}
/**
 * Walk it, and say what went wrong; nothing when all held. `look`: at the world, as it was left, and
 * after each step too with its number.
 */
export async function run(
  walk: Walk,
  look?: (w: KeptWorld, walker?: Walker, at?: number) => void,
): Promise<string[]> {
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
      const projects = [...w.fake.projects.keys()];
      try {
        await walker.step(step);
        walker.gone(projects);
      } catch (error) {
        return [`step ${at} (${step.op}) threw: ${(error as Error).stack?.slice(0, 600)}`];
      }
      look?.(w, walker, at);
      const found = walker.leaks(walker.never(), /ben|settle/i.test(step.op));
      if (found.length) return [`after step ${at} (${step.op}):`, ...found];
    }
    walker.at = walk.steps.length;
    return await walker.end();
  } finally {
    look?.(w);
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
