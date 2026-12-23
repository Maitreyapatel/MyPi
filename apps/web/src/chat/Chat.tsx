import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ActionView, ChatMessage, OpenSpec, PageContext, ShowSpec } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { Markdown } from '../markdown.js';
import { href } from '../routes.js';
import { withCode } from '../today/GetStarted.js';
import { Chart, DataTable } from '../ui/Chart.js';
import { useChat } from './useChat.js';

const TOOL: Record<string, string> = {
  memory: 'looked in memory',
  research: 'checked the runs',
  show: 'drew a chart',
  open: 'opened',
  ask_teammate: 'wrote a question for a teammate',
};
/** Proposals that are read before the click: their text shows at once, and the button says what it does. */
const READ_FIRST: Record<string, string> = {
  'research.launch': 'Start',
  'team.ask': 'Ask',
  // Their team gets what a run says (0.35), so its words are read first.
  'research.steer': 'Send',
  'research.idea': 'Add',
  'research.setup': 'Set up',
};
/** What stands over the text of a proposal. */
const DETAIL: Record<string, string> = {
  'team.ask': 'They will read this, with your name',
  'research.steer': 'Your team may read this in the run’s result',
  'research.idea': 'Your team may read this in the run’s result',
  'research.setup': 'The goal, which your team may read in the run’s result',
};
export function Shown({ spec }: { spec: ShowSpec }) {
  return (
    <div className="shown">
      {spec.chart && <Chart spec={spec.chart} height={220} />}
      {spec.table && (
        <>
          {!spec.chart && <strong>{spec.title}</strong>}
          <DataTable columns={spec.table.columns} rows={spec.table.rows} />
        </>
      )}
    </div>
  );
}
function ActionRow({
  chat,
  a,
  onError,
}: {
  chat: string;
  a: ActionView;
  onError: (m: string) => void;
}) {
  const run = (route: string, body: Record<string, unknown>) =>
    api(route, { chat, ...body }).catch((e: Error) => onError(e.message));
  if (a.status === 'proposed')
    return (
      <div className="proposal">
        <div className="proposal-row">
          <span>{a.summary}</span>
          <button
            className="primary"
            onClick={() =>
              void run('chat/decide', { action: a.id, apply: true }).then((r) => {
                // A started run opens right away; its chat continues there with the lead.
                const done = r as
                  | { task?: string | null; thread?: string | null; chat?: string | null }
                  | undefined;
                if (done?.task) location.hash = `#/research/${done.task}`;
                // A question that went: its page has the answer when it comes.
                if (done?.thread) location.hash = href({ page: 'thread', thread: done.thread });
                if (done?.chat) location.hash = href({ page: 'setup', chat: done.chat });
              })
            }
          >
            {READ_FIRST[a.kind] ?? 'Apply'}
          </button>
          <button onClick={() => void run('chat/decide', { action: a.id, apply: false })}>
            Dismiss
          </button>
        </div>
        {a.detail && (
          <details open={a.kind in READ_FIRST}>
            <summary className="small">{DETAIL[a.kind] ?? 'Details'}</summary>
            <pre className="small">{a.detail}</pre>
          </details>
        )}
      </div>
    );
  return (
    <div className={`action ${a.status}`}>
      <span>
        {a.status === 'done'
          ? '✓'
          : a.status === 'undone'
            ? '↺'
            : a.status === 'failed'
              ? '✗'
              : '–'}{' '}
        {a.summary}
        {a.status === 'undone' ? ' (undone)' : a.status === 'dismissed' ? ' (dismissed)' : ''}
      </span>
      {a.undoable && (
        <button className="link small" onClick={() => void run('chat/undo', { action: a.id })}>
          Undo
        </button>
      )}
    </div>
  );
}
function group(messages: ChatMessage[]) {
  const turns = new Map<number, ChatMessage[]>();
  for (const m of messages) turns.set(m.turn, [...(turns.get(m.turn) ?? []), m]);
  return [...turns.entries()];
}
/**
 * A conversation with the assistant: messages, charts, changes with Undo, proposals with Apply.
 * With no `id` yet, `start` makes the chat when the first message is sent (a run's chat with its
 * lead begins that way). A browser that may only read gets no box to write in.
 */
