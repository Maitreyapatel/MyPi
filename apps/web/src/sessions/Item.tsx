// One thing in a session's history: what was asked, what the agent said, a tool it ran (one line;
// open it for the arguments and output), or a marker (summarised, another branch, a new model).
import { useState } from 'react';
import type { SessionItem } from '@mypi/shared';
import { api } from '../api.js';
import { Markdown } from '../markdown.js';
import type { LiveTool } from './useSession.js';

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`;
/** A tool's whole output, fetched a part at a time when asked for. */
function FullOutput({ session, entry, bytes }: { session: string; entry: string; bytes: number }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      let all = '';
      let offset: number | null = 0;
      while (offset !== null && all.length < 8 * 1024 * 1024) {
        const part: { text: string; next: number | null } = await api('sessions/output', {
          session,
          entry,
          offset,
        });
        all += part.text;
        offset = part.next;
      }
      setText(all);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (text !== null) return <pre className="tool-output">{text}</pre>;
  return (
    <p className="small">
      <button className="link" onClick={() => void load()}>
        Show all ({size(bytes)})
      </button>{' '}
      {error && <span className="error-text">{error}</span>}
    </p>
  );
}
export function Item({ item, session }: { item: SessionItem; session: string }) {
  if (item.kind === 'user')
    return (
      <div className="s-item s-user">
        <p className="s-text">{item.text}</p>
        {item.from && <p className="muted small">From {item.from}</p>}
        {item.cut && <p className="muted small">Cut for this page.</p>}
      </div>
    );
  if (item.kind === 'assistant')
    return (
      <div className="s-item s-assistant">
        {item.thinking && (
          <details className="s-thinking">
            <summary className="muted small">Thinking</summary>
            <p className="s-text muted">{item.thinking}</p>
          </details>
        )}
        {item.text && <Markdown text={item.text} />}
        {item.error && <p className="error-text small">{item.error}</p>}
      </div>
    );
  if (item.kind === 'marker')
    return (
      <p className="s-marker muted small" role="note">
        {item.text}
      </p>
    );
  return (
    <details className={item.error ? 's-tool error' : 's-tool'}>
      <summary>
        <code>{item.label}</code>
        {item.error && <span className="error-text small"> failed</span>}
      </summary>
      {item.args && item.args !== '{}' && (
        <pre className="tool-args">
          {item.args}
          {item.argsCut ? '\n…' : ''}
        </pre>
      )}
      {item.output &&
        (item.output.cut ? (
          <>
            <pre className="tool-output">{item.output.head}</pre>
            <p className="muted small">
              …{' '}
              {size(
                item.output.bytes -
                  new TextEncoder().encode(item.output.head + item.output.tail).length,
              )}{' '}
              more …
            </p>
            <pre className="tool-output">{item.output.tail}</pre>
            <FullOutput session={session} entry={item.output.entry} bytes={item.output.bytes} />
          </>
        ) : (
          item.output.head && <pre className="tool-output">{item.output.head}</pre>
        ))}
    </details>
  );
}
/** A tool running now (live): its line, and the end of its output so far. */
export function LiveToolCard({ tool }: { tool: LiveTool }) {
  return (
    <details className={tool.error ? 's-tool live error' : 's-tool live'} open={!tool.done}>
      <summary>
        <code>{tool.label}</code>{' '}
        <span className="muted small">{tool.done ? 'done' : 'running…'}</span>
      </summary>
      {tool.tail && <pre className="tool-output">{tool.tail}</pre>}
    </details>
  );
}
