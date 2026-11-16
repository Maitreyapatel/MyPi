// A stand-in sync server for client tests: everything in memory, no sign-up pages, no storage.
// It decides with the same merge function as real servers (@mypi/protocol), so the rules cannot drift.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  LIMITS,
  mergeOp,
  OP_ID,
  TEAM_API,
  TEAM_API_OLDEST,
  type LiveCard,
  type PushOp,
  type PushResult,
  type TeamRecord,
} from '@mypi/protocol';

interface Person {
  id: string;
  name: string;
  email: string;
  token: string;
}
interface Project {
  id: string;
  name: string;
  remote: string;
  members: Map<string, { role: 'owner' | 'member'; joined: number }>;
  /** A private workspace: nothing waits for a teammate's OK. */
  personal?: boolean;
}
export interface Seen {
  method: string;
  path: string;
  body: Record<string, unknown>;
}
const id = (prefix: string) => `${prefix}_${randomBytes(6).toString('base64url')}`;

export class FakeTeamServer {
  people = new Map<string, Person>();
  projects = new Map<string, Project>();
  records = new Map<string, TeamRecord>();
  /** Every request received, for tests that check what a client sends. */
  seen: Seen[] = [];
  base = '';
  private seq = 0;
  private applied = new Map<string, PushResult>();
  private cards = new Map<string, LiveCard>();
  private streams = new Set<{ user: string; res: ServerResponse }>();
  private server = createServer((req, res) => void this.handle(req, res));
  constructor(readonly name = 'Acme') {}

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    this.base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    return this;
  }
  async close() {
    for (const s of this.streams) s.res.end();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  /** A new account; returns its sign-in token. */
  addPerson(name: string, email: string) {
    const person = {
      id: id('u'),
      name,
      email,
      token: `mpt_fake_${randomBytes(12).toString('hex')}`,
    };
    this.people.set(person.id, person);
    return person;
  }
  addMember(project: string, user: string, role: 'owner' | 'member' = 'member') {
    this.projects.get(project)?.members.set(user, { role, joined: Date.now() });
    this.send(project, 'member');
  }

  private role(project: string, user: string) {
    return this.projects.get(project)?.members.get(user)?.role ?? null;
  }
  private mine(user: string) {
    return [...this.projects.values()].filter((p) => p.members.has(user)).map((p) => p.id);
  }
  private info(project: string, user: string) {
    const p = this.projects.get(project);
    return p
      ? {
          id: p.id,
          name: p.name,
          remote: p.remote,
          role: this.role(project, user),
          members: p.members.size,
        }
      : null;
  }
  private send(project: string, event: string, data: object = {}) {
    const members = this.projects.get(project)?.members;
    for (const s of this.streams)
      if (members?.has(s.user))
        s.res.write(`event: ${event}\ndata: ${JSON.stringify({ project, ...data })}\n\n`);
  }
  private push(user: string, ops: PushOp[]): PushResult[] {
    return ops.map((op) => {
      const opId = String(op?.opId ?? '');
      if (!OP_ID.test(opId)) return { opId, ok: false, error: 'Missing op id.' };
      const seen = this.applied.get(`${user} ${opId}`);
      if (seen) return seen;
      const key = `${op.kind}/${op.uid}`;
      const old = this.records.get(key) ?? null;
      const merged = mergeOp(old, op, {
        user,
        role: this.role(op.project, user),
        now: Date.now(),
        personal: !!this.projects.get(op.project)?.personal,
      });
      let result: PushResult;
      if (!merged.ok) result = { opId, ok: false, error: merged.error };
      else if (merged.action === 'none')
        result = { opId, ok: true, ...(old ? { record: old } : {}) };
      else {
        const record: TeamRecord = {
          kind: op.kind,
          uid: op.uid,
          project: op.project,
          ...merged.next,
          updatedBy: user,
          seq: ++this.seq,
          updated: Date.now(),
        };
        this.records.set(key, record);
        this.send(op.project, 'nudge');
        result = { opId, ok: true, record };
      }
      this.applied.set(`${user} ${opId}`, result);
      return result;
    });
  }
  private pull(user: string, since: Record<string, number>, limit: number) {
    const projects = this.mine(user);
    const removed = Object.keys(since).filter((p) => !projects.includes(p));
    const cursors = Object.fromEntries(projects.map((p) => [p, Math.max(0, since[p] ?? 0)]));
    const size = Math.min(limit || LIMITS.pullPage, LIMITS.pullPage);
    const rows = [...this.records.values()]
      .filter((r) => r.project in cursors && r.seq > cursors[r.project]!)
      .sort((a, b) => a.seq - b.seq);
    const page = rows.slice(0, size);
    const more = rows.length > size;
    const top = more ? page.at(-1)!.seq : this.seq;
    for (const p of projects) cursors[p] = Math.max(cursors[p]!, top);
    const users = Object.fromEntries(
      [...new Set(page.flatMap((r) => [r.author, r.updatedBy]))].map((u) => [
        u,
        this.people.get(u)?.name ?? 'Former member',
      ]),
    );
    return {
      records: page,
      cursors,
      more,
      removed,
      users,
      projects: projects.map((p) => this.info(p, user)),
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    const path = url.pathname.replace(/^\/v1\//, '');
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const fail = (status: number, message: string) => answer(status, { error: { message } });
    let text = '';
    for await (const chunk of req) text += String(chunk);
    const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    this.seen.push({ method, path, body });
    if (path === 'info')
      return answer(200, {
        name: this.name,
        version: 'stand-in',
        api: TEAM_API,
        oldestApi: TEAM_API_OLDEST,
        mode: 'team',
      });
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const person = [...this.people.values()].find((p) => p.token === token);
    if (!person) return fail(401, 'Sign in again: mypi team login');
    const me = person.id;
    const user = { id: me, name: person.name, email: person.email, admin: false };
    const parts = path.split('/');
    const route = `${method} ${parts[0]}`;
    if (route === 'GET me')
      return answer(200, {
        user,
        team: this.name,
        projects: this.mine(me).map((p) => this.info(p, me)),
        version: 'stand-in',
      });
    if (route === 'POST auth') return answer(200, { ok: true });
    if (route === 'POST projects' && parts.length === 1) {
      const remote = String(body.remote ?? '').toLowerCase();
      const taken = [...this.projects.values()].find((p) => p.remote === remote);
      if (taken && !taken.members.has(me))
        return fail(
          409,
          'This repository is already a team project. Ask one of its owners for an invite.',
        );
      const project = taken ?? {
        id: id('p'),
        name: String(body.name ?? ''),
        remote,
        members: new Map([[me, { role: 'owner' as const, joined: Date.now() }]]),
      };
      this.projects.set(project.id, project);
      return answer(200, this.info(project.id, me));
    }
    if (parts[0] === 'projects') {
      const project = this.projects.get(parts[1] ?? '');
      if (!project?.members.has(me)) return fail(404, 'No such project, or you are not a member.');
      if (method === 'GET' && parts.length === 2)
        return answer(200, {
          project: this.info(project.id, me),
          members: [...project.members].map(([u, m]) => ({
            id: u,
            name: this.people.get(u)?.name ?? '',
            email: this.people.get(u)?.email ?? '',
            ...m,
          })),
          invites: [],
        });
      if (method === 'POST' && parts[2] === 'invites')
        return answer(200, {
          id: id('i'),
          link: `${this.base}/i/stand-in`,
          expires: Date.now() + 86_400_000,
        });
      if (method === 'DELETE' && parts[2] === 'members') {
        const target = parts[3] === 'me' ? me : String(parts[3]);
        if (target !== me && this.role(project.id, me) !== 'owner')
          return fail(403, 'Only a project owner can do this.');
        if (body.notes === 'delete')
          for (const r of this.records.values())
            if (r.project === project.id && r.author === target && !r.deleted)
              Object.assign(r, {
                deleted: true,
                data: {},
                version: r.version + 1,
                seq: ++this.seq,
              });
        this.send(project.id, 'member');
        project.members.delete(target);
        this.send(project.id, 'nudge');
        if (!project.members.size) this.projects.delete(project.id);
        return answer(200, { ok: true });
      }
      return fail(404, 'Not found.');
    }
    if (route === 'POST push') return answer(200, { results: this.push(me, body.ops as PushOp[]) });
    if (route === 'GET pull') {
      const since = Object.fromEntries(
        (url.searchParams.get('since') ?? '')
          .split(',')
          .filter(Boolean)
          .map((pair) => {
            const at = pair.lastIndexOf(':');
            return [pair.slice(0, at), Number(pair.slice(at + 1)) || 0];
          }),
      );
      return answer(200, this.pull(me, since, Number(url.searchParams.get('limit') ?? 500)));
    }
    if (route === 'GET events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': hello\n\n');
      const stream = { user: me, res };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      return;
    }
    if (route === 'GET live')
      return answer(
        200,
        [...this.cards.values()].filter((c) => this.role(c.project, me)),
      );
    if (route === 'PUT live' || route === 'DELETE live') {
      const project = String(body.project ?? '');
      if (!this.role(project, me)) return fail(404, 'You are not a member of this project.');
      const key = `${project}/${String(body.uid)}`;
      const card = method === 'PUT' ? ((body.card ?? {}) as Record<string, unknown>) : null;
      if (card)
        this.cards.set(key, { project, uid: String(body.uid), author: me, card, at: Date.now() });
      else this.cards.delete(key);
      this.send(project, 'live', { uid: body.uid, author: me, card });
      return answer(200, { ok: true });
    }
    if (route === 'GET activity') return answer(200, []);
    return fail(404, 'Not found.');
  }
}
