// One Pi session: its transcript (live while it runs), and, where this computer allows it, a way
// to type into it, stop it, answer what it asks, and approve what it wants to run.
import { useEffect, useRef, useState } from 'react';
import type { SessionView } from '@mypi/shared';
import { api, ApiError } from '../api.js';
import { EvidenceSection, useEvidence } from '../evidence/EvidenceSection.js';
import { sessionShows } from '../evidence/evidence.js';
import { host } from '../host.js';
import { Markdown } from '../markdown.js';
import { CopyButton } from '../ui/Copy.js';
import { toast } from '../ui/Toast.js';
import { Item, LiveToolCard } from './Item.js';
import { useSession, type Approval, type Dialog } from './useSession.js';
import { AGENT_NAME, agentOf, canOf } from './agents.js';

const STATES: Record<string, string> = {
  idle: 'idle',
  thinking: 'thinking',
  tool: 'running a tool',
  waiting: 'waiting for you',
  compacting: 'summarising to save room',
  failed: 'stopped with an error',
  starting: 'starting',
  ended: 'not running',
};
const newId = () => crypto.randomUUID();
async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function ApprovalBar({
  session,
  approval,
  done,
}: {
  session: string;
  approval: Approval;
  done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const decide = async (allow: boolean) => {
    setBusy(true);
    try {
      // The computer checks this browser approves exactly what it shows.
      await api('sessions/approve', {
        session,
        approval: approval.approval,
        allow,
        ...(allow ? { hash: await sha256(approval.args) } : {}),
      });
      done();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="s-approval" aria-label="Approval">
      <p>
        <strong>Allow</strong> <code>{approval.label}</code>?
      </p>
      <pre className="tool-args">{approval.args}</pre>
      {approval.cut && (
        <p className="muted small">
          Too long to review here: allow it at the computer, or block it.
        </p>
      )}
      <div className="row">
        <button
          className="primary"
          disabled={busy || approval.cut || !host().can('sessions/approve')}
          onClick={() => void decide(true)}
        >
          Allow
        </button>
        <button disabled={busy} onClick={() => void decide(false)}>
          Block
        </button>
        <span className="muted small">
          Blocked by itself in {Math.max(1, Math.round((approval.until - Date.now()) / 60_000))} min
          if nobody answers.
        </span>
      </div>
    </section>
  );
}
function DialogBox({
  session,
  dialog,
  done,
}: {
  session: string;
  dialog: Dialog;
  done: () => void;
}) {
  const [value, setValue] = useState(dialog.prefill ?? '');
  const reply = async (body: Record<string, unknown>) => {
    try {
      await api('sessions/answer', { session, dialog: dialog.dialog, ...body });
      done();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="s-approval" aria-label="The session asks">
      <p>
        <strong>{dialog.title || 'The session asks'}</strong>
      </p>
      {dialog.message && <p className="s-text">{dialog.message}</p>}
      {dialog.method === 'select' && (
        <div className="row">
          {(dialog.options ?? []).map((option) => (
            <button key={option} onClick={() => void reply({ value: option })}>
              {option}
            </button>
          ))}
        </div>
      )}
      {dialog.method === 'confirm' && (
        <div className="row">
          <button className="primary" onClick={() => void reply({ confirmed: true })}>
            Yes
          </button>
          <button onClick={() => void reply({ confirmed: false })}>No</button>
        </div>
      )}
      {(dialog.method === 'input' || dialog.method === 'editor') && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void reply({ value });
          }}
        >
          <textarea
            className="grow"
            rows={dialog.method === 'editor' ? 6 : 2}
            placeholder={dialog.placeholder ?? ''}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <button className="primary">Send</button>
        </form>
      )}
      <p>
        <button className="link small" onClick={() => void reply({ cancelled: true })}>
          Cancel
        </button>
      </p>
    </section>
  );
}
function Composer({
  session,
  busy,
  steer,
}: {
  session: string;
  busy: boolean;
  /** "Send now" (0.23: Claude Code takes a message only between turns). */
  steer: boolean;
}) {
  const [text, setText] = useState('');
  const [asText, setAsText] = useState(false);
  const [command, setCommand] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<string | null>(null);
  const send = async (deliverAs: 'steer' | 'followUp') => {
    const words = text.trim();
    if (!words) return;
    setSending(true);
    setError('');
    // One id per message: a retry after a restart is never delivered twice.
    pending.current ??= newId();
    const until = Date.now() + 20_000;
    for (;;)
      try {
        const reply = await api<{ disposition: string }>('sessions/send', {
          session,
          text: words,
          deliverAs,
          clientId: pending.current,
          ...(asText ? { asText: true } : {}),
        });
        pending.current = null;
        setText('');
        setAsText(false);
        setCommand(false);
        if (reply.disposition === 'queued') toast('Queued: it goes in when the agent is ready.');
        if (reply.disposition === 'held')
          toast('Held: it goes in once the session finishes summarising.');
        break;
      } catch (e) {
        const message = (e as ApiError).message;
        // Starting, or a hand-over: the same message (same id) again in a moment. The session
        // remembers ids, so it is never delivered twice.
        if (/trying again|restart/i.test(message) && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        pending.current = null;
        if (/terminal command/.test(message)) setCommand(true);
        setError(message);
        break;
      }
    setSending(false);
  };
  if (!host().can('sessions/send'))
    return (
      <p className="s-composer muted small">
        Typing into sessions is off on this computer. Turn it on there:{' '}
        <code>mypi remote sessions on</code>
      </p>
    );
  return (
    <form
      className="s-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send('followUp');
      }}
    >
      <textarea
        aria-label="Message to the session"
        rows={2}
        value={text}
        placeholder={
          busy ? 'It is working: send now, or queue for after this turn' : 'Message the session'
        }
        onChange={(e) => {
          setText(e.target.value);
          pending.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send('followUp');
        }}
      />
      {error && <p className="error-text small">{error}</p>}
      {command && (
        <label className="small">
          <input type="checkbox" checked={asText} onChange={(e) => setAsText(e.target.checked)} />{' '}
          Send as text (the agent reads it; nothing runs)
        </label>
      )}
      <div className="row">
        {busy ? (
          <>
            {steer && (
              <button
                type="button"
                disabled={sending || !text.trim()}
                onClick={() => void send('steer')}
              >
                Send now
              </button>
            )}
            <button className="primary" disabled={sending || !text.trim()}>
              Queue
            </button>
          </>
        ) : (
          <button className="primary" disabled={sending || !text.trim()}>
            Send
          </button>
        )}
      </div>
    </form>
  );
}
/**
 * The session's evidence (0.33, STEP1 E9), when it ran a check: the same section as a run's,
 * folded to its heading. Read
 * apart from the session itself, after its page is drawn: building it reads git and the newest
 * checks, which may take a few seconds, and the transcript never waits for it.
 */
