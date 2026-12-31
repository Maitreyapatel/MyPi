import { getMeta, migrate, schemaProblem, setMeta, transaction } from '@mypi/shared';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Db = DatabaseSync;
export type Row = Record<string, unknown>;

const SCHEMA = [
  `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT, remote TEXT,
     legacy_ids TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL, last_seen INTEGER NOT NULL)`,
  `CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL CHECK(kind IN ('profile','project')),
     type TEXT NOT NULL CHECK(type IN ('preference','convention','decision','lesson','fact','command')),
     project TEXT, text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 600), quote TEXT,
     source TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','pinned','retired','superseded')),
     superseded_by INTEGER, confidence REAL NOT NULL DEFAULT 0.7 CHECK(confidence BETWEEN 0 AND 1),
     created INTEGER NOT NULL, updated INTEGER NOT NULL, last_used INTEGER,
     use_count INTEGER NOT NULL DEFAULT 0, injected INTEGER NOT NULL DEFAULT 0,
     helpful INTEGER NOT NULL DEFAULT 0, unhelpful INTEGER NOT NULL DEFAULT 0,
     CHECK((kind = 'profile') = (project IS NULL)))`,
  `CREATE INDEX items_scope ON items(status, kind, project)`,
  `CREATE UNIQUE INDEX items_import ON items(source) WHERE source LIKE 'import:%'`,
  `CREATE VIRTUAL TABLE items_fts USING fts5(text, content='items', content_rowid='id', tokenize='porter unicode61')`,
  `CREATE TRIGGER items_ai AFTER INSERT ON items BEGIN
     INSERT INTO items_fts(rowid, text) VALUES (new.id, new.text); END`,
  `CREATE TRIGGER items_ad AFTER DELETE ON items BEGIN
     INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.id, old.text); END`,
  `CREATE TRIGGER items_au AFTER UPDATE OF text ON items BEGIN
     INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.id, old.text);
     INSERT INTO items_fts(rowid, text) VALUES (new.id, new.text); END`,
  `CREATE TABLE vectors(owner TEXT NOT NULL CHECK(owner IN ('item','episode')), id INTEGER NOT NULL,
     model TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY(owner, id))`,
  `CREATE TABLE episodes(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, session TEXT NOT NULL,
     source TEXT NOT NULL CHECK(source IN ('compaction','extract','research','import')),
     started INTEGER, ended INTEGER, goal TEXT, summary TEXT NOT NULL,
     decisions TEXT NOT NULL DEFAULT '[]', open_threads TEXT NOT NULL DEFAULT '[]', next_step TEXT,
     UNIQUE(session, source, ended))`,
  `CREATE VIRTUAL TABLE episodes_fts USING fts5(goal, summary, next_step, content='episodes', content_rowid='id', tokenize='porter unicode61')`,
  `CREATE TRIGGER episodes_ai AFTER INSERT ON episodes BEGIN
     INSERT INTO episodes_fts(rowid, goal, summary, next_step) VALUES (new.id, new.goal, new.summary, new.next_step); END`,
  `CREATE TRIGGER episodes_ad AFTER DELETE ON episodes BEGIN
     INSERT INTO episodes_fts(episodes_fts, rowid, goal, summary, next_step) VALUES ('delete', old.id, old.goal, old.summary, old.next_step); END`,
  `CREATE TABLE journal(id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL, at INTEGER NOT NULL,
     op TEXT NOT NULL, item INTEGER NOT NULL, before TEXT, after TEXT, cause TEXT NOT NULL,
     undone INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX journal_batch ON journal(batch)`,
  `CREATE TABLE sessions(id TEXT PRIMARY KEY, file TEXT NOT NULL, project TEXT, cwd TEXT,
     indexed_offset INTEGER NOT NULL DEFAULT 0, extracted_entry TEXT, extracted_at INTEGER,
     started INTEGER, last_activity INTEGER, paused INTEGER NOT NULL DEFAULT 0,
     forgotten INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE archive(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, entry TEXT NOT NULL,
     role TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE(session, entry))`,
  `CREATE VIRTUAL TABLE archive_fts USING fts5(text, content='archive', content_rowid='id', tokenize='porter unicode61')`,
  `CREATE TRIGGER archive_ai AFTER INSERT ON archive BEGIN
     INSERT INTO archive_fts(rowid, text) VALUES (new.id, new.text); END`,
  `CREATE TRIGGER archive_ad AFTER DELETE ON archive BEGIN
     INSERT INTO archive_fts(archive_fts, rowid, text) VALUES ('delete', old.id, old.text); END`,
  `CREATE TABLE recalls(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, at INTEGER NOT NULL,
     refs TEXT NOT NULL, tokens INTEGER NOT NULL, cited TEXT NOT NULL DEFAULT '[]')`,
  `CREATE TABLE budget(day TEXT NOT NULL, purpose TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
     input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
     PRIMARY KEY(day, purpose))`,
  `CREATE TABLE jobs(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL UNIQUE,
     payload TEXT NOT NULL, run_after INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
  `CREATE TABLE tasks(id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT, repo TEXT NOT NULL,
     spec_path TEXT NOT NULL, spec_hash TEXT NOT NULL, spec TEXT NOT NULL,
     mode TEXT NOT NULL CHECK(mode IN ('loop','investigate')),
     state TEXT NOT NULL, isolation TEXT NOT NULL, worktree TEXT, branch TEXT, base_commit TEXT,
     best_commit TEXT, direction TEXT, baseline REAL, best REAL, best_runs TEXT,
     experiments INTEGER NOT NULL DEFAULT 0, kept INTEGER NOT NULL DEFAULT 0,
     tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
     cost REAL NOT NULL DEFAULT 0, stop_requested INTEGER NOT NULL DEFAULT 0, resume_at INTEGER,
     stop_reason TEXT, error TEXT, pid INTEGER, created INTEGER NOT NULL, started INTEGER, ended INTEGER)`,
  `CREATE TABLE experiments(task TEXT NOT NULL, n INTEGER NOT NULL, status TEXT NOT NULL,
     hypothesis TEXT, summary TEXT, metric REAL, runs TEXT NOT NULL DEFAULT '[]', delta REAL,
     commit_sha TEXT, patch_path TEXT, log_path TEXT, tokens_in INTEGER, tokens_out INTEGER, cost REAL,
     started INTEGER NOT NULL, duration_ms INTEGER, note TEXT, PRIMARY KEY(task, n))`,
];
/** v0.6: research teams (lanes, agents, events, notes, questions, ideas, findings). Additive only. */
const RESEARCH_TEAMS = [
  `ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'optimize'`,
  `UPDATE tasks SET kind = 'explore' WHERE mode = 'investigate'`,
  `ALTER TABLE tasks ADD COLUMN autonomy TEXT NOT NULL DEFAULT 'auto'`,
  `ALTER TABLE tasks ADD COLUMN host TEXT NOT NULL DEFAULT 'local'`,
  `ALTER TABLE tasks ADD COLUMN lanes TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE tasks ADD COLUMN lanes_target INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE tasks ADD COLUMN lanes_busy INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE tasks ADD COLUMN heartbeat INTEGER`,
  `ALTER TABLE tasks ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE tasks ADD COLUMN pause_requested INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE tasks ADD COLUMN focus TEXT`,
  `ALTER TABLE tasks ADD COLUMN notebook TEXT`,
  `ALTER TABLE tasks ADD COLUMN lead INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE tasks ADD COLUMN lead_state TEXT NOT NULL DEFAULT '{}'`,
  `ALTER TABLE tasks ADD COLUMN budget_extra TEXT NOT NULL DEFAULT '{}'`,
  `UPDATE tasks SET lanes = json_array(json_object('k', 1, 'path', worktree)) WHERE worktree IS NOT NULL`,
  `ALTER TABLE experiments ADD COLUMN lane INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE experiments ADD COLUMN node INTEGER`,
  `ALTER TABLE experiments ADD COLUMN agent TEXT`,
  `ALTER TABLE experiments ADD COLUMN base_commit TEXT`,
  `ALTER TABLE experiments ADD COLUMN ideas TEXT NOT NULL DEFAULT '[]'`,
  `UPDATE experiments SET status = 'cancelled', note = 'interrupted by an upgrade' WHERE status = 'running'`,
  `CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT, type TEXT NOT NULL,
     at INTEGER NOT NULL, data TEXT NOT NULL)`,
  `CREATE INDEX events_task ON events(task, seq)`,
  `CREATE TABLE agents(id TEXT PRIMARY KEY, task TEXT NOT NULL, role TEXT NOT NULL,
     lane INTEGER, node INTEGER, experiment INTEGER, host TEXT NOT NULL DEFAULT 'local',
     state TEXT NOT NULL, activity TEXT, session_path TEXT,
     tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
     stop_requested INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL, updated INTEGER NOT NULL, ended INTEGER)`,
  `CREATE INDEX agents_task ON agents(task, ended)`,
  `CREATE INDEX agents_updated ON agents(updated)`,
  `CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, target TEXT NOT NULL,
     text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000), author TEXT NOT NULL,
     sticky INTEGER NOT NULL DEFAULT 1, delivered INTEGER, retired INTEGER, created INTEGER NOT NULL)`,
  `CREATE INDEX notes_task ON notes(task, delivered)`,
  `CREATE TABLE questions(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, agent TEXT, node INTEGER,
     asked_by TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'question',
     text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000), options TEXT NOT NULL DEFAULT '[]',
     default_answer TEXT, blocking INTEGER NOT NULL DEFAULT 0, deadline INTEGER,
     status TEXT NOT NULL DEFAULT 'open', answer TEXT, answered_by TEXT, answered_via TEXT,
     delivered INTEGER, reminded INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, answered_at INTEGER)`,
  `CREATE INDEX questions_open ON questions(status, task)`,
  `CREATE TABLE nodes(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, parent INTEGER,
     kind TEXT NOT NULL DEFAULT 'optimize', title TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'queued', priority INTEGER NOT NULL DEFAULT 2,
     max_agents INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL,
     experiments INTEGER NOT NULL DEFAULT 0, kept INTEGER NOT NULL DEFAULT 0, best_delta REAL,
     failures INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0, summary TEXT,
     created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE INDEX nodes_task ON nodes(task, status, priority)`,
  `CREATE TABLE findings(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, node INTEGER, agent TEXT,
     text TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]', confidence TEXT,
     status TEXT NOT NULL DEFAULT 'active', merged_into INTEGER, created INTEGER NOT NULL)`,
  `CREATE INDEX findings_task ON findings(task, status)`,
];
/** v0.7: memory map (topics per profile/project, curated summaries). */
const MEMORY_MAP = [
  `CREATE TABLE topics(id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL,
     name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80), summary TEXT NOT NULL DEFAULT '',
     cites TEXT NOT NULL DEFAULT '[]', position INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0,
     merged_into INTEGER, archived INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE INDEX topics_scope ON topics(scope, archived, position)`,
  `ALTER TABLE items ADD COLUMN topic INTEGER`,
  `ALTER TABLE items ADD COLUMN topic_by TEXT`,
  `CREATE INDEX items_topic ON items(topic)`,
  `CREATE TABLE curation(scope TEXT PRIMARY KEY, summary TEXT NOT NULL DEFAULT '[]', digest TEXT,
     curated_at INTEGER, full_at INTEGER, batch TEXT, error TEXT)`,
];
/** v0.7: research rigor (calibration, confirmation, review, playbook, failure classes, digests). */
const RESEARCH_RIGOR = [
  `ALTER TABLE tasks ADD COLUMN calibration TEXT`,
  `ALTER TABLE tasks ADD COLUMN confirmation TEXT`,
  `ALTER TABLE tasks ADD COLUMN review TEXT`,
  `ALTER TABLE tasks ADD COLUMN digest_state TEXT NOT NULL DEFAULT '{}'`,
  `ALTER TABLE experiments ADD COLUMN model TEXT`,
  `ALTER TABLE experiments ADD COLUMN failure TEXT`,
  `ALTER TABLE agents ADD COLUMN model TEXT`,
  `ALTER TABLE nodes ADD COLUMN owner_at INTEGER`,
  `CREATE TABLE playbook(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, section TEXT NOT NULL,
     text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 400), source TEXT NOT NULL, refs TEXT NOT NULL DEFAULT '[]',
     retired INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE INDEX playbook_task ON playbook(task, retired, section)`,
];
/** v0.7: chats with the assistant and the lead, and the actions they took or proposed. */
const ASSISTANT = [
  `CREATE TABLE chats(id TEXT PRIMARY KEY, scope TEXT NOT NULL, ref TEXT, title TEXT NOT NULL,
     session_path TEXT, state TEXT NOT NULL DEFAULT 'idle', seen_seq INTEGER NOT NULL DEFAULT 0,
     turns INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL, updated INTEGER NOT NULL, archived INTEGER)`,
  `CREATE INDEX chats_recent ON chats(scope, archived, updated)`,
  `CREATE TABLE actions(id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT, turn INTEGER, at INTEGER NOT NULL,
     kind TEXT NOT NULL, summary TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', undo TEXT,
     status TEXT NOT NULL, decided INTEGER)`,
  `CREATE INDEX actions_chat ON actions(chat, turn)`,
];
/** v0.9: team projects. Notes get a stable uid, an author and a sharing state; records mirror the server. */
const TEAM = [
  `ALTER TABLE items ADD COLUMN uid TEXT`,
  `UPDATE items SET uid = 'n_' || lower(hex(randomblob(8)))`,
  `CREATE UNIQUE INDEX items_uid ON items(uid)`,
  `CREATE TRIGGER items_uid AFTER INSERT ON items WHEN new.uid IS NULL BEGIN
     UPDATE items SET uid = 'n_' || lower(hex(randomblob(8))) WHERE id = new.id; END`,
  `ALTER TABLE items ADD COLUMN author TEXT`,
  `ALTER TABLE items ADD COLUMN share TEXT NOT NULL DEFAULT 'local'`,
  `ALTER TABLE items ADD COLUMN held INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE items ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE items ADD COLUMN votes INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE team_projects(id TEXT PRIMARY KEY, project TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     remote TEXT NOT NULL, role TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, joined INTEGER NOT NULL)`,
  `CREATE TABLE team_users(id TEXT PRIMARY KEY, name TEXT NOT NULL)`,
  `CREATE TABLE team_records(kind TEXT NOT NULL, uid TEXT NOT NULL, team TEXT NOT NULL, author TEXT NOT NULL,
     updated_by TEXT NOT NULL, version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL,
     seq INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(kind, uid))`,
  `CREATE INDEX team_records_team ON team_records(team, kind)`,
  `CREATE TABLE team_outbox(kind TEXT NOT NULL, uid TEXT NOT NULL, team TEXT NOT NULL, op TEXT NOT NULL,
     base TEXT, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(kind, uid))`,
  `ALTER TABLE tasks ADD COLUMN private INTEGER NOT NULL DEFAULT 0`,
];
/** v0.10: one folder, one project. An old project points at the one its notes moved into. */
const PROJECTS = [
  `ALTER TABLE projects ADD COLUMN merged_into TEXT`,
  `ALTER TABLE projects ADD COLUMN label TEXT`,
];
/** v0.12: drop what nothing uses any more (the jobs table, legacy ids, pre-0.7 run drafts). */
const PRUNE = [
  `DROP TABLE IF EXISTS jobs`,
  `ALTER TABLE projects DROP COLUMN legacy_ids`,
  ...['experiments', 'agents', 'notes', 'questions', 'nodes', 'findings', 'events', 'playbook'].map(
    (table) => `DELETE FROM ${table} WHERE task IN (SELECT id FROM tasks WHERE kind = 'draft')`,
  ),
  `DELETE FROM tasks WHERE kind = 'draft'`,
];
/** v0.12: sessions of other agents (Claude Code, Codex), learned in windows by byte offset. */
const AGENTS = [
  `ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'pi'`,
  `ALTER TABLE sessions ADD COLUMN extracted_offset INTEGER`,
  `CREATE INDEX sessions_agent ON sessions(agent, last_activity)`,
  `CREATE INDEX sessions_file ON sessions(file)`,
];
/** v0.13: every metric run of a research run (noise, rechecks, per-item results). */
const MEASUREMENTS = [
  `CREATE TABLE measurements(id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, at INTEGER NOT NULL,
     kind TEXT NOT NULL, commit_sha TEXT, experiment INTEGER, value REAL, ms INTEGER, error TEXT,
     items TEXT, notes TEXT)`,
  `CREATE INDEX measurements_task ON measurements(task, kind)`,
  `ALTER TABLE tasks ADD COLUMN noise TEXT`,
];
/** v0.13: "Check again" on a finished run (a request the worker picks up, kept across restarts). */
const CONFIRM_AGAIN = [`ALTER TABLE tasks ADD COLUMN confirm_request TEXT`];
/** v0.13: why each recalled note came (shown in Memories → History → Last recall). */
const RECALL_WHY = [`ALTER TABLE recalls ADD COLUMN why TEXT`];
/** v0.13: notes that may need a look (a possible conflict, or long unused); never changes them. */
const REVIEW = [`ALTER TABLE items ADD COLUMN review TEXT`];
/** v0.14: a repository can sync to your private workspace (`personal`) or to a team's. */
const WORKSPACES = [
  `ALTER TABLE team_projects ADD COLUMN personal INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE team_projects ADD COLUMN workspace TEXT`,
];
/**
 * v0.20: every project, your notes about you and your session summaries can reach your other
 * computers. `key` is how a project is known on the server (a git address, a first commit, a
 * folder id, home:); episodes get a stable uid and a sync state; `private_to` 'me' keeps a note to
 * your own computers (NULL with share 'private': this computer only).
 */
const SYNC_EVERYWHERE = [
  `ALTER TABLE projects ADD COLUMN key TEXT`,
  `UPDATE projects SET key = remote WHERE remote IS NOT NULL`,
  `UPDATE projects SET key = 'legacy:unknown' WHERE id = 'legacy:unknown'`,
  `ALTER TABLE episodes ADD COLUMN uid TEXT`,
  `UPDATE episodes SET uid = 'e_' || lower(hex(randomblob(8)))`,
  `CREATE UNIQUE INDEX episodes_uid ON episodes(uid)`,
  `CREATE TRIGGER episodes_uid AFTER INSERT ON episodes WHEN new.uid IS NULL BEGIN
     UPDATE episodes SET uid = 'e_' || lower(hex(randomblob(8))) WHERE id = new.id; END`,
  `ALTER TABLE episodes ADD COLUMN share TEXT NOT NULL DEFAULT 'local'`,
  `ALTER TABLE items ADD COLUMN private_to TEXT`,
];
/**
 * v0.22: the topic name this computer last sent the server for each synced note (`PUT
 * /v1/topics/:project`), so only changes go. Losing it only means sending them all again.
 */
const TEAM_TOPICS = [
  `CREATE TABLE team_topics(team TEXT NOT NULL, uid TEXT NOT NULL, name TEXT NOT NULL,
     PRIMARY KEY(team, uid))`,
];
/**
 * 0.23: which model (and so which agent: Pi, Claude Code, Codex) a run uses, when it was chosen
 * for that run; null means the research-model setting, as before.
 */
const ANY_AGENT = [`ALTER TABLE tasks ADD COLUMN model TEXT`];
/**
 * 0.24: which recalled notes an agent acted on (ran the command a note names, edited a file it
 * names), for agents that rarely cite; and recalls by session, which citations and hooks look up.
 */
const RECALL_USE = [
  `ALTER TABLE recalls ADD COLUMN applied TEXT NOT NULL DEFAULT '[]'`,
  `CREATE INDEX recalls_session ON recalls(session, id)`,
];
/**
 * 0.27: what an attempt's agent said before MyPi measured it (what holds the metric back, and the
 * metric value it expects), and what the keep rule then decided. Null on attempts from before.
 */
const ATTEMPT_RECORD = [
  `ALTER TABLE experiments ADD COLUMN cause TEXT`,
  `ALTER TABLE experiments ADD COLUMN expected REAL`,
  `ALTER TABLE experiments ADD COLUMN decision TEXT`,
];
/**
 * 0.30: the record of what was tried in a project (ADR 0009): one row per measured attempt, kept
 * after its run is removed. `origin` is '' for this computer, else the run record it came from.
 * `idea` is the title of the idea the attempt was assigned, if any.
 * Notes count their citations and acted-on uses apart, filled from the recalls logged so far.
 * `measured` marks a note built by code from a run's record, with its numbers (local only).
 */
const TRIED = [
  `CREATE TABLE tried(id INTEGER PRIMARY KEY, project TEXT NOT NULL, task TEXT NOT NULL,
     n INTEGER NOT NULL, run_name TEXT, metric TEXT, direction TEXT, cause TEXT,
     change TEXT NOT NULL, expected REAL, measured REAL, base REAL, noise REAL, runs INTEGER,
     result TEXT NOT NULL, gain REAL,
     agent TEXT, model TEXT, at INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT '', idea TEXT,
     UNIQUE(origin, task, n))`,
  `CREATE INDEX tried_project ON tried(project, at)`,
  `ALTER TABLE items ADD COLUMN cited INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE items ADD COLUMN applied INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE items ADD COLUMN measured INTEGER NOT NULL DEFAULT 0`,
  ...(['cited', 'applied'] as const).map(
    (column) => `UPDATE items SET ${column} = used.n FROM (
       SELECT CAST(substr(j.value, 3) AS INTEGER) AS id, count(DISTINCT r.id) AS n
       FROM recalls r, json_each(r.${column}) j WHERE j.value LIKE 'm:%' GROUP BY 1
     ) AS used WHERE items.id = used.id`,
  ),
];
/**
 * 0.31: watches (ADR 0010), a run spec's result measured again on a schedule, on this computer
 * only. Exactly one of `every_ms` and `at_minute` (a minute of the local day) is set. `metric` and
 * `direction` are the spec's when last measured. Each run goes in `measurements` with kind 'watch'
 * and `task` the watch's id; `investigation` is the Investigate run it started. A Build run's second
 * opinion: `tasks.checker` (the agent or model) and `tasks.opinion` (its rounds).
 */
const WATCHES = [
  `CREATE TABLE watches(id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, project TEXT,
     branch TEXT NOT NULL, kind TEXT NOT NULL, metric TEXT, direction TEXT, spec_hash TEXT,
     every_ms INTEGER, at_minute INTEGER, next_at INTEGER NOT NULL,
     state TEXT NOT NULL DEFAULT 'watching', good_commit TEXT, good_value REAL, noise_sd REAL,
     noise_df INTEGER, threshold REAL, repeat INTEGER, last_commit TEXT, last_value REAL,
     last_at INTEGER, last_error TEXT, tripped_commit TEXT, tripped_value REAL, tripped_at INTEGER,
     reason TEXT, alerted INTEGER NOT NULL DEFAULT 0, investigation TEXT, pid INTEGER,
     heartbeat INTEGER, created INTEGER NOT NULL, UNIQUE(repo, name, branch))`,
  `ALTER TABLE tasks ADD COLUMN checker TEXT`,
  `ALTER TABLE tasks ADD COLUMN opinion TEXT`,
];
/**
 * 0.33: evidence (STEP1 E4, E5), the release's only step. `session_checks` has one row for each
 * shell command and each edit a session made, written when the call is seen and completed by
 * `(session, call)` when its result arrives. A command line that holds several checks
 * (`pnpm lint && pnpm test`) has a row for each, numbered by `part`.
 *
 * - `kind` is 'cmd' or 'edit'; `cmd` is the command, or the one check's own text.
 * - `check_kind` is the kind of check, 'none' for a command that is no check, and null until the
 *   command is read with the repository's own commands.
 * - `tells` is what the line's one exit code says of this row: 'both', 'pass', 'fail', 'nothing'.
 * - `ok` is 1, 0 or null; `why` says why it is unknown: 'hidden', 'refused', 'no-result'. Both
 *   null: the result has not arrived.
 * - `paths` is an edit's files, a JSON list.
 * - The code a check saw, taken when its result is recorded; `files` is null until then:
 *   `branch`, `head` and `base` (the commit the branch left the default branch at); `files`, a
 *   JSON list of `{path, id}` for at most 200 paths changed against `base`; `total`, how many
 *   changed in all; `clean`, 1 when each of them was committed in `head` as the check saw it.
 *
 * `evidence_choices` keeps a person's answer, for one project, to the question asked once:
 * post evidence 'always', 'ask' each time, or 'never'.
 */
const EVIDENCE = [
  `CREATE TABLE session_checks(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL,
     call TEXT, part INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, kind TEXT NOT NULL, cmd TEXT,
     check_kind TEXT, tells TEXT, ok INTEGER, why TEXT, paths TEXT, cwd TEXT, branch TEXT,
     head TEXT, base TEXT, files TEXT, total INTEGER, clean INTEGER)`,
  `CREATE INDEX session_checks_session ON session_checks(session, id)`,
  `CREATE UNIQUE INDEX session_checks_call ON session_checks(session, call, part)
     WHERE call IS NOT NULL`,
  // The rows the snapshot step still has to look at: few, so a pass with nothing to do is cheap.
  `CREATE INDEX session_checks_open ON session_checks(id)
     WHERE kind = 'cmd' AND files IS NULL AND check_kind IS NOT 'none'`,
  `CREATE TABLE evidence_choices(project TEXT PRIMARY KEY, post TEXT NOT NULL, at INTEGER NOT NULL)`,
];
/**
 * 0.34: rules where they apply (STEP2 R6, R7, R9), the release's only step.
 *
 * - `items.paths`: where a note applies, a JSON list of 1 to 8 patterns (`tests/**`); null means
 *   everywhere, as before.
 * - `session_edits`: the paths an agent's edit hook reported in a session, relative to the
 *   repository's top folder when the edit is inside one. One row a path; `at` is the latest edit.
 * - `note_reach`: a note given to an agent in a session; `how` is 'edit', 'prompt' or 'lane'. One
 *   row a session, so a note is given once a session. `at` and `how` are the first time; `given`
 *   is the latest, as a note is given again after the agent forgot it. `cited`: when an agent of
 *   that session first cited it, or null (a run's lane counts a rule it was given once a run).
 * - `session_resets`: when an agent last forgot what it was shown in a session (compaction or
 *   /clear). What it was given before then no longer counts as given.
 * - `note_use`: a team's sums for a shared note, as the server last gave them.
 * - `note_use_sent`: this computer's own counts for a shared note as last sent, so unchanged
 *   counts are not sent again.
 * - A teammate's note is never dated later than the server first got it, as from now on
 *   (`learnedAt`): the date is its author's word, and rules are read newest first.
 */
