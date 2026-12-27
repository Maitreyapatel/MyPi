// A real browser for tests: the system Chrome, headless, driven over the DevTools protocol with
// Node's own WebSocket (no extra dependency). Tests that need it skip when no Chrome is found.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const CANDIDATES = [
  process.env.MYPI_TEST_CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => !!p);
/** The Chrome to drive, or null (tests then skip). */
export const chromePath = () => CANDIDATES.find((p) => existsSync(p)) ?? null;
/** The system's colour scheme, as a page reads it from `prefers-color-scheme`. */
export type Scheme = 'light' | 'dark';
/** A canned answer that never comes (see `answer`). */
export const HOLD = Symbol('hold');
/** A canned refusal of the service (see `answer`): what happened, and what to do. */
class Refusal {
  constructor(
    readonly message: string,
    readonly fix?: string,
  ) {}
}
export const refuse = (message: string, fix?: string): unknown => new Refusal(message, fix);
export interface Viewport {
  width: number;
  height?: number;
  /** A phone: the page's viewport tag counts, and scrollbars take no room. */
  mobile?: boolean;
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
}
/** One headless Chrome with one page. `scheme` is the system scheme the page sees. */
export async function openChrome(
  options: { width?: number; height?: number; mobile?: boolean; scheme?: Scheme } = {},
) {
  const path = chromePath();
  if (!path) throw new Error('No Chrome on this machine (set MYPI_TEST_CHROME).');
  const profile = mkdtempSync(join(tmpdir(), 'mypi-chrome-'));
  const child: ChildProcess = spawn(
    path,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  // Chrome writes the port it picked to DevToolsActivePort in the profile.
  let port = 0;
  for (let i = 0; i < 200 && !port; i++) {
    await sleep(50);
    try {
      port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    } catch {
      /* not yet */
    }
  }
  if (!port) throw new Error('Chrome did not start.');
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let next = 0;
  const waiting = new Map<number, { resolve: (m: Message) => void }>();
  const listeners: ((m: Message) => void)[] = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (message.id !== undefined) waiting.get(message.id)?.resolve(message);
    for (const listener of listeners) listener(message);
  };
  const send = async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const id = ++next;
    const reply = await new Promise<Message>((resolve) => {
      waiting.set(id, { resolve });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    waiting.delete(id);
    if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
    return reply.result ?? {};
  };
  const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })) as {
    targetId: string;
  };
  const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as {
    sessionId: string;
  };
  const page = (method: string, params: Record<string, unknown> = {}) =>
    send(method, params, sessionId);
  const errors: string[] = [];
  const console: string[] = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown')
      errors.push(JSON.stringify((m.params as { exceptionDetails: unknown }).exceptionDetails));
    if (m.method === 'Runtime.consoleAPICalled') {
      const p = m.params as { type: string; args: { value?: unknown; description?: string }[] };
      const line = `${p.type}: ${p.args.map((a) => String(a.value ?? a.description ?? '')).join(' ')}`;
      console.push(line);
      if (p.type === 'error') errors.push(line);
    }
    if (m.method === 'Log.entryAdded') {
      const entry = (m.params as { entry: { level: string; text: string; url?: string } }).entry;
      if (entry.level === 'error') errors.push(`${entry.text} ${entry.url ?? ''}`);
    }
  });
  // Canned answers (0.32): routes of the page's API answered from here, as a state of the service
  // the test cannot make. HOLD keeps the request waiting, as a slow route does.
  let canned: Record<string, unknown> = {};
  // What the page sent to the routes answered so, in order.
  const asked: { route: string; body: unknown }[] = [];
  listeners.push((m) => {
    if (m.sessionId !== sessionId || m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params as {
      requestId: string;
      request: { url: string; postData?: string };
    };
    const route = new URL(request.url).pathname.replace(/^\/api\//, '');
    const answer = canned[route];
    if (answer !== undefined) {
      let body: unknown = request.postData ?? null;
      try {
        body = JSON.parse(String(body));
      } catch {
        /* not JSON */
      }
      asked.push({ route, body });
    }
    if (answer === HOLD) return;
    void (
      answer === undefined
        ? page('Fetch.continueRequest', { requestId })
        : page('Fetch.fulfillRequest', {
            requestId,
            responseCode: answer instanceof Refusal ? 400 : 200,
            responseHeaders: [{ name: 'content-type', value: 'application/json' }],
            body: Buffer.from(
              JSON.stringify(
                answer instanceof Refusal
                  ? { error: { message: answer.message, fix: answer.fix } }
                  : answer,
              ),
            ).toString('base64'),
          })
    ).catch(() => {});
  });
  await page('Page.enable');
  await page('Runtime.enable');
  await page('Log.enable');
  await page('Network.enable');
  const resize = (to: Viewport) =>
    page('Emulation.setDeviceMetricsOverride', {
      width: to.width,
      height: to.height ?? 800,
      deviceScaleFactor: 1,
      mobile: !!to.mobile,
    });
  const setScheme = (scheme: Scheme) =>
    page('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: scheme }],
    });
  if (options.width) await resize({ ...options, width: options.width });
  if (options.scheme) await setScheme(options.scheme);
  /** Evaluate an expression in the page (awaiting promises); returns its JSON value. */
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const result = (await page('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as {
      result: { value?: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
      );
    return result.result.value as T;
  };
  /**
   * The page has drawn what it was told last. Until then the page before is still there, and what a test waits
   * for may stand on that one too.
   */
  const drawn = () =>
    evaluate(`new Promise((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done)));
      setTimeout(done, 1000);
    })`);
  return {
    errors,
    console,
    asked,
    /** Go to an address. One that differs only after `#` does not load by itself: see `drawn`. */
    async goto(url: string) {
      const { loaderId } = await page('Page.navigate', { url });
      if (!loaderId) await drawn();
    },
    /** Go to another page of the app (`#/people`), as a link there does. */
    async go(hash: string) {
      await evaluate(`void (location.hash = ${JSON.stringify(hash)})`);
      await drawn();
    },
    /** Load the page again (an address that differs only after `#` does not load by itself). */
    async reload() {
      await page('Page.reload');
    },
    /** Change the system scheme the open page sees; it stays until changed again. */
    async setScheme(scheme: Scheme) {
      await setScheme(scheme);
    },
    /** Change the window's size, or switch between a desktop and a phone, on the open page. */
    async resize(to: Viewport) {
      await resize(to);
    },
    evaluate,
    /** Wait until `expression` is truthy in the page, and return its value. */
    async waitFor<T = unknown>(expression: string, ms = 15_000): Promise<T> {
      const until = Date.now() + ms;
      let last: unknown;
      for (;;) {
        try {
          last = await evaluate<T>(expression);
          if (last) return last as T;
        } catch (error) {
          last = error;
        }
        if (Date.now() > until)
          throw new Error(
            `timed out waiting for ${expression} (last: ${String(last)}; errors: ${errors.join(' | ')})`,
          );
        await sleep(20);
      }
    },
    /**
     * Answer these routes (`research/goals`) with this JSON from now on, instead of the service;
     * HOLD never answers, and `refuse` answers with an error. With none, the service answers every route again.
     */
    async answer(answers: Record<string, unknown>) {
      canned = answers;
      const routes = Object.keys(answers);
      if (!routes.length) await page('Fetch.disable');
      else
        await page('Fetch.enable', {
          patterns: routes.map((route) => ({
            urlPattern: `*/api/${route}`,
            requestStage: 'Request',
          })),
        });
    },
    /** Put a cookie in the browser (a signed-in session). */
    async cookie(url: string, name: string, value: string) {
      await page('Network.setCookie', { url, name, value, httpOnly: true, sameSite: 'Lax' });
    },
    /** A PNG of what shows, or of the whole page (`full`, up to 6000 px tall). */
    async screenshot(full = false): Promise<Buffer> {
      let clip: Record<string, number> | undefined;
      if (full) {
        const { cssContentSize } = (await page('Page.getLayoutMetrics')) as {
          cssContentSize: { width: number; height: number };
        };
        const height = Math.min(cssContentSize.height, 6000);
        clip = { x: 0, y: 0, width: cssContentSize.width, height, scale: 1 };
      }
      const { data } = (await page('Page.captureScreenshot', {
        format: 'png',
        ...(clip ? { clip, captureBeyondViewport: true } : {}),
      })) as { data: string };
      return Buffer.from(data, 'base64');
    },
    async close() {
      try {
        ws.close();
      } catch {
        /* closed */
      }
      child.kill('SIGKILL');
      await sleep(200);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
export type Chrome = Awaited<ReturnType<typeof openChrome>>;
