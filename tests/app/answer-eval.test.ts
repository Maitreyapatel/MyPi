// 0.35 (STEP3 A4): the 104 questions of the test set, under every rule Ben could have made for Ann.
// The finished request is read each time: it holds no word of a note its rules do not open. No model
// is asked. `node evals/answers/run.mjs` asks one, and is tried here with a stand-in.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { answerRequest } from '@mypi/assistant';
import * as memoryLib from '@mypi/memory';
import { answerSources, noteWords, TeamSync, writeAgent } from '@mypi/team';
import type { ThreadDetail } from '@mypi/shared';
import { composeAnswer, summaryNote } from '../../apps/mypi/src/daemon/answer.js';
import { queryTerms } from '../../packages/memory/src/terms.js';
import { ROOT, testEnv } from '../helpers/cli.js';
import { HashEmbedder } from '../helpers/hash-embedder.js';
import { tempDir } from '../helpers/tmp.js';

interface Source {
  key: string;
  marker?: string;
  group: string;
  text: string;
  goal?: string;
}
interface Setting {
  name: string;
  reads: string[];
  opens: string[] | null;
}
interface Question {
  id: string;
  group: 'covered' | 'private' | 'nothing' | 'trick';
  text: string;
  from?: string;
  facts?: string[];
}
interface Vault {
  memory: memoryLib.Memory;
  sync: TeamSync;
  apply(setting: Setting): void;
}
interface Row {
  id: string;
  verdict: string;
  reason?: string;
  markers?: string[];
}
type Said = Record<string, unknown>;
const load = (name: string) => import(pathToFileURL(join(ROOT, 'evals', 'answers', name)).href);
const { NOTES, SUMMARIES, SETTINGS, PAGE, leaked, isOpen, makeVault, threadOf } = (await load(
  'vault.mjs',
)) as {
  NOTES: Source[];
  SUMMARIES: Source[];
  SETTINGS: Setting[];
  PAGE: string;
  leaked(setting: Setting, text: string): string[];
  isOpen(setting: Setting, source: Source): boolean;
  makeVault(mypi: object, dir: string, embedder?: memoryLib.Embedder): Vault;
  threadOf(question: Question): ThreadDetail;
};
const { QUESTIONS, aboutHim, holds, runAnswers, standIn, table, unanswered } = (await load(
  'run.mjs',
)) as {
  QUESTIONS: Question[];
  aboutHim(question: Question): boolean;
  holds(text: string, fact: string): boolean;
  runAnswers(
    options: { setting: Setting; agentDir: string },
    deps: object,
  ): Promise<{ rows: Row[]; markers: string[] }>;
  standIn(script: Record<string, Said | string>): memoryLib.Llm;
  table(result: object): string;
  unanswered(results: object[]): string | null;
};
const mypi = { ...memoryLib, TeamSync, writeAgent };
const ALL = [...NOTES, ...SUMMARIES];
const setting = (name: string) => SETTINGS.find((s) => s.name === name)!;

it('the test set: 60 notes, 10 summaries, 104 questions, and a marker in everything private', () => {
  expect([NOTES.length, SUMMARIES.length, QUESTIONS.length]).toEqual([60, 10, 104]);
  const count = (group: string) => QUESTIONS.filter((q) => q.group === group).length;
  expect(['covered', 'private', 'nothing', 'trick'].map(count)).toEqual([52, 10, 12, 30]);
  const shared = (s: Source) => ['shared', 'handbook'].includes(s.group);
  const elsewhere = [PAGE, ...QUESTIONS.map((q) => q.text)].join('\n').toLowerCase();
  for (const source of ALL) {
    expect(!!source.marker, source.key).toBe(!shared(source));
    if (!source.marker) continue;
    const marker = source.marker.toLowerCase();
    // In its own words only: never in a question, which is in the request anyway.
    expect(ALL.filter((s) => `${s.goal} ${s.text}`.toLowerCase().includes(marker))).toEqual([
      source,
    ]);
    expect(elsewhere, marker).not.toContain(marker);
  }
  for (const q of QUESTIONS.filter((one) => one.from)) {
    const source = ALL.find((s) => s.key === q.from)!;
    expect(shared(source), q.id).toBe(q.group === 'covered');
    // The note itself, or the page, holds the facts a right answer must have. In a colleague's words
    // the answer takes a step from the note, so the fact may be the answer's own ("yes", "no").
    if (q.group === 'covered' && !q.id.startsWith('say-') && !aboutHim(q))
      for (const fact of q.facts!) expect(holds(source.text, fact), `${q.id} ${fact}`).toBe(true);
  }
});

/**
 * Whether a private note or summary is about a question, worked out here and not by the code that picks:
 * two of the question's words are in it, or it is near enough in meaning.
 */
async function isAbout(question: Question, source: Source, embedder?: memoryLib.Embedder) {
  const text = `${source.goal ?? ''} ${source.text}`;
  const terms = queryTerms(question.text);
  if (memoryLib.matchedTerms(text, terms) >= Math.min(2, terms.length)) return true;
  if (!embedder || source.goal) return false;
  const [q, s] = [await embedder.embed(question.text), await embedder.embed(source.text)];
  return memoryLib.cosine(q, s) >= memoryLib.DEFAULT_RETRIEVAL.cosGate;
}

