import { useEffect, useRef, useState } from 'react';
import type { ChatScope, ChatView, OpenSpec, PageContext, PageTarget } from '@mypi/shared';
import { api } from '../api.js';
import { href } from '../routes.js';
import { onEvent, openChat, setRail, toggleRail, useStore } from '../store.js';
import { toast } from '../ui/Toast.js';
import { Chat } from './Chat.js';

const EXAMPLES = [
  'What do I know about this project?',
  'Compare my last two research runs and chart them',
  'Which notes look outdated?',
];
const GROUPS: [ChatScope, string][] = [
  ['global', 'Ask MyPi'],
  ['setup', 'Setting up research'],
  ['run', 'Leads'],
];
/** Start a new Ask MyPi chat, optionally with a first message. */
export async function askNew(text?: string, page: PageContext = { page: 'home' }) {
  const { chat } = await api<{ chat: ChatView }>('chat/new', { scope: 'global' });
  openChat(chat.id);
  if (text) await api('chat/send', { chat: chat.id, text, page });
  return chat;
}
const inMain = (node: Node | null | undefined) =>
  !!node && !!document.querySelector('main')?.contains(node);
/**
 * The assistant opened a page. The first open in a reply adds a history entry (Back returns), later
 * ones replace it; if the owner moved on meanwhile, or is typing in the page, it asks instead.
 */
function follow(
  open: OpenSpec,
  turn: number,
  last: { current: { turn: number; hash: string } | null },
) {
  if (open.chat) openChat(open.chat, true);
  const hash = href(open.to);
  const before = last.current;
  if (before?.turn === turn && location.hash !== before.hash) return;
  const typing = document.activeElement;
  if (inMain(typing) && /^(INPUT|TEXTAREA|SELECT)$/.test(typing!.tagName))
    return toast(`MyPi wants to open ${open.label}.`, {
      label: 'Open',
      run: () => (location.hash = hash),
    });
  if (before?.turn === turn) {
    history.replaceState(null, '', hash);
    dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = hash;
  last.current = { turn, hash };
}
/** The panel on the right: every chat (Ask MyPi, run leads, research setup) lives here. */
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
  const load = () =>
    api<{ chats: ChatView[] }>('chat/list', {}).then(
      ({ chats: list }) => setChats(list),
      (e: Error) => setError(e.message),
    );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleRail();
      } else if (e.key === 'Escape' && innerWidth < 1100) setRail({ open: false });
    };
    // Today's start box (Ask MyPi to draft it) starts a new conversation with its text.
    const onAsk = (e: Event) =>
      void askNew((e as CustomEvent<string>).detail, here.current).catch((x: Error) =>
        setError(x.message),
      );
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
  }, [rail.open, rail.chat]);
  useEffect(() => {
    if (rail.open && !rail.chat) {
      const recent = chats.find((c) => c.scope === 'global');
      if (recent) setRail({ chat: recent.id });
    }
  }, [rail.open, rail.chat, chats]);
  if (!rail.open) return null;
  const current = chats.find((c) => c.id === rail.chat);
  const back = rail.back && chats.find((c) => c.id === rail.back);
  const talkToLead = () =>
    page.page === 'run' &&
    api<{ chat: ChatView }>('chat/lead', { task: page.run }).then(
      ({ chat }) => openChat(chat.id, true),
      (e: Error) => setError(e.message),
    );
  return (
    <aside className="rail" aria-label="Ask MyPi">
      <header className="rail-head">
        <select
          aria-label="Conversation"
          value={rail.chat ?? ''}
          onChange={(e) => setRail({ chat: e.target.value || null, back: null })}
        >
          {!current && <option value="">New conversation</option>}
          {GROUPS.map(([scope, label]) => {
            const list = chats.filter((c) => c.scope === scope);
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
        <button
          className="icon-btn"
          title="New conversation"
          onClick={() => void askNew().catch((e: Error) => setError(e.message))}
        >
          +
        </button>
        <button className="icon-btn" title="Close" onClick={() => setRail({ open: false })}>
          ×
        </button>
      </header>
      {back && (
        <button className="link small" onClick={() => setRail({ chat: back.id, back: null })}>
          ↩ Back to {back.title}
        </button>
      )}
      {page.page === 'run' && current?.ref !== page.run && (
        <button className="small" onClick={() => void talkToLead()}>
          Talk to the lead of this run
        </button>
      )}
      {error && <p className="notice error small">{error}</p>}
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
      {rail.chat ? (
        <Chat
          key={rail.chat}
          id={rail.chat}
          page={context}
          onOpen={(open, turn) => follow(open, turn, opened)}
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
        <Examples
          onPick={(e) => void askNew(e, context).catch((x: Error) => setError(x.message))}
        />
      )}
    </aside>
  );
}
function Examples({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="examples">
      <p className="muted small">
        Ask about your notes and research. MyPi looks things up, opens pages, charts them and makes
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
