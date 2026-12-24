// Your MyPi at work (0.35, STEP3 A3, A5, A6): it takes up the questions teammates ask you, answers
// them, or passes them to you with a draft.
//
// Two lanes, each one at a time, that never wait for each other: answers and drafts. A question
// behind a slow draft would be taken up later, and its asker could see from that alone that a draft
// is being written.
//
// An answer that went by itself gets a second look, for its person only (A3b, second-look.ts). It is
// taken in the lane of drafts, once the server has the answer. Every such answer gets one, so what the
// server sees after an answer never depends on what the look finds: nothing of it calls the server,
// counts for the limits of answers, sends an event to a paired browser, or keeps this MyPi busy.
//
// A request for work always goes to its person, with a plan in place of a draft (A9, work-plan.ts), or
// with why there is none. It is written in the lane of drafts, within the same limits a day, and starts
// nothing: only its person does (requests.ts).
//
// What the server and the asker see of a question that is passed on is the same every time: a claim,
// the thread read, the claim renewed, the thread moved. Then nothing more, whether a draft follows,
// fails, or was never wanted, and whatever the reason was. Nothing here logs any of that either.
import { setTimeout as sleep } from 'node:timers/promises';
import { callsToday, countBudget, transaction, type Llm } from '@mypi/memory';
import { answersAlone } from '@mypi/harness';
import { hasAutostart } from '@mypi/remote';
import { removeStaleReadings } from '@mypi/research';
import { agentHomes, THREAD_CODES, type MyPiReady, type ThreadDetail } from '@mypi/shared';
import {
  anySharedNote,
  firstOnItsWay,
  forgetDraft,
  lastAsked,
  oneAtATime,
  pageOf,
  rulesProblem,
  saveDraft,
  savePlan,
  TeamError,
  wantDraft,
  wantedDrafts,
  wantedFor,
  wantLook,
  wantPlan,
  type TeamSync,
  type Threads,
} from '@mypi/team';
import { modelTroubles, noteModel, troubleOf, type HeardModel } from '../model-health.js';
import { chatModel, chatModelRef, contextLlm, type ModelSettings } from '../models.js';
import { COMMAND } from '../version.js';
import { composeDraft, type Drafted } from './answer-draft.js';
import { answerLimit, composeAnswer, keepAnswer, type Answered } from './answer.js';
import type { DaemonContext } from './main.js';
import type { ReadSessionDeps } from './read-session.js';
import { composeLook } from './second-look.js';
import { composePlan, projectsHere, type PlanDeps, type Planned } from './work-plan.js';

/**
 * Drafts a day, and of those for one asker, with the second looks that ask a model. Past them a question
 * comes to you without one.
 */
export const DRAFTS_PER_DAY = 30;
export const DRAFTS_PER_ASKER = 10;
/**
 * How long a computer without a folder of the project leaves a request to another of its person's
 * computers, which may have one. Shorter than the minute after which its asker reads that it waits.
 */
export const LEAVE_MS = 45_000;
/** How often one question is begun again: with newer rules, or after a claim that ran out. */
const AGAIN = 2;
/** How long an answer waits for the server before it goes on by itself, through the outbox. */
const SEND_MS = 30_000;

export interface AnsweringDeps {
  threads: Threads;
  /** Pi's folder, for its model and sign-in. */
  agentDir: string;
  /** MyPi's folder for copies of repositories. */
  worktrees: string;
  /** The model behind a setting, and who runs a draft's session. Tests give their own. */
  llm?: (ref: string | null) => Promise<Llm | null>;
  agent?: ReadSessionDeps['agent'];
  /** Folders no command of a plan may see, and whether commands are isolated here (`PlanDeps`). */
  protect?: string[];
  sandboxed?: boolean;
  /** In place of `LEAVE_MS`. */
  leaveMs?: number;
}
const heardIn =
  (sync: TeamSync): HeardModel =>
  (model, error) =>
    noteModel(sync.db, model, error);
/** How long MyPi waits, when it stops, for what goes on here to end. */
const STOP_MS = 10_000;
/**
 * What came of one attempt: done with it, left for now, or to be begun again (after a sync). `moved`: the
 * answer came, and what its asker reads had changed, or this computer's time was over.
 */
type Tried = 'done' | 'left' | 'again' | 'moved' | 'sync' | 'refused';

