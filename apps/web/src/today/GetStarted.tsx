// Get started: the first steps with commands to copy (three since 0.32), ticked off as MyPi sees
// them done. One component for the local page and MyPi Cloud: it draws what it is given and calls
// nothing.
import type { ReactNode } from 'react';
import type { GetStarted } from '@mypi/shared';
import { CopyButton, CopyLine } from '../ui/Copy.js';

export { startShown } from './feed.js';

/** Text with `code` spans. */
export const withCode = (text: string) =>
  text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
export interface GetStartedProps {
  start: GetStarted;
  /** Hide it. Left out where the person may not (a browser that may only watch). */
  onHide?: () => void;
  /** Where a step's guide is: a More link beside the step. */
  docHref?: (doc: string) => string;
  /** Before the steps (MyPi Cloud: what MyPi is, until the first step is done). */
  intro?: ReactNode;
  /** After them (MyPi Cloud: what is sent, and the privacy notes). */
  footer?: ReactNode;
}
export function GetStartedCard({ start, onHide, docHref, intro, footer }: GetStartedProps) {
  const done = start.steps.filter((step) => step.done).length;
  const more = (start.more ?? []).filter((m) => !m.done);
  const links = (step: GetStarted['steps'][number]) => (
    <>
      {step.href && (
        <>
          {' '}
          {/* Its own words (0.32): "Find a goal", or on MyPi Cloud "Find a goal on <computer>". */}
          <a href={step.href}>{step.hrefLabel ?? 'Open'}</a>
        </>
      )}
      {step.doc && docHref && (
        <>
          {' '}
          <a href={docHref(step.doc)}>More</a>
        </>
      )}
    </>
  );
  return (
    <section className="card get-started" aria-labelledby="get-started">
      <div className="get-started-head">
        <h2 id="get-started">Get started</h2>
        <span className="small muted">
          {done} of {start.steps.length} done
          {onHide && (
            <>
              {' · '}
              <button className="link small" onClick={onHide}>
                Hide
              </button>
            </>
          )}
        </span>
      </div>
      {intro}
      <ol>
        {start.steps.map((step, n) => (
          <li key={step.id} className={step.done ? 'done' : undefined}>
            <span className="step-mark" aria-hidden="true">
              {step.done ? '✓' : n + 1}
            </span>
            <div className="step-body">
              <strong>
                {step.label}
                {step.done && <span className="sr-only"> (done)</span>}
              </strong>
              {!step.done &&
                (step.commands ? (
                  <>
                    <p className="small muted">
                      {withCode(step.how)}
                      {links(step)}
                    </p>
                    {step.commands.map((c) => (
                      <CopyLine key={c.command} command={c.command} where={c.where} />
                    ))}
                  </>
                ) : (
                  // A computer before 0.17.4 says how in words only.
                  <p className="small">
                    {withCode(step.how)}
                    {links(step)}
                  </p>
                ))}
            </div>
          </li>
        ))}
      </ol>
      {more.length > 0 && (
        <p className="small muted get-more">
          Later:{' '}
          {more.map((m, k) => (
            <span key={m.id}>
              {k > 0 && ' · '}
              {m.label}
              {m.command && (
                <>
                  {' '}
                  <code>{m.command}</code> <CopyButton text={m.command} />
                </>
              )}
              {m.href && (
                <>
                  {' '}
                  <a href={m.href}>Open</a>
                </>
              )}
            </span>
          ))}
        </p>
      )}
      {footer}
    </section>
  );
}
