import { useState } from 'react';
import type { OpinionVerdict, ReviewItem, TaskView } from '@mypi/shared';
import { ago } from '../util.js';
import { readableNumbers } from '../words.js';
import { checkerLabel } from './checker.js';
import { act } from './Workspace.js';

const VERDICT: Record<string, string> = {
  confirmed: 'Confirmed',
  'not confirmed': 'Not confirmed',
  worse: 'Worse than baseline',
  skipped: 'Not checked',
  incomplete: 'Incomplete',
};
/** What the second opinion said of one change, and the badge it wears (0.31). */
const OPINION: Record<OpinionVerdict, [string, string]> = {
  pass: ['Agrees', 'good'],
  fail: ['Disagrees', 'bad'],
  error: ['Could not run', 'warn'],
  kept: ['Kept by you', 'warn'],
};
/** A Build run's second opinion (0.31): who reads, and each round, oldest first. */
function Opinion({ task }: { task: TaskView }) {
  const rounds = task.opinion ?? [];
  return (
    <div className="opinion">
      <p className="small">
        <strong>Second opinion:</strong> {checkerLabel(task.checker!)}.{' '}
        {rounds.length
          ? 'It read each change that made the acceptance command pass.'
          : 'It reads the change once the acceptance command passes.'}
      </p>
      {rounds.length > 0 && (
        <ol className="opinion-rounds small" aria-label="Second opinion rounds">
          {rounds.map((r, i) => (
            <li key={i}>
              <span className={`badge ${OPINION[r.verdict][1]}`}>{OPINION[r.verdict][0]}</span>{' '}
              {r.experiment ? `#${r.experiment}` : 'The result'}
              {r.commit && (
                <>
                  {' '}
                  · <code>{r.commit.slice(0, 7)}</code>
                </>
              )}{' '}
              · <span className="muted">{ago(r.at)}</span>
              {r.reasons.length > 0 && <span className="reasons"> {r.reasons.join(' ')}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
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
  // A Build run with a checker says so, and shows its rounds (0.31).
  const opinion = task.kind === 'build' && Boolean(task.checker);
  // Its numbers read side by side (0.32): the noise, the gain the run finds, and the bar to clear.
  const [sd, mean, threshold, detectable, pooledSd, used] = readableNumbers([
    cal?.sd,
    cal?.mean,
    cal?.threshold,
    cal?.detectable,
    pooled?.sd,
    pooled?.used,
  ]);
  if (!cal && !conf && !warnings.length && !opinion) return null;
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
      {opinion && <Opinion task={task} />}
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
          <strong>Noise:</strong> ±{sd} between identical runs ({cal.runs.length} baseline runs,
          mean {mean}). Each change gets {cal.repeat} {cal.repeat === 1 ? 'run' : 'runs'} first, and
          more when it looks promising. A gain counts when it beats the noise
          {cal.threshold > 0 ? ` and your minimum of ${threshold}` : ''}.
          {cal.detectable !== undefined && cal.sd > 0 && (
            <> The run finds a gain of about {detectable} 4 times in 5.</>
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
          <strong>Measured since:</strong> ±{pooledSd} from {pooled.runs} runs on {pooled.versions}{' '}
          versions. Changes must clear ±{used}
          {pooled.source === 'tasks' ? ', estimated task by task' : ''}.
        </p>
      )}
      {cal?.warning && <p className="notice small">{cal.warning}</p>}
      <ReviewNotes task={task} notes={warnings} />
    </section>
  );
}
/** Who wrote a review note, as its line starts. */
const BY: Record<ReviewItem['source'], string> = {
  critic: 'Reviewer: ',
  preflight: 'Before the run: ',
  lint: '',
};
/**
 * The review of the measure before the run (0.32). A note the run's error repeats is what stopped
 * it, in the warning colour. The rest stopped nothing: plain notes, under a line that says so.
 */
function ReviewNotes({ task, notes }: { task: TaskView; notes: ReviewItem[] }) {
  const stopped = (r: ReviewItem) => task.state === 'failed' && !!task.error?.includes(r.text);
  const quiet = notes.filter((r) => !stopped(r));
  const who = quiet.some((r) => r.source === 'critic') ? 'A reviewer' : 'MyPi';
  return (
    <>
      {notes.filter(stopped).map((r, i) => (
        <p key={i} className={`notice small ${r.severity === 'high' ? 'error' : 'warn'}`}>
          {BY[r.source]}
          {r.text}
        </p>
      ))}
      {quiet.length > 0 && (
        <div className="review-notes">
          <p className="small">
            {who} checked the measure before the run. These notes did not stop it.
          </p>
          {quiet.map((r, i) => (
            <p key={i} className="notice small">
              {BY[r.source]}
              {r.text}
            </p>
          ))}
        </div>
      )}
    </>
  );
}
