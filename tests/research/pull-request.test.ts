// `mypi research pr` (0.33): the pull request's title, and its body: the run's evidence card, then
// the report folded away, without the chart and the names of files that stay on this computer.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  openPullRequest,
  pullRequestBody,
  pullRequestIn,
  pullRequestTitle,
  reportForPullRequest,
  reportMarkdown,
  requestCommit,
  requestReport,
  requestTitle,
  type Answered,
  type Proposal,
  type TaskRecord,
} from '@mypi/research';
import type { EvidenceGap, ExperimentView } from '@mypi/shared';
import { fakeHub, type FakeHub, type HubState } from '../helpers/fake-hub.js';
import { clone } from '../helpers/request-work.js';
import { git, tempDir } from '../helpers/tmp.js';

/** A finished run's real report, as `reportMarkdown` writes it. */
function report() {
  const task = {
    name: 'speed',
    kind: 'optimize',
    spec: { kind: 'optimize', goal: 'Make the tests faster', budget: { maxRuns: 3 }, metric: {} },
    metricName: 'test_seconds',
    direction: 'minimize',
    state: 'done',
    stopReason: 'budget',
    branch: 'mypi/speed',
    baseline: 412,
    best: 338,
    tokensIn: 10,
    tokensOut: 5,
    cost: 0,
    confirmation: null,
    calibration: null,
    noise: null,
    review: [],
  } as unknown as TaskRecord;
  const kept = {
    n: 1,
    lane: 1,
    status: 'kept',
    metric: 338,
    delta: -74,
    hypothesis: 'Run test files in 4 workers',
  } as ExperimentView;
  return reportMarkdown(task, [kept], { diffStat: '', lessons: ['Workers help.'], nextIdeas: [] });
}

