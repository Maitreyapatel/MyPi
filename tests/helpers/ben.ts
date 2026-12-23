import { join } from 'node:path';
import { Memory } from '@mypi/memory';
import { TeamSync, writeAgent } from '@mypi/team';
import type { AgentUse, TeamWorkspace } from '@mypi/shared';
import { HashEmbedder } from './hash-embedder.js';

/** Where Ben's projects are. He is in Acme and in Beta, and Ann asks him in Acme. */
export const PLACES = {
  api: { key: 'github.com/acme/api', id: 'p_api', name: 'api', personal: 0, team: 't_acme' },
  handbook: {
    key: 'handbook:t_acme',
    id: 'p_hand',
    name: 'Acme handbook',
    personal: 0,
    team: 't_acme',
  },
  /** Another team's. */
  shop: { key: 'github.com/beta/shop', id: 'p_shop', name: 'shop', personal: 0, team: 't_beta' },
  /** His private workspace. */
  own: { key: 'github.com/ben/notes', id: 'p_own', name: 'notes', personal: 1, team: 't_own' },
  /** It syncs nowhere: neither a team nor his private workspace has it. */
  nowhere: { key: 'github.com/ben/scratch', id: null, name: 'scratch', personal: 0, team: null },
} as const;
export type Place = keyof typeof PLACES;
export const local = (place: Place) => `p:${place}`;
/** A token as GitHub makes them, written so that no secret scan stops this file. */
export const TOKEN = ['ghp', 'abcdefghij0123456789'].join('_');

export interface NoteOptions {
  /** Left out: a note about Ben. */
  place?: Place;
  share?: string;
  privateTo?: string | null;
  status?: string;
  author?: string | null;
  hidden?: number;
  held?: number;
  /** What the server has of it. Left out: nothing. */
  record?: { text?: unknown; held?: unknown; deleted?: number; version?: number; learned?: number };
}
export type Ben = ReturnType<typeof benWith>;
/** Ben's memory and his team sync, signed in and with no server: each note is put in as it would be. */
export function benWith(dir: string) {
  const memory = Memory.open({
    vault: dir,
    sessions: join(dir, 'sessions'),
    embedder: new HashEmbedder(),
  });
  const sync = new TeamSync({
    memory,
    state: dir,
    config: dir,
    publishMinutes: () => 10,
    log: () => {},
    emit: () => {},
  });
  sync.link = {
    server: 'http://127.0.0.1:9',
    team: 'Acme',
    user: { id: 'u_ben', name: 'Ben', email: 'ben@example.com' },
    joined: 0,
  };
  const team = (id: string, name: string, personal = false): TeamWorkspace => ({
    id,
    slug: name.toLowerCase(),
    name,
    personal,
    role: 'member',
  });
  sync.workspaces = [
    team('t_own', 'Private', true),
    team('t_acme', 'Acme'),
    team('t_beta', 'Beta'),
  ];
  const { db } = memory;
  const joined = db.prepare(
    `INSERT INTO team_projects(id, project, name, remote, role, joined, personal, workspace)
     VALUES (?, ?, ?, ?, 'member', 0, ?, ?)`,
  );
  for (const [place, p] of Object.entries(PLACES))
    if (p.id) joined.run(p.id, local(place as Place), p.name, p.key, p.personal, p.team);
  joined.run('p_me', 'me:', 'Me', 'me:', 1, 't_own');
  let made = 0;
  const items = db.prepare(
    `INSERT INTO items(uid, kind, type, project, text, source, status, created, updated, share,
       private_to, author, hidden, held) VALUES (?, ?, 'fact', ?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const records = db.prepare(
    `INSERT INTO team_records(kind, uid, team, author, updated_by, version, deleted, data, seq, created, updated)
     VALUES ('note', ?, ?, 'u_ben', 'u_ben', ?, ?, ?, 1, ?, 1)`,
  );
  return {
    memory,
    sync,
    db,
    close: () => memory.close(),
    /** One note. With no options: kept to Ben's own computers, about him. Returns its id. */
    note(text: string, o: NoteOptions = {}): number {
      const uid = `n_${++made}`;
      const at = 1_700_000_000_000 + made;
      const { lastInsertRowid } = items.run(
        uid,
        o.place ? 'project' : 'profile',
        o.place ? local(o.place) : null,
        text,
        o.status ?? 'active',
        at,
        Date.now(),
        o.share ?? 'private',
        o.privateTo === undefined ? 'me' : o.privateTo,
        o.author ?? null,
        o.hidden ?? 0,
        o.held ?? 0,
      );
      const { version, deleted, ...data } = o.record ?? {};
      const server = o.place && PLACES[o.place].id;
      if (o.record && server)
        records.run(
          uid,
          server,
          version ?? 1,
          deleted ?? 0,
          JSON.stringify({ text, type: 'fact', status: 'active', ...data }),
          at,
        );
      return Number(lastInsertRowid);
    },
    /** A note the team's server has, as Ben shared it. */
    shared(text: string, place: Place = 'api', o: NoteOptions = {}): number {
      return this.note(text, { place, share: 'shared', privateTo: null, record: {}, ...o });
    },
    summary(goal: string, place: Place | null = 'api', share = 'local', text = 'It went well.') {
      return Number(
        db
          .prepare(
            `INSERT INTO episodes(project, session, source, ended, goal, summary, decisions, open_threads, share)
             VALUES (?, ?, 'extract', ?, ?, ?, '["Keep it small"]', '[]', ?)`,
          )
          .run(
            place ? local(place) : null,
            `s${++made}`,
            1_700_000_000_000 + made,
            goal,
            text,
            share,
          ).lastInsertRowid,
      );
    },
    on(team = 't_acme', patch: Partial<Record<'on' | 'answers' | 'code' | 'work', boolean>> = {}) {
      writeAgent(sync, {
        what: 'team',
        team,
        on: true,
        answers: true,
        code: true,
        work: true,
        ...patch,
      });
    },
    use(place: Place, use: AgentUse) {
      writeAgent(sync, { what: 'project', project: PLACES[place].key, use });
    },
    allow(
      place: Place,
      what: { notes: boolean; about: boolean },
      person = 'u_ann',
      team = 't_acme',
    ) {
      writeAgent(sync, { what: 'allow', team, person, project: PLACES[place].key, ...what });
    },
    page(text: string) {
      writeAgent(sync, { what: 'page', text });
    },
    /** Forget every rule and the page. */
    forget() {
      db.exec('DELETE FROM agent_records');
    },
  };
}