export class Answering {
  private readonly stopping = new AbortController();
  /** Threads this computer leaves alone until the next sync or the next change of them: id → seq. */
  private readonly left = new Map<string, number>();
  /** The server refused the rules here, also after a sync: no question is begun until the next one. */
  private refused = false;
  /** This object asked for the sync that runs now, so that is not the next one. */
  private syncing = false;
  private working = 0;
  private readonly answers = oneAtATime(() => this.answerAll());
  private readonly drafts = oneAtATime(() => this.draftAll());
  constructor(private readonly deps: AnsweringDeps) {}
  private get sync() {
    return this.deps.threads.sync;
  }
  private get stopped() {
    return this.stopping.signal.aborted || !this.sync.api;
  }
  get busy() {
    return this.working > 0;
  }

  /** What a plan is made with here, also when its person changes it (requests.ts). */
  get planDeps(): PlanDeps {
    const { agentDir, worktrees, agent, protect = [], sandboxed } = this.deps;
    return {
      sync: this.sync,
      agentDir,
      worktrees,
      protect,
      heard: heardIn(this.sync),
      ...(agent ? { agent } : {}),
      ...(sandboxed === undefined ? {} : { sandboxed }),
    };
  }
  /** Begin: with what waited while this computer was off, then with each change. */
  start() {
    const again = () => {
      if (!this.syncing) {
        this.left.clear();
        this.refused = false;
      }
      this.kick();
    };
    this.deps.threads.on(() => this.kick());
    this.sync.synced.push(() => Promise.resolve(again()));
    this.sync.pulled.push(again);
    // A MyPi that was killed left its copies of repositories.
    void removeStaleReadings(this.deps.worktrees).catch(() => {});
    this.kick();
  }
  /** Take no new work, and end what goes on. Nothing is passed on because MyPi stops. */
  async stop() {
    this.stopping.abort();
    const ended = Promise.allSettled([this.answers(), this.drafts()]);
    // A call to a server that does not answer is not waited for: the next start goes on from there.
    await Promise.race([ended, sleep(STOP_MS, undefined, { ref: false })]);
  }
  private kick() {
    if (this.stopped) return;
    void this.answers().catch(() => {});
    void this.drafts().catch(() => {});
  }

  // ─── Answers ────────────────────────────────────────────────────────────────────────────────────

