// The app as MyPi Cloud shows a paired computer in a browser: the same pages with a host that offers
// only what that computer lets a browser do (`offeredOps`). The answers are canned.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { offeredOps } from '@mypi/remote';
import { ROOT } from './cli.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};
const MAIN = `import { mountMyPi } from ${JSON.stringify(join(ROOT, 'apps/web/src/app.tsx'))};
import { ApiError } from ${JSON.stringify(join(ROOT, 'apps/web/src/api.ts'))};
const start = async () => {
  const offered = new Set(await (await fetch('/offered')).json());
  mountMyPi(
    document.getElementById('root')!,
    {
      kind: 'remote',
      computer: 'desk',
      start: async () => true,
      async call(route, body) {
        const answer = await fetch('/call/' + route, { method: 'POST', body: JSON.stringify(body) });
        const value = await answer.json();
        if (!answer.ok) throw new ApiError(value.message);
        return value;
      },
      events: (_since, _onEvent, onState) => (onState(true), () => {}),
      can: (route) => offered.has(route),
      canSet: () => false,
      storageKey: (name) => 'paired.' + name,
    },
    { frame: { brand: { label: 'MyPi Cloud', href: '/app' }, team: '/app#/teams', docs: '/docs' } },
  );
};
void start();
`;
export async function pairedPage(dir: string) {
  const source = join(dir, 'paired-src');
  const out = join(dir, 'paired');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'main.tsx'), MAIN);
  await writeFile(
    join(source, 'index.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="color-scheme" content="light dark" /><link rel="icon" href="data:," /><title>MyPi</title></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>`,
  );
  // The app's own bundler and React, from where the app has them.
  const from = createRequire(join(ROOT, 'apps', 'web', 'package.json'));
  const vite = (await import(pathToFileURL(from.resolve('vite')).href)) as {
    build(options: object): Promise<unknown>;
  };
  await vite.build({
    configFile: false,
    root: source,
    logLevel: 'error',
    resolve: { alias: { react: join(from.resolve('react/package.json'), '..') } },
    build: { outDir: out, emptyOutDir: true, assetsInlineLimit: 0, minify: false },
  });
  let answers: Record<string, unknown> = {};
  let offered: string[] = [];
  const asked: { route: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    const send = (status: number, value: unknown) =>
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify(value ?? null));
    if (path === '/offered') return send(200, offered);
    if (path.startsWith('/call/')) {
      const route = path.slice('/call/'.length);
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part as Buffer);
      asked.push({ route, body: JSON.parse(Buffer.concat(parts).toString() || '{}') });
      if (!offered.includes(route))
        return send(403, { message: 'Only the person at this computer can do that.' });
      return route in answers ? send(200, answers[route]) : send(404, { message: 'Not canned.' });
    }
    const file = await readFile(join(out, path === '/' ? 'index.html' : path)).catch(() => null);
    if (!file) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? TYPES['.html']! }).end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    base: `http://127.0.0.1:${port}`,
    asked,
    /** What this computer offers a browser in a mode, and what it answers. */
    set(mode: 'view' | 'full', canned: Record<string, unknown>) {
      offered = offeredOps(mode);
      answers = canned;
      asked.length = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
