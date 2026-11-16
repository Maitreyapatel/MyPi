import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatDetail, OpenSpec, ShowSpec } from '@mypi/shared';
import { api } from '../api.js';
import { onEvent } from '../store.js';

export interface Live {
  text: string;
  tools: string[];
  shows: ShowSpec[];
}
/** One chat kept live from the shared event stream (deltas, tools, state). */
export function useChat(id: string | null, onOpen?: (open: OpenSpec, turn: number) => void) {
  const opener = useRef(onOpen);
  opener.current = onOpen;
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    if (!id) return;
    try {
      const d = await api<ChatDetail>('chat/get', { chat: id });
      setDetail(d);
      setLive(d.live ? { text: d.live.text, tools: d.live.tools, shows: [] } : null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    setDetail(null);
    setLive(null);
    void refresh();
    return onEvent((event) => {
      if (event.chat !== id) return;
      const empty: Live = { text: '', tools: [], shows: [] };
      if (event.type === 'chat.delta')
        setLive((l) => ({ ...(l ?? empty), text: (l?.text ?? '') + String(event.text ?? '') }));
      else if (event.type === 'chat.tool' && event.phase === 'start')
        setLive((l) => ({ ...(l ?? empty), tools: [...(l?.tools ?? []), String(event.tool)] }));
      else if (event.type === 'chat.tool' && event.open)
        opener.current?.(event.open as OpenSpec, Number(event.turn));
      else if (event.type === 'chat.tool' && event.show)
        setLive((l) => ({ ...(l ?? empty), shows: [...(l?.shows ?? []), event.show as ShowSpec] }));
      else if (event.type === 'chat.done' || (event.type === 'chat.state' && event.actions))
        void refresh();
      else if (event.type === 'chat.state')
        setDetail((d) =>
          d ? { ...d, chat: { ...d.chat, state: event.state as ChatDetail['chat']['state'] } } : d,
        );
    });
  }, [id, refresh]);
  return { detail, live, error, setError, refresh };
}
