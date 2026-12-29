import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Every way words leave this computer for a server (0.34.2). What a team may have of a note is asked in one
// file, packages/team/src/guard.ts, and the types hold it: `TeamSync.put`, a card and a live run take only
// what that file passed (`Passed`). A new call to a server is not held by a type. So this list is.
//
// A test failed here because a call was added or moved? If it carries words that came from a note, a run or
// a session, let guard.ts pass them first. Then write the call down, and why it may go.
const root = join(import.meta.dirname, '../..');
const SOURCES = [
  'packages/team/src',
  'packages/memory/src',
  'packages/assistant/src',
  'packages/research/src',
  'packages/mcp/src',
  'apps/mypi/src',
];
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [path] : [];
  });
const sources = SOURCES.flatMap((dir) => files(join(root, dir))).map((path) => ({
  name: relative(root, path).replaceAll('\\', '/'),
  text: readFileSync(path, 'utf8'),
}));
/** The calls that send something, as "file: METHOD path". Reading sends nothing but ids. */
const calls = sources
  .filter(({ name }) => name.startsWith('packages/team/src/') && !name.endsWith('/api.ts'))
  .flatMap(({ name, text }) =>
    [
      ...text.matchAll(
        /\.(?:post|request)(?:<[^()]*?>)?\(\s*(?:'(PUT|POST|PATCH|DELETE)',\s*)?(`[^`]*`|'[^']*'|\w+)/g,
      ),
    ].map(
      ([, method, path]) => `${name.slice(18)}: ${method ?? 'POST'} ${path!.replace(/[`']/g, '')}`,
    ),
  )
  .sort();

describe('what goes to a server', () => {
  it('is on this list, call by call', () => {
    expect(calls).toEqual(
      [
        // Notes, votes, comments, runs, hand-offs, summaries: built by `TeamSync.buildOp`, which asks
        // `shareCheck` for a note, and sends only `Passed` words of the rest.
        'sync.ts: POST push',
        // One change at once: an answer to a conflict (no words), and what leaves before a move.
        'sync.ts: POST push',
        // `cardWords`: the notes that team has, and no other.
        'evidence.ts: POST projects/${encodeURIComponent(team)}/evidence',
        // The numbers of a measurement.
        'evidence.ts: POST projects/${encodeURIComponent(team)}/evidence/repeat',
        // `runWords`, while a run works.
        'runs.ts: PUT live',
        'runs.ts: DELETE live',
        // How often a team's rules reached an agent: ids of notes that team has, and counts.
        'note-use.ts: POST notes/use',
        // The topics of notes the server has, by name, for their person's own pages.
        'topics.ts: PUT topics/${team}',
        // Projects, teams, people and signing in: names of folders and addresses, no notes.
        'sync.ts: POST teams/${team.id}/handbook',
        'sync.ts: DELETE projects/${extra.id}',
        'workspaces.ts: POST projects',
        'workspaces.ts: DELETE projects/${team}',
        // A private project that is on again: its name from before goes into the one of today.
        'workspaces.ts: POST projects',
        'workspaces.ts: POST projects/${old.id}/merge',
        'cloud.ts: POST teams',
        'cloud.ts: POST projects/${project}/move',
        'cloud.ts: POST projects/${from}/merge',
        'everywhere.ts: POST projects/${String(team.id)}/key',
        'routes.ts: POST projects',
        // `mypi cloud off` and `on`: fingerprints of projects (`projectMark`). No name, address or note.
        'switched-off.ts: POST switches',
        // An invite link: who may join, and for how many days.
        'share-cli.ts: POST teams/${team.id}/invites',
        'share-cli.ts: POST projects/${project.id}/invites',
        'routes.ts: POST projects/${text(b, project)}/invites',
        'cli.ts: DELETE projects/${project.id}/members/${who.id}',
        'auth.ts: POST auth/device',
        'auth.ts: POST auth/token',
        'auth.ts: POST auth/token',
        'cli.ts: POST auth/revoke',
        'cli.ts: POST auth/revoke',
        // Threads with teammates (0.35): what a person typed, or an answer that `composeAnswer` made from
        // the notes the rules allow and held against its list of checks. States, claims and stamps say nothing
        // of a note. `teams/ID/agent` says that your MyPi is on, and what may be asked of it.
        'threads.ts: POST api',
        'threads.ts: POST method',
        'threads.ts: DELETE path',
        'threads.ts: POST ${path}/seen',
        'threads.ts: PUT teams/${body.team}/agent',
        'threads.ts: POST threads/${id}/claim',
        'threads.ts: POST threads/${id}/state',
        'threads.ts: POST threads/${t.id}/state',
        // A team's board (0.36): what a person does with a goal, and whether the check of one they took passed. Its words
        // are the person's own; what an agent proposes goes only after they put it there.
        'goals.ts: POST projects/${place}/goals',
        'goals.ts: POST goals/${id}/act',
        'goals.ts: PUT goals/${id}/follow',
        'goals.ts: DELETE goals/${id}',
        'goals.ts: PUT goals/${goal}/told',
        // The heads-up (0.36): names of files an agent is about to change, in a project where this person said yes, and
        // that yes. `leaving` in files.ts holds back what must not go. Never what is in a file.
        'files.ts: POST projects/${project}/files',
        'files.ts: PUT projects/${project}/files/yes',
        // Which steps of the first tour are done.
        'progress.ts: POST progress',
      ].sort(),
    );
  });
  it('goes from one package only', () => {
    const others = sources.filter(
      ({ name, text }) =>
        !name.startsWith('packages/team/') && /new TeamApi\(|sync\.api\b/.test(text),
    );
    // `answering.ts` asks only whether the same person is still signed in; `threads.ts` sends for it.
    expect(others.map(({ name }) => name)).toEqual(['apps/mypi/src/daemon/answering.ts']);
  });
  it('has passed the guard: no other file says that words did', () => {
    const says = sources.filter(({ text }) => /as Passed\b|as unknown as Passed\b/.test(text));
    expect(says.map(({ name }) => name)).toEqual(['packages/team/src/guard.ts']);
  });
  it('is for nobody else, where the guard does not look at it', () => {
    const uses = sources.filter(({ text }) => /\btoHerself\(/.test(text));
    expect(uses.map(({ name }) => name).sort()).toEqual([
      'packages/team/src/me.ts',
      'packages/team/src/runs.ts',
    ]);
  });
});
