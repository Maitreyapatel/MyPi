// The link between this memory and the server, for remote use. It registers the memory with a
// proof of its key, holds a stream the server sends signed calls down, checks each call (a paired
// browser, this daemon's nonce, a fresh time, an id not seen before, an operation this mode
// allows), runs it like the local page would, and sends back the masked answer.
import {
  browserProof,
  computerProof,
  fromB64url,
  newCallId,
  newPairSecret,
  pairFragment,
  pairLookup,
  readEnvelope,
  readPairCode,
  REMOTE_LIMITS,
  REMOTE_TIMES,
  registerProofText,
  sameProof,
  signText,
  streamProofText,
  UserError,
  verifyText,
  type DaemonEvent,
  type Envelope,
  type RemoteMode,
  type RemoteResult,
} from '@mypi/shared';
import { readLink, TeamError, type TeamApi, type TeamSync } from '@mypi/team';
import { Feeds } from './feeds.js';
import { logActivity } from './log.js';
import { classOf, fitResult, loggedOp, maskResult, offeredOps, opTime, refusal } from './ops.js';
import type { FeedProvider } from '@mypi/shared';
import { addBrowser, readTrust, saveTrust, type Browser, type TrustFile } from './trust.js';

/** What the remote link needs from the background service. */
export interface RemoteHost {
  /** The memory's state folder (v5). */
  state: string;
  routes: Map<string, (body: Record<string, unknown>) => unknown>;
  /** The memory's name, shown in the dashboard. */
  memoryName: string;
  /** This MyPi's version. */
  version: string;
  /** Run a route the way the local page does: counted as work, errors as statuses. */
  run: (path: string, body: Record<string, unknown>) => Promise<{ status: number; value: unknown }>;
  /** Mask what the local page never gets either. */
  forBrowser: (path: string, value: unknown) => unknown;
  on: (listener: (event: DaemonEvent) => void) => () => void;
  emit: (type: string, data: Record<string, unknown>) => void;
  log: (line: string) => void;
  addAlive: (check: () => boolean) => void;
  addBusy: (check: () => boolean) => void;
  lead: (start: () => void) => void;
  onStop: (stop: () => Promise<void>) => void;
  sync: TeamSync;
  /** Project folders this memory knows: the only ones a call may name. */
  knownRoots: () => string[];
  /** Feed topics besides `events` (0.18: `session`). */
  topics?: Map<string, FeedProvider>;
}
/** Calls that may carry a large text (a research spec and its files); others are small. */
const LARGE = /^research\/(launch|parse-spec|specs)$/;
export type LinkState =
  | 'off'
  | 'signed-out'
  | 'unsupported'
  | 'connecting'
  | 'online'
  | 'conflict'
  | 'replaced';
const fault = (message: string, code: string, fix?: string): RemoteResult => ({
  ok: false,
  error: { message, code, ...(fix ? { fix } : {}) },
});
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

