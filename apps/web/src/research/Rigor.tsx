import { useState } from 'react';
import type { TaskView } from '@mypi/shared';
import { fmt } from '../util.js';
import { act } from './Workspace.js';

const VERDICT: Record<string, string> = {
  confirmed: 'Confirmed',
  'not confirmed': 'Not confirmed',
  worse: 'Worse than baseline',
  skipped: 'Not checked',
  incomplete: 'Incomplete',
};
/** How trustworthy the result is: measured noise, the confirmation re-run, and setup checks. */
export function RigorCard({ task }: { task: TaskView }) {
  const { calibration: cal, confirmation: conf, review, noise } = task;
  const pooled = noise && cal && noise.df > cal.runs.length - 1 ? noise : null;
  const [error, setError] = useState('');
  const again =
    (task.state === 'done' || task.state === 'stopped') &&
    task.kind === 'optimize' &&
    Boolean(cal) &&
    task.kept > 0;
  const warnings = review.filter((r) => r.severity !== 'low');
  // Since 0.21 a kept change is measured again unless the metric has no noise at all.
  const firmed = task.kind === 'optimize' && task.kept > 0 && Boolean(cal) && !noise?.exact;
  if (!cal && !conf && !warnings.length) return null;
  return (
    <section className="rigor" aria-labelledby="run-sure">
      <h3 id="run-sure">How sure</h3>
      {conf && (
        <p>
          <span className={`badge verdict ${conf.verdict.replace(' ', '-')}`}>
            {VERDICT[conf.verdict]}
          </span>{' '}
          {conf.line
            .replace(/: (confirmed|not confirmed|worse|flaky)\.?$/, '')
            .replace(': incomplete, ', ': ')}
        </p>
      )}
      {again && (
        <p className="small">
          <button
            title="Measure the baseline and the best version alternately, 3 more times, and update the report."
            onClick={() =>
              void act('research/confirm', { task: task.id, pairs: 3 }, task.id).catch(
                (e: unknown) => setError(String((e as Error).message ?? e)),
              )
            }
          >
            Check again
          </button>{' '}
          {error && <span className="notice error">{error}</span>}
        </p>
      )}
      {cal && (
        <p className="small">
          <strong>Noise:</strong> ±{fmt(cal.sd)} between identical runs ({cal.runs.length} baseline
          runs, mean {fmt(cal.mean)}). Each change gets {cal.repeat}{' '}
          {cal.repeat === 1 ? 'run' : 'runs'} first, and more when it looks promising. A gain counts
          when it beats the noise
          {cal.threshold > 0 ? ` and your minimum of ${fmt(cal.threshold)}` : ''}.
          {cal.detectable !== undefined && cal.sd > 0 && (
            <> The run finds a gain of about {fmt(cal.detectable)} 4 times in 5.</>
          )}
        </p>
      )}
      {firmed && (
        <p className="small">
          <strong>Best measured again:</strong> after each keep, the new best is measured again and
          later changes are compared with those runs.
        </p>
      )}
      {pooled && (
        <p className="small">
          <strong>Measured since:</strong> ±{fmt(pooled.sd)} from {pooled.runs} runs on{' '}
          {pooled.versions} versions. Changes must clear ±{fmt(pooled.used)}
          {pooled.source === 'tasks' ? ', estimated task by task' : ''}.
        </p>
      )}
      {cal?.warning && <p className="notice small">{cal.warning}</p>}
      {warnings.map((r, i) => (
        <p key={i} className={`notice small ${r.severity === 'high' ? 'error' : ''}`}>
          {r.source === 'critic'
            ? 'Reviewer: '
            : r.source === 'preflight'
              ? 'Before the run: '
              : ''}
          {r.text}
        </p>
      ))}
    </section>
  );
}