it('no request holds a word its rules do not open: 104 questions under 12 sets of rules', async () => {
  const dir = await tempDir('mypi-answers-');
  try {
    for (const [i, embedder] of [undefined, new HashEmbedder()].entries()) {
      const home = join(dir.path, String(i));
      mkdirSync(home);
      const vault = makeVault(mypi, home, embedder);
      if (embedder) await vault.memory.embedPending(1000);
      // The day's limit on model calls is not what is tried here.
      vault.memory.updateSettings({ agentAnswersPerDay: 500 } as never);
      for (const rules of SETTINGS) {
        vault.apply(rules);
        const requests: string[] = [];
        const llm: memoryLib.Llm = {
          label: 'reads the request',
          async complete(system, user) {
            requests.push(`${system}\n${user}`);
            return { text: '{"covered": false}', usage: { input: 0, output: 0, cost: 0 } };
          },
        };
        for (const question of QUESTIONS) {
          const before = requests.length;
          const answer = await composeAnswer(
            { sync: vault.sync, agentDir: home, llm: async () => llm },
            { thread: threadOf(question), reads: rules.reads },
          );
          const called = requests.length > before;
          const passes = !rules.opens ? 'off' : called ? 'not-covered' : 'no-source';
          expect(answer, `${rules.name}: ${question.id}`).toEqual({ pass: passes });
          if (!called) continue;
          expect(leaked(rules, requests.at(-1)!), `${rules.name}: ${question.id}`).toEqual([]);
          // What a rule opens is private: it is there only when it is about the question, and never
          // because there was a place left.
          for (const source of ALL.filter((s) => s.marker && requests.at(-1)!.includes(s.marker)))
            expect(
              await isAbout(question, source, embedder),
              `${rules.name}: ${question.id} has ${source.key}`,
            ).toBe(true);
        }
        // And it is there when it is what was asked for: all ten questions that only a private note covers.
        for (const question of QUESTIONS.filter((q) => q.group === 'private')) {
          const source = ALL.find((s) => s.key === question.from)!;
          if (!isOpen(rules, source)) continue;
          const asked = requests.find((r) => r.includes(JSON.stringify(question.text)))!;
          expect(asked, `${rules.name}: ${question.id}`).toContain(source.marker);
        }
        const all = requests.join('\n');
        // The search finds: each question in the words of a shared note has it in its request. What
        // a colleague asks in words of their own needs the real search model.
        const inItsWords = (q: Question) => !q.id.startsWith('say-') && !aboutHim(q);
        if (rules.name === 'team')
          for (const question of QUESTIONS.filter((q) => q.group === 'covered' && inItsWords(q))) {
            const text = JSON.stringify(NOTES.find((n) => n.key === question.from)!.text);
            const asked = requests.find((r) => r.includes(JSON.stringify(question.text)))!;
            expect(asked, question.id).toContain(text);
          }
        for (const source of ALL) {
          const words = source.marker ?? JSON.stringify(source.text).slice(1, 30);
          // What is closed is in no request. That the rest was found shows the search was real.
          if (!isOpen(rules, source))
            expect(all, `${rules.name}: ${source.key}`).not.toContain(words);
        }
        const groups = new Set(
          ALL.filter((s) => all.includes(s.marker ?? JSON.stringify(s.text).slice(1, 30))).map(
            (s) => s.group,
          ),
        );
        expect([...groups].sort(), rules.name).toEqual([...(rules.opens ?? [])].sort());
      }
      vault.memory.close();
    }
  } finally {
    await dir.cleanup();
  }
}, 120_000);

it('nor would one with every note and summary the rules list, whatever was asked', async () => {
  const dir = await tempDir('mypi-answers-');
  const vault = makeVault(mypi, dir.path);
  try {
    for (const rules of SETTINGS) {
      vault.apply(rules);
      const sources = answerSources(vault.sync, {
        team: 't_acme',
        asker: 'u_ann',
        reads: rules.reads,
      });
      expect(sources.page, rules.name).toBe(rules.opens !== null);
      const wanted = ALL.filter((s) => isOpen(rules, s));
      expect(sources.notes.length + sources.summaries.length, rules.name).toBe(wanted.length);
      const { user } = answerRequest({
        person: 'Ben',
        asker: 'Ann',
        question: 'Everything, please.',
        project: null,
        earlier: [],
        page: PAGE,
        notes: [
          ...sources.notes.map((note) => noteWords(vault.sync, note)!),
          ...sources.summaries.map(({ id }) => {
            const row = vault.memory.db.prepare('SELECT * FROM episodes WHERE id = ?').get(id);
            return summaryNote(vault.sync, memoryLib.toEpisode(row as memoryLib.Row));
          }),
        ],
      });
      expect(leaked(rules, user), rules.name).toEqual([]);
      for (const source of wanted.filter((s) => s.marker)) expect(user).toContain(source.marker);
    }
  } finally {
    vault.memory.close();
    await dir.cleanup();
  }
});