export class RemoteLink {
  /** This daemon process: calls signed for another one are refused unrun. */
  readonly nonce = newCallId();
  state: LinkState = 'off';
  lastError: string | null = null;
  private trust: TrustFile | null = null;
  /** The team link read from disk by load(), before sync has started. */
  private read: { server: string; user: { id: string } } | null = null;
  private session = '';
  private abort: AbortController | undefined;
  private running = false;
  private closing = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inflight = new Set<Promise<unknown>>();
  private seen = new Map<
    string,
    { at: number; running?: Promise<RemoteResult>; done?: RemoteResult; until?: number }
  >();
  private pairings = new Map<string, { secret: string; until: number; tries: number }>();
  private feeds: Feeds;
  private signer: CryptoKey | undefined;
  private savedAt = 0;
  constructor(private host: RemoteHost) {
    this.feeds = new Feeds(host, (batches) => this.post('events', { batches }));
    host.addBusy(() => this.inflight.size > 0);
    // While remote use is on, stay up: the computer must answer when someone asks.
    host.addAlive(() => !!this.trust && this.trust.mode !== 'off' && this.state !== 'replaced');
    host.onStop(() => this.stop());
    host.lead(() => {
      this.timer = setInterval(() => void this.ensure(), 5_000);
      this.timer.unref?.();
      void this.ensure();
    });
  }
  /** Who this memory is signed in as, read from its team link when sync has not started yet. */
  async load() {
    if (this.host.sync.link) return this.current();
    // Kept, so status() and mode agree with this answer until sync has the link itself.
    this.read = await readLink(this.host.state).catch(() => null);
    return this.current();
  }
  /** The trust file for the account this memory is signed in with (null: not signed in). */
  current(
    link: { server: string; user: { id: string } } | null = this.host.sync.link ?? this.read,
  ): TrustFile | null {
    if (!link) return null;
    if (!this.trust || this.trust.server !== link.server || this.trust.user !== link.user.id)
      this.trust = readTrust(this.host.state, link.server, link.user.id);
    return this.trust;
  }
  get mode(): RemoteMode {
    return this.current()?.mode ?? 'off';
  }
  status() {
    const trust = this.current();
    return {
      state: this.state,
      mode: trust?.mode ?? 'off',
      server: trust?.server ?? null,
      link: trust?.link ?? null,
      browsers: (trust?.browsers ?? []).map((b) => ({
        id: b.id,
        label: b.label,
        added: b.added,
        used: b.used,
      })),
      autostart: trust?.autostart ?? false,
      sessions: trust?.sessions === true,
      error: this.lastError,
    };
  }
  /** Whether paired browsers may type into and start Pi sessions here (only ever set here). */
  get sessions() {
    return this.current()?.sessions === true;
  }
  /** The person's yes or no, at this computer, to typing into sessions from paired browsers. */
  async setSessions(on: boolean) {
    const trust = this.current();
    if (!trust) throw new UserError('Sign in first.', 'Run `mypi login`.');
    trust.sessions = on;
    await saveTrust(this.host.state, trust);
    // The browsers learn what they are offered now (the dashboard hides typing when it is off).
    if (this.state === 'online') await this.register().catch(() => {});
  }
  /** Change the mode (only ever here, at the computer). */
  async setMode(mode: RemoteMode) {
    const trust = this.current();
    const api = this.host.sync.api;
    if (!trust || !api) throw new UserError('Sign in first.', 'Run `mypi login`.');
    if (mode !== 'off') {
      const info = await api.get<{ features?: string[] }>('info').catch(() => null);
      if (info && !info.features?.includes('remote'))
        throw new UserError(
          `${trust.server} does not offer remote use yet.`,
          'MyPi Cloud does; a team server needs it turned on by the people who run it.',
        );
    }
    trust.mode = mode;
    await saveTrust(this.host.state, trust);
    if (mode === 'off') {
      // Tell the server (it closes the stream), then stop here.
      await this.register().catch(() => {});
      this.abort?.abort();
      this.feeds.stopAll();
      this.state = 'off';
    } else {
      if (this.state === 'online') await this.register().catch(() => {});
      void this.ensure();
    }
  }
  async setAutostart(on: boolean) {
    const trust = this.current();
    if (!trust) return;
    trust.autostart = on;
    await saveTrust(this.host.state, trust);
  }
  async forget(which: string) {
    const trust = this.current();
    if (!trust) return 0;
    const { forgetBrowsers } = await import('./trust.js');
    const gone = forgetBrowsers(trust, which);
    await saveTrust(this.host.state, trust);
    return gone;
  }

