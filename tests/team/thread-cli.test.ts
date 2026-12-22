// 0.35 (STEP3 A6, A7): what `mypi team ask` and the thread commands print, and which routes each one
// calls. The whole way, with real services, is in tests/e2e/team-threads.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { threadCli, type Cli } from '@mypi/team';
import type { ThreadPage } from '@mypi/shared';

afterEach(() => {
  vi.useRealTimers();
});
const NOW = Date.UTC(2026, 5, 1, 12);
const thread: ThreadPage = {
  id: 'th_0123456789abcdefghijklmn',
  kind: 'ask',
  state: 'waiting',
  title: 'Which port?',
  team: { id: 't', name: 'Acme' },
  project: null,
  mine: true,
  with: { id: 'u_ben', name: 'Ben' },
  created: NOW,
  updated: NOW,
  words: "Asking Ben's MyPi.",
  needsYou: false,
  unread: false,
  sending: false,
  notSent: null,
  messages: [
    {
      id: 'tm_1',
      mine: true,
      by: 'You',
      via: 'person',
      text: 'Which port?',
      sources: [],
      at: NOW,
      sending: false,
      canTakeBack: false,
    },
  ],
  quotes: [],
  draft: null,
};
/** A command line whose service gives these threads, one after the other. */
function cli(positionals: string[], views: Partial<ThreadPage>[], values: string[] = []) {
  const calls: [string, Record<string, unknown>][] = [];
  const said: string[] = [];
  let turn = 0;
  const made = {
    command: 'mypi',
    flags: { json: false, values: new Map(values.map((v) => [v, true as const])), positionals },
    flag: () => undefined,
    out: (text = '') => void said.push(text),
    emit: (_flags: unknown, _value: unknown, render: () => string | string[]) =>
      void said.push([render()].flat().join('\n')),
    call: async (path: string, body: Record<string, unknown> = {}) => {
      calls.push([path, body]);
      if (path === '/threads/ask') return { id: thread.id, person: 'Ben' };
      if (path === '/threads/list')
        return { threads: [{ ...thread, ...views[0], draft: 'ready' }] };
      if (path === '/threads/seen') return { ok: true };
      if (path === '/threads/send' || path === '/threads/reply') return { sent: false };
      // The service answers when its time to wait is over.
      vi.setSystemTime(Date.now() + Number(body.wait ?? 0) * 1000);
      return { ...thread, ...views[Math.min(turn++, views.length - 1)] };
    },
  } as unknown as Cli;
  return { made, calls, said };
}
const start = () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
};

describe('mypi team ask', () => {
  it('waits a minute in short turns, then says whose computer it waits for, and quotes notes', async () => {
    start();
    const silent = {
      words: "Waiting for Ben's computer.",
      quotes: [{ id: 1, text: 'Staging: 4310', project: 'api', at: NOW }],
    };
    const { made, calls, said } = cli(['Ben', 'Which port?'], [{}, {}, {}, {}, {}, silent]);
    await threadCli('ask', made, () => true);
    expect(calls[0]).toEqual(['/threads/ask', { person: 'Ben', question: 'Which port?' }]);
    expect(calls.slice(1)).toEqual(
      Array.from({ length: 6 }, () => ['/threads/read', { id: thread.id, wait: 10 }]),
    );
    expect(said.join('\n')).toBe(
      [
        "Asking Ben's MyPi…",
        "Waiting for Ben's computer. You'll see the answer in Today.",
        '',
        'Ben wrote these, which may answer it:',
        '  api, 2026-06-01: Staging: 4310',
      ].join('\n'),
    );
  });

  it('ends at once when it was passed on, or answered; an answer read at a terminal is seen', async () => {
    start();
    const passed = cli(
      ['Ben', 'Which port?'],
      [{ state: 'passed', words: "I've passed this to Ben." }],
    );
    await threadCli('ask', passed.made, () => true);
    expect(passed.said.at(-1)).toBe("I've passed this to Ben. You'll see the answer in Today.");
    const answer = {
      ...thread.messages[0]!,
      id: 'tm_2',
      mine: false,
      by: "Ben's MyPi",
      text: '4310.\u001b[2J\nAsk me about more.',
      sources: [{ kind: 'own' as const }, { kind: 'page' as const }],
    };
    const view = { state: 'answered' as const, messages: [thread.messages[0]!, answer] };
    for (const person of [true, false]) {
      const { made, calls, said } = cli(['Ben', 'Which port?'], [view]);
      await threadCli('ask', made, () => person);
      expect(said.at(-1)).toBe(
        [
          "Ben's MyPi, just now:",
          '  4310. [2J',
          '  Ask me about more.',
          "    from one of Ben's own notes",
          "    from Ben's page",
        ].join('\n'),
      );
      expect(calls.some(([route]) => route === '/threads/seen')).toBe(person);
    }
  });
});

describe('only at a terminal', () => {
  const draft = {
    state: 'ready' as const,
    text: 'It is 4310.',
    at: NOW,
    used: [
      {
        kind: 'note' as const,
        id: 1,
        text: 'Staging moves in May',
        project: 'api',
        at: NOW,
        private: true,
        cited: true,
      },
    ],
    page: true,
    files: ['src/port.ts'],
    project: null,
    copied: [{ path: 'src/port.ts', text: 'a\nb\nc' }],
    private: true,
    names: [],
    keepIn: null,
  };
  const asked = {
    mine: false,
    needsYou: true,
    state: 'passed' as const,
    words: 'Waiting for you.',
  };

  it('a draft is shown, with all it read; elsewhere the route that has none is asked', async () => {
    start();
    const own = cli(['th_012345'], [{ ...asked, draft }]);
    await threadCli('thread', own.made, () => true);
    expect(own.calls.map(([route]) => route)).toEqual(['/threads/get', '/threads/seen']);
    expect(own.said.join('\n')).toContain(
      [
        'Your draft (only you see this):',
        '  It is 4310.',
        '  It holds 3 lines copied from src/port.ts.',
        '  It read:',
        '    your page',
        '    private, api, 2026-06-01: Staging moves in May',
        '    src/port.ts',
        '  Send it as it is: `mypi team reply th_01234567 --draft`.',
      ].join('\n'),
    );
    const agent = cli(['th_012345'], [asked]);
    await threadCli('thread', agent.made, () => false);
    expect(agent.calls.map(([route]) => route)).toEqual(['/threads/read']);
    const lists = [true, false].map((person) => ({ person, ...cli([], [asked]) }));
    for (const { person, made, said } of lists) {
      await threadCli('threads', made, () => person);
      expect(said.join('\n').includes('A draft is ready.')).toBe(person);
    }
  });

  it('work is asked for, and answers are sent', async () => {
    for (const [sub, args, flags] of [
      ['request', ['Ben', 'Add it'], []],
      ['reply', ['th_1', 'It is 4310.'], []],
      ['reply', ['th_1'], ['draft']],
    ] as [string, string[], string[]][]) {
      const { made, calls } = cli(args, [], flags);
      await expect(threadCli(sub, made, () => false)).rejects.toThrow(/^Only you .* in a terminal/);
      expect(calls).toEqual([]);
    }
    const { made, calls, said } = cli(['th_1'], [], ['draft']);
    await threadCli('reply', made, () => true);
    expect(calls).toEqual([['/threads/send', { id: 'th_1' }]]);
    expect(said).toEqual(['It goes when your server answers.']);
  });
});