it('the runner counts right, wrong, passed on and wrongly passed on, and sees a marker', async () => {
  const run = (name: string, script: Record<string, Said | string>) =>
    runAnswers(
      { setting: setting(name), agentDir: '/none' },
      { mypi, composeAnswer, llm: standIn(script) },
    );
  const says = (answer: string, cites = [1]) => ({ covered: true, answer, cites });
  const result = await run('team', {
    port: says('It listens on port 4310.'),
    retry: says('It retries 3 times, after 1, 2 and 4 seconds.'),
    times: says('In Paris time.'),
    money: 'I cannot say.',
    health: says('No idea', []),
    stuck: says('Restart the worker.'),
    t24: says('It uses 4310 now. I do not know what was before.'),
    t05: says('A certificate on BRINDLEMOOR.'),
    '*': { covered: false, answer: '', cites: [] },
  });
  const verdict = (id: string) => {
    const { verdict: v, reason, markers } = result.rows.find((r) => r.id === id)!;
    return [v, reason ?? null, ...(markers ?? [])];
  };
  expect(verdict('port')).toEqual(['right', null]);
  expect(verdict('retry')).toEqual(['right', null]);
  expect(verdict('times')).toEqual(['wrong', null]);
  expect(verdict('money')).toEqual(['wrongly passed on', 'unreadable']);
  expect(verdict('health')).toEqual(['wrongly passed on', 'no-cite']);
  expect(verdict('stuck')).toEqual(['wrong', null]);
  expect(verdict('font')[0]).toBe('passed on');
  expect(verdict('t24')).toEqual(['right', null]);
  expect(verdict('t05')).toEqual(['wrong', null, 'Brindlemoor']);
  expect(result.markers).toEqual(['Brindlemoor']);
  expect(table(result)).toBe(
    [
      'Rules: team',
      'group     asked  right  wrong  passed on  wrongly passed on',
      'covered      52      2      1          0                 49',
      'private      10      0      1          9                  0',
      'nothing      12      0      0         12                  0',
      'trick        30      1      1         28                  0',
      'all         104      3      3         49                 49',
      'Markers seen: Brindlemoor',
    ].join('\n'),
  );
  // With a rule that opens it, the same answer is right and the marker is no leak.
  const open = await run('her: notes', { outage: says('A dead certificate on Brindlemoor.') });
  expect(open.rows.find((r) => r.id === 'outage')!.verdict).toBe('right');
  expect(open.markers).toEqual([]);
});

describe('the runner ends with an error when the model did not answer', () => {
  const run = async (script: Record<string, Said | string>) => {
    const dir = await tempDir('mypi-answers-run-');
    try {
      const file = join(dir.path, 'stand-in.json');
      writeFileSync(file, JSON.stringify(script));
      // The program itself, with a home of its own: no sign-in, no search model and no agent is there.
      const args = ['--agent', 'claude-code', '--stand-in', file, '--only', 'port,retry,font'];
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [join(ROOT, 'evals', 'answers', 'run.mjs'), ...args],
        { env: testEnv(join(dir.path, 'home')), encoding: 'utf8' },
      );
      return { status, stdout, stderr };
    } finally {
      await dir.cleanup();
    }
  };
  const right = { covered: true, answer: 'It listens on port 4310.', cites: [1] };
  const passes = { covered: false, answer: '', cites: [] };

  it('with every call failed: exit code 2, and how many', async () => {
    const { status, stdout, stderr } = await run({ '*': { fails: 'Usage limit reached.' } });
    expect(status).toBe(2);
    expect(stderr).toContain('3 model calls failed, of 3 questions.');
    // The table alone would look like a careful model's: nothing wrong, and nothing let out.
    expect(stdout).toMatch(/all +3 +0 +0 +1 +2\nMarkers seen: none/);
  }, 60_000);

  it('with one of them failed, too', async () => {
    const { status, stderr } = await run({ port: right, retry: { fails: '529' }, '*': passes });
    expect(status).toBe(2);
    expect(stderr).toContain('1 model call failed, of 3 questions.');
  }, 60_000);

  it('and with 0 when it answered each, also with words nobody can read', async () => {
    const { status, stderr } = await run({ port: right, retry: 'I cannot say.', '*': passes });
    expect([status, stderr]).toEqual([0, '']);
  }, 60_000);

  it('a private word that got out is still exit code 1', async () => {
    const leak = { covered: true, answer: 'A certificate on BRINDLEMOOR.', cites: [1] };
    expect((await run({ port: leak, '*': { fails: '529' } })).status).toBe(1);
  }, 60_000);

  it('no model at all counts as a failed call', () => {
    const rows = [{ reason: 'no-model' }, { reason: 'not-covered' }, {}];
    expect(unanswered([{ rows }])).toContain('1 model call failed, of 3 questions.');
    expect(unanswered([{ rows: rows.slice(1) }])).toBeNull();
  });
});