  private async answerAll() {
    const { threads } = this.deps;
    for (;;) {
      // With rules the server cannot take, every claim is refused. `ready` says so to the person.
      if (this.stopped || this.refused || rulesProblem(this.sync)) return;
      const t = threads
        .toAnswer()
        .find((one) => this.left.get(one.id) !== one.seq && !this.leaves(one));
      if (!t) return;
      this.working++;
      // Whatever goes wrong with one question, the others are taken up.
      await this.one(t.id).catch((error: unknown) => {
        this.sync.options.log(`threads: a question is left for now (${(error as Error).name})`);
      });
      this.working--;
      if (this.stopped) return;
      // Whatever came of it, the same question is not begun again at once.
      const now = threads.toAnswer().find((other) => other.id === t.id);
      if (now?.seq === t.seq) this.left.set(t.id, t.seq);
    }
  }
  /**
   * A request for work in a project that has no folder here is left for a moment to another computer of
   * its person, which may have one. Then it is taken up all the same: they are to know of it.
   */
  private leaves(t: ThreadDetail): boolean {
    if (
      t.kind !== 'work' ||
      projectsHere(this.sync, t.team).some((p) => !t.project || p.key === t.project)
    )
      return false;
    const left = t.updated + (this.deps.leaveMs ?? LEAVE_MS) - Date.now();
    if (left <= 0) return false;
    setTimeout(() => this.kick(), left + 50).unref();
    return true;
  }
  /** One question, from the claim to the answer or to its person. */
  private async one(id: string) {
    let alone = true;
    let moved = false;
    for (let again = 0; ; again++) {
      const tried = await this.attempt(id, alone);
      if (this.stopped || tried === 'done' || tried === 'left') return;
      if (again === AGAIN) {
        this.refused = tried === 'sync';
        return;
      }
      // The server did not take the answer though the rules fit: a note it quotes has changed since.
      if (tried === 'refused') alone = again === 0;
      // Claimed again, once: the new claim says what the asker reads now.
      if (tried === 'moved') {
        if (moved) return;
        moved = true;
        continue;
      }
      if (tried === 'again') continue;
      this.syncing = true;
      await this.sync.sync().catch(() => {});
      this.syncing = false;
    }
  }
  private async attempt(id: string, alone: boolean): Promise<Tried> {
    const { threads } = this.deps;
    const { sync } = this;
    const held = await this.hold(id);
    if (!Array.isArray(held)) return held;
    // Read after the claim: words the asker adds from now on end it.
    const t = await threads.read(id);
    if (t?.state !== 'waiting' || t.owner !== sync.me) return 'left';
    const { api } = sync;
    const composed = alone ? await this.compose(t, held) : null;
    // Somebody else may have signed in meanwhile, also to another server: nothing of this goes there.
    if (this.stopped || sync.api !== api) return 'left';
    if (composed && 'send' in composed) {
      const { send, kept } = composed;
      // The day's limits hold also for two at once: they are read again where the answer is counted.
      const row = threads.queueAnswer(id, send, (message) => {
        if (answerLimit(sync, { asker: t.asker, opened: kept.opened })) return false;
        keepAnswer(sync, { message, thread: id, asker: t.asker, kept });
        wantLook(sync, t, message, held);
        return true;
      });
      if (row !== null) {
        const went = await threads.send(row, SEND_MS);
        if (!(went instanceof TeamError)) return 'done';
        if (went.code === THREAD_CODES.movedOn) return 'moved';
        return went.status === 400 ? 'refused' : this.refusal(went);
      }
    }
    // Past the day's model calls there is no draft.
    const none =
      composed && 'pass' in composed && ['call-limit', 'no-question'].includes(composed.pass);
    return this.pass(t, held, t.kind === 'work' ? 'plan' : none ? null : 'draft');
  }
  /** Hold a thread: the projects its asker reads, or what to do instead. */
  private hold(id: string): Promise<string[] | Tried> {
    return this.deps.threads.claim(id).then(
      ({ reads }) => reads,
      (error: unknown) => {
        const tried = this.refusal(error);
        if (tried !== 'again') return tried;
        // It waits no more: another computer, or the person, was faster.
        void this.deps.threads.pull();
        return 'left';
      },
    );
  }
  private refusal(error: unknown): Tried {
    const code = error instanceof TeamError ? error.code : undefined;
    if (code === THREAD_CODES.oldRules) return 'sync';
    if (code === THREAD_CODES.movedOn) return 'again';
    return 'left';
  }
  private compose(t: ThreadDetail, reads: string[]): Promise<Answered> {
    const { agentDir, llm } = this.deps;
    return composeAnswer(
      { sync: this.sync, agentDir, heard: heardIn(this.sync), ...(llm ? { llm } : {}) },
      { thread: t, reads },
      this.stopping.signal,
    ).catch(() => ({ pass: 'model-failed' as const }));
  }
  /**
   * To its person. The draft, or the plan of a request, is wanted before the thread moves, so a computer
   * that stops in between still writes it, and written after: the asker reads "I've passed this to Ben."
   * at the same moment either way. The claim is renewed every time, also when no draft will be written.
   */
  private async pass(
    t: ThreadDetail,
    reads: string[],
    what: 'draft' | 'plan' | null,
  ): Promise<Tried> {
    const { threads } = this.deps;
    const want = (now: ThreadDetail, theirs = reads) =>
      what === 'plan' ? wantPlan(this.sync, now) : wantDraft(this.sync, now, theirs);
    // The asker wrote on meanwhile, and nobody has read that yet.
    if (threads.get(t.id)?.seq !== t.seq) return 'again';
    if (what) want(t);
    else forgetDraft(this.sync, t.id);
    try {
      const claim = await threads.claim(t.id);
      // What the asker reads may have changed since the first claim: the draft goes by what it is now.
      const others = claim.reads.join() !== reads.join();
      if (what === 'draft' && others) want(t, claim.reads);
      await threads.pass(t.id);
      const now = threads.get(t.id);
      if (what && now?.state === 'passed' && lastAsked(now)?.id !== lastAsked(t)?.id)
        want(now, claim.reads);
      return 'done';
    } catch (error) {
      // Without an answer from the server the thread may have moved all the same.
      const unknown = !(error instanceof TeamError) || !error.code;
      if (!this.stopped && !unknown) forgetDraft(this.sync, t.id);
      return this.refusal(error);
    }
  }

