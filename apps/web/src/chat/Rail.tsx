import { useEffect, useRef, useState } from 'react';
import type { ChatScope, ChatView, OpenSpec, PageContext, PageTarget } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { directions, runVoices } from '../research/run.js';
import { href } from '../routes.js';
import {
  onEvent,
  openChat,
  railClosings,
  refreshSnapshot,
  setRail,
  toggleRail,
  useStore,
} from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import { Chat } from './Chat.js';

const EXAMPLES = [
  'What do I know about this project?',
  'Compare my last two runs and chart them',
  'Which notes look outdated?',
];
const GROUPS: [ChatScope, string][] = [
  ['global', 'Ask MyPi'],
  ['setup', 'Setting up a run'],
  ['run', 'Leads'],
];
/** In the list of conversations on a run's page: the run itself, in place of its lead's chat. */
const THIS_RUN = 'this-run';
/**
 * Start a new Ask MyPi chat, optionally with a first message. Closed before the server answered, the
 * panel stays closed, and has the new chat when it is opened.
 */
export async function askNew(text?: string, page: PageContext = { page: 'home' }) {
  const closed = railClosings();
  const { chat } = await api<{ chat: ChatView }>('chat/new', { scope: 'global' });
  if (railClosings() === closed) openChat(chat.id);
  else setRail({ chat: chat.id, back: null });
  if (text) await api('chat/send', { chat: chat.id, text, page });
  return chat;
}
const inMain = (node: Node | null | undefined) =>
  !!node && !!document.querySelector('main')?.contains(node);
/**
 * The assistant opened a page. The first open in a reply adds a history entry (Back returns), later
 * ones replace it; if the owner moved on meanwhile, or is typing in the page, it asks instead.
 * `going` is told the address just before the page changes.
 */
function follow(
  open: OpenSpec,
  turn: number,
  last: { current: { turn: number; hash: string } | null },
  going: (hash: string) => void,
) {
  if (open.chat) openChat(open.chat, true);
  const hash = href(open.to);
  const before = last.current;
  if (before?.turn === turn && location.hash !== before.hash) return;
  const go = () => {
    going(hash);
    location.hash = hash;
  };
  const typing = document.activeElement;
  if (inMain(typing) && /^(INPUT|TEXTAREA|SELECT)$/.test(typing!.tagName))
    return toast(`MyPi wants to open ${open.label}.`, { label: 'Open', run: go });
  if (before?.turn === turn) {
    going(hash);
    history.replaceState(null, '', hash);
    dispatchEvent(new HashChangeEvent('hashchange'));
  } else go();
  last.current = { turn, hash };
}
/**
 * Tell the agents of a run: a direction every agent and the lead read. No model answers, so it
 * shows what was told so far in place of a conversation.
 */
