// What the pages of people and threads are drawn from (0.35, STEP3 A8). Everything comes in as props: no
// host, no store and no routes, so MyPi Cloud can draw the same from its own data.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftSource, ThreadLine, ThreadMessageView, ThreadSource } from '@mypi/shared';
import { Logo } from '../ui/Logo.js';
import { ago } from '../util.js';
import { hasLook, pullRequestUrl, waitsForComputer, WordBadge } from '../words.js';
import { day, initial, lengthWords, LIMIT, TAKES, threadWord, whose } from './model.js';

/** Whose words these are, before they are read: a person's letter, or the π of a MyPi. */
export function Mark({ name, mypi = false }: { name: string; mypi?: boolean }) {
  return (
    <span className={mypi ? 'mark mypi' : 'mark'} aria-hidden="true">
      {mypi ? <Logo /> : initial(name)}
    </span>
  );
}
/**
 * A button that asks before it acts: the question takes its place, with a yes and Cancel. The keyboard
 * goes to the yes, and back to the button after Cancel.
 */
export function Sure({
  label,
  question,
  yes = label,
  onYes,
  look,
  loses = false,
  disabled = false,
}: {
  label: string;
  question: string;
  yes?: string;
  onYes: () => Promise<unknown> | void;
  /** How it looks before it asks: a link in the text's own line, or a warning. */
  look?: 'link small' | 'danger';
  /** The yes takes something away: it never looks like the page's main button. */
  loses?: boolean;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  useEffect(() => {
    if (!asking && back.current) button.current?.focus();
    back.current = false;
  }, [asking]);
  if (!asking)
    return (
      <button
        ref={button}
        type="button"
        className={look}
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  const close = (again: boolean) => {
    if (!alive.current) return;
    back.current = again;
    setBusy(false);
    setAsking(false);
  };
  return (
    <span className="sure" role="group" aria-label={question}>
      <span>{question}</span>
      <span className="actions">
        <button
          autoFocus
          type="button"
          className={loses ? 'danger' : 'primary'}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void Promise.resolve(onYes()).finally(() => close(false));
          }}
        >
          {yes}
        </button>
        <button type="button" disabled={busy} onClick={() => close(true)}>
          Cancel
        </button>
      </span>
    </span>
  );
}

/**
 * Someone's words, as they wrote them: lines kept, code between backticks as code, and a block of code as
 * one. Nothing else in them is read: a teammate's text draws no link, no picture and no heading here.
 */
export function Words({ text }: { text: string }) {
  return text.split(/```[^\n`]*\n([\s\S]*?)\n?```/).map((part, i) =>
    i % 2 ? (
      <code key={i} className="words-block">
        {part}
      </code>
    ) : (
      part
        .split(/`([^`\n]+)`/)
        .map((bit, j) => (j % 2 ? <code key={`${i}-${j}`}>{bit}</code> : bit))
    ),
  );
}

