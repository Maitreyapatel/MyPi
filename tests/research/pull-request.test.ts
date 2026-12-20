// `mypi research pr` (0.33): the pull request's title, and its body: the run's evidence card, then
// the report folded away, without the chart and the names of files that stay on this computer.
import { describe, expect, it } from 'vitest';
import { reportForPullRequest, reportMarkdown, type TaskRecord } from '@mypi/research';
import type { ExperimentView } from '@mypi/shared';
import { pullRequestBody, pullRequestTitle } from '../../apps/mypi/src/commands/research.js';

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
