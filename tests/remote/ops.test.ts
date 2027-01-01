import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classOf,
  FADE,
  Feeds,
  maskLive,
  maskResult,
  needsSessions,
  offeredOps,
  OPS,
  opTime,
  readTrust,
  realPath,
  refusal,
} from '@mypi/remote';
import { redactLive, type DaemonEvent } from '@mypi/shared';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';

// What a paired browser may ask a memory to do is decided on the computer, op by op.
const roots = () => ['/work/api'];
/** A link with a password in it, put together at run time (the source holds none). */
const DB_URL = ['postgres', '://ann', ':hunter22', '@db/app'].join('');
describe('the operation list', () => {
  it('classes every route the local page may call, exactly once', () => {
    expect(Object.keys(OPS).sort()).toEqual([...EXPOSED_ROUTES].sort());
    expect(new Set(EXPOSED_ROUTES).size).toBe(EXPOSED_ROUTES.length);
  });

  it('offers reads in view mode, all but never in full, nothing when off', () => {
    expect(offeredOps('off')).toEqual([]);
    expect(offeredOps('view')).toContain('memory/list');
    expect(offeredOps('view')).not.toContain('memory/edit');
    expect(offeredOps('full')).toContain('research/launch');
    for (const op of ['agents/connect', 'sources/backfill', 'research/hosts/add', 'notify/test'])
      expect(offeredOps('full')).not.toContain(op);
  });

  it('evidence on pull requests: a browser may read and post; only the person answers', () => {
    // 0.33: the answer decides what leaves the computer.
    expect(classOf('evidence/choice', {})).toBe('read');
    expect(classOf('evidence/pending', {})).toBe('read');
    expect(classOf('evidence/post', { cwd: '/work/api' })).toBe('change');
    expect(classOf('evidence/choose', { post: 'always' })).toBe('never');
    expect(offeredOps('view')).toEqual(
      expect.arrayContaining(['evidence/choice', 'evidence/pending']),
    );
    expect(offeredOps('view')).not.toContain('evidence/post');
    expect(offeredOps('full')).toContain('evidence/post');
    for (const mode of ['view', 'full'] as const)
      expect(refusal('evidence/choose', { cwd: '/work/api', post: 'always' }, mode, roots)).toBe(
        'Only the person at this computer can do that.',
      );
  });

  it('Your MyPi: a browser may read it and edit its page; who gets what is chosen here (0.35)', () => {
    expect(classOf('team/agent', { team: 'acme' })).toBe('read');
    expect(classOf('team/agent/page', { text: 'I own the web app.' })).toBe('change');
    expect(classOf('team/agent/draft', {})).toBe('run');
    expect(offeredOps('view')).toContain('team/agent');
    expect(offeredOps('view')).not.toContain('team/agent/page');
    expect(offeredOps('full')).toContain('team/agent/page');
    for (const [op, args] of [
      ['team/agent/switch', { team: 'acme', on: true }],
      ['team/agent/use', { project: 'web', use: 'team' }],
      ['team/agent/allow', { person: 'u_ben', project: 'web' }],
      // Looking first would send private notes through the server: not that either.
      ['team/agent/allow', { person: 'u_ben', project: 'web', preview: true }],
      ['team/agent/disallow', { person: 'u_ben', project: 'web' }],
      ['team/agent/opened', {}],
    ] as const) {
      expect(EXPOSED_ROUTES).toContain(op);
      for (const mode of ['view', 'full'] as const) {
        expect(offeredOps(mode)).not.toContain(op);
        expect(refusal(op, args, mode, roots)).toBe(
          'Only the person at this computer can do that.',
        );
      }
    }
    // The page comes back as it is, to be edited and saved again: a mark in it would be saved.
    const text = 'Bring to me\npassword: ask Ben';
    expect(maskResult('team/agent', { page: { text, at: 1 } })).toEqual({ page: { text, at: 1 } });
    // What Today says at this computer only does not leave it.
    const [asks, opened] = [{ id: 'ask:th_1' }, { id: 'opened:u_ann:allow:1', here: true }];
    expect(maskResult('today', { needs: [asks, opened], running: [] })).toEqual({
      needs: [asks],
      running: [],
    });
  });

  it('a repeat of a pull request is for the person at this computer only (0.33)', () => {
    // It runs code from a pull request: no browser reads the card for it or sends its result.
    for (const op of ['evidence/card', 'evidence/repeat']) {
      expect(classOf(op, { cwd: '/work/api', pr: 7 })).toBe('never');
      expect(EXPOSED_ROUTES).toContain(op);
      for (const mode of ['view', 'full'] as const) {
        expect(offeredOps(mode)).not.toContain(op);
        expect(refusal(op, { cwd: '/work/api', pr: 7 }, mode, roots)).toBe(
          'Only the person at this computer can do that.',
        );
      }
    }
  });

  it('classes by the body where it decides', () => {
    expect(classOf('memory/settings', {})).toBe('read');
    expect(classOf('memory/settings', { patch: { model: 'x' } })).toBe('change');
    expect(classOf('research/plan', { op: 'add' })).toBe('run');
    expect(classOf('research/plan', { op: 'status' })).toBe('change');
    expect(classOf('memory/unknown', {})).toBeNull();
  });

  it('a search stays a read: a browser cannot have one logged under a session', () => {
    expect(offeredOps('view')).toContain('memory/search');
    expect(refusal('memory/search', { query: 'deploy' }, 'view', roots)).toBeNull();
    // 0.27: with a session or an agent the search writes a recall row, as an agent's own does.
    // 0.33: a research run's session is one more: only its worker, on this computer, names it.
    for (const extra of [{ session: 'claude:abc' }, { agent: 'codex' }, { session: 'research:r1' }])
      for (const mode of ['view', 'full'] as const)
        expect(refusal('memory/search', { query: 'deploy', ...extra }, mode, roots)).toBe(
          'Only the person at this computer can do that.',
        );
    // Nor can a browser credit a note to a run, or to anyone: that route is not offered at all.
    expect(classOf('memory/used', { session: 'research:r1', cited: ['m:1'] })).toBeNull();
    expect(offeredOps('full')).not.toContain('memory/used');
  });

  it('team rules for a run’s files are for this computer’s own runs: never offered (0.34)', () => {
    // It counts rules as reached for the run: only a run's worker here calls it.
    const args = { session: 'research:r1', cwd: '/work/api', editable: ['tests/**'] };
    expect(classOf('rules/lane', args)).toBeNull();
    expect(EXPOSED_ROUTES).not.toContain('rules/lane');
    for (const mode of ['view', 'full'] as const) {
      expect(offeredOps(mode, true)).not.toContain('rules/lane');
      expect(refusal('rules/lane', args, mode, roots)).toBe(
        'This computer does not offer that here.',
      );
    }
  });

  it('team rules at an edit are for this computer’s own agents: never offered (0.34)', () => {
    // It keeps a session's edited paths and counts rules as reached: only a hook here calls it.
    const args = { agent: 'claude-code', session: 's1', cwd: '/work/api', paths: ['tests/a.ts'] };
    expect(classOf('rules/at', args)).toBeNull();
    expect(EXPOSED_ROUTES).not.toContain('rules/at');
    for (const mode of ['view', 'full'] as const) {
      expect(offeredOps(mode, true)).not.toContain('rules/at');
      expect(refusal('rules/at', args, mode, roots)).toBe(
        'This computer does not offer that here.',
      );
    }
  });
});