function SessionEvidence({ view }: { view: SessionView }) {
  const body = { session: view.id, ...(view.cwd ? { cwd: view.cwd } : {}) };
  const { answer, reload } = useEvidence(host().can('evidence/get') ? body : null);
  // A live session's turn that ended may have run a check: read it again then.
  const settled = !view.live || view.state === 'idle';
  const before = useRef(settled);
  useEffect(() => {
    if (settled && !before.current) reload();
    before.current = settled;
  }, [settled, reload]);
  if (!sessionShows(answer)) return null;
  // Folded to its heading: the transcript stays in view, and the section opens on a click.
  return (
    <EvidenceSection answer={answer!} post={body} reload={reload} id="session-evidence" folded />
  );
}
export function SessionPage({ id }: { id: string }) {
  const s = useSession(id);
  const end = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  useEffect(() => {
    if (follow) end.current?.scrollIntoView({ block: 'end' });
  }, [s.items, s.text, s.tools, follow]);
  if (s.error && !s.view)
    return (
      <section>
        <p className="notice error">{s.error}</p>
        <a href="#/work?kind=sessions">All sessions</a>
      </section>
    );
  const view = s.view;
  if (!view) return <p className="muted">Loading…</p>;
  const busy = view.live && ['thinking', 'tool', 'waiting', 'compacting'].includes(view.state);
  const can = canOf(view);
  const agent = agentOf(view);
  const act = async (route: string, body: Record<string, unknown> = {}) => {
    try {
      await api(route, { session: id, ...body });
      await s.reload();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  /** Continue it: the same session, or (0.23) a copy, which opens in its place. */
  const carryOn = async () => {
    try {
      const next = await api<{ session: string; copy?: boolean }>('sessions/continue', {
        session: id,
      });
      if (next.session && next.session !== id) {
        toast('A copy continues here; the original stays as it was.');
        location.hash = `#/sessions/${encodeURIComponent(next.session)}`;
      } else {
        await s.reload();
        s.restart();
      }
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="session">
      <p className="muted small">
        <a href="#/work?kind=sessions">Sessions</a>
      </p>
      <header className="s-head">
        <h1>{view.title}</h1>
        <p className="muted small">
          {view.project?.name ?? view.cwd ?? ''}
          {' · '}
          {AGENT_NAME[agent]}
          {' · '}
          {view.via === 'dashboard'
            ? 'started from a browser'
            : view.via === 'terminal'
              ? 'in a terminal'
              : 'elsewhere'}
          {view.model ? ` · ${view.model}` : ''}
          {view.startedBy && view.startedBy !== 'the browser on this computer'
            ? ` · by ${view.startedBy}`
            : ''}
        </p>
        <p className="s-state">
          <span
            className={`chip ${view.state === 'waiting' || view.state === 'failed' ? 'warn' : ''}`}
          >
            {STATES[view.state] ?? view.state}
            {view.tool ? `: ${view.tool}` : ''}
          </span>
          {view.queued > 0 && <span className="chip">{view.queued} queued</span>}
          {view.live && !s.connected && host().feed && (
            <span className="chip warn">reconnecting…</span>
          )}
          {view.alsoOpen && <span className="chip warn">open twice: close one</span>}
        </p>
        <div className="row s-actions">
          {view.live && host().can('sessions/notify') && (
            <label className="small">
              <input
                type="checkbox"
                checked={view.notify}
                onChange={(e) => void act('sessions/notify', { on: e.target.checked })}
              />{' '}
              Notify me
            </label>
          )}
          {view.live && can.approvals && host().can('sessions/approvals') && (
            <label className="small">
              <input
                type="checkbox"
                checked={view.approvals}
                onChange={(e) => void act('sessions/approvals', { on: e.target.checked })}
              />{' '}
              Ask before commands and file changes
            </label>
          )}
          {busy && can.stop && host().can('sessions/stop') && (
            <button onClick={() => void act('sessions/stop')}>Stop</button>
          )}
          {view.live && view.via === 'dashboard' && host().can('sessions/end') && (
            <button onClick={() => void act('sessions/end')}>End</button>
          )}
          {view.canContinue && can.continue && host().can('sessions/continue') && (
            <button className="primary" onClick={() => void carryOn()}>
              {view.continuesAsCopy ? 'Continue a copy here' : 'Continue'}
            </button>
          )}
        </div>
        {!view.live && view.ended && <p className="muted small">{view.ended}</p>}
        {view.live && !can.send && (
          <p className="muted small">
            This {AGENT_NAME[agent]} session runs in a terminal: type there
            {can.continue ? ', or continue a copy here' : ''}.
          </p>
        )}
        {view.continuesAsCopy && !view.live && (
          <p className="muted small">
            It may still be open in a terminal, so a copy continues here and the original stays as
            it was.
          </p>
        )}
        {(!view.live || agent !== 'pi') && view.terminal && (
          <p className="small s-terminal">
            In a terminal: <code>{view.terminal}</code> <CopyButton text={view.terminal} />
          </p>
        )}
      </header>
      <SessionEvidence view={view} />
      <div
        className="s-transcript"
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
        }}
      >
        {s.more && (
          <p>
            <button className="link small" onClick={() => void s.older()}>
              Earlier messages
            </button>
          </p>
        )}
        {s.items.map((item) => (
          <Item key={`${item.kind}:${item.id}`} item={item} session={id} />
        ))}
        {(s.thinking || s.text) && (
          <div className="s-item s-assistant live">
            {s.thinking && !s.text && <p className="s-text muted">{s.thinking.slice(-600)}</p>}
            {s.text && <Markdown text={s.text} />}
          </div>
        )}
        {s.tools.map((tool) => (
          <LiveToolCard key={tool.id} tool={tool} />
        ))}
        <div ref={end} />
      </div>
      {s.approval && (
        <ApprovalBar session={id} approval={s.approval} done={() => s.setApproval(null)} />
      )}
      {s.dialog && <DialogBox session={id} dialog={s.dialog} done={() => s.setDialog(null)} />}
      {view.live && can.send && <Composer session={id} busy={busy} steer={can.steer} />}
    </section>
  );
}