export function Chat({
  id,
  start,
  page,
  placeholder = 'Ask about your notes or runs…',
  empty,
  onOpen,
}: {
  id: string | null;
  start?: (() => Promise<string>) | undefined;
  page?: PageContext;
  placeholder?: string;
  empty?: ReactNode;
  onOpen?: (open: OpenSpec, turn: number) => void;
}) {
  const { detail, live, error, setError } = useChat(id, onOpen);
  const writes = host().can('chat/send') && Boolean(id ?? start);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(
    () => end.current?.scrollIntoView({ block: 'end' }),
    [detail, live?.text, live?.tools.length],
  );
  const working =
    detail?.chat.state === 'working' || detail?.chat.state === 'queued' || Boolean(live);
  const send = async () => {
    const message = text.trim();
    if (!message) return;
    setText('');
    setError('');
    try {
      const chat = id ?? (await start?.());
      if (chat) await api('chat/send', { chat, text: message, page });
    } catch (e) {
      setText(message);
      setError(errorText(e));
    }
  };
  const actions = detail?.actions ?? [];
  return (
    <div className="chat">
      <div className="chat-log" aria-live="polite">
        {(id ? detail && !detail.messages.length : true) &&
          !live &&
          (empty ?? <p className="muted">Ask anything about what MyPi knows.</p>)}
        {group(detail?.messages ?? []).map(([turn, messages]) => {
          const done = actions.filter((a) => a.turn === turn);
          const undoable = done.filter((a) => a.undoable).length;
          return (
            <section key={turn} className="turn">
              {messages.map((m, i) =>
                m.role === 'user' ? (
                  <p key={i} className="bubble user">
                    {m.text}
                  </p>
                ) : m.role === 'assistant' ? (
                  <div key={i} className="bubble assistant">
                    <Markdown text={m.text} />
                  </div>
                ) : m.show ? (
                  <Shown key={i} spec={m.show} />
                ) : m.open ? (
                  <p key={i} className="tool-line">
                    opened <a href={href(m.open.to)}>{m.open.label}</a>
                  </p>
                ) : m.role === 'error' ? (
                  <p key={i} className="notice error small">
                    {withCode(m.text)}
                  </p>
                ) : (
                  <p key={i} className="tool-line small muted">
                    {TOOL[m.tool ?? ''] ?? m.tool} {m.text && `· ${m.text}`}
                  </p>
                ),
              )}
              {id && done.map((a) => <ActionRow key={a.id} chat={id} a={a} onError={setError} />)}
              {undoable > 1 && (
                <button
                  className="link small"
                  onClick={() =>
                    void api('chat/undo', { chat: id, turn }).catch((e: Error) =>
                      setError(e.message),
                    )
                  }
                >
                  Undo all {undoable} changes from this reply
                </button>
              )}
            </section>
          );
        })}
        {detail?.chat.state === 'error' && !live && (
          <p className="notice small">
            The last reply stopped before it finished. Send “continue” to pick it up.
          </p>
        )}
        {live && (
          <section className="turn">
            {live.tools.length > 0 && (
              <p className="tool-line small muted">
                {live.tools.map((t) => TOOL[t] ?? t).join(' · ')}…
              </p>
            )}
            {live.shows.map((s, i) => (
              <Shown key={i} spec={s} />
            ))}
            {live.text ? (
              <div className="bubble assistant">
                <Markdown text={live.text} />
              </div>
            ) : (
              <p className="muted small">Thinking…</p>
            )}
          </section>
        )}
        <div ref={end} />
      </div>
      {error && <p className="notice error small">{withCode(error)}</p>}
      {writes ? (
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <textarea
            rows={2}
            value={text}
            placeholder={placeholder}
            aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-buttons">
            {working && (
              <button type="button" onClick={() => void api('chat/stop', { chat: id })}>
                Stop
              </button>
            )}
            <button className="primary" disabled={!text.trim()}>
              {working ? 'Queue' : 'Send'}
            </button>
          </div>
        </form>
      ) : (
        <p className="muted small composer-off">This browser can read here. It cannot send.</p>
      )}
      {detail && writes && (
        <p className="muted tiny">
          {detail.chat.tokensIn + detail.chat.tokensOut > 0 &&
            `${Math.round((detail.chat.tokensIn + detail.chat.tokensOut) / 1000)}k tokens · `}
          Changes can be undone; deleting for good and starting runs wait for your click.
        </p>
      )}
    </div>
  );
}
