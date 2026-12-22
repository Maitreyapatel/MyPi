// Alerts open their item (0.31, A1): a question, a finished or a failed run opens the run's page,
// and a watch that got worse opens the watch's page, on the address Today's alerts use: the
// computer's page in MyPi Cloud with remote use on, else the local page.
import { describe, expect, it } from 'vitest';
import type { DaemonEvent } from '@mypi/shared';
import { messageFor, todayAddress } from '../../apps/mypi/src/daemon/notify.js';
import { itemLabel, kindLabel, KIND_LABEL } from '../../apps/web/src/today/feed.js';

const local = todayAddress(null, 4000)!;
const remote = todayAddress({ mode: 'view', server: 'https://cloud.example/', link: 'l 1' }, 4000)!;
const alert = (event: { type: string; [key: string]: unknown }, base?: string) =>
  messageFor({ at: 1, name: 'speed', ...event } satisfies DaemonEvent, {}, base);
const question = { type: 'research.question', notify: true, task: 't 1', text: 'Use the cache?' };
const done = { type: 'research.done', task: 't1', baseline: 9, best: 5, kept: 1, experiments: 2 };
const failed = { type: 'research.failed', task: 't1', error: 'no model' };
const watch = {
  type: 'research.watch',
  watch: 'w1',
  state: 'tripped',
  text: 'latency_ms got worse: 512 → 640 ms at abc1234',
  branch: 'main',
  project: 'api',
};

describe('where an alert opens', () => {
  it('a run’s question, end and failure open the run, on this computer', () => {
    expect(local).toBe('http://127.0.0.1:4000/');
    expect(alert(question, local)?.url).toBe('http://127.0.0.1:4000/#/research/t%201');
    expect(alert(done, local)?.url).toBe('http://127.0.0.1:4000/#/research/t1');
    expect(alert(failed, local)?.url).toBe('http://127.0.0.1:4000/#/research/t1');
  });

  it('with remote use, the same pages on the computer’s page in MyPi Cloud', () => {
    expect(remote).toBe('https://cloud.example/app/computer/l%201#/');
    expect(alert(question, remote)?.url).toBe(
      'https://cloud.example/app/computer/l%201#/research/t%201',
    );
    expect(alert(done, remote)?.url).toBe('https://cloud.example/app/computer/l%201#/research/t1');
    expect(alert(failed, remote)?.url).toBe(
      'https://cloud.example/app/computer/l%201#/research/t1',
    );
    expect(alert(watch, remote)?.url).toBe('https://cloud.example/app/computer/l%201#/watch/w1');
  });

  it('a watch that got worse, or could not measure, opens the watch', () => {
    expect(alert(watch, local)).toEqual({
      title: 'MyPi · speed got worse',
      body: 'latency_ms got worse: 512 → 640 ms at abc1234',
      detail: 'On main in api.',
      priority: 'high',
      url: 'http://127.0.0.1:4000/#/watch/w1',
    });
    expect(
      alert({ ...watch, state: 'failing', text: 'Could not measure: setup failed' }, local),
    ).toMatchObject({
      title: 'MyPi · speed could not measure',
      priority: 'default',
      url: 'http://127.0.0.1:4000/#/watch/w1',
    });
  });

  it('with no address, or an alert about no one item, it opens Today as before', () => {
    for (const event of [question, done, failed, watch])
      expect(alert(event)).not.toHaveProperty('url');
    expect(alert({ type: 'mypi.summary', text: 'A quiet day.' }, local)).not.toHaveProperty('url');
    expect(alert({ ...done, task: undefined }, local)).not.toHaveProperty('url');
  });
});

describe('an alert about a thread with a teammate (0.35)', () => {
  const asked = {
    type: 'team.ask',
    thread: 'th_1',
    message: 'Ann asks your MyPi a question it passed to you.',
    detail: 'Which port does staging use?',
  };
  const said = (event: Record<string, unknown>, settings = {}) =>
    messageFor({ at: 1, ...asked, ...event } as DaemonEvent, settings, local)!;

  it('opens the thread; what was asked is the detail, which a phone gets only if you want it', () => {
    expect(said({})).toEqual({
      title: 'MyPi · team',
      body: 'Ann asks your MyPi a question it passed to you.',
      detail: 'Which port does staging use?',
      priority: 'default',
      url: 'http://127.0.0.1:4000/#/threads/th_1',
    });
    expect(said({ type: 'team.answer', message: 'Ben answered.' }).body).toBe('Ben answered.');
  });

  it('is off with alert-team', () => {
    expect(said({}, { notifyTeam: false })).toBeNull();
  });
});

it('a kind of Today item a page does not know still gets a label', () => {
  expect(KIND_LABEL.watch).toBe('Watch');
  expect(kindLabel('watch')).toBe('Watch');
  expect(kindLabel('question')).toBe('Question');
  expect(kindLabel('something-newer')).toBe('To do');
  // A second look at an answer (0.35) is an `ask`, and nobody asks.
  expect(itemLabel({ id: 'ask:th_1', kind: 'ask' })).toBe('A teammate asks');
  expect(itemLabel({ id: 'look:th_1', kind: 'ask' })).toBe('After an answer');
});
