#!/usr/bin/env node
// The memory use audit: how many notes a memory holds, how many were ever used, and what the
// recall log says each agent was shown, cited and acted on. Counts only, no note text.
//
//   node evals/memory/audit.mjs --vault DIR
//
// --vault   a folder that holds mypi.sqlite, or that file (default: MYPI_EVAL_VAULT). Give a copy:
//           the file is opened read-only and as it is, so it is never migrated or changed, and a
//           memory that MyPi is writing to would be read without its latest changes.
//
// Prints one JSON result. `recalls` is what MyPi showed unasked. `searches` is what agents found
// by searching (0.27), counted apart so the cited share of unasked recalls keeps its meaning.
// A research run's searches (0.33, session `research:<run id>`) are the agent `research`: a run
// has no transcript to read, so its rows are never `unread`.
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { opt, stamp, vaultFile } from './lib.mjs';

export function audit(vault) {
  const url = pathToFileURL(vaultFile(vault));
  url.searchParams.set('immutable', '1');
  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    const one = (sql) => Number(Object.values(db.prepare(sql).get())[0] ?? 0);
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(recalls)')
        .all()
        .map((row) => row.name),
    );
    // A memory from before 0.26 has no `applied` column.
    const applied = columns.has('applied') ? 'r.applied' : "'[]'";
    const search = "coalesce(json_extract(r.why, '$[0].via'), '') = 'search'";
    const distinct = (column) =>
      one(`SELECT count(DISTINCT j.value) FROM recalls r, json_each(${column}) j`);
    const rows = db
      .prepare(
        `SELECT coalesce(s.agent, CASE WHEN r.session LIKE 'claude:%' THEN 'claude-code'
             WHEN r.session LIKE 'codex:%' THEN 'codex'
             WHEN r.session LIKE 'research:%' THEN 'research' ELSE 'unknown' END) AS agent,
           ${search} AS search, count(*) AS n, sum(json_array_length(r.refs)) AS shown,
           sum(json_array_length(r.cited)) AS cited, sum(json_array_length(${applied})) AS applied,
           sum(s.id IS NULL AND r.session NOT LIKE 'research:%') AS unread
         FROM recalls r LEFT JOIN sessions s ON s.id = r.session GROUP BY 1, 2`,
      )
      .all();
    const agents = new Map();
    for (const row of rows) {
      const use = agents.get(row.agent) ?? {
        agent: row.agent,
        recalls: 0,
        shown: 0,
        cited: 0,
        applied: 0,
        searches: 0,
        found: 0,
        foundCited: 0,
        // Rows whose session transcript MyPi never read; the agent then comes from the session id.
        unread: 0,
      };
      agents.set(row.agent, use);
      use.unread += Number(row.unread);
      if (Number(row.search)) {
        use.searches = Number(row.n);
        use.found = Number(row.shown);
        use.foundCited = Number(row.cited);
      } else {
        use.recalls = Number(row.n);
        use.shown = Number(row.shown);
        use.cited = Number(row.cited);
        use.applied = Number(row.applied);
      }
    }
    const list = [...agents.values()].sort(
      (a, b) => b.recalls + b.searches - (a.recalls + a.searches) || a.agent.localeCompare(b.agent),
    );
    const total = (key) => list.reduce((sum, use) => sum + use[key], 0);
    return {
      meta: { ...stamp(), schema: one('PRAGMA user_version') },
      notes: {
        active: one(`SELECT count(*) FROM items WHERE status IN ('active','pinned')`),
        // Of the active ones: cited or acted on at least once.
        used: one(
          `SELECT count(*) FROM items WHERE status IN ('active','pinned') AND use_count > 0`,
        ),
        // Notes that appear in the recall log as cited, and as acted on.
        cited: distinct('r.cited'),
        applied: distinct(applied),
      },
      recalls: {
        rows: total('recalls'),
        shown: total('shown'),
        cited: total('cited'),
        applied: total('applied'),
      },
      searches: { rows: total('searches'), found: total('found'), cited: total('foundCited') },
      agents: list,
    };
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(audit(opt(process.argv.slice(2), 'vault')), null, 1));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