/** Threads in a list, the newest first: what was asked, who asked, about what, and where it is. */
export function ThreadRows({
  threads,
  hrefOf,
  withName = false,
}: {
  threads: (ThreadLine & { draft?: 'writing' | 'ready' | null })[];
  hrefOf: (id: string) => string;
  /** Name the other person: on a page that is not theirs. */
  withName?: boolean;
}) {
  return (
    <ul className="thread-rows">
      {threads.map((t) => (
        <li key={t.id}>
          <a href={hrefOf(t.id)}>
            <span className="thread-title">{t.title}</span>
            <WordBadge word={threadWord(t)} />
            <span className="small muted">
              {[
                t.mine
                  ? `You asked${withName ? ` ${t.with.name}` : ''}`
                  : `${t.with.name} asked you`,
                t.kind === 'work' && 'for work',
              ]
                .filter(Boolean)
                .join(' ')}
              {[
                t.project && ` · ${t.project.name}`,
                ` · ${ago(t.updated)}`,
                t.needsYou &&
                  t.draft === 'ready' &&
                  ` · a ${t.kind === 'work' ? 'plan' : 'draft'} waits for you`,
                hasLook(t) && ' · you may want to add something',
              ]
                .filter(Boolean)
                .join('')}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** A note (or a session's summary) as its words stand, with the project it is in and its date. */
export function QuotedNote({
  text,
  project,
  at,
  session = false,
  children,
}: {
  text: string;
  project: string | null;
  at: number | null;
  session?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <span className="quoted">
        <Words text={text} />
      </span>
      <span className="small muted">
        {[session ? 'Session' : 'Note', project, at ? day(at) : null].filter(Boolean).join(' · ')}
        {children}
      </span>
    </>
  );
}
/** A row of what a draft or an answer used: whether it is private, then what it is. */
export function UsedRow({
  tag,
  quiet = true,
  children,
}: {
  tag: string;
  quiet?: boolean;
  children: ReactNode;
}) {
  return (
    <li>
      <span className={quiet ? 'badge' : 'badge warn'}>{tag}</span>
      <div>{children}</div>
    </li>
  );
}
/** A note or a session's summary that was used, as you read it here. */
export const UsedNote = ({
  source: s,
  children,
}: {
  source: DraftSource;
  children?: ReactNode;
}) => (
  <UsedRow tag={s.private ? 'private' : 'shared'} quiet={!s.private}>
    <QuotedNote text={s.text} project={s.project} at={s.at} session={s.kind === 'summary'}>
      {children}
    </QuotedNote>
  </UsedRow>
);
/** One source under an answer. A private note is only named: its words stay with its person. */
function Source({ source, name }: { source: ThreadSource; name: string }) {
  if (source.kind === 'note')
    return <QuotedNote text={source.text} project={source.project} at={source.at} />;
  if (source.kind === 'file')
    return (
      <span>
        The file <code>{source.path}</code>
      </span>
    );
  return (
    <span>
      {source.kind === 'own'
        ? `One of ${name} own notes`
        : `${name === 'your' ? 'Your' : name} page`}
    </span>
  );
}
/** What an answer came from. `name`: "Ben's", or "your". */
export function Sources({ sources, name }: { sources: ThreadSource[]; name: string }) {
  return (
    <ul className="sources">
      {sources.map((source, i) => (
        <li key={i}>
          <Source source={source} name={name} />
        </li>
      ))}
    </ul>
  );
}
/**
 * One message: who said it, a person or a MyPi, then the words, and what they came from. Yours stand on
 * a tint. `actions` is what may be done with it.
 */
export function Message({
  message: m,
  name,
  actions,
  work = false,
}: {
  message: ThreadMessageView;
  /** The name of who wrote it, or whose MyPi did. */
  name: string;
  actions?: ReactNode;
  /** In a request for work a MyPi writes one thing: where the pull request is. Only that is a link. */
  work?: boolean;
}) {
  const mypi = m.via === 'mypi';
  const pull = mypi && work ? pullRequestUrl(m.text) : null;
  return (
    <li className={`said${m.mine ? ' mine' : ''}`} tabIndex={-1} data-message={m.id}>
      <Mark name={name} mypi={mypi} />
      <article className="said-card" aria-label={m.by}>
        <p className="said-by">
          <strong>{m.by}</strong>
          <span className="small muted" title={new Date(m.at).toLocaleString()}>
            {m.sending ? 'on its way' : ago(m.at)}
            {mypi && m.mine && !work && ' · answered by itself'}
          </span>
        </p>
        <p className="said-text">
          {pull ? (
            <>
              The pull request is open:{' '}
              <a href={pull.url} target="_blank" rel="noopener noreferrer">
                {pull.place} #{pull.number}
              </a>
            </>
          ) : (
            <Words text={m.text} />
          )}
        </p>
        {m.sources.length > 0 && (
          <div className="said-from">
            <span className="small muted">It comes from</span>
            <Sources sources={m.sources} name={m.mine ? 'your' : whose(name)} />
          </div>
        )}
        {actions}
      </article>
    </li>
  );
}
/** What you may expect once the work you asked for is in one of these states. */
const NEXT: Partial<Record<string, (name: string) => string>> = {
  working: () => 'It goes on by itself. You read here, and on Today, how it ended.',
  checked: (name) => `${name} decides what comes next.`,
  failed: () => 'Write below if you want to say more about it.',
  declined: () => 'Write below if you want to ask again.',
};
/** Where a question or a request is, after its messages, until there is an answer or it needs you. */
export function Where({ line: t }: { line: ThreadLine }) {
  const { name } = t.with;
  if (t.notSent || t.sending) return null;
  const next = t.kind === 'work' && t.mine ? NEXT[t.state] : undefined;
  if (next)
    return (
      <li className="said where">
        <Mark name={name} mypi />
        <div className="said-card" role="status">
          <p className="said-text">{t.words}</p>
          <p className="small muted">{next(name)}</p>
        </div>
      </li>
    );
  const passed = t.mine && t.state === 'passed';
  if (!passed && (t.state !== 'waiting' || t.needsYou)) return null;
  const silent = waitsForComputer({ ...t, name });
  const asked = t.kind === 'work' ? 'request' : 'question';
  return (
    <li className="said where">
      <Mark name={name} mypi />
      <div className="said-card" role="status">
        {passed && (
          <p className="said-by">
            <strong>{whose(name)} MyPi</strong>
          </p>
        )}
        <p className="said-text">
          {passed
            ? `I've passed this to ${name}.`
            : !t.mine
              ? 'Your MyPi is looking at it.'
              : silent
                ? `Waiting for ${whose(name)} computer.`
                : `Asking ${whose(name)} MyPi…`}
        </p>
        {passed && <p className="small muted">The answer comes here, and to Today.</p>}
        {silent && (
          <p className="small muted">
            It may be off. Your {asked} waits there, and the answer comes here and to Today.
          </p>
        )}
      </div>
    </li>
  );
}
/** A message that did not go, or whatever else was refused, where the person is looking. */
export const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="notice error small" role="alert">
      {children}
    </p>
  ) : null;
/**
 * The box for your own words: an answer, or more to what you asked. It is always there, and empty until
 * you write. `children` stand between it and Send, while something is written.
 */
export function OwnWordsForm({
  label,
  placeholder,
  text,
  onText,
  onSend,
  busy,
  error,
  stops,
  main = true,
  children,
}: {
  label: string;
  placeholder: string;
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  busy: boolean;
  error?: ReactNode;
  /** Why Send waits, beside it. A text that is too long says so by itself. */
  stops?: string | undefined;
  /** Its Send is the page's main button. */
  main?: boolean;
  children?: ReactNode;
}) {
  const long =
    text.length > LIMIT.message ? `${lengthWords(text.length, LIMIT.message)}.` : (stops ?? '');
  return (
    <form
      className="own-words"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !long && !busy) onSend();
      }}
    >
      <label htmlFor="own-words">{label}</label>
      <textarea
        id="own-words"
        rows={3}
        value={text}
        placeholder={placeholder}
        onChange={(e) => onText(e.target.value)}
      />
      <Problem>{error}</Problem>
      {text.trim() && children}
      <div className="own-row">
        <button className={main ? 'primary' : undefined} disabled={busy || !text.trim() || !!long}>
          {busy ? 'Sending…' : 'Send'}
        </button>
        {long && <span className="small warn-text">{long}</span>}
      </div>
    </form>
  );
}
/** What you typed in a thread that is gone: to copy, and to clear, so that the tab can close. */
export function LeftWords({ text, onClear }: { text: string; onClear: () => void }) {
  return (
    <div className="own-words">
      <label htmlFor="left-words">What you wrote here, and did not send:</label>
      <textarea id="left-words" rows={4} readOnly value={text} />
      <div className="own-row">
        <Sure
          loses
          label="Clear it"
          question="Clear what you wrote? It was not sent."
          yes="Clear"
          onYes={onClear}
        />
      </div>
    </div>
  );
}

/** A project chosen for a question that is not in the list: its address is typed. */
const OTHER = 'other';
/** A team you share with someone whose MyPi can be asked there. */
export interface AskTeam {
  id: string;
  name: string;
  /** It takes requests for work, and you may send one from here. */
  work: boolean;
  projects: readonly { key: string; name: string }[];
}
export interface AskWhat {
  kind: 'ask' | 'work';
  team: string;
  /** As chosen from the list, or as its address was typed; empty: none. */
  project: string;
  typed: boolean;
}
/**
 * The box to ask someone's MyPi, or to request work from them. With no team to ask in, it says so in the
 * box's place, and what was typed stays in sight.
 */
export function AskForm({
  name,
  teams,
  text,
  onText,
  onSend,
  busy,
  error,
}: {
  name: string;
  teams: readonly AskTeam[];
  text: string;
  onText: (text: string) => void;
  onSend: (what: AskWhat) => void;
  busy: 'ask' | 'work' | null;
  error?: ReactNode;
}) {
  const [team, setTeam] = useState<string>();
  const [project, setProject] = useState('');
  const [address, setAddress] = useState('');
  const chosen = teams.find((t) => t.id === team) ?? teams[0];
  if (!chosen)
    return (
      <div className="ask-off">
        <p className="notice">
          {whose(name)} MyPi is not answering yet. {name} turns it on under{' '}
          <strong>Your MyPi</strong>.
        </p>
        {/* Turned off while you were typing: your words stay in sight. */}
        {text && (
          <textarea
            rows={3}
            value={text}
            aria-label="What you wrote"
            onChange={(e) => onText(e.target.value)}
          />
        )}
      </div>
    );
  const long = text.length > LIMIT.message;
  const stops = !!busy || !text.trim() || long;
  const typed = project === OTHER;
  const send = (kind: AskWhat['kind']) =>
    onSend({ kind, team: chosen.id, project: typed ? address.trim() : project, typed });
  return (
    <form
      className={text ? 'ask-box typed' : 'ask-box'}
      aria-label={`Ask ${name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!stops) send('ask');
      }}
    >
      <textarea
        rows={2}
        value={text}
        placeholder={`Ask ${whose(name)} MyPi…`}
        aria-label={`Ask ${whose(name)} MyPi, or say what you need done`}
        aria-describedby="ask-hint"
        onChange={(e) => onText(e.target.value)}
      />
      <Problem>{error}</Problem>
      <div className="ask-row">
        {teams.length > 1 && (
          <select
            aria-label="Team"
            value={chosen.id}
            onChange={(e) => {
              setTeam(e.target.value);
              setProject('');
            }}
          >
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">Project (optional)</option>
          {chosen.projects.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
          <option value={OTHER}>Another project…</option>
        </select>
        {typed && (
          <input
            autoFocus
            type="text"
            value={address}
            placeholder="github.com/acme/api"
            aria-label="The project's address"
            onChange={(e) => setAddress(e.target.value)}
          />
        )}
        <span className="ask-buttons">
          {chosen.work && (
            <button type="button" disabled={stops} onClick={() => send('work')}>
              {busy === 'work' ? 'Sending…' : 'Request work'}
            </button>
          )}
          <button className="primary" disabled={stops}>
            {busy === 'ask' ? 'Sending…' : 'Ask'}
          </button>
        </span>
      </div>
      <p id="ask-hint" className={`small ask-hint ${long ? 'warn-text' : 'muted'}`}>
        {long
          ? `${lengthWords(text.length, LIMIT.message)}.`
          : `${name} sees every question.${chosen.work ? ` When you request work, ${name} decides before anything starts.` : ''}`}
      </p>
    </form>
  );
}
/** Your MyPi in one team as text: where a page may read the switch, and not change it. */
export function SwitchText({
  team,
}: {
  team: { name: string; on: boolean; answers: boolean; code: boolean; work: boolean };
}) {
  return (
    <div className="card team-switch">
      <p>
        <strong>
          {team.name}: {team.on ? 'on' : 'off'}
        </strong>
      </p>
      {team.on ? (
        <ul className="switch-text small">
          {TAKES.map(([key, label]) => (
            <li key={key}>
              {label}: {team[key] ? 'yes' : 'no'}
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">Teammates cannot ask it yet.</p>
      )}
    </div>
  );
}
