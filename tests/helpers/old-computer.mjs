// One of a person's computers on an older MyPi: the released code itself, unpacked from its archive,
// syncing with the stand-in server. It runs in a process of its own, with nothing of this checkout.
//   node old-computer.mjs APP_FOLDER FOLDER SERVER TOKEN STEPS
// STEPS is a JSON list: "sync" (pull and push), or {"about": "text"} (save a note about the person).
// It prints one line of JSON: the state of its sync, its log, the notes about the person, and the
// records of kind `agent` it holds.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [app, folder, server, token, steps] = process.argv.slice(2);
const load = (name) =>
  import(pathToFileURL(join(app, 'node_modules', '@mypi', name, 'dist', 'index.js')).href);
const { Memory } = await load('memory');
const { saveToken, teamPlugin, writeLink } = await load('team');
mkdirSync(join(folder, 'vault'), { recursive: true });
const memory = Memory.open({ vault: join(folder, 'vault'), sessions: join(folder, 'sessions') });
memory.updateSettings({ teamPublishDelay: 0 });
const me = await (
  await fetch(`${server}/v1/me`, { headers: { authorization: `Bearer ${token}` } })
).json();
await writeLink(join(folder, 'state'), { server, team: 'Acme', user: me.user, joined: 0 });
await saveToken(join(folder, 'config'), server, token);
const log = [];
const routes = new Map([
  ['/memory/feedback', () => ({})],
  ['/session/start', () => ({})],
]);
const sync = await teamPlugin({
  memory,
  routes,
  state: join(folder, 'state'),
  config: join(folder, 'config'),
  log: (line) => log.push(line),
  emit: () => {},
  addAlive: () => {},
  on: () => {},
});
await sync.ready;
for (const step of JSON.parse(steps)) {
  if (step.about)
    memory.items.add(
      { kind: 'profile', type: 'preference', project: null, text: step.about, source: 'user' },
      'user',
    );
  else await sync.sync();
}
const answer = {
  state: sync.state,
  error: sync.error,
  log,
  waiting: sync.pending().count,
  about: memory.items.list({ kind: 'profile', limit: 50 }).map((note) => note.text),
  agent: memory.db
    .prepare(
      "SELECT uid, deleted, data, version FROM team_records WHERE kind = 'agent' ORDER BY uid",
    )
    .all()
    .map((row) => ({ ...row, data: JSON.parse(row.data) })),
};
sync.stop();
memory.close();
process.stdout.write(`${JSON.stringify(answer)}\n`);
process.exit(0);