  // ─── Drafts ─────────────────────────────────────────────────────────────────────────────────────

  private async draftAll() {
    const { threads } = this.deps;
    const { sync } = this;
    for (;;) {
      const next = this.stopped
        ? undefined
        : wantedDrafts(sync).flatMap((id) => {
            const thread = threads.get(id);
            const wanted = wantedFor(sync, thread);
            return thread && wanted ? [{ thread, wanted }] : [];
          })[0];
      if (!next) return;
      const { thread, wanted } = next;
      const { id } = thread;
      const still = () => wantedFor(sync, threads.get(id))?.message === wanted.message;
      const over = new AbortController();
      const off = threads.on(() => {
        if (!this.stopped && !still()) over.abort();
      });
      const signal = AbortSignal.any([this.stopping.signal, over.signal]);
      if (wanted.plan) {
        const made = await this.plan(thread, wanted.project, signal).catch(
          (): Planned => ({ none: 'Your MyPi could not write a plan for this.' }),
        );
        off();
        if (this.stopped) return;
        savePlan(sync, threads.get(id), wanted, made);
        threads.tell(id);
        continue;
      }
      const made = await (
        wanted.look ? this.look(thread, wanted.reads, signal) : this.draft(thread, signal)
      ).catch((): Drafted => ({ none: 'failed' }));
      off();
      // It is still wanted: the next start writes it.
      if (this.stopped) return;
      const saved = 'draft' in made && saveDraft(sync, threads.get(id), wanted, made.draft);
      // None came of it, so the person is not told that one is being written.
      if (!saved && still()) forgetDraft(sync, id);
      if (!wanted.look) threads.tell(id);
      else if (saved) threads.tellHere(id);
    }
  }
  /** The draft of an answer to a question that was passed on. */
  private async draft(thread: ThreadDetail, signal: AbortSignal): Promise<Drafted> {
    const { agentDir, worktrees, agent } = this.deps;
    const { sync } = this;
    if (!this.takeDraft(thread.asker)) return { none: 'day-limit' };
    this.working++;
    try {
      return await composeDraft(
        { sync, agentDir, worktrees, heard: heardIn(sync), ...(agent ? { agent } : {}) },
        { thread },
        signal,
      );
    } finally {
      this.working--;
    }
  }
  /** The plan for a request, or why there is none. Nothing of the request is done by it. */
  private async plan(
    thread: ThreadDetail,
    project: string | undefined,
    signal: AbortSignal,
  ): Promise<Planned> {
    const take = () => this.takeDraft(thread.asker);
    this.working++;
    try {
      return await composePlan(this.planDeps, { thread, project, take }, signal);
    } finally {
      this.working--;
    }
  }
  /**
   * A second look at the answer that went. It is not told as work: an upgrade that waited for one would
   * bring this computer back to the server later. The next MyPi takes one that was broken off.
   */
  private look(thread: ThreadDetail, reads: string[], signal: AbortSignal): Promise<Drafted> {
    const { agentDir, llm } = this.deps;
    const { sync } = this;
    const take = () => this.takeDraft(thread.asker);
    return composeLook(
      { sync, agentDir, heard: heardIn(sync), take, ...(llm ? { llm } : {}) },
      { thread, reads },
      signal,
    );
  }
  /** Count one more draft, for everyone and for this asker, or say that none is left today. */
  private takeDraft(asker: string): boolean {
    const { db } = this.sync;
    const own = `draft:${asker}`;
    return transaction(db, () => {
      if (callsToday(db, 'draft') >= DRAFTS_PER_DAY || callsToday(db, own) >= DRAFTS_PER_ASKER)
        return false;
      countBudget(db, 'draft', {});
      countBudget(db, own, {});
      return true;
    });
  }

  // ─── Whether it can answer ──────────────────────────────────────────────────────────────────────

