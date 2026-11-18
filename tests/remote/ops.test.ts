import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classOf,
  FADE,
  Feeds,
  maskResult,
  offeredOps,
  OPS,
  readTrust,
  refusal,
} from '@mypi/remote';
import type { DaemonEvent } from '@mypi/shared';
import { EXPOSED_ROUTES } from '../../apps/mypi/src/daemon/http.js';

// What a paired browser may ask a memory to do is decided on the computer, op by op.
const roots = () => ['/work/api'];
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

  it('classes by the body where it decides', () => {
    expect(classOf('memory/settings', {})).toBe('read');
    expect(classOf('memory/settings', { patch: { model: 'x' } })).toBe('change');
    expect(classOf('research/plan', { op: 'add' })).toBe('run');
    expect(classOf('research/plan', { op: 'status' })).toBe('change');
    expect(classOf('memory/unknown', {})).toBeNull();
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