describe('refusals', () => {
  it('view refuses changes and runs; never is never', () => {
    expect(refusal('memory/list', {}, 'view', roots)).toBeNull();
    expect(refusal('memory/edit', { id: 1 }, 'view', roots)).toBe(
      'This computer allows viewing only.',
    );
    expect(refusal('research/launch', { repo: '/work/api' }, 'view', roots)).toBe(
      'This computer allows viewing only.',
    );
    expect(refusal('agents/connect', {}, 'full', roots)).toBe(
      'Only the person at this computer can do that.',
    );
    expect(refusal('memory/list', {}, 'off', roots)).toBe('Remote use is off on this computer.');
    expect(refusal('shutdown', {}, 'full', roots)).toBe('This computer does not offer that here.');
  });

  it('standing policies stay on the computer, by stored or command-line name', () => {
    for (const patch of [
      { ntfyTopic: 'x' },
      { 'ntfy-topic': 'x' },
      { teamShareRuns: true },
      { cloudSyncAll: false },
      // 0.33: whether evidence cards are posted decides what leaves the computer.
      { evidencePost: 'always' },
      { 'evidence-post': 'never' },
      // 0.34: whether counts of how team rules are used leave the computer.
      { teamShareUse: false },
      { 'team-share-use': true },
      // 0.35: how many answers your MyPi may send teammates by itself.
      { agentAnswersPerDay: 500 },
      { 'agent-answers-per-day': 1 },
    ])
      expect(refusal('memory/settings', { patch }, 'full', roots)).toBe(
        'That setting can only be changed at this computer.',
      );
    expect(refusal('memory/settings', { patch: { notifyKept: true } }, 'full', roots)).toBeNull();
  });

  it('a folder must be a project this memory knows', () => {
    expect(refusal('research/specs', { repo: '/work/api' }, 'full', roots)).toBeNull();
    expect(refusal('memory/list', { cwd: '/work/api/src' }, 'full', roots)).toBeNull();
    for (const repo of ['/etc', '/work/api-other', '/work/api/../secrets', '/'])
      expect(refusal('research/specs', { repo }, 'full', roots)).toBe(
        'That folder is not a project this memory knows.',
      );
  });

  it('a project in a folder with a long random-looking name can be launched', () => {
    const deep = '/tmp/claude-1000/0ad89d5d-af26-4eaf-8be1-ac28bef279ce/scratchpad/toy';
    const known = () => [deep];
    expect(
      refusal(
        'research/launch',
        { repo: deep, name: 'speed', text: '# Goal\nFaster.' },
        'full',
        known,
      ),
    ).toBeNull();
    expect(
      refusal(
        'research/launch',
        {
          repo: deep,
          name: 'speed',
          files: [{ path: '.mypi/research/speed/m.js', content: `k=sk-${'d'.repeat(40)}` }],
        },
        'full',
        known,
      ),
    ).toMatch(/secret/);
  });

  it('text written from elsewhere may not carry a secret, nor a masked one', () => {
    const spec = (text: string) => ({ repo: '/work/api', name: 'speed', text });
    expect(refusal('research/launch', spec('# Speed\nGoal: faster.'), 'full', roots)).toBeNull();
    expect(refusal('research/launch', spec('token=[redacted]'), 'full', roots)).toMatch(/secret/);
    expect(refusal('research/launch', spec(`key: sk-${'a'.repeat(40)}`), 'full', roots)).toMatch(
      /secret/,
    );
  });

  it('the setup check runs a spec, so it is held to what a launch is (0.29)', () => {
    // It runs the spec's setup and metric in a copy of the repository: a run, not a read.
    expect(classOf('research/check', {})).toBe('run');
    expect(offeredOps('full')).toContain('research/check');
    expect(offeredOps('view')).not.toContain('research/check');
    const check = (text?: string, cwd = '/work/api') => ({
      cwd,
      name: 'speed',
      ...(text !== undefined && { text }),
    });
    // A saved spec by its name, or the text typed in the new-run form.
    expect(refusal('research/check', check(), 'full', roots)).toBeNull();
    expect(refusal('research/check', check('# Goal\nFaster.'), 'full', roots)).toBeNull();
    for (const body of [check(), check('# Goal\nFaster.')])
      expect(refusal('research/check', body, 'view', roots)).toBe(
        'This computer allows viewing only.',
      );
    // The folder must be a project this memory knows.
    for (const cwd of ['/etc', '/work/api-other', '/work/api/../secrets'])
      expect(refusal('research/check', check('# Goal\nFaster.', cwd), 'full', roots)).toBe(
        'That folder is not a project this memory knows.',
      );
    // The typed text may not carry a secret, nor a masked one.
    expect(refusal('research/check', check(`key: sk-${'a'.repeat(40)}`), 'full', roots)).toMatch(
      /secret/,
    );
    expect(refusal('research/check', check('token=[redacted]'), 'full', roots)).toMatch(/secret/);
    // What the commands printed comes back masked, in each part of the reply.
    const printed = `export OPENAI_API_KEY=sk-${'b'.repeat(40)}`;
    const reply = maskResult('research/check', {
      ok: false,
      line: 'Checked: setup failed.',
      problems: [`The setup command failed. Fix it.\nIt printed:\n${printed}`],
      notes: [],
      details: {
        problems: [{ step: 'setup', message: 'The setup command failed.', fix: '', tail: printed }],
        notes: [],
      },
    });
    expect(JSON.stringify(reply)).not.toContain('sk-b');
    // It may take as long as a model's answer: the setup and the metric each get minutes.
    expect(opTime('research/check')).toBe(opTime('chat/send'));
    expect(opTime('research/check')).toBeGreaterThan(opTime('research/launch'));
  });

  it('whether names of files leave the computer is said there, and never from a browser (0.36)', () => {
    expect(classOf('files/state', {})).toBe('read');
    for (const on of [true, false]) expect(classOf('files/yes', { on })).toBe('never');
    expect(offeredOps('full')).not.toContain('files/yes');
    expect(offeredOps('view')).toContain('files/state');
    expect(refusal('files/yes', { project: 'p_api', on: true }, 'full', roots)).not.toBeNull();
  });
  it("finding goals runs the repository's tests in a copy: a run, slow, in a known folder (0.32)", () => {
    expect(classOf('research/goals', {})).toBe('run');
    expect(offeredOps('full')).toContain('research/goals');
    expect(offeredOps('view')).not.toContain('research/goals');
    expect(refusal('research/goals', { repo: '/work/api' }, 'full', roots)).toBeNull();
    expect(refusal('research/goals', { repo: '/work/api' }, 'view', roots)).toBe(
      'This computer allows viewing only.',
    );
    expect(refusal('research/goals', { repo: '/etc' }, 'full', roots)).toBe(
      'That folder is not a project this memory knows.',
    );
    expect(opTime('research/goals')).toBe(opTime('research/check'));
  });

  it('making the sample writes a folder of its own: a run, offered in full, with no folder to ask for (0.32)', () => {
    expect(classOf('research/sample', {})).toBe('run');
    expect(offeredOps('full')).toContain('research/sample');
    expect(offeredOps('view')).not.toContain('research/sample');
    // It takes no path: the sample is always ~/mypi-sample.
    expect(refusal('research/sample', {}, 'full', roots)).toBeNull();
    expect(refusal('research/sample', {}, 'view', roots)).toBe(
      'This computer allows viewing only.',
    );
    expect(opTime('research/sample')).toBe(opTime('research/list'));
  });
});

