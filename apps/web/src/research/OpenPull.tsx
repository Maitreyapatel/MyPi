// "Open the pull request" (0.35, STEP3 A9, T22): on a finished Build run, and on a teammate's request whose
// work passed its check. Only the person at this computer has the button; a browser they paired gets the
// command. What goes out is a draft: the run's branch, its evidence card and its report.
import { useState } from 'react';
import type { RunPull, RunRecall } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { toast } from '../ui/Toast.js';
import { pullRequestUrl } from '../words.js';

/** A pull request, by where it is and its number. Anything that is no such address is only text. */
function PullLink({ url }: { url: string }) {
  const pull = pullRequestUrl(url);
  if (!pull) return <code>{url}</code>;
  return (
    <a href={pull.url} target="_blank" rel="noopener noreferrer">
      {pull.place} #{pull.number}
    </a>
  );
}
export function OpenPull({
  run,
  asked = false,
  main = true,
  onDone,
}: {
  run: { id: string; name: string; pull?: RunPull | null; recall?: RunRecall };
  /** A teammate asked for the work: the pull request says so, and the thread hears of it. */
  asked?: boolean;
  /** It is what the page is for now. */
  main?: boolean;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [mayGo, setMayGo] = useState(false);
  const { pull } = run;
  if (pull?.url)
    return (
      <>
        <p>
          The pull request is open: <PullLink url={pull.url} />
        </p>
        {asked && pull.unheard && (
          <p className="notice warn small" role="status">
            {pull.unheard.text} {pull.unheard.fix}
          </p>
        )}
      </>
    );
  const readAll = run.recall === 'private' || run.recall === 'before';
  const problem = pull?.problem && [pull.problem.text, pull.problem.fix].filter(Boolean).join(' ');
  const open = async () => {
    setBusy(true);
    setFailed('');
    try {
      const { number } = await api<{ number: number }>('research/pr', {
        task: run.id,
        ...(readAll && { private: mayGo }),
      });
      toast(`Pull request #${number} is open, as a draft.`);
    } catch (e) {
      setFailed(errorText(e));
    } finally {
      setBusy(false);
      onDone?.();
    }
  };
  return (
    <div className="open-pull">
      {pull?.noTest && (
        <p className="notice warn small">
          The change brings no test. The one that checked it stays on this computer.
        </p>
      )}
      {(failed || problem) && !busy && (
        <p className="notice warn small" role="status">
          {withCode(failed || problem!)}
        </p>
      )}
      {host().can('research/pr') ? (
        <>
          {readAll && (
            <label className="tick">
              <input
                type="checkbox"
                checked={mayGo}
                disabled={busy}
                onChange={(e) => setMayGo(e.target.checked)}
              />
              <span>
                <strong>Its report may go.</strong>{' '}
                <span className="small muted">
                  This run may have read all your notes, and the report may repeat them.
                </span>
              </span>
            </label>
          )}
          <div className="row">
            <button
              className={main ? 'primary' : undefined}
              disabled={busy || (readAll && !mayGo)}
              onClick={() => void open()}
            >
              {busy ? 'Opening…' : problem ? 'Try again' : 'Open the pull request'}
            </button>
            <span className="small muted">
              {asked
                ? 'A draft, with the evidence and the report. It names nobody who asked.'
                : 'A draft, with the evidence and the report. MyPi never merges it.'}
            </span>
          </div>
        </>
      ) : (
        <>
          <p className="small">Open the pull request at {host().computer ?? 'your computer'}:</p>
          <CopyLine command={`mypi research pr ${run.name}`} />
        </>
      )}
    </div>
  );
}