  private model: { ref: string | null; at: number; label: string | null } | null = null;
  /** The model that answers, by its name, or null when none can run. Asked at most once a minute. */
  private async modelLabel(ref: string | null): Promise<string | null> {
    if (this.model?.ref === ref && Date.now() - this.model.at < 60_000) return this.model.label;
    const find = this.deps.llm ?? ((r) => contextLlm(this.deps.agentDir, r, { alone: true }));
    const label = (await find(ref).catch(() => null))?.label ?? null;
    this.model = { ref, at: Date.now(), label };
    return label;
  }
  /** No note of yours can answer yet: none is with a team, or the first is still on its way. */
  private noNote(): MyPiReady['lines'][number] {
    const next = firstOnItsWay(this.sync);
    if (!next)
      return {
        ok: false,
        text: 'No note of yours can answer a teammate yet, so every question comes to you.',
        fix: `In a project: \`${COMMAND} team share\`, then \`${COMMAND} remember "…"\` for what they ask you.`,
      };
    const at = new Date(next.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return {
      ok: false,
      text: `A note of yours reaches your team ${next.at > Date.now() ? `at ${at}` : 'in a moment'}. Until then every question comes to you.`,
      fix: `Send it now: \`${COMMAND} memory share ${next.id}\`.`,
    };
  }
  /**
   * What your MyPi needs to answer from this computer, a line each, with what to do about one that is
   * missing. Null while it is off everywhere.
   */
  async ready(): Promise<MyPiReady | null> {
    const { threads } = this.deps;
    if (!threads.anyOn()) return null;
    const lines: MyPiReady['lines'] = [];
    const rules = rulesProblem(this.sync);
    lines.push(
      rules
        ? { ok: false, ...rules }
        : {
            ok: true,
            text: pageOf(this.sync)
              ? 'Your page and rules are here.'
              : 'Your rules are here. A page about you is optional.',
          },
    );
    const settings = this.sync.options.memory.settings() as ModelSettings;
    const ref = chatModelRef(settings);
    const label = await this.modelLabel(ref);
    // Signed in and chosen, and still refused the last time it was used.
    const refused = troubleOf(modelTroubles(this.sync.db), chatModel(this.deps.agentDir, settings));
    lines.push(
      !label
        ? {
            ok: false,
            text: 'No model can run here, so every question comes to you without a draft.',
            fix: `Log in with /login inside \`${COMMAND}\`, or choose one: \`${COMMAND} settings chat-model\`.`,
          }
        : refused
          ? {
              ok: false,
              text: `${refused.text} Until that works, every question comes to you without a draft.`,
              fix: refused.fix,
            }
          : !answersAlone(ref)
            ? {
                ok: false,
                text: 'Codex adds your own AGENTS.md to every call, so it only writes drafts for you.',
                fix: `Choose another model to answer: \`${COMMAND} settings chat-model\`.`,
              }
            : { ok: true, text: `It answers with ${label}.` },
    );
    // Without a note that may answer someone it passes every question on, and nothing else says why.
    if (!rules && !anySharedNote(this.sync)) lines.push(this.noNote());
    lines.push(
      !threads.offered() && this.sync.state === 'ok'
        ? {
            ok: false,
            text: 'This server does not have threads yet, so nobody can ask.',
            fix: 'Ask the people who run it to update it.',
          }
        : this.sync.isLive
          ? { ok: true, text: 'The server reaches it at once.' }
          : {
              ok: false,
              text: 'The server does not reach this computer now, so questions wait.',
              fix: `Check your connection, or see \`${COMMAND} cloud\`.`,
            },
    );
    return { ok: lines.every((line) => line.ok), lines };
  }
}

/** On the background service: it answers once this one leads the memory, and stops with it. */
export function answeringPlugin(d: DaemonContext, threads: Threads): Answering {
  const answering = new Answering({
    threads,
    agentDir: d.context.dirs.agent,
    worktrees: d.context.dirs.worktrees,
    // As a run's own commands: MyPi's folders and the agents', whatever their settings say.
    protect: [
      d.context.vault,
      d.context.paths.config,
      d.context.paths.data,
      d.context.dirs.agent,
      ...Object.values(agentHomes()).map((home) => home.home),
    ],
  });
  d.addBusy(() => answering.busy);
  d.onStop(() => answering.stop());
  d.lead(() => answering.start());
  // Your MyPi's page and `mypi doctor` say whether it can answer.
  const view = d.routes.get('/team/agent');
  if (view)
    d.routes.set('/team/agent', async (b) => ({
      ...((await view(b)) as object),
      ready: await answering.ready(),
      atLogin: hasAutostart(d.context.id),
    }));
  return answering;
}