describe('masking', () => {
  it('never returns the alert topic or token, and masks secrets in display text', () => {
    const settings = maskResult('memory/settings', {
      ntfyTopic: 'my-topic',
      ntfyToken: 'tk',
      model: 'm',
    });
    expect(settings).toEqual({ ntfyTopic: '(set)', ntfyToken: '(set)', model: 'm' });
    const log = maskResult('research/log', { text: `export OPENAI_API_KEY=sk-${'b'.repeat(40)}` });
    expect(JSON.stringify(log)).not.toContain('b'.repeat(40));
    // Spec texts come back as they are: the page edits and sends them back.
    expect(maskResult('research/specs', { text: 'a spec' })).toEqual({ text: 'a spec' });
  });

  it("masks a secret split over two of Ask's streamed pieces", async () => {
    const listeners: ((e: DaemonEvent) => void)[] = [];
    const sent: unknown[] = [];
    const feeds = new Feeds(
      {
        on: (l) => (listeners.push(l), () => {}),
        run: () => Promise.resolve({ status: 200, value: { events: [] } }),
        log: () => {},
      },
      (batches) => {
        sent.push(...batches.flatMap((b) => b.events ?? []));
        return Promise.resolve();
      },
    );
    await feeds.start('s1', { topic: 'events' });
    const secret = `ghp_${'c'.repeat(36)}`;
    const emit = (e: Record<string, unknown>) =>
      listeners.forEach((l) => l({ at: Date.now(), ...e } as DaemonEvent));
    emit({ type: 'chat.delta', chat: 'c1', turn: 1, text: `Your token is ${secret.slice(0, 10)}` });
    emit({ type: 'chat.delta', chat: 'c1', turn: 1, text: `${secret.slice(10)} here.\nNext line` });
    emit({ type: 'chat.done', chat: 'c1', turn: 1 });
    await new Promise((r) => setTimeout(r, 700));
    feeds.stopAll();
    const text = JSON.stringify(sent);
    expect(text).not.toContain('c'.repeat(36));
    expect(text).toContain('Next line');
  });
});