  /** Start the loop when remote use is on and the memory is signed in; quiet otherwise. */
  private async ensure() {
    if (this.closing || this.running) return;
    const sync = this.host.sync;
    const trust = this.current();
    if (!trust || trust.mode === 'off') {
      this.state = trust && !sync.api ? 'signed-out' : 'off';
      return;
    }
    if (!sync.api || sync.state === 'signed-out') {
      this.state = 'signed-out';
      return;
    }
    if (this.state === 'replaced') return;
    this.running = true;
    void this.loop().finally(() => (this.running = false));
  }
  private async loop() {
    let wait = 1_000;
    while (!this.closing && this.trust && this.trust.mode !== 'off' && this.host.sync.api) {
      const trust = this.trust;
      try {
        this.state = 'connecting';
        await this.register();
        await this.connect();
        wait = 1_000;
      } catch (error) {
        const status = error instanceof TeamError ? error.status : 0;
        this.lastError = (error as Error).message;
        if (status === 401) {
          // Signed out elsewhere: read the stored sign-in again once, then stop until the person
          // turns remote use on again. The browsers stay trusted (same server, same account).
          await this.host.sync.reload().catch(() => {});
          if (!this.host.sync.api) {
            trust.mode = 'off';
            await saveTrust(this.host.state, trust);
            this.state = 'signed-out';
            this.host.log('remote: signed out; remote use is off');
            return;
          }
        } else if (status === 404 && /not found/i.test(this.lastError)) {
          this.state = 'unsupported';
          wait = 3_600_000;
        } else if (status === 409 && /copy/i.test(this.lastError)) {
          this.state = 'conflict';
          this.host.log(`remote: ${this.lastError}`);
          wait = 600_000;
        }
      }
      if (this.state === 'replaced' || this.closing) return;
      if (this.state !== 'unsupported' && this.state !== 'conflict') this.state = 'connecting';
      await this.pause(wait);
      wait = Math.min(60_000, wait * 2);
    }
  }
  private pause(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }
  private api(): TeamApi {
    const api = this.host.sync.api;
    if (!api) throw new TeamError(401, 'Signed out.');
    return api;
  }
  private async sign(text: string) {
    this.signer ??= await crypto.subtle.importKey(
      'pkcs8',
      fromB64url(this.trust!.privateKey),
      ECDSA,
      false,
      ['sign'],
    );
    return signText(this.signer, text);
  }
  private async challenge() {
    return (await this.api().post<{ challenge: string }>('links/challenge')).challenge;
  }
  /** Register (or update) this memory with a proof of its key; the server names its link. */
  private async register() {
    const trust = this.trust!;
    const challenge = await this.challenge();
    const reply = await this.api().post<{ link: string }>('links', {
      challenge,
      key: trust.publicKey,
      proof: await this.sign(registerProofText(challenge)),
      memory: this.host.memoryName,
      version: this.host.version,
      ops: offeredOps(trust.mode, trust.sessions === true),
      mode: trust.mode,
    });
    if (trust.link !== reply.link) {
      trust.link = reply.link;
      await saveTrust(this.host.state, trust);
    }
  }
  /** Hold the stream until it ends. */
  private async connect() {
    const trust = this.trust!;
    const challenge = await this.challenge();
    const proof = await this.sign(streamProofText(challenge, trust.link!, this.nonce));
    const query = new URLSearchParams({
      challenge,
      nonce: this.nonce,
      proof,
      clock: String(Date.now()),
    });
    this.abort = new AbortController();
    const abort = this.abort;
    let quiet = setTimeout(() => abort.abort(), 60_000);
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => abort.abort(), 60_000);
    };
    try {
      await this.api().stream(
        `links/${trust.link}/stream?${query}`,
        (event, data) => this.frame(event, data),
        abort.signal,
        heard,
      );
    } catch (error) {
      if (abort.signal.aborted) return;
      throw error;
    } finally {
      clearTimeout(quiet);
      this.session = '';
      this.feeds.stopAll();
      if (this.state === 'online') this.state = 'connecting';
    }
  }
  private track<T>(work: Promise<T>) {
    this.inflight.add(work);
    void work.finally(() => this.inflight.delete(work));
    return work;
  }
  private frame(event: string, data: Record<string, unknown>) {
    if (event === 'hello') {
      this.session = String(data.session ?? '');
      this.state = 'online';
      this.lastError = null;
    } else if (event === 'call') void this.track(this.onCall(data));
    else if (event === 'subscribe') void this.track(this.onSubscribe(data));
    else if (event === 'unsubscribe') this.feeds.stop(String(data.sub));
    else if (event === 'pair') void this.track(this.onPair(data));
    else if (event === 'replaced') {
      // Another daemon of this memory took over (a newer release): this one stops linking.
      this.state = 'replaced';
      this.abort?.abort();
    } else if (event === 'conflict') {
      this.lastError = String(data.message ?? 'Another copy of this memory tried to connect.');
      this.host.log(`remote: ${this.lastError}`);
    } else if (event === 'ended') this.abort?.abort();
  }
  private async post(what: 'results' | 'events', body: Record<string, unknown>) {
    const link = this.trust?.link;
    if (!link || !this.session) return;
    await this.api().post(`links/${link}/${what}`, { session: this.session, ...body });
  }

  /** Check a signed call: who signed it, for which daemon, when, and whether it is new. */
  private async check(
    data: Record<string, unknown>,
  ): Promise<{ envelope: Envelope; browser: Browser } | RemoteResult> {
    const trust = this.trust!;
    const browser = trust.browsers.find((b) => b.id === data.key);
    if (!browser)
      return fault(
        'Pair this browser with this computer first.',
        'PAIR',
        'Type `mypi remote pair CODE` at the computer.',
      );
    const text = typeof data.envelope === 'string' ? data.envelope : '';
    if (
      text.length > REMOTE_LIMITS.launchEnvelope ||
      !(await verifyText(browser.key, text, String(data.sig ?? '')))
    )
      return fault('The signature on this call does not check out.', 'SIGNATURE');
    let envelope: Envelope;
    try {
      envelope = readEnvelope(text);
    } catch {
      return fault('That is not a call this computer understands.', 'BAD_REQUEST');
    }
    if (envelope.link !== trust.link)
      return fault('That call was for another memory.', 'BAD_REQUEST');
    if (text.length > REMOTE_LIMITS.envelope && !LARGE.test(envelope.op))
      return fault('That call is too large.', 'TOO_LARGE');
    // Made for an earlier daemon process, or too long ago: refused before anything runs.
    if (envelope.nonce !== this.nonce || Math.abs(Date.now() - envelope.at) > REMOTE_TIMES.callAge)
      return fault('This computer restarted since. Try again.', 'STALE');
    return { envelope, browser };
  }
  private async onCall(data: Record<string, unknown>) {
    const call = String(data.call ?? '');
    const result = this.closing
      ? fault('This computer is restarting. Try again.', 'STALE')
      : await this.answer(data);
    await this.post('results', { call, result }).catch((error: unknown) =>
      this.host.log(`remote: could not send an answer (${String(error)})`),
    );
  }
  private async answer(data: Record<string, unknown>): Promise<RemoteResult> {
    const checked = await this.check(data);
    if ('ok' in checked) return checked;
    const { envelope, browser } = checked;
    this.prune();
    // The same envelope again (a retry): its first answer, never a second run.
    const seen = this.seen.get(envelope.id);
    if (seen?.done) return seen.done;
    if (seen?.running) return seen.running;
    const running = this.execute(envelope, browser);
    this.seen.set(envelope.id, { at: envelope.at, running });
    const done = await running;
    this.seen.set(envelope.id, {
      at: envelope.at,
      done,
      until: Date.now() + REMOTE_TIMES.resultKept,
    });
    return done;
  }
  private async execute(envelope: Envelope, browser: Browser): Promise<RemoteResult> {
    const { op } = envelope;
    // Who sent it, as this computer knows the browser (never what the page says): for the
    // terminal's "From the dashboard (Chrome on Android)" and the session's history. For Today and
    // threads (0.35), that the answer passes the server: it leaves out what the server may not know.
    const args = /^(sessions\/|threads\/|today$)/.test(op)
      ? { ...envelope.args, _remote: { browser: browser.label, id: browser.id } }
      : envelope.args;
    const no = refusal(op, args, this.trust!.mode, this.host.knownRoots, {
      sessions: this.trust!.sessions === true,
    });
    this.used(browser);
    const ref = typeof args.session === 'string' ? { ref: args.session } : {};
    if (no) {
      logActivity(this.host.state, {
        at: Date.now(),
        browser: browser.label,
        op: loggedOp(op),
        ok: false,
        ...ref,
      });
      return fault(no, 'FORBIDDEN');
    }
    if (classOf(op, args) === 'run')
      this.host.emit('remote.run', {
        browser: browser.label,
        op,
        name: String(args.name ?? args.task ?? ''),
        ...(typeof args.session === 'string' ? { session: args.session } : {}),
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ status: number; value: unknown }>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            status: 504,
            value: { error: { message: 'That took too long here.', code: 'TIMEOUT' } },
          }),
        opTime(op),
      );
      timer.unref?.();
    });
    const reply = await Promise.race([this.host.run(`/${op}`, args), late]);
    clearTimeout(timer);
    const ok = reply.status === 200;
    logActivity(this.host.state, {
      at: Date.now(),
      browser: browser.label,
      op: loggedOp(op),
      ok,
      ...ref,
    });
    if (!ok) {
      const error = (reply.value as { error?: { message?: string; code?: string; fix?: string } })
        .error;
      return fault(error?.message ?? 'That did not work here.', error?.code ?? 'ERROR', error?.fix);
    }
    try {
      const value = maskResult(op, this.host.forBrowser(`/${op}`, reply.value));
      return { ok: true, value: fitResult(value, REMOTE_LIMITS.result - 1024) };
    } catch (error) {
      return fault((error as Error).message, 'TOO_LARGE', (error as UserError).fix);
    }
  }
  private async onSubscribe(data: Record<string, unknown>) {
    const sub = String(data.sub ?? '');
    const checked = this.closing
      ? fault('This computer is restarting.', 'STALE')
      : await this.check(data);
    if ('ok' in checked)
      return this.post('events', {
        batches: [{ sub, ended: checked.ok ? '' : checked.error.message }],
      });
    const { envelope, browser } = checked;
    if (envelope.op !== 'subscribe' || this.seen.has(envelope.id))
      return this.post('events', { batches: [{ sub, ended: 'That is not a feed.' }] });
    this.seen.set(envelope.id, {
      at: envelope.at,
      done: { ok: true, value: null },
      until: Date.now() + REMOTE_TIMES.callAge,
    });
    this.used(browser);
    // A feed is a read like any other: the same mode and folder checks, and the log.
    const topic = envelope.args.topic === undefined ? 'events' : String(envelope.args.topic);
    const no = refusal(`feed/${topic}`, envelope.args, this.trust!.mode, this.host.knownRoots, {
      sessions: this.trust!.sessions === true,
    });
    this.watched(browser, topic, envelope.args.session, !no);
    if (no) return this.post('events', { batches: [{ sub, ended: no }] });
    await this.feeds.start(sub, envelope.args);
  }
  private logged = new Map<string, number>();
  /** Log watching once per 10 minutes per browser and feed (a page subscribes again often). */
  private watched(browser: Browser, topic: string, session: unknown, ok: boolean) {
    const key = `${browser.id}:${topic}:${typeof session === 'string' ? session : ''}`;
    if (ok && Date.now() - (this.logged.get(key) ?? 0) < 600_000) return;
    this.logged.set(key, Date.now());
    if (this.logged.size > 500) this.logged.delete(this.logged.keys().next().value!);
    logActivity(this.host.state, {
      at: Date.now(),
      browser: browser.label,
      op: `feed/${topic}`,
      ok,
      ...(typeof session === 'string' ? { ref: session } : {}),
    });
  }
  /** Note a browser was used (saved at most once a minute). */
  private used(browser: Browser) {
    browser.used = Date.now();
    if (Date.now() - this.savedAt < 60_000) return;
    this.savedAt = Date.now();
    void saveTrust(this.host.state, this.trust!).catch(() => {});
  }
  private prune() {
    const now = Date.now();
    for (const [id, entry] of this.seen)
      if (!entry.running && (entry.until ?? 0) < now && now - entry.at > REMOTE_TIMES.callAge)
        this.seen.delete(id);
    for (const [lookup, p] of this.pairings) if (p.until < now) this.pairings.delete(lookup);
  }

  // Pairing.
  private online() {
    if (this.state !== 'online' || !this.session || !this.trust?.link)
      throw new UserError(
        'This computer is not connected to the server yet.',
        'Check `mypi remote`, then try again in a moment.',
      );
    return this.trust;
  }
  /** One click, for a browser on this computer: an address whose `#` part holds the secret. */
  async pairAddress() {
    const trust = this.online();
    const secret = newPairSecret();
    const lookup = await pairLookup(secret);
    await this.api().post(`links/${trust.link}/pairings`, { session: this.session, lookup });
    this.pairings.set(lookup, { secret, until: Date.now() + REMOTE_TIMES.pairing, tries: 0 });
    return {
      address: `${trust.server}/app/pair#${pairFragment(trust.link!, secret, trust.publicKey)}`,
      until: Date.now() + REMOTE_TIMES.pairing,
    };
  }
  private async onPair(data: Record<string, unknown>) {
    const trust = this.trust!;
    const lookup = String(data.lookup ?? '');
    const key = String(data.key ?? '');
    const pairing = this.pairings.get(lookup);
    const confirm = (body: Record<string, unknown>) =>
      this.api().post(`links/${trust.link}/requests/${lookup}`, { session: this.session, ...body });
    const expected =
      pairing && pairing.until > Date.now()
        ? await browserProof(pairing.secret, lookup, key)
        : null;
    if (!pairing || !expected || !sameProof(expected, String(data.mac ?? ''))) {
      if (pairing && ++pairing.tries >= 3) this.pairings.delete(lookup);
      await confirm({ refused: true }).catch(() => {});
      return;
    }
    this.pairings.delete(lookup);
    await this.trustBrowser(key, String(data.label ?? ''));
    await confirm({
      mac: await computerProof(pairing.secret, lookup, key, trust.publicKey, trust.link!),
    });
  }
  /** A code shown in a browser, typed here: find its request, check it, trust that browser. */
  async accept(input: string) {
    const code = readPairCode(input);
    if (!code) throw new UserError('That is not a pairing code.', 'It looks like XXXX-XXXX-XXXX.');
    const trust = this.online();
    const lookup = await pairLookup(code);
    let request: { key: string; label: string; mac: string };
    try {
      request = await this.api().get(`links/${trust.link}/requests/${lookup}`);
    } catch (error) {
      if (error instanceof TeamError && error.status === 404)
        throw new UserError(
          'No browser is waiting with that code.',
          'Check the code, or make a new one in the browser.',
        );
      throw error;
    }
    const path = `links/${trust.link}/requests/${lookup}`;
    if (!sameProof(await browserProof(code, lookup, request.key), request.mac)) {
      await this.api()
        .post(path, { session: this.session, refused: true })
        .catch(() => {});
      throw new UserError(
        'That pairing does not check out, so it was refused.',
        'Make a new code in the browser.',
      );
    }
    const browser = await this.trustBrowser(request.key, request.label);
    await this.api().post(path, {
      session: this.session,
      mac: await computerProof(code, lookup, request.key, trust.publicKey, trust.link!),
    });
    return { label: browser.label };
  }
  private async trustBrowser(key: string, label: string) {
    const browser = await addBrowser(this.trust!, key, label);
    await saveTrust(this.host.state, this.trust!);
    logActivity(this.host.state, { at: Date.now(), browser: browser.label, op: 'pair', ok: true });
    this.host.emit('remote.paired', { browser: browser.label });
    return browser;
  }

  /** Stopping (a hand-over, idle, `daemon stop`): take no new calls, finish these, then go. */
  private async stop() {
    this.closing = true;
    clearInterval(this.timer);
    const cap = new Promise<void>((resolve) => setTimeout(resolve, 15_000).unref());
    await Promise.race([Promise.allSettled([...this.inflight]), cap]);
    this.feeds.stopAll();
    this.abort?.abort();
  }
}
