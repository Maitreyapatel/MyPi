// The Evidence section (0.33, STEP1 E9) on a run's Overview and on a session's page: the card's
// one word, why when it is not complete, the code and the checks it covers, what nobody checked,
// where the card stands on the pull request, and what the person can do about it. The card itself
// opens below, drawn from its markdown by the app's own component.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { CardInline, Markdown } from '../markdown.js';
import { onEvent } from '../store.js';
import { toast } from '../ui/Toast.js';
import {
  EVIDENCE_AT_COMPUTER,
  EVIDENCE_POST_CONFIRM as POST_CONFIRM,
  EVIDENCE_SENT,
  evidenceAnswers,
  evidenceQuestion,
  evidenceWord,
  WordBadge,
} from '../words.js';
import {
  cardMarkdown,
  checkRows,
  coversLine,
  posting,
  sentLine,
  standing,
  summaryParts,
  whyLine,
  type EvidenceAnswer,
  type EvidenceChoice,
  type EvidenceSentAnswer,
  type Standing,
} from './evidence.js';

/**
 * `evidence/get` for a run or a session, asked after the page's first paint (it reads git and may
 * wait a few seconds for the newest checks), and again when evidence changes. `body` null: none.
 */
export function useEvidence(body: Record<string, unknown> | null) {
  const key = body ? JSON.stringify(body) : '';
  const [state, setState] = useState<{
    key: string;
    answer: EvidenceAnswer | null;
    failed: boolean;
  }>({ key: '', answer: null, failed: false });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    api<EvidenceAnswer>('evidence/get', JSON.parse(key) as Record<string, unknown>).then(
      (answer) => live && setState({ key, answer, failed: false }),
      () => live && setState({ key, answer: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [key, round]);
  useEffect(() => {
    if (!key) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((event) => {
      if (event.type !== 'evidence.changed') return;
      clearTimeout(timer);
      timer = setTimeout(() => setRound((n) => n + 1), 500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [key]);
  const known = state.key === key && key !== '';
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return {
    answer: known ? state.answer : null,
    failed: known && state.failed,
    loaded: known,
    reload,
  };
}

/** Where the card stands: its pull request a plain link, the server's words plain text. */
function StandingLine({ at }: { at: Standing }) {
  const pr = at.pr;
  const [before, after] = pr ? at.text.split(pr.label) : [at.text, ''];
  return (
    <p className="small evidence-standing">
      {before}
      {pr &&
        (pr.url ? (
          <a href={pr.url} target="_blank" rel="noreferrer">
            {pr.label}
          </a>
        ) : (
          pr.label
        ))}
      {after}
      {at.message !== undefined && <span className="evidence-message"> {at.message}</span>}
    </p>
  );
}
/**
 * The one question for a project, where the card would go (T14): its three answers, asked first.
 * Only the person at the computer answers it: a page through the server says so instead.
 */
function Question({ choice, done }: { choice: EvidenceChoice; done: () => void }) {
  const name = choice.name ?? 'this project';
  const answers = evidenceAnswers(name);
  const [asking, setAsking] = useState<(typeof answers)[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = async (post: string, said: string) => {
    setBusy(true);
    try {
      await api('evidence/choose', { project: choice.project, post });
      toast(said);
      done();
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  return (
    <div className="evidence-question">
      <p>
        <strong>{evidenceQuestion(name)}</strong>
      </p>
      <p className="small muted">{EVIDENCE_SENT}</p>
      {!host().can('evidence/choose') ? (
        <p className="small at-computer">
          <CardInline text={EVIDENCE_AT_COMPUTER} />
        </p>
      ) : asking ? (
        <div className="actions">
          <span className="small">{asking.confirm}</span>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void answer(asking.post, asking.done)}
          >
            {asking.label}
          </button>
          <button disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="actions">
          {answers.map((a) => (
            <button key={a.post} onClick={() => setAsking(a)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
/**
 * "Post evidence", after "ask each time": the person's own act, asked first as Today asks it. Says
 * what became of it.
 */
function Post({ body, done }: { body: Record<string, unknown>; done: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const post = async () => {
    setBusy(true);
    setSaid('');
    try {
      setSaid(sentLine(await api<EvidenceSentAnswer>('evidence/post', body)));
      done();
    } catch (error) {
      setSaid(errorText(error));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <div className="actions">
      {asking ? (
        <>
          <span className="small">{POST_CONFIRM}</span>
          <button className="primary" disabled={busy} onClick={() => void post()}>
            {busy ? 'Posting…' : 'Post'}
          </button>
          <button disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button className="primary" onClick={() => setAsking(true)}>
          Post evidence
        </button>
      )}
      {said && <span className="small evidence-said">{said}</span>}
    </div>
  );
}
/**
 * The section, for one answer of `evidence/get` that has evidence. `post` is what `evidence/post`
 * builds the card from again (a run, or a session and its folder). `open` scrolls to it once.
 * `folded` shows its heading only, until opened: a session's page keeps its transcript in view.
 */
export function EvidenceSection({
  answer,
  post,
  reload,
  id,
  open = false,
  folded = false,
}: {
  answer: EvidenceAnswer;
  post: Record<string, unknown>;
  reload: () => void;
  id: string;
  open?: boolean;
  folded?: boolean;
}) {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'start' });
  }, [open]);
  const e = answer.evidence!;
  const why = whyLine(answer);
  const covers = coversLine(e);
  const checks = checkRows(e);
  const { notChecked } = summaryParts(answer.summary);
  const at = standing(answer);
  const offer = posting(answer);
  const head = (
    <h3 id={`${id}-title`}>
      Evidence <WordBadge word={evidenceWord(answer.status)} />
      {folded && offer?.kind === 'question' && (
        <span className="small evidence-waits">One question waits for you</span>
      )}
      {folded && offer?.kind === 'post' && host().can('evidence/post') && (
        <span className="small evidence-waits">Ready to post</span>
      )}
    </h3>
  );
  const body = (
    <>
      {why && (
        <p className="evidence-why">
          <CardInline text={why} />
        </p>
      )}
      {covers && (
        <p className="small">
          <CardInline text={covers} />
        </p>
      )}
      {checks.length > 0 && (
        <ul className="evidence-checks small" aria-label="Checks">
          {checks.map((c, i) => (
            <li key={i}>
              <code>{c.command}</code> <span className={`badge ${c.tone}`}>{c.result}</span>
              {c.note && <span className="muted"> {c.note}</span>}
            </li>
          ))}
        </ul>
      )}
      {notChecked.length > 0 && (
        <>
          <h4>Not checked</h4>
          <ul className="evidence-gaps small">
            {notChecked.map((line, i) => (
              <li key={i}>
                <CardInline text={line} />
              </li>
            ))}
          </ul>
        </>
      )}
      {at && <StandingLine at={at} />}
      {offer?.kind === 'question' && answer.choice && (
        <Question choice={answer.choice} done={reload} />
      )}
      {offer?.kind === 'post' && host().can('evidence/post') && <Post body={post} done={reload} />}
      {offer?.kind === 'line' && (
        <p className="small">
          {offer.text}
          {offer.settings && (
            <>
              {' '}
              <a href="#/settings">Change it in Settings</a>
            </>
          )}
        </p>
      )}
      {answer.card && (
        <>
          <p>
            <button
              className="link small"
              aria-expanded={shown}
              onClick={() => setShown((now) => !now)}
            >
              {shown ? 'Hide the card' : 'Show the card'}
            </button>
          </p>
          {shown && (
            <div className="evidence-card" aria-label="The card as GitHub shows it">
              <Markdown text={cardMarkdown(answer.card)} card />
            </div>
          )}
        </>
      )}
    </>
  );
  return (
    <section
      ref={ref}
      id={id}
      className={`evidence${folded ? ' folded' : ''}`}
      aria-labelledby={`${id}-title`}
    >
      {folded ? (
        <details>
          <summary>{head}</summary>
          {body}
        </details>
      ) : (
        <>
          {head}
          {body}
        </>
      )}
    </section>
  );
}
/** A run or a session with no evidence to show: the section says so in one sentence. */
export function NoEvidence({ id, line }: { id: string; line: string }) {
  return (
    <section id={id} className="evidence" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>Evidence</h3>
      <p className="small muted">{line}</p>
    </section>
  );
}