const NOTE_PATHS = [
  `ALTER TABLE items ADD COLUMN paths TEXT`,
  `CREATE TABLE session_edits(session TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY(session, path))`,
  `CREATE TABLE note_reach(session TEXT NOT NULL, item INTEGER NOT NULL, at INTEGER NOT NULL,
     how TEXT NOT NULL, given INTEGER NOT NULL, cited INTEGER, PRIMARY KEY(session, item))`,
  `CREATE INDEX note_reach_item ON note_reach(item)`,
  `CREATE TABLE session_resets(session TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  `CREATE TABLE note_use(uid TEXT PRIMARY KEY, reached INTEGER NOT NULL DEFAULT 0,
     cited INTEGER NOT NULL DEFAULT 0, again INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`,
  `CREATE TABLE note_use_sent(uid TEXT PRIMARY KEY, reached INTEGER NOT NULL DEFAULT 0,
     cited INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)`,
  `UPDATE items SET created = (SELECT r.created FROM team_records r
       WHERE r.kind = 'note' AND r.uid = items.uid)
     WHERE author IS NOT NULL AND created > (SELECT r.created FROM team_records r
       WHERE r.kind = 'note' AND r.uid = items.uid AND r.created > 0)`,
];
/**
 * 0.34.2: the journal and what a note replaced, by the note. Whether you keep a note is asked of them for each
 * note that is sent, and a scan of a long journal each time held up everything else.
 */
const BY_NOTE = [
  `CREATE INDEX journal_item ON journal(item)`,
  `CREATE INDEX items_replaced ON items(superseded_by) WHERE superseded_by IS NOT NULL`,
];
/**
 * 0.35: your MyPi (STEP3 A1, A2, A3, A5, A9), the release's only step.
 *
 * - `agent_records`: your page and every rule you made for your MyPi, the truth on this computer.
 *   `what` is 'page', 'team', 'project' or 'allow'; `data` is the record's fields, JSON. The newest
 *   `at` wins on every computer. A rule you took back stays as a row with `deleted` 1 and no data,
 *   so its `at` still counts and reaches your other computers. `here` is 1 for one written on this
 *   computer: it holds also when this computer's clock was ahead then, and is dated anew. One from
 *   elsewhere that is dated ahead counts as none.
 * - `threads` and `thread_messages`: threads with teammates, as the server last gave them. `owner`
 *   is the person asked, `seq` the number of the thread's last change among your own (an older
 *   answer that arrives late changes nothing), `seen` the one up to which you looked. `via` is 'person' or 'mypi';
 *   `sources` is a JSON list of `ThreadSource`. A message's id is its sender's, so it is one of its
 *   thread only: a teammate cannot make a message of another thread disappear by using its id.
 * - `thread_outbox`: what waits to go to the server: `op` and its body, in the order made. `thread`
 *   is null for what is about a team, not a thread. It names no row of `threads` by a key, since
 *   the removal of a thread waits here after the thread is gone.
 * - `thread_drafts` and `agent_answers` stay on this computer: nothing ever syncs them. A draft for
 *   a thread that waits for you, and the answers your MyPi sent by itself. `used` is what each
 *   used, JSON; `opened` is 1 when that held anything a "who gets more" rule opened, or for a draft
 *   anything private. The day's limits count `agent_answers` by `at`.
 * - `tasks.request`: the thread a run was started for; `tasks.base`: the commit it starts from when
 *   that is not what is checked out. Null on every other run, as before.
 * - `tasks.reads` and `chats.reads`: what a run, or a chat that writes for one, reads of your notes
 *   (`reads.ts` in research). 'team:ID': only what that team has, since it gets the result. 'all':
 *   everything. Null: it is from before 0.35, or a chat that writes for no team.
 * - `tasks.pull`: a run's pull request (`RunPull`), JSON: its address, or why the last try opened none.
 */
const AGENT_PAGE = [
  `CREATE TABLE agent_records(uid TEXT PRIMARY KEY, what TEXT NOT NULL, data TEXT NOT NULL,
     at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, here INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE threads(id TEXT PRIMARY KEY, team TEXT, asker TEXT, owner TEXT, asker_name TEXT,
     owner_name TEXT, kind TEXT, project TEXT, title TEXT, state TEXT, created INTEGER,
     updated INTEGER, seq INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE thread_messages(id TEXT NOT NULL,
     thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, author TEXT, via TEXT, body TEXT,
     sources TEXT, at INTEGER, PRIMARY KEY(thread, id))`,
  `CREATE INDEX thread_messages_thread ON thread_messages(thread, at)`,
  `CREATE TABLE thread_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT, op TEXT, body TEXT,
     attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, error TEXT)`,
  `CREATE TABLE thread_drafts(thread TEXT PRIMARY KEY, kind TEXT, data TEXT, used TEXT,
     opened INTEGER NOT NULL DEFAULT 0, state TEXT, at INTEGER)`,
  `CREATE TABLE agent_answers(message TEXT PRIMARY KEY, thread TEXT, asker TEXT, used TEXT,
     opened INTEGER NOT NULL DEFAULT 0, at INTEGER)`,
  `CREATE INDEX agent_answers_at ON agent_answers(at)`,
  `ALTER TABLE tasks ADD COLUMN request TEXT`,
  `ALTER TABLE tasks ADD COLUMN base TEXT`,
  `ALTER TABLE tasks ADD COLUMN reads TEXT`,
  `ALTER TABLE chats ADD COLUMN reads TEXT`,
  `ALTER TABLE tasks ADD COLUMN pull TEXT`,
];
/**
 * 0.36: a team's board (STEP4), the release's only step.
 * - `goals`: the goals of this person's team projects, as the server gave them (`data` is the protocol's `Goal`). The
 *   server's copy is the truth: signed in as somebody else, or after it came back from a copy, they are asked for anew.
 * - `goal_work`: goals of this person that this computer works on: the run (`task`), and what the server is still to hear
 *   of the goal's check (`want`). Never what a command printed. `seen`: the row of `session_checks` that passed, until a
 *   commit holds exactly what it saw. `goal_runs`: every run that worked for a goal, also when another one took its place
 *   or its card is gone, so that none of them gets a card of its own.
 * - `goal_proposals`: goals an agent proposed. They stay on this computer until their person puts them on the board.
 * - `file_names`: names of files an agent was about to change, on their way to the server (`sent` 0) or there. Only of
 *   projects where this person said yes. `top` and `session`: the work tree and the session it came from, so that git is
 *   asked there, and nothing goes of a session that was paused since; neither is sent. `teammate_files`: names of teammates
 *   who said yes too. Both go after three days.
 * - `heads_ups`: about which file an agent was told on which day, so that it is told once.
 * - `session_checks.codes`: exit codes that a command line printed itself (`…; echo "exit=$?"`), by the place of the command
 *   in its line. Numbers, and nothing else of what was printed.
 */
const BOARD = [
  `CREATE TABLE goals(id TEXT PRIMARY KEY, project TEXT NOT NULL, owner TEXT, data TEXT NOT NULL,
     seq INTEGER NOT NULL)`,
  `CREATE INDEX goals_project ON goals(project)`,
  `CREATE TABLE goal_work(goal TEXT PRIMARY KEY, task TEXT, want TEXT, seen INTEGER, at INTEGER NOT NULL)`,
  `CREATE TABLE goal_runs(task TEXT PRIMARY KEY, goal TEXT NOT NULL)`,
  `CREATE TABLE goal_proposals(id TEXT PRIMARY KEY, project TEXT NOT NULL, body TEXT NOT NULL, agent TEXT,
     at INTEGER NOT NULL)`,
  `CREATE TABLE file_names(project TEXT NOT NULL, path TEXT NOT NULL, at INTEGER NOT NULL, goal TEXT,
     sent INTEGER NOT NULL DEFAULT 0, top TEXT, session TEXT, PRIMARY KEY(project, path))`,
  `CREATE TABLE teammate_files(project TEXT NOT NULL, path TEXT NOT NULL, user TEXT NOT NULL, name TEXT NOT NULL,
     at INTEGER NOT NULL, goal TEXT, PRIMARY KEY(project, path, user))`,
  `CREATE TABLE heads_ups(project TEXT NOT NULL, path TEXT NOT NULL, day TEXT NOT NULL,
     PRIMARY KEY(project, path, day))`,
  `ALTER TABLE session_checks ADD COLUMN codes TEXT`,
];
/**
 * 0.38, experts (vision/agents/STEP2.md in the plans):
 * - `experts`: one of MyPi's topics of a project, once it was proposed as an expert, and what its person decided. `name` and
 *   `summary` are set when the person changed them, and `name` when they first used it, so that `@name` stays; else the
 *   topic's own count. `state`: proposed, used, or aside. `reason`: why MyPi set one aside itself. `seen`: how many notes
 *   it had when its person last looked. No note is copied.
 * - `expert_uses`: which expert came along in which session, and how: at the start, by `@name`, or through the tool.
 */
const EXPERTS = [
  `CREATE TABLE experts(id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, topic INTEGER NOT NULL,
     name TEXT, summary TEXT, state TEXT NOT NULL DEFAULT 'proposed' CHECK(state IN ('proposed','used','aside')),
     reason TEXT, seen INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, decided INTEGER, updated INTEGER NOT NULL,
     slug TEXT)`,
  `CREATE UNIQUE INDEX experts_topic ON experts(topic)`,
  `CREATE INDEX experts_scope ON experts(scope, state)`,
  `CREATE TABLE expert_uses(expert INTEGER NOT NULL, session TEXT NOT NULL,
     how TEXT NOT NULL CHECK(how IN ('start','name','tool')), at INTEGER NOT NULL, PRIMARY KEY(expert, session, how))`,
  // What a topic's summary was written from (topic-read.ts): an expert gives it to agents only while all of it may be read.
  `ALTER TABLE topics ADD COLUMN read TEXT`,
  // When the topic maker last asked its model, also in vain: a summary it writes again waits at least 3 hours after it.
  `ALTER TABLE curation ADD COLUMN tried_at INTEGER`,
  // When the summaries of experts in use were last written apart, or tried.
  `ALTER TABLE curation ADD COLUMN experts_at INTEGER`,
];
/**
 * 28 (0.39, STEP2B in the plans): your experts on all your computers. Each made here gets its record's uid, and what was last
 * said of each part with its time, so a sync sees what changed. Those from your other computers are kept apart: they have no
 * topic here. Additive.
 */
const EXPERTS_EVERYWHERE = [
  `ALTER TABLE experts ADD COLUMN uid TEXT`,
  `ALTER TABLE experts ADD COLUMN written TEXT`,
  `ALTER TABLE experts ADD COLUMN written_at INTEGER`,
  `ALTER TABLE experts ADD COLUMN chosen TEXT`,
  `ALTER TABLE experts ADD COLUMN chosen_at INTEGER`,
  `CREATE UNIQUE INDEX experts_uid ON experts(uid) WHERE uid IS NOT NULL`,
  `CREATE TABLE expert_records(id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
     data TEXT NOT NULL, written_at INTEGER NOT NULL, chosen_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
     seen INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL)`,
  `CREATE INDEX expert_records_scope ON expert_records(scope, deleted)`,
  // When its person last chose about one made here (`changeExpert`): a choice counts from then (`choiceAt`).
  `ALTER TABLE experts ADD COLUMN chose_at INTEGER`,
];
const MIGRATIONS: string[][] = [
  SCHEMA,
  RESEARCH_TEAMS,
  MEMORY_MAP,
  RESEARCH_RIGOR,
  ASSISTANT,
  TEAM,
  PROJECTS,
  PRUNE,
  AGENTS,
  MEASUREMENTS,
  CONFIRM_AGAIN,
  RECALL_WHY,
  REVIEW,
  WORKSPACES,
  SYNC_EVERYWHERE,
  TEAM_TOPICS,
  ANY_AGENT,
  RECALL_USE,
  ATTEMPT_RECORD,
  TRIED,
  WATCHES,
  EVIDENCE,
  NOTE_PATHS,
  BY_NOTE,
  AGENT_PAGE,
  BOARD,
  EXPERTS,
  EXPERTS_EVERYWHERE,
];

/** The schema this code reads and writes: one step per entry of MIGRATIONS. */
export const SCHEMA_VERSION = MIGRATIONS.length;
/**
 * The oldest schema whose code may use a memory this code writes. Leave it alone for an additive
 * step (new tables, nullable columns, indexes): the release before still runs, and going back needs
 * no restore. Raise it for a step older code cannot live with.
 */
export const SCHEMA_COMPAT = 14;
export interface OpenOptions {
  /** Where the copy from before a migration goes (default: a `backups` folder beside the file). */
  backups?: string;
  /** This release, named when another release cannot use the data ("MyPi 0.16.0"). */
  release?: string;
}
/** The plan for this memory's migrations, also used to re-check a database that is already open. */
export const migrationsFor = (path: string, options: OpenOptions = {}) => ({
  steps: MIGRATIONS,
  compat: SCHEMA_COMPAT,
  release: options.release ?? 'this MyPi',
  backups: options.backups ?? join(dirname(path), 'backups'),
  prefix: 'mypi',
  what: 'memory',
});
/**
 * Switch to WAL. SQLite may answer "locked" at once, without the busy wait, while another
 * process opening the same file holds its lock: try again for up to 5 seconds.
 */
function toWal(db: Db) {
  const until = Date.now() + 5000;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode=WAL;');
      return;
    } catch (error) {
      const busy = [5, 6].includes((error as { errcode?: number }).errcode ?? 0);
      if (!busy || Date.now() > until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
/** Open (and create/migrate) MyPi's own database. Refuses a memory a newer MyPi made unusable. */
export function openDb(path: string, options: OpenOptions = {}): Db {
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  // The wait first: switching to WAL needs a lock that another opener may hold for a moment.
  db.exec('PRAGMA busy_timeout=5000;');
  try {
    toWal(db);
    db.exec('PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
    migrate(db, migrationsFor(path, options));
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
/** Why this process must stop using an open memory (another release moved it on), or null. */
export const memoryProblem = (db: Db, path: string, options: OpenOptions = {}) =>
  schemaProblem(db, migrationsFor(path, options));
export { getMeta, setMeta, transaction };
export const newBatch = (prefix: string) => `${prefix}:${Date.now()}:${randomUUID().slice(0, 8)}`;
export const today = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
export function countBudget(
  db: Db,
  purpose: string,
  usage: { input?: number; output?: number; cost?: number },
) {
  db.prepare(
    `INSERT INTO budget(day, purpose, calls, input, output, cost) VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT(day, purpose) DO UPDATE SET calls = calls + 1, input = input + excluded.input,
       output = output + excluded.output, cost = cost + excluded.cost`,
  ).run(today(), purpose, usage.input ?? 0, usage.output ?? 0, usage.cost ?? 0);
}
export function callsToday(db: Db, purpose: string): number {
  const row = db
    .prepare('SELECT calls FROM budget WHERE day = ? AND purpose = ?')
    .get(today(), purpose) as Row | undefined;
  return Number(row?.calls ?? 0);
}