describe('0.18 groundwork', () => {
  it('a folder reached through a link out of a project is not in that project', () => {
    const base = mkdtempSync(join(tmpdir(), 'mypi-real-'));
    const project = join(base, 'api');
    const outside = join(base, 'secrets');
    mkdirSync(project);
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'link'));
    const known = () => [project];
    expect(refusal('research/specs', { repo: join(project, 'src') }, 'full', known)).toBeNull();
    expect(refusal('research/specs', { repo: join(project, 'link') }, 'full', known)).toBe(
      'That folder is not a project this memory knows.',
    );
    expect(realPath(join(project, 'link', 'not-yet'))).toBe(join(realPath(outside), 'not-yet'));
  });

  it('a feed is a read: allowed when viewing, refused when off', () => {
    expect(classOf('feed/events', {})).toBe('read');
    expect(classOf('feed/session', {})).toBe('read');
    expect(refusal('feed/session', { session: 'x' }, 'view', roots)).toBeNull();
    expect(refusal('feed/session', {}, 'off', roots)).toBe('Remote use is off on this computer.');
    expect(classOf('feed/../x', {})).toBeNull();
  });

  it('typing into and starting sessions needs their own yes', () => {
    for (const op of ['sessions/send', 'sessions/new', 'sessions/continue', 'sessions/answer'])
      expect(needsSessions(op, {})).toBe(true);
    expect(needsSessions('sessions/approvals', { on: true })).toBe(false);
    expect(needsSessions('sessions/approvals', { on: false })).toBe(true);
    expect(needsSessions('sessions/approve', { allow: false })).toBe(false);
    expect(needsSessions('sessions/approve', { allow: true })).toBe(true);
    expect(needsSessions('sessions/list', {})).toBe(false);
    // Without the computer's yes, browsers are not even offered them; watching stays.
    expect(offeredOps('full', false).filter((op) => needsSessions(op, {}))).toEqual([]);
    expect(offeredOps('full', true)).toEqual(
      expect.arrayContaining(['sessions/send', 'sessions/stop']),
    );
    expect(offeredOps('view', true)).toEqual(
      expect.arrayContaining(['sessions/list', 'sessions/get']),
    );
    expect(offeredOps('view', true)).not.toContain('sessions/send');
    expect(refusal('sessions/send', { session: 'x', text: 'hi' }, 'full', roots)).toMatch(
      /Typing into sessions is off/,
    );
    expect(
      refusal('sessions/send', { session: 'x' }, 'full', roots, { sessions: true }),
    ).toBeNull();
    expect(refusal('sessions/stop', { session: 'x' }, 'full', roots)).toBeNull();
    expect(refusal('sessions/approve', { allow: false }, 'full', roots)).toBeNull();
    expect(refusal('sessions/approve', { allow: true }, 'full', roots)).toMatch(/off/);
  });

  it('masks what a coding session shows more strongly', () => {
    const pem = Array.from(
      { length: 4 },
      (_, i) => `${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(2)}${i}`,
    ).join('\n');
    const text = [
      `DATABASE_URL=${DB_URL}`,
      'export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
      'api_token: "abcd1234efgh"',
      'session K7gN2pQ9xWv4Lm8RtY3zBc6Hd1Jf5Sa0 opened',
      pem,
      'commit 1f9b1fa3c410eca101676ed4eb058a2ed6bcad5e is fine',
      'run npm test, then deploy',
    ].join('\n');
    const out = redactLive(text);
    for (const secret of [
      'hunter22',
      'wJalrXUtnFEMIK7MDENG',
      'abcd1234efgh',
      'K7gN2pQ9xWv4Lm8RtY3z',
      'MIIEvQIBADAN',
    ])
      expect(out).not.toContain(secret);
    expect(out).toContain('1f9b1fa3c410eca101676ed4eb058a2ed6bcad5e');
    expect(out).toContain('run npm test, then deploy');
    expect(maskLive({ items: [{ text: 'mysql://root:pw123456@x/y' }] })).toEqual({
      items: [{ text: 'mysql://[REDACTED]@x/y' }],
    });
    expect(
      JSON.stringify(maskResult('sessions/get', { text: 'TOKEN=abcdefgh1234' })),
    ).not.toContain('abcdefgh1234');
  });

  it('keeps project folders readable, a folder name at a time (0.18.1)', () => {
    // Masked whole in 0.18.0, so such a project could not be picked in New session.
    for (const root of [
      '/Users/bob/Documents/GitHub/my-app-v2',
      '/home/alice/work/2024/ClientX/api-gateway',
      '/tmp/claude-1000/-home-ann-work-app/0ad89d5d-af26-4eaf-8be1-ac28bef279ce/x/beta',
    ]) {
      expect(redactLive(root)).toBe(root);
      expect(maskResult('sessions/projects', { projects: [{ root }] })).toEqual({
        projects: [{ root }],
      });
      expect(redactLive(`cd '${root}' && mypi --session 019a8f3e-1c2b-7d4e`)).toContain(root);
    }
    // Each project's key, by which MyPi Cloud finds the folder of an expert's project (0.39).
    const keys = ['github.com/acme/web', `gitroot:${'9f2c4e1a7b3d'.repeat(3)}abcd`, 'home:'];
    expect(maskResult('sessions/projects', { projects: keys.map((key) => ({ key })) })).toEqual({
      projects: keys.map((key) => ({ key })),
    });
    // A random folder name is still masked, and only it.
    const random = 'K7gN2pQ9xWv4Lm8RtY3zBc6Hd1Jf5Sa0';
    expect(redactLive(`/srv/reset/${random}/done`)).toBe('/srv/reset/[REDACTED]/done');
    // A key with slashes in it, outside a path, is masked whole as before.
    expect(redactLive(`key ${random}/Ab9+xY2/qq`)).toBe('key [REDACTED]');
    // A branch is judged a folder name at a time too (0.32.1).
    expect(redactLive('git merge mypi/research/speed-why-467b705-ad0811')).toBe(
      'git merge mypi/research/speed-why-467b705-ad0811',
    );
    expect(redactLive('feat/k3j9x7q2m8w4z6r1t5y0p3n7b2v8c4h6d9')).toBe('feat/[REDACTED]');
  });
});

describe('trust', () => {
  it('belongs to one server and account, and forgets browsers unused for 90 days', () => {
    const state = mkdtempSync(join(tmpdir(), 'mypi-trust-'));
    const fresh = readTrust(state, 'https://cloud', 'u1');
    expect(fresh).toMatchObject({ mode: 'off', browsers: [], link: null });
    writeFileSync(
      join(state, 'remote.json'),
      JSON.stringify({
        ...fresh,
        mode: 'full',
        browsers: [
          { key: 'k1', id: 'i1', label: 'Old', added: 0, used: Date.now() - FADE - 1 },
          { key: 'k2', id: 'i2', label: 'New', added: 0, used: Date.now() },
        ],
      }),
    );
    expect(readTrust(state, 'https://cloud', 'u1').browsers.map((b) => b.label)).toEqual(['New']);
    // Another account on the same computer starts empty, with a key of its own.
    const other = readTrust(state, 'https://cloud', 'u2');
    expect(other).toMatchObject({ mode: 'off', browsers: [] });
    expect(other.publicKey).not.toBe(fresh.publicKey);
  });
});
