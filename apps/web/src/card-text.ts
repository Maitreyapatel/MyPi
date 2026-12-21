// An evidence card's markdown (0.33), as GitHub reads it, for the app's own markdown component:
// pure, so the tests read what each line becomes. Nothing here makes HTML.

/** What a backslash makes plain text in GitHub's markdown: any ASCII punctuation. */
const ESCAPABLE = /^[!-/:-@[-`{-~]$/;
/** The tags an evidence card writes inside a line, and what each becomes here. */
const CARD_TAGS: Record<string, { end: string; as: 'strong' | 'sub' | 'code' }> = {
  '<b>': { end: '</b>', as: 'strong' },
  '<sub>': { end: '</sub>', as: 'sub' },
  '<code>': { end: '</code>', as: 'code' },
};
/** A piece of one line: plain text, a code span, or bold or small text around more pieces. */
export type CardToken =
  | { as: 'text'; text: string }
  | { as: 'code'; text: string }
  | { as: 'strong' | 'sub'; children: CardToken[] };

/** Where a code span that opens with `fence` closes: a run of exactly as many backticks. */
function fenceEnd(text: string, from: number, fence: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] !== '`') continue;
    let j = i;
    while (text[j] === '`') j++;
    if (j - i === fence) return i;
    i = j;
  }
  return -1;
}
/**
 * One line of an evidence card, as GitHub reads it: backslash escapes, code spans of any fence,
 * **bold**, and the tags a card writes in a line (`<b>`, `<sub>`, `<code>`). Anything else, a tag
 * it does not know included, stays plain text. Zero-width spaces, which keep a name from becoming
 * a mention or a link, stay as they are.
 */
export function cardTokens(text: string): CardToken[] {
  const out: CardToken[] = [];
  let plain = '';
  const push = (token: CardToken) => {
    if (plain) out.push({ as: 'text', text: plain });
    plain = '';
    out.push(token);
  };
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '\\' && ESCAPABLE.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      let fence = 0;
      while (text[i + fence] === '`') fence++;
      const end = fenceEnd(text, i + fence, fence);
      if (end < 0) {
        plain += '`'.repeat(fence);
        i += fence;
        continue;
      }
      let code = text.slice(i + fence, end);
      // One space each side lets a code span start or end with a backtick; it is not shown.
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim())
        code = code.slice(1, -1);
      push({ as: 'code', text: code });
      i = end + fence;
      continue;
    }
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        push({ as: 'strong', children: cardTokens(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    const tag = Object.keys(CARD_TAGS).find((open) => text.startsWith(open, i));
    if (tag) {
      const { end: close, as } = CARD_TAGS[tag]!;
      const end = text.indexOf(close, i + tag.length);
      if (end >= 0) {
        const inner = text.slice(i + tag.length, end);
        push(as === 'code' ? { as, text: inner } : { as, children: cardTokens(inner) });
        i = end + close.length;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  if (plain) out.push({ as: 'text', text: plain });
  return out;
}
/** A card's folded part: `<details open><summary>…</summary>` on a line of its own. */
export function cardDetails(line: string): { open: boolean; summary: string } | null {
  const m = /^<details( open)?><summary>(.*)<\/summary>\s*$/.exec(line);
  return m ? { open: Boolean(m[1]), summary: m[2]! } : null;
}
/** How a table's separator cell (`:--`, `--:`, `:-:`) aligns its column. */
export function cardAlign(cell: string): 'left' | 'right' | 'center' | undefined {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  return left && right ? 'center' : right ? 'right' : left ? 'left' : undefined;
}
