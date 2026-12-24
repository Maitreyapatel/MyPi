import type { ReactNode } from 'react';
import { cardAlign, cardDetails, cardTokens, type CardToken } from './card-text.js';
import { CopyButton } from './ui/Copy.js';
import { helpLink, slug } from './util.js';

/** Inline formatting: `code`, **bold**, [m:N] note links, [links](url). Everything else is plain text (no HTML). */
function inline(text: string, key: string, page?: string, site = false): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\[m:\d+\]|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    const k = `${key}-${i++}`;
    if (token.startsWith('`')) parts.push(<code key={k}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('**'))
      // A link or a command in bold words is one too (0.35.1).
      parts.push(<strong key={k}>{inline(token.slice(2, -2), k, page, site)}</strong>);
    else if (token.startsWith('[m:') && site) parts.push(`(note ${token.slice(3, -1)})`);
    else if (token.startsWith('[m:'))
      parts.push(
        <a key={k} className="cite" href={`#/memories/note/${token.slice(3, -1)}`}>
          {token.slice(3, -1)}
        </a>,
      );
    else {
      const [, label, href] = /\[([^\]]+)\]\(([^)]+)\)/.exec(token)!;
      // Pages of this app (#/…) open here; the docs link to each other inside Help, or between
      // the pages of the public docs site (`site`), where app pages do not exist.
      const internal = href!.startsWith('#/')
        ? site
          ? null
          : href
        : page !== undefined
          ? helpLink(href!, page, site)
          : null;
      parts.push(
        /^https?:\/\//.test(href!) ? (
          <a key={k} href={href} target="_blank" rel="noreferrer">
            {label}
          </a>
        ) : internal ? (
          <a key={k} href={internal}>
            {label}
          </a>
        ) : (
          label
        ),
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
/** One line with inline formatting (summaries, topic notes). */
export const Inline = ({ text }: { text: string }) => <>{inline(text, 'i')}</>;

/** Pieces of a card's line, drawn as text and elements: never as HTML. */
function drawCard(tokens: CardToken[], key: string): ReactNode[] {
  return tokens.map((t, n) => {
    const k = `${key}-${n}`;
    if (t.as === 'text') return t.text;
    if (t.as === 'code') return <code key={k}>{t.text}</code>;
    const Tag = t.as;
    return <Tag key={k}>{drawCard(t.children, k)}</Tag>;
  });
}
/** One line of an evidence card (0.33), as GitHub reads it (see `cardTokens`). */
const cardInline = (text: string, key: string) => drawCard(cardTokens(text), key);
/** One line of an evidence card's words (its reasons, "Not checked"), read as GitHub reads it. */
export const CardInline = ({ text }: { text: string }) => <>{cardInline(text, 'c')}</>;
const BLOCK = /^(```|#{1,4} |\s*[-*] |\s*\d+\. |\||!\[|<!--|<\/?details)/;
/** Code blocks marked as these are commands to run. */
const SHELL = new Set(['sh', 'shell', 'bash', 'console']);
/**
 * A small, safe Markdown renderer: headings, lists, tables, code blocks, paragraphs. With `page`
 * (the Help pages) wrapped lines join into paragraphs, headings get anchors and links between
 * the docs stay inside the app. With `site` too (the public docs) they link to /docs/NAME.
 * With `card` (0.33) it reads an evidence card as GitHub shows it: lines join into paragraphs,
 * backslash escapes, aligned columns, and its folded part. No HTML is ever written as HTML.
 */
export function Markdown({
  text,
  page,
  site,
  card = false,
}: {
  text: string;
  page?: string;
  site?: boolean;
  card?: boolean;
}) {
  const docs = page !== undefined;
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  const md = (t: string, key: string) => (card ? cardInline(t, key) : inline(t, key, page, site));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const key = `l${i}`;
    const details = card ? cardDetails(line) : null;
    if (details) {
      // Its part up to `</details>`, drawn as a card's text too.
      const body: string[] = [];
      while (++i < lines.length && lines[i]!.trim() !== '</details>') body.push(lines[i]!);
      out.push(
        <details key={key} open={details.open}>
          <summary>{md(details.summary, key)}</summary>
          <Markdown text={body.join('\n')} card />
        </details>,
      );
    } else if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const body: string[] = [];
      while (++i < lines.length && !lines[i]!.startsWith('```')) body.push(lines[i]!);
      const code = body.join('\n');
      // Commands get a Copy button: copied as they are, comments and all (a shell skips those).
      out.push(
        SHELL.has(lang) ? (
          <div key={key} className="code-copy">
            <pre>{code}</pre>
            <CopyButton text={code} />
          </div>
        ) : (
          <pre key={key}>{code}</pre>
        ),
      );
    } else if (/^#{1,4} /.test(line)) {
      const level = line.indexOf(' ');
      const title = line.slice(level + 1);
      const Tag = (['h2', 'h3', 'h4', 'h5'] as const)[level - 1]!;
      out.push(
        <Tag key={key} id={docs ? slug(title) : undefined}>
          {md(title, key)}
        </Tag>,
      );
    } else if (/^\s*([-*]|\d+\.) /.test(line)) {
      const ordered = /^\s*\d+\. /.test(line);
      const marker = ordered ? /^\s*\d+\. / : /^\s*[-*] /;
      const items: string[] = [];
      while (i < lines.length && marker.test(lines[i]!)) {
        let item = lines[i++]!.replace(marker, '');
        // Indented continuation lines belong to the item.
        while (docs && i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !marker.test(lines[i]!))
          item += ` ${lines[i++]!.trim()}`;
        items.push(item);
      }
      i--;
      const List = ordered ? 'ol' : 'ul';
      out.push(
        <List key={key}>
          {items.map((item, j) => (
            <li key={j}>{md(item, `${key}-${j}`)}</li>
          ))}
        </List>,
      );
    } else if (line.startsWith('|')) {
      const rows: string[][] = [];
      let aligns: ('left' | 'right' | 'center' | undefined)[] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) {
        const cells = lines[i++]!.split(/(?<!\\)\|/)
          .slice(1, -1)
          .map((c) => c.trim().replace(/\\\|/g, '|'));
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        else if (card) aligns = cells.map(cardAlign);
      }
      i--;
      const [head, ...body] = rows;
      // A card writes no `<br>`: one in its text is escaped, and stays text.
      const cell = (c: string, k: string) =>
        (card ? [c] : c.split('<br>')).flatMap((part, n) =>
          n ? [<br key={`${k}b${n}`} />, ...md(part, `${k}${n}`)] : md(part, `${k}${n}`),
        );
      // A card's column alignment, as a class its page styles (`align-right`…).
      const at = (j: number) => (aligns[j] ? `align-${aligns[j]}` : undefined);
      out.push(
        <div className="table-wrap" key={key}>
          <table>
            {head && (
              <thead>
                <tr>
                  {head.map((c, j) => (
                    <th key={j} className={at(j)}>
                      {cell(c, `${key}h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {row.map((c, j) => (
                    <td key={j} className={at(j)}>
                      {cell(c, `${key}${r}${j}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (line.startsWith('![') || line.startsWith('<!--')) continue;
    else if (line.trim()) {
      let paragraph = line;
      while (
        (docs || card) &&
        i + 1 < lines.length &&
        lines[i + 1]!.trim() &&
        !BLOCK.test(lines[i + 1]!)
      )
        paragraph += ` ${lines[++i]!.trim()}`;
      out.push(<p key={key}>{md(paragraph, key)}</p>);
    }
  }
  return <div className="markdown">{out}</div>;
}
