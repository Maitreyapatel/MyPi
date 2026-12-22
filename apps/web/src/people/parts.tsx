// What the pages of people and threads are drawn from (0.35, STEP3 A8). Everything comes in as props: no
// host, no store and no routes, so MyPi Cloud can draw the same from its own data.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DraftSource, ThreadLine, ThreadMessageView, ThreadSource } from '@mypi/shared';
import { Logo } from '../ui/Logo.js';
import { ago } from '../util.js';
import { hasLook, WordBadge } from '../words.js';
import { day, initial, threadWord, whose } from './model.js';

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
                t.needsYou && t.draft === 'ready' && ' · a draft waits for you',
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
}: {
  message: ThreadMessageView;
  /** The name of who wrote it, or whose MyPi did. */
  name: string;
  actions?: ReactNode;
}) {
  const mypi = m.via === 'mypi';
  return (
    <li className={`said${m.mine ? ' mine' : ''}`} tabIndex={-1} data-message={m.id}>
      <Mark name={name} mypi={mypi} />
      <article className="said-card" aria-label={m.by}>
        <p className="said-by">
          <strong>{m.by}</strong>
          <span className="small muted" title={new Date(m.at).toLocaleString()}>
            {m.sending ? 'on its way' : ago(m.at)}
            {mypi && m.mine && ' · answered by itself'}
          </span>
        </p>
        <p className="said-text">
          <Words text={m.text} />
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
