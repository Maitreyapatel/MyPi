import { useEffect, useState } from 'react';
import type { QuestionView } from '@mypi/shared';
import { api } from '../api.js';
import { refreshInbox, refreshSnapshot, useStore } from '../store.js';
import { ago } from '../util.js';

const WHO: Record<string, string> = { worker: 'an agent', lead: 'the lead', system: 'MyPi' };
function remaining(deadline: number | null) {
  if (!deadline) return null;
  const minutes = Math.max(0, Math.round((deadline - Date.now()) / 60_000));
  return minutes < 1 ? 'deciding now' : `decided in ${minutes} min unless you answer`;
}
/** One question with quick answers. Answers from Pi or the CLI close it here too. */
export function QuestionCard({
  question,
  showRun = false,
}: {
  question: QuestionView;
  showRun?: boolean;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const answer = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      await api('research/answer', { question: question.id, via: 'web', ...body });
      void refreshInbox();
      void refreshSnapshot(question.task);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="question" aria-label={`Question ${question.id}`}>
      <p className="muted small">
        {showRun && (
          <>
            <a href={`#/research/${question.task}`}>{question.taskName ?? 'research'}</a> ·{' '}
          </>
        )}
        #{question.id} from {WHO[question.askedBy] ?? question.askedBy}
        {question.agent ? ` (${question.agent})` : ''} · {ago(question.created)}
        {question.blocking ? ' · new work waits for this' : ''}
        {remaining(question.deadline) ? ` · ${remaining(question.deadline)}` : ''}
      </p>
      <p className="question-text">{question.text}</p>
      <div className="row">
        {question.options.map((option) => (
          <button key={option} disabled={busy} onClick={() => void answer({ answer: option })}>
            {option}
          </button>
        ))}
        {question.defaultAnswer && !question.options.includes(question.defaultAnswer) && (
          <button
            disabled={busy}
            onClick={() => void answer({ useDefault: true })}
            title="Accept the agent's default"
          >
            Use default: {question.defaultAnswer}
          </button>
        )}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void answer({ answer: text });
        }}
      >
        <input
          type="text"
          className="grow"
          placeholder="Or type an answer…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="primary" disabled={busy || !text.trim()}>
          Answer
        </button>
      </form>
      {error && <p className="notice error small">{error}</p>}
    </article>
  );
}
export function InboxPage() {
  const open = useStore((s) => s.inbox);
  const [history, setHistory] = useState<QuestionView[]>([]);
  useEffect(() => {
    void refreshInbox();
    api<{ questions: QuestionView[] }>('research/questions', {}).then(
      (r) => setHistory(r.questions.filter((q) => q.status !== 'open').slice(0, 30)),
      () => {},
    );
  }, [open.length]);
  return (
    <section>
      <h1>Inbox</h1>
      {open.length ? (
        open.map((q) => <QuestionCard key={q.id} question={q} showRun />)
      ) : (
        <p className="muted">
          No questions waiting. In Auto mode agents keep working while they wait for you.
        </p>
      )}
      {history.length > 0 && (
        <>
          <h2>Answered and decided</h2>
          <ul className="plain">
            {history.map((q) => (
              <li key={q.id}>
                <a href={`#/research/${q.task}`}>{q.taskName}</a> #{q.id}: {q.text}{' '}
                <strong>
                  → {q.answer ?? q.status}
                  {q.answeredBy && q.answeredBy !== 'owner'
                    ? ` (decided by ${q.answeredBy === 'default' ? 'the default' : 'the lead'})`
                    : ''}
                </strong>{' '}
                <span className="muted small">{ago(q.answeredAt ?? q.created)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