describe('the report in a pull request', () => {
  it('leaves out the chart and the line naming the files on this computer, and nothing else', () => {
    const full = report();
    expect(full).toContain('![metric chart](chart.svg)');
    expect(full).toContain('Raw rows: results.tsv · agent transcripts: sessions/');
    const shown = reportForPullRequest(full);
    expect(shown).not.toContain('chart.svg');
    expect(shown).not.toContain('results.tsv');
    expect(shown).not.toMatch(/\n{3}/);
    // Every other line is there, in order.
    const rest = full
      .split('\n')
      .filter((line) => line.trim() && !line.includes('chart.svg') && !line.includes('Raw rows'));
    expect(shown.split('\n').filter((line) => line.trim())).toEqual(rest);
    expect(shown).toMatch(/^# Research report: speed\n\n\*\*Goal:\*\* Make the tests faster/);
    expect(shown).toContain('## What worked\n\n- #1 Run test files in 4 workers');
  });

  it('comes after the card, folded away; with no card it is the body, as before', () => {
    const card = '<!-- mypi-evidence v1 -->\n### MyPi evidence: complete\n\n<sub>x</sub>\n';
    const body = pullRequestBody(card, report(), 'speed');
    expect(body).toBe(
      `${card}\n<details><summary>Full report</summary>\n\n${reportForPullRequest(report())}\n\n</details>\n`,
    );
    expect(pullRequestBody(null, report(), 'speed')).toBe(reportForPullRequest(report()));
  });

  it('is cut to fit GitHub, and says where the rest is', () => {
    const card = `<!-- mypi-evidence v1 -->\n${'c'.repeat(59_000)}\n`;
    const long = `# Research report: speed\n\n${'line of the report\n'.repeat(10_000)}`;
    const body = pullRequestBody(card, long, 'speed');
    expect(body.length).toBeLessThanOrEqual(65_000);
    expect(body.startsWith(card)).toBe(true);
    expect(body).toContain(
      '…\n\nThe report goes on: `mypi research report speed` shows all of it.\n\n</details>\n',
    );
  });
});

describe('the title of a pull request', () => {
  const run = {
    name: 'speed',
    kind: 'optimize',
    metricName: 'test_seconds',
    baseline: 412,
    best: 338,
  };
  it('names the metric and its numbers only when the run measured them', () => {
    expect(pullRequestTitle(run as never)).toBe('research: speed (test_seconds 412 → 338)');
    expect(pullRequestTitle({ ...run, kind: 'build', metricName: null } as never)).toBe(
      'research: speed',
    );
    expect(pullRequestTitle({ ...run, kind: 'build' } as never)).toBe('research: speed');
    expect(pullRequestTitle({ ...run, best: null } as never)).toBe('research: speed');
    expect(pullRequestTitle({ ...run, metricName: null } as never)).toBe('research: speed');
  });
});

describe('from a run’s branch to its pull request', () => {
  const BRANCH = 'mypi/research/speed-1a2b3c';
  let dir: { path: string; cleanup: () => Promise<void> };
  let hub: FakeHub;
  let restore: () => void;
  let repo: string;
  let origin: string;
  let commit: string;
  beforeEach(async () => {
    dir = await tempDir('mypi-pr-');
    ({ repo, origin } = await clone(dir.path));
    git(repo, 'checkout', '-q', '-b', BRANCH);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'Name the field state');
    commit = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', 'main');
    hub = fakeHub(dir.path);
    restore = hub.use();
  });
  afterEach(async () => {
    restore();
    await dir.cleanup();
  });
  const proposal = (more: Partial<Proposal> = {}): Proposal => ({
    ...{ repo, branch: BRANCH, title: 'research: speed', body: 'The card.' },
    ...more,
  });
  const into = { key: 'github.com/acme/api', base: 'main' };
  /** The same two programs, as a terminal runs them. */
  const terminal = (program: string, args: string[], cwd: string) =>
    new Promise<Answered>((resolve) =>
      execFile(program, args, { cwd }, (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code) || 1 : 0, stdout, stderr }),
      ),
    );
  const refusal = (more: Partial<Proposal> = {}) =>
    openPullRequest(proposal(more)).then(
      () => 'it went',
      (error: { message: string; fix: string }) => `${error.message} ${error.fix}`,
    );

  it('at a terminal: the two commands of before, and no other that changes anything', async () => {
    const made = await openPullRequest(proposal(), terminal);
    expect(made).toEqual({ url: 'https://github.com/acme/api/pull/7', number: 7 });
    expect(hub.calls()).toEqual([
      { program: 'git', args: ['push', '-u', 'origin', BRANCH] },
      {
        program: 'gh',
        args: [
          ...['pr', 'create', '--draft', '--head', BRANCH],
          ...['--title', 'research: speed', '--body', 'The card.'],
        ],
      },
    ]);
    expect(git(origin, 'rev-parse', BRANCH)).toBe(commit);
  });

  it('the project’s own `pre-push` hook runs at a terminal, and never in the background', async () => {
    const ran = join(dir.path, 'hook-ran');
    // As many projects have it: a folder of hooks they committed, which an install turned on.
    for (const folder of ['.git/hooks', '.hooks']) {
      const hook = join(repo, folder, 'pre-push');
      mkdirSync(dirname(hook), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
      if (folder === '.hooks') git(repo, 'config', 'core.hooksPath', '.hooks');
      await openPullRequest(proposal({ commit, into }));
      expect(existsSync(ran), folder).toBe(false);
      git(origin, 'update-ref', '-d', `refs/heads/${BRANCH}`);
      await openPullRequest(proposal(), terminal);
      expect(existsSync(ran), folder).toBe(true);
      rmSync(ran);
      git(origin, 'update-ref', '-d', `refs/heads/${BRANCH}`);
    }
  });

  it('done again, it finds the one that is there', async () => {
    const first = await openPullRequest(proposal({ commit, into }));
    expect(first).toEqual({ url: 'https://github.com/acme/api/pull/7', number: 7 });
    expect(await openPullRequest(proposal({ commit, into }))).toEqual(first);
    expect(await openPullRequest(proposal(), terminal)).toEqual(first);
    expect(hub.pulls()).toHaveLength(1);
    // Also from a `gh` that says no address.
    hub.set({ gh: 'silent' });
    git(repo, 'branch', `${BRANCH}x`, BRANCH);
    expect(await openPullRequest(proposal({ branch: `${BRANCH}x` }))).toMatchObject({ number: 8 });
  });

  it('what was checked is what goes, to its own branch and into the project it is for', async () => {
    // Git is set up to force, to push tags along, and to write a run's branches to the default one.
    git(repo, 'config', 'push.followTags', 'true');
    git(repo, 'config', 'remote.origin.push', `+refs/heads/${BRANCH}:refs/heads/main`);
    git(repo, 'tag', '-a', 'secret-tag', '-m', 'mine', commit);
    const main = git(origin, 'rev-parse', 'main');
    await openPullRequest(proposal({ commit, into }));
    expect(git(origin, 'tag')).toBe('');
    await openPullRequest(proposal(), terminal);
    expect(git(origin, 'rev-parse', 'main')).toBe(main);
    expect(git(origin, 'rev-parse', BRANCH)).toBe(commit);
    expect(hub.changes()[1]!.args).toEqual([
      ...['pr', 'create', '--draft', '--head', BRANCH],
      ...['--repo', 'github.com/acme/api', '--base', 'main'],
      ...['--title', 'research: speed', '--body', 'The card.'],
    ]);
  });

  it('never forces, never merges, and pushes no branch that is not MyPi’s', async () => {
    for (const branch of [
      'main',
      'master',
      'HEAD',
      'refs/heads/main',
      'mypi/../main',
      '+mypi/x',
      '-f',
    ])
      expect(await refusal({ branch }), branch).toContain('Only the result of a run is proposed');
    expect(hub.calls()).toEqual([]);
    // Someone pushed to a branch of that name.
    git(origin, 'checkout', '-q', '-b', BRANCH);
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'theirs');
    git(origin, 'checkout', '-q', 'main');
    const theirs = git(origin, 'rev-parse', BRANCH);
    expect(await refusal({ commit, into })).toBe(
      `The remote has a branch of this name with other commits, so nothing was pushed. Look at ${BRANCH} there. Delete it if nobody needs it, then try again.`,
    );
    expect(git(origin, 'rev-parse', BRANCH)).toBe(theirs);
    expect(hub.pulls()).toEqual([]);
    const all = hub.calls().flatMap((call) => call.args);
    for (const word of ['--force', '-f', '--force-with-lease', '--mirror', '--all', 'merge'])
      expect(all).not.toContain(word);
    expect(all.filter((word) => word.startsWith('+'))).toEqual([]);
  });

  it('the branch moved since it was checked: nothing goes', async () => {
    git(repo, 'checkout', '-q', BRANCH);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'more');
    git(repo, 'checkout', '-q', 'main');
    expect(await refusal({ commit, into })).toContain(
      'The branch has other commits than the ones MyPi checked, so nothing was pushed.',
    );
    git(repo, 'branch', '-q', '-D', BRANCH);
    expect(await refusal({ commit, into })).toContain('The run’s branch is gone');
    expect(hub.changes()).toEqual([]);
  });

  it.each([
    [{ gh: 'out' }, '`gh` is not signed in. Run `gh auth login`, then try again.', 0],
    [
      {
        push: {
          code: 128,
          says: 'remote: Permission to acme/api.git denied to ben.\nfatal: unable to access: The requested URL returned error: 403',
        },
      },
      'You may not push to this repository, so nothing was pushed. Ask for write access to it, then try again.',
      1,
    ],
    [
      { push: { code: 1, says: 'remote: error: GH006: Protected branch update failed' } },
      'You may not push to this repository, so nothing was pushed. Ask for write access to it, then try again.',
      1,
    ],
    [
      {
        push: {
          code: 128,
          says: "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
        },
      },
      'git could not sign in to the remote, so nothing was pushed. Run `git push` once in this repository in a terminal, or `gh auth setup-git`. Then try again.',
      1,
    ],
    [
      { push: { code: 128, says: 'fatal: unable to access: Could not resolve host: github.com' } },
      'The remote could not be reached, so nothing was pushed. Look at your network, then try again.',
      1,
    ],
    [
      {
        gh: {
          code: 1,
          says: 'pull request create failed: GraphQL: No commits between main and x (createPullRequest)',
        },
      },
      'The main branch has this change already, so there is nothing to propose. Look at the project’s newest commits.',
      2,
    ],
    [
      {
        gh: {
          code: 1,
          says: 'GraphQL: Resource not accessible by personal access token (createPullRequest)',
        },
      },
      'GitHub did not let you open a pull request there. The branch is pushed. Ask for access to the project, then try again.',
      2,
    ],
  ] as [HubState, string, number][])(
    '%j is one sentence, and what to do',
    async (state, says, changes) => {
      hub.set(state);
      expect(await refusal({ commit, into })).toBe(says);
      expect(hub.changes()).toHaveLength(changes);
      // Then it can be tried again.
      hub.set({});
      expect(await openPullRequest(proposal({ commit, into }))).toMatchObject({ number: 7 });
    },
  );

  it('no `gh` here, and no remote: nothing is pushed', async () => {
    rmSync(join(hub.bin, 'gh'));
    // The real one, if there is one, must never be found.
    process.env.PATH = hub.bin;
    expect(await refusal({ commit, into })).toBe(
      'The GitHub command `gh` is not on this computer. Install it from cli.github.com and run `gh auth login`. Then try again.',
    );
    git(repo, 'remote', 'remove', 'origin');
    expect(await refusal({ commit, into })).toContain('This project has no remote called origin');
    expect(await openPullRequest(proposal(), terminal).catch((e: Error) => e.message)).toContain(
      'This project has no remote called origin',
    );
    expect(hub.pulls()).toEqual([]);
  });

  it('what else git says is shown as its last line, with no password in it', async () => {
    const token = ['ghp', 'abcdefghij0123456789'].join('_');
    hub.set({
      push: {
        code: 1,
        says: `error: odd https://ben:${token}@github.com/acme/api.git\nerror: failed to push some refs`,
      },
    });
    const said = await refusal({ commit, into });
    expect(said).toBe(
      'git could not push the branch. It said: error: odd https://github.com/acme/api.git',
    );
  });
});

