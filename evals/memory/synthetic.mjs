#!/usr/bin/env node
// A small made-up memory, for trying the eval tools and for their test. Nothing in it is real:
// a project called orchard, seven notes, four sessions in three agents, and a recall log with
// unasked recalls, searches and one research run's search. One session has a real file, for the
// learning replay to read.
//
//   node evals/memory/synthetic.mjs DIR      (DIR must not hold a memory yet)
//   node evals/memory/run.mjs --vault DIR --end 2026-01-31T00:00:00Z
//   node evals/memory/audit.mjs --vault DIR
//
// Every time in it is fixed, so the tools give the same numbers on every run. END is the end of
// its period: one message and one note come after it, and one session is 40 days before it.
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadMyPi, localEmbedder } from './lib.mjs';

export const END = '2026-01-31T00:00:00.000Z';
const DAY = 86_400_000;
const MINUTE = 60_000;
const PROJECT = 'synthetic:orchard';
/** key: kind, type, text, days before END it was learned, times used, status. */
const NOTES = {
  pnpm: ['project', 'convention', 'Use pnpm, never npm, in the orchard repository.', 30, 1],
  pears: [
    'project',
    'command',
    'Run the pear integration suite with `pnpm test:pears` before a release.',
    30,
    1,
  ],
  batches: [
    'project',
    'lesson',
    'The pear importer times out above 500 rows; send batches of 200.',
    20,
    1,
  ],
  cents: ['project', 'fact', 'Prices are kept in cents in `src/prices.ts`.', 20, 2],
  // Learned two days before END: messages typed earlier must not get it.
  region: ['project', 'lesson', 'The apple importer needs the region code in upper case.', 2, 0],
  tradeoffs: ['profile', 'preference', 'Explain the trade-offs before changing code.', 30, 0],
  port: ['project', 'fact', 'The orchard API ran on port 8080 before the move.', 30, 0, 'retired'],
};
/** What the person said in the session the learning replay reads; its file is written below. */
const SAID =
  'how do I run the pear integration suite before the release? The suite needs the orchard database on port 5433.';
/** session: agent, then [days before END, minutes later, message]. */
const SESSIONS = {
  'orchard-0': ['pi', [[40, 0, 'set up the orchard repository and install its packages']]],
  'orchard-1': [
    'pi',
    [
      [5, 0, SAID],
      [5, 1, 'thanks'],
      // Asked three days before the note about it was learned.
      [5, 2, 'what does the apple importer need for the region code?'],
    ],
  ],
  'claude:orchard-2': [
    'claude-code',
    [
      [3, 0, 'the pear importer times out on the big file, what batch size should I send?'],
      [3, 1, 'yes do it'],
      // After END, and after the note was learned.
      [-1, 0, 'what does the apple importer need for the region code?'],
    ],
  ],
  'codex:orchard-3': ['codex', [[1, 0, 'where are prices kept, and in which unit?']]],
};
/** session, days before END, minutes later, notes shown, cited, acted on, was it a search. */
const RECALLS = [
  ['orchard-0', 40, 0, ['pnpm'], ['pnpm'], [], false],
  ['orchard-1', 5, 0, ['pears', 'pnpm'], ['pears'], [], false],
  ['claude:orchard-2', 3, 0, ['batches', 'pnpm', 'tradeoffs'], [], ['batches'], false],
  ['claude:orchard-2', 3, 2, ['batches', 'cents'], ['cents'], [], true],
  ['codex:orchard-3', 1, 1, ['cents'], ['cents'], [], true],
  // Sessions MyPi never read: a made-up id from before 0.27, and one that names no agent.
  ['codex:mcp-4242', 2, 0, ['pnpm'], [], [], false],
  ['stray-session', 6, 0, ['pnpm', 'tradeoffs'], [], [], false],
  // A research run's search (0.33): no session is behind it, and its agent is `research`.
  ['research:orchard-run', 4, 0, ['batches', 'pears'], ['batches'], [], true],
];

/**
 * Write the memory into `dir`. `deps` lets a test bring MyPi's code (`lib`) and a search model
 * (`embedder`, or null for none). Returns the note ids by key and the end of the period.
 */
