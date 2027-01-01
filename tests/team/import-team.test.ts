// The import with a real team sync against the stand-in server (0.40, from its privacy review): nothing of an import
// reaches the server before Keep; after Keep, nothing of a team project's notes reaches the team, and only the notes
// about Ann and her summaries go to her own private space. Made-up data: Ann, Ben, acme/api (the team's from the start)
// and acme/web (the team's, made by Ben after Ann's computer last synced).
import { expect, test } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ImportRun } from '@mypi/memory';
import { fakeLlm } from '../helpers/fake-llm.js';
import { keptWorld } from '../helpers/kept-world.js';
import { git, gitRepo } from '../helpers/tmp.js';

const T = Date.UTC(2026, 2, 10, 9);
const day = 86_400_000;
const SECRET = 'ghp_ReviewFakeToken0123456789';
async function piSession(path: string, id: string, cwd: string, at: number, said: string[]) {
  const lines: unknown[] = [
    { type: 'session', version: 3, id, timestamp: new Date(at).toISOString(), cwd },
  ];
  said.forEach((text, n) =>
    lines.push({
      type: 'message',
      id: `${id}-${n}`,
      parentId: n ? `${id}-${n - 1}` : null,
      timestamp: new Date(at + n * 60_000).toISOString(),
      message: { role: n % 2 ? 'assistant' : 'user', content: text },
    }),
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
const model = () =>
  fakeLlm([
    (_s, user) => {
      if (!user.includes('TRANSCRIPT')) return JSON.stringify({ summary: [], topics: [] });
      const ops: unknown[] = [];
      const add = (kind: string, type: string, text: string, quote: string) =>
        user.includes(quote) && ops.push({ op: 'add', kind, type, text, quote, confidence: 0.9 });
      add(
        'project',
        'fact',
        'APINOTEALPHA staging runs on port 4310.',
        'Staging runs on port 4310',
      );
      add('project', 'fact', 'WEBNOTEBETA releases need the Mac build.', 'needs the Mac build');
      add('profile', 'preference', 'PROFILEGAMMA prefers short answers.', 'I like short answers');
      add('project', 'fact', `SECRETNOTE the token is ${SECRET}`, SECRET);
      const which = user.includes('4310') ? 'api' : user.includes('Mac build') ? 'web' : 'chat';
      return JSON.stringify({ ops, episode: { summary: `SUMMARYDELTA of ${which}` } });
    },
  ]);

test('an import before and after Keep, with team sync running', async () => {
  const w = await keptWorld({ start: 'team' });
  try {
    const ann = await w.computer('ann');
    await w.settle(ann);
    const webRepo = await gitRepo(join(w.dir, 'web'), { 'b.txt': 'b' });
    git(webRepo, 'remote', 'add', 'origin', 'git@github.com:acme/web.git');
    const laptop = join(w.dir, 'old-laptop');
    await piSession(join(laptop, 'a.jsonl'), 'api-1', w.repo, T, [
      `Staging runs on port 4310. TRANSCRIPTEPSILON ${SECRET}`,
      'Ok.',
    ]);
    await piSession(join(laptop, 'b.jsonl'), 'web-1', webRepo, T + day, [
      'The release needs the Mac build before the tag. TRANSCRIPTZETA',
      'Ok.',
    ]);
    await piSession(join(laptop, 'c.jsonl'), 'chat-1', w.repo, T + 2 * day, [
      'Please, I like short answers.',
      'Ok.',
    ]);
    const vault = join(ann.root, 'vault');
    const run = await ImportRun.create(vault, T + 400 * day);
    await run.look([{ path: laptop }], ann.memory.db);
    await run.setState('learning');
    const llm = model();
    while (await run.learnNext(llm, ann.memory));
    await run.organize(llm);
    await w.settle(ann);
    const words = [
      'APINOTEALPHA',
      'WEBNOTEBETA',
      'PROFILEGAMMA',
      'SECRETNOTE',
      'SUMMARYDELTA',
      'TRANSCRIPTEPSILON',
      'TRANSCRIPTZETA',
      SECRET,
    ];
    const where = (project: string) => {
      const p = w.fake.projects.get(project) as { personal?: boolean; name?: string } | undefined;
      return `${p?.personal ? 'personal' : 'TEAM'}:${p?.name ?? project}`;
    };
    const onServer = (word: string) =>
      w.server
        .records()
        .filter((r) => JSON.stringify(r).includes(word))
        .map((r) => `${r.kind}@${where(r.project)}`);
    const outbox = () =>
      (
        ann.memory.db
          .prepare(
            `SELECT o.kind, coalesce(p.name, o.team) AS team, p.personal FROM team_outbox o
             LEFT JOIN team_projects p ON p.id = o.team`,
          )
          .all() as Record<string, unknown>[]
      ).map(
        (r) => `${String(r.kind)}@${Number(r.personal) ? 'personal' : 'TEAM'}:${String(r.team)}`,
      );
    // Before Keep: nothing of it on the server, and nothing waiting to go.
    for (const word of words) expect([word, onServer(word)]).toEqual([word, []]);
    expect(outbox()).toEqual([]);

    // Ben makes acme/web a project of the team now. Ann's computer has not synced since.
    await w.teamProject('web');
    const preview = run.preview(ann.memory.db);
    const all = [...preview.groups.flatMap((g) => g.notes), ...preview.about];
    await run.keep(
      ann.memory,
      {
        notes: all.map(({ id, v }) => ({ id, v })),
        projects: preview.groups.flatMap((g) => (g.project ? [{ id: g.project, v: g.v }] : [])),
      },
      vault,
    );
    const items = () =>
      ann.memory.items
        .list({ limit: 50 })
        .map((i) => [i.text.split(' ')[0], i.share])
        .sort();
    // The note with a secret in it was never learned. The team's projects' notes stay here.
    expect(items()).toEqual([
      ['APINOTEALPHA', 'private'],
      ['PROFILEGAMMA', 'shared'],
      ['WEBNOTEBETA', 'local'],
    ]);
    for (let i = 0; i < 3; i++) await w.settle(ann);
    // After Keep: the note about Ann and her summaries are in her own space, and nothing else is anywhere.
    const gone = Object.fromEntries(words.map((word) => [word, onServer(word)]));
    expect(gone).toEqual({
      APINOTEALPHA: [],
      WEBNOTEBETA: [],
      PROFILEGAMMA: ['note@personal:Me'],
      SECRETNOTE: [],
      SUMMARYDELTA: ['summary@personal:Me', 'summary@personal:Me', 'summary@personal:Me'],
      TRANSCRIPTEPSILON: [],
      TRANSCRIPTZETA: [],
      [SECRET]: [],
    });
    expect(outbox()).toEqual([]);
    for (const word of words) expect([word, w.leaks(word)]).toEqual([word, []]);
    expect(items()).toEqual([
      ['APINOTEALPHA', 'private'],
      ['PROFILEGAMMA', 'shared'],
      ['WEBNOTEBETA', 'local'],
    ]);
    run.close();
  } finally {
    await w.close();
  }
}, 60_000);
