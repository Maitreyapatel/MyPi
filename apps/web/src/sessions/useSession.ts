// One session on the page: its history (a page at a time), then its feed while it runs. Saved
// items come from the session file; what is in progress comes live and is replaced by the saved
// message once it is written. A gap in the feed's numbers means something was missed: the page
// reads the history again.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionItem, SessionView } from '@mypi/shared';
import { api } from '../api.js';
import { host } from '../host.js';
import { toast } from '../ui/Toast.js';

export interface LiveTool {
  id: string;
  name: string;
  label: string;
  args?: string;
  tail?: string;
  done?: boolean;
  error?: boolean;
}
export interface Approval {
  approval: string;
  label: string;
  args: string;
  cut: boolean;
  hash: string;
  until: number;
}
export interface Dialog {
  dialog: string;
  method: 'select' | 'confirm' | 'input' | 'editor';
  title: string;
  options?: string[];
  message?: string;
  placeholder?: string;
  prefill?: string;
}
interface Page {
  view: SessionView;
  items: SessionItem[];
  leaf: string | null;
  more: boolean;
}
/** Add items to a list: the same id replaces; a late result joins its call. */
export function merge(list: SessionItem[], incoming: SessionItem[]): SessionItem[] {
  const out = [...list];
  for (const item of incoming) {
    const at = out.findIndex((i) => i.id === item.id);
    if (item.kind === 'tool' && item.result) {
      const call = out[at];
      if (call?.kind === 'tool')
        out[at] = {
          ...call,
          ...(item.output ? { output: item.output } : {}),
          ...(item.error ? { error: true } : {}),
        };
      else out.push(item);
    } else if (at >= 0) out[at] = item;
    else out.push(item);
  }
  return out;
}
/** Where an older page of history ends: the entry of the first item shown. */
const entryOf = (item: SessionItem | undefined) =>
  item ? (item.kind === 'tool' ? item.entry : item.id) : undefined;
export function useSession(id: string) {
  const [view, setView] = useState<SessionView | null>(null);
  const [items, setItems] = useState<SessionItem[]>([]);
  const [more, setMore] = useState(false);
  const [text, setText] = useState('');
  const [thinking, setThinking] = useState('');
  const [tools, setTools] = useState<LiveTool[]>([]);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const leaf = useRef<string | null>(null);
  const last = useRef(0);
  // A new feed after Continue (the old one followed a session that was not running).
  const [round, setRound] = useState(0);
  const load = useCallback(async () => {
    try {
      const page = await api<Page>('sessions/get', { session: id });
      setView(page.view);
      setItems(page.items);
      setMore(page.more);
      leaf.current = page.leaf;
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  const older = useCallback(async () => {
    const first = entryOf(items[0]);
    if (!first) return;
    const page = await api<Page>('sessions/get', { session: id, before: first });
    setItems((now) => [...page.items, ...now]);
    setMore(page.more);
  }, [id, items]);
  useEffect(() => {
    let stop = () => {};
    let timer: ReturnType<typeof setInterval> | undefined;
    void load().then(() => {
      const feed = host().feed;
      if (!feed) {
        // An older cloud page has no feeds: read the session again every few seconds.
        timer = setInterval(() => void load(), 3000);
        return;
      }
      stop = feed(
        'session',
        () => ({ session: id, ...(leaf.current ? { since: leaf.current } : {}) }),
        (event) => {
          const n = Number(event.n);
          if (Number.isFinite(n)) {
            // A new subscription starts at 1; anything else must follow on.
            if (n !== 1 && n !== last.current + 1) void load();
            last.current = n;
          }
          switch (event.type) {
            case 's.items': {
              setItems((now) => merge(now, (event.items as SessionItem[]) ?? []));
              if (typeof event.leaf === 'string') leaf.current = event.leaf;
              break;
            }
            case 's.snapshot':
              setText(String(event.text ?? ''));
              setThinking(String(event.thinking ?? ''));
              setTools((event.tools as LiveTool[]) ?? []);
              setView((v) =>
                v ? { ...v, state: event.state as SessionView['state'], live: true } : v,
              );
              break;
            case 's.live': {
              if (event.clear) {
                setText('');
                setThinking('');
                setTools((now) => now.filter((t) => !t.done));
              }
              if (typeof event.text === 'string') setText((now) => now + String(event.text));
              if (typeof event.thinking === 'string')
                setThinking((now) => now + String(event.thinking));
              const changed = (event.tools as LiveTool[] | undefined) ?? [];
              if (changed.length)
                setTools((now) => {
                  const next = [...now];
                  for (const tool of changed) {
                    const at = next.findIndex((t) => t.id === tool.id);
                    if (at >= 0) next[at] = { ...next[at], ...tool };
                    else next.push(tool);
                  }
                  return next;
                });
              break;
            }
            case 's.state':
              setView((v) => {
                if (!v) return v;
                const next: SessionView = {
                  ...v,
                  state: event.state as SessionView['state'],
                  queued: Number(event.queued ?? 0),
                };
                // What it runs and waits for now (or nothing).
                delete next.tool;
                delete next.waiting;
                if (event.tool) next.tool = String(event.tool);
                if (event.waiting)
                  next.waiting = event.waiting as NonNullable<SessionView['waiting']>;
                return next;
              });
              break;
            case 's.approval':
              setApproval(event as unknown as Approval);
              break;
            case 's.approval-done':
              setApproval((now) => (now?.approval === event.approval ? null : now));
              break;
            case 's.dialog':
              setDialog(event as unknown as Dialog);
              break;
            case 's.dialog-done':
              setDialog((now) => (now?.dialog === event.dialog ? null : now));
              break;
            case 's.notice':
              toast(String(event.text ?? ''));
              break;
            case 's.reset':
            case 'trimmed':
              void load();
              break;
            case 's.ended':
              setText('');
              setTools([]);
              void load();
              break;
          }
        },
        setConnected,
      );
    });
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [id, load, round]);
  return {
    view,
    items,
    more,
    text,
    thinking,
    tools,
    approval,
    dialog,
    connected,
    error,
    reload: load,
    /** Read the session again and follow it afresh (after Continue). */
    restart: () => {
      last.current = 0;
      setRound((r) => r + 1);
    },
    older,
    setApproval,
    setDialog,
  };
}
