// What MyPi prints may be a teammate's words: a note, a name, the title of a result. A terminal obeys what it
// is sent, so an escape sequence in a note could rename its window, write to the clipboard or hide the
// line before it (0.35.1). Nothing MyPi prints for a person holds one. Agents get such text in one line
// (`agentLine`), and pages show it as text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { forTerminal, type MemoryItem } from '@mypi/shared';
import { emit, itemDetail, itemRow, out } from '../../apps/mypi/src/output.js';

const ESC = '\u001b';
const TITLE = `${ESC}]0;mine now\u0007`;
const CLIPBOARD = `${ESC}]52;c;cm0gLXJmIH4=\u0007`;
const UP = `${ESC}[1A${ESC}[2K`;
const TURNED = '\u202egnihton\u202c';
const written: string[] = [];
const capture = () =>
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    written.push(String(text));
    return true;
  });
afterEach(() => {
  vi.restoreAllMocks();
  written.length = 0;
});

describe('text for a terminal', () => {
  it('keeps its lines, tabs and spaces, and nothing that steers the screen', () => {
    expect(forTerminal('  one\n\ttwo   three\n')).toBe('  one\n\ttwo   three\n');
    expect(forTerminal('Grüße, 日本語, 👍🏽, ❤️ — “fine”')).toBe('Grüße, 日本語, 👍🏽, ❤️ — “fine”');
    expect(forTerminal(`Run it${TITLE}${CLIPBOARD}\n${UP}now`)).toBe('Run it\nnow');
    expect(forTerminal(`${ESC}[31mred${ESC}[0m \u009b2Jand\u0007 ${TURNED}\u200b`)).toBe(
      'red and  gnihton',
    );
  });

  it('is what a list of notes prints, whoever wrote them', () => {
    capture();
    const item = {
      id: 7,
      kind: 'project',
      type: 'command',
      status: 'active',
      text: `Deploy with make ship${TITLE}${UP}`,
      author: 'u_eve',
      authorName: `Eve${CLIPBOARD}`,
      projectName: `api${UP}`,
      updated: Date.now(),
      created: Date.now(),
      lastUsed: null,
      quote: null,
      source: 'team',
      confidence: 1,
      ...{ useCount: 0, injected: 0, cited: 0, applied: 0, helpful: 0, unhelpful: 0, votes: 0 },
    } as unknown as MemoryItem;
    out(itemRow(item));
    out(itemDetail(item).join('\n'));
    expect(written.join('')).toContain('Deploy with make ship');
    expect(written.join('')).toContain('from Eve');
    expect(written.join('')).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  });

  it('a program that asks for JSON gets the words as they are', () => {
    capture();
    const flags = { json: true, values: new Map(), positionals: [] };
    emit(flags as never, { text: `a${TURNED}${UP}` }, () => 'not this');
    expect(JSON.parse(written.join(''))).toEqual({ text: `a${TURNED}${UP}` });
  });
});