describe('the words of a pull request for a teammate', () => {
  it('its commit is the title, then the agent’s sentence whole, and closes and calls nothing', () => {
    const goal = 'The orders route names its field `state`. Nothing else changes.';
    const said =
      'Named the field `state` in the route and in its test, as @dara asked in #12, since every page reads it from there and none of them knows of `status`.';
    const commit = requestCommit({ goal }, said);
    const [title, blank, ...body] = commit.split('\n');
    expect([title, blank]).toEqual(['The orders route names its field `state`', '']);
    expect(body.join(' ')).toBe(said.replace('@dara', 'dara').replace('#12', 'no. 12'));
    expect(Math.max(...body.map((line) => line.length))).toBeLessThanOrEqual(72);
    // What the agent said was for the agents alone, or nothing: the title says it.
    for (const none of ['A change for the goal.', '  '])
      expect(requestCommit({ goal, pull: { title: 'Name it' } }, none)).toBe('Name it');
  });
  describe('the report under its card', () => {
    const task = {
      name: 'request-1a2b3c',
      goal: 'The orders route names its field `state`. Nothing else changes.',
      spec: {
        metric: { command: 'node .mypi/research/request-1a2b3c/state.test.js' },
        check: 'npm test',
      },
      baseline: 0,
      confirmation: { effect: 3 },
      opinion: [{ verdict: 'pass', reasons: [], model: 'codex/default' }],
      checker: 'codex/default',
    } as unknown as TaskRecord;
    const attempt = (status: string, hypothesis: string | null, note: string | null = null) =>
      ({ status, hypothesis, note }) as ExperimentView;
    const diffStat = 'src/orders.js | 2 +-\n 1 file changed';

    it('is of the work: asked, changed, checked, tried and not checked', () => {
      const attempts = [
        attempt('discarded', 'Renamed it in the list only.', '1 vs 0: 0'),
        attempt('discarded', 'Renamed the list too', 'broke the check (`npm test` exited 1)'),
        attempt('timeout', null, 'agent ran out of time'),
        attempt('cancelled', 'Never counted', 'stopped'),
        attempt('kept', 'Named the field state in the route </details> and its test.'),
      ];
      const gaps: EvidenceGap[] = [
        { kind: 'check-not-run', check: 'lint', command: 'npm run lint' },
        { kind: 'not-repeated' },
      ];
      expect(requestReport(task, attempts, { diffStat, gaps }).split('\n')).toEqual([
        ...['## What was asked', ''],
        ...['The orders route names its field `state`. Nothing else changes.', ''],
        ...['## What changed', ''],
        ...['- Named the field state in the route &lt;/details> and its test.', ''],
        ...['```', 'src/orders.js | 2 +-', ' 1 file changed', '```', ''],
        ...['## How it was checked', ''],
        '- A small test written for this work failed before the change, and passed 3 of 3 times at the end. It is not part of the change.',
        '- `npm test`, the project’s own tests, passed with it.',
        ...['- A second opinion (Codex) agrees.', ''],
        ...['## What was tried and did not work', ''],
        '- Renamed it in the list only: it did not pass the check.',
        '- Renamed the list too: the project’s own tests failed with it.',
        ...['- An attempt: it ran out of time.', ''],
        ...['## What was not checked', ''],
        '- `npm run lint` did not run on this code.',
        '- It was not repeated on a second computer.',
      ]);
    });

    it('says nothing that was not: no failure, no opinion, no test beside the check', () => {
      const alone = {
        ...task,
        spec: { metric: { command: 'npm test' }, check: null },
        opinion: [{ verdict: 'error', reasons: ['no model answers for pi here'], model: null }],
      } as unknown as TaskRecord;
      const text = requestReport(alone, [attempt('kept', 'A change for the goal.')], {
        diffStat,
        gaps: [{ kind: 'no-opinion' }, { kind: 'no-test-change' }],
      });
      expect(text).toContain('## What changed\n\n```\n');
      expect(text).toContain(
        '- `npm test` failed before the change, and passed 3 of 3 times at the end.',
      );
      expect(text).toContain('Nothing else was tried.');
      expect(text).toContain('- Nobody gave a second opinion.\n- No test was added or changed.');
      expect(text).not.toMatch(/second opinion \(|no model answers|own tests/);
    });
  });

  it('its title is the one in the plan, else what the goal says first; an address is only a pull request’s', () => {
    const goal = 'The orders route names its field `state`. Nothing else changes.';
    expect(requestTitle({ goal })).toBe('The orders route names its field `state`');
    expect(requestTitle({ goal, pull: { title: 'Name the field' } })).toBe('Name the field');
    const url = 'https://github.com/acme/api/pull/7';
    expect(pullRequestIn(`Creating…\n${url}\n`)).toEqual({ url, number: 7 });
    expect(pullRequestIn(url, 'github.com/acme/web')).toBeNull();
    for (const text of [
      'http://github.com/acme/api/pull/7',
      'https://ben@github.com/acme/api/pull/7',
      'https://github.com/acme/api/pull/7/files',
      'https://github.com/acme/api/issues/7',
      'https://github.com/acme/api/pull/0',
    ])
      expect(pullRequestIn(text), text).toBeNull();
  });
});