function TellAgents({ run }: { run: string }) {
  const notes = useStore((s) => s.snapshots[run]?.notes);
  const [text, setText] = useState('');
  const [now, setNow] = useState(true);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const told = directions(notes ?? []);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [told.length]);
  const send = async () => {
    if (!text.trim()) return;
    setError('');
    try {
      await api('research/note', { task: run, text, now });
      void refreshSnapshot(run);
      setText('');
      setSent(
        now
          ? 'Sent. Running agents see it after their current step.'
          : 'Saved for the next agents.',
      );
      setTimeout(() => setSent(''), 4000);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="chat">
      <div className="chat-log" aria-live="polite">
        <p className="muted small">
          Every agent of this run reads what you write here, and so does the lead. No answer comes
          back.
        </p>
        {told.map((n) => (
          <div key={n.id} className="turn">
            <p className={`bubble user${n.retired ? ' strike' : ''}`}>{n.text}</p>
            <p className="told muted tiny">{n.retired ? 'retired' : ago(n.created)}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      {error && <p className="notice error small">{error}</p>}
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
          placeholder="e.g. “Focus on memory use, not speed”"
          aria-label="Direction for the agents"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="composer-buttons">
          <button className="primary" disabled={!text.trim()}>
            Send
          </button>
        </div>
      </form>
      <p className="tell-now small">
        <label>
          <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} /> Also
          tell running agents now
        </label>
        {sent && (
          <span className="muted" role="status">
            {sent}
          </span>
        )}
      </p>
    </div>
  );
}
/**
 * The panel on the right: every chat (Ask MyPi, run leads, research setup) lives here. On a run's
 * page it opens to the run, with two ways to speak: ask its lead, or tell its agents.
 */
export function Rail({ page }: { page: PageTarget }) {
  const rail = useStore((s) => s.rail);
  const [chats, setChats] = useState<ChatView[]>([]);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState('');
  const opened = useRef<{ turn: number; hash: string } | null>(null);
  const context: PageContext = selection ? { ...page, selection } : page;
  const here = useRef(context);
  here.current = context;
  useEffect(() => setSelection(''), [page]);
  const run = page.page === 'run' ? page.run : null;
  // On a run's page: another conversation is shown in place of the run.
  const [away, setAway] = useState(false);
  const [voice, setVoice] = useState<'lead' | 'agents'>('lead');
  // The run's chat with its lead, made here before the list of chats had it.
  const [made, setMade] = useState<{ run: string; chat: string } | null>(null);
  // The address the assistant opened last: on that page its conversation stays in view.
  const led = useRef('');
  useEffect(() => {
    setAway(led.current === location.hash);
    setVoice('lead');
  }, [run]);
  // Once the person moves on, what the assistant opened is forgotten.
  useEffect(() => {
    if (led.current !== location.hash) led.current = '';
  }, [page]);
  // Closed and opened again on a run's page, it shows the run, ready to ask its lead.
  useEffect(() => {
    if (rail.open) return;
    setAway(false);
    setVoice('lead');
  }, [rail.open]);
  const load = () =>
    api<{ chats: ChatView[] }>('chat/list', {}).then(
      ({ chats: list }) => setChats(list),
      (e: Error) => setError(e.message),
    );
  const ask = (text?: string) => {
    setAway(true);
    // Its fix too (0.32): a Pi with no model says how to give it one.
    return askNew(text, here.current).catch((e: unknown) => setError(errorText(e)));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleRail();
      } else if (e.key === 'Escape' && innerWidth < 1100) setRail({ open: false });
    };
    // Today's start box (Ask MyPi to draft it) starts a new conversation with its text.
    const onAsk = (e: Event) => void ask((e as CustomEvent<string>).detail);
    // Text selected in the page goes with the next message (as data), until cleared.
    const onSelect = () => {
      const sel = getSelection();
      const text = sel?.toString().trim();
      if (text && inMain(sel?.anchorNode)) setSelection(text.slice(0, 500));
    };
    addEventListener('keydown', onKey);
    addEventListener('mypi:ask', onAsk);
    document.addEventListener('selectionchange', onSelect);
    const off = onEvent(
      (e) => (e.type === 'chat.done' || (e.type === 'chat.state' && e.actions)) && void load(),
    );
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('mypi:ask', onAsk);
      document.removeEventListener('selectionchange', onSelect);
      off();
    };
  }, []);
  useEffect(() => {
    if (rail.open) void load();
  }, [rail.open, rail.chat, run]);
  useEffect(() => {
    if (rail.open && !rail.chat) {
      const recent = chats.find((c) => c.scope === 'global');
      if (recent) setRail({ chat: recent.id });
    }
  }, [rail.open, rail.chat, chats]);
  if (!rail.open) return null;
  const current = chats.find((c) => c.id === rail.chat);
  const back = rail.back && chats.find((c) => c.id === rail.back);
  // The run's own chat, when it has one: asking the lead makes it with the first message.
  const lead = run
    ? (chats.find((c) => c.scope === 'run' && c.ref === run)?.id ??
      (made?.run === run ? made.chat : null))
    : null;
  // The run this panel shows. Its lead's chat, opened as a conversation, is the run too.
  const onRun = run !== null && (!away || (lead !== null && rail.chat === lead)) ? run : null;
  const voices = runVoices((route) => host().can(route));
  const speaks = voices.lead ? voice : 'agents';
  const startLead = () =>
    api<{ chat: ChatView }>('chat/lead', { task: onRun }).then(({ chat }) => {
      if (onRun) setMade({ run: onRun, chat: chat.id });
      void load();
      return chat.id;
    });
  const pick = (value: string) => {
    setAway(value !== THIS_RUN);
    if (value !== THIS_RUN) setRail({ chat: value || null, back: null });
  };
  const follows = (open: OpenSpec, turn: number) =>
    follow(open, turn, opened, (hash) => (led.current = hash));
  return (
    <aside className="rail" aria-label="Ask MyPi">
      <header className="rail-head">
        <select
          aria-label="Conversation"
          value={onRun ? THIS_RUN : (rail.chat ?? '')}
          onChange={(e) => pick(e.target.value)}
        >
          {run && <option value={THIS_RUN}>This run</option>}
          {!onRun && !current && <option value="">New conversation</option>}
          {GROUPS.map(([scope, label]) => {
            // On a run's page "This run" stands for the chat with its lead.
            const list = chats.filter((c) => c.scope === scope && !(run && c.id === lead));
            return list.length ? (
              <optgroup key={scope} label={label}>
                {list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
        <button className="icon-btn" title="New conversation" onClick={() => void ask()}>
          +
        </button>
        <button className="icon-btn" title="Close" onClick={() => setRail({ open: false })}>
          ×
        </button>
      </header>
      {back && !onRun && (
        <button className="link small" onClick={() => setRail({ chat: back.id, back: null })}>
          ↩ Back to {back.title}
        </button>
      )}
      {run && !onRun && (
        <button className="small" onClick={() => setAway(false)}>
          Talk to this run
        </button>
      )}
      {onRun && voices.lead && voices.agents && (
        <div className="segmented voices" role="radiogroup" aria-label="Talk to this run">
          <button role="radio" aria-checked={speaks === 'lead'} onClick={() => setVoice('lead')}>
            Ask the lead
          </button>
          <button
            role="radio"
            aria-checked={speaks === 'agents'}
            onClick={() => setVoice('agents')}
          >
            Tell the agents
          </button>
        </div>
      )}
      {error && <p className="notice error small">{withCode(error)}</p>}
      {selection && (
        <p className="chip warn small">
          Using your selection: «{selection.slice(0, 60)}
          {selection.length > 60 ? '…' : ''}»
          <button
            className="link"
            aria-label="Clear the selection"
            onClick={() => setSelection('')}
          >
            ×
          </button>
        </p>
      )}
      {onRun ? (
        speaks === 'agents' && voices.agents ? (
          <TellAgents key={onRun} run={onRun} />
        ) : (
          // One chat for the run. The key stays when its first message makes it.
          <Chat
            key={`run:${onRun}`}
            id={lead}
            start={voices.lead ? startLead : undefined}
            page={context}
            onOpen={follows}
            placeholder="Ask what is happening, or what to change…"
            empty={
              <p className="muted small">
                {voices.lead || lead
                  ? 'The lead of this run answers here. Ask what is happening, why, or what to change.'
                  : 'Nobody has talked to this run yet.'}
              </p>
            }
          />
        )
      ) : rail.chat ? (
        <Chat
          key={rail.chat}
          id={rail.chat}
          page={context}
          onOpen={follows}
          placeholder={
            current?.scope === 'run'
              ? 'Ask what is happening, or what to change…'
              : current?.scope === 'setup'
                ? 'Answer, or ask for changes to the spec…'
                : 'Ask, or tell MyPi what to change…'
          }
          empty={
            <Examples
              onPick={(e) => void api('chat/send', { chat: rail.chat, text: e, page: context })}
            />
          }
        />
      ) : (
        <Examples onPick={(e) => void ask(e)} />
      )}
    </aside>
  );
}
function Examples({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="examples">
      <p className="muted small">
        Ask about your notes and runs. MyPi looks things up, opens pages, charts them and makes
        changes you can undo.
      </p>
      {EXAMPLES.map((e) => (
        <button key={e} className="small" onClick={() => onPick(e)}>
          {e}
        </button>
      ))}
    </div>
  );
}