export async function buildSynthetic(dir, deps = {}) {
  const lib = deps.lib ?? (await loadMyPi());
  const vault = resolve(dir);
  if (existsSync(join(vault, 'mypi.sqlite')))
    throw new Error(`${vault} already holds a memory. Give a new folder.`);
  const sessions = join(vault, 'sessions');
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const end = Date.parse(END);
  const own = deps.embedder === undefined ? await localEmbedder(lib) : undefined;
  const embedder = own ?? deps.embedder ?? undefined;
  const memory = lib.memory.Memory.open({ vault, sessions, embedder });
  try {
    const { db } = memory;
    lib.memory.upsertProject(db, { id: PROJECT, name: 'orchard', root: null, remote: null }, end);
    const ids = {};
    for (const [key, [kind, type, text, days, used, status]] of Object.entries(NOTES)) {
      const project = kind === 'project' ? PROJECT : null;
      const item = memory.items.add(
        { kind, type, project, text, source: 'synthetic' },
        'synthetic',
      );
      db.prepare(
        'UPDATE items SET created = ?, updated = ?, use_count = ?, status = ? WHERE id = ?',
      ).run(end - days * DAY, end - days * DAY, used, status ?? 'active', item.id);
      ids[key] = item.id;
    }
    // One real session file, in Pi's own format, for `run.mjs --learning` to read.
    const at = (days, minutes) => end - days * DAY + minutes * MINUTE;
    const iso = (days, minutes) => new Date(at(days, minutes)).toISOString();
    const file = join(sessions, `${iso(5, 0).replace(/[:.]/g, '-')}_orchard-1.jsonl`);
    const message = (id, minutes, role, content) => ({
      type: 'message',
      id,
      parentId: null,
      timestamp: iso(5, minutes),
      message: { role, content, ...(role === 'assistant' ? { stopReason: 'stop' } : {}) },
    });
    const lines = [
      { type: 'session', version: 3, id: 'orchard-1', timestamp: iso(5, 0), cwd: '/work/orchard' },
      message('u0', 0, 'user', SAID),
      message('a0', 0, 'assistant', [{ type: 'text', text: 'Run pnpm test:pears.' }]),
      message('u1', 1, 'user', 'thanks'),
      message('u2', 2, 'user', SESSIONS['orchard-1'][1][2][2]),
    ];
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    for (const [id, [agent, messages]] of Object.entries(SESSIONS)) {
      const path = id === 'orchard-1' ? file : join(sessions, `${id.replace(':', '-')}.jsonl`);
      db.prepare(
        `INSERT INTO sessions(id, file, project, cwd, indexed_offset, started, last_activity, agent)
         VALUES (?, ?, ?, '/work/orchard', ?, ?, ?, ?)`,
      ).run(
        id,
        path,
        PROJECT,
        id === 'orchard-1' ? statSync(file).size : 0,
        at(messages[0][0], messages[0][1]),
        at(messages.at(-1)[0], messages.at(-1)[1]),
        agent,
      );
      messages.forEach(([days, minutes, text], i) =>
        db
          .prepare('INSERT INTO archive(session, entry, role, at, text) VALUES (?, ?, ?, ?, ?)')
          .run(id, `u${i}`, 'user', at(days, minutes), text),
      );
    }
    const refs = (keys) => JSON.stringify(keys.map((key) => `m:${ids[key]}`));
    for (const [session, days, minutes, shown, cited, applied, search] of RECALLS)
      db.prepare(
        'INSERT INTO recalls(session, at, refs, tokens, cited, applied, why) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        session,
        at(days, minutes),
        refs(shown),
        40 * shown.length,
        refs(cited),
        refs(applied),
        JSON.stringify(
          shown.map((key) => ({ ref: `m:${ids[key]}`, via: search ? 'search' : 'match' })),
        ),
      );
    await memory.embedPending(100);
    return { end: END, ids };
  } finally {
    memory.close();
    await own?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (!process.argv[2]) throw new Error('Give a new folder: node synthetic.mjs DIR');
    const made = await buildSynthetic(process.argv[2]);
    console.log(
      `Wrote a made-up memory to ${resolve(process.argv[2])}. Its period ends ${made.end}.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
