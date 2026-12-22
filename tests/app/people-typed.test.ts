// What a person typed on the pages of people (0.35, apps/web/src/people/typed.ts) stays until it was sent,
// and closing the tab asks first while there is any. It is never in the browser's storage.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getTyped, sentTyped, setTyped } from '../../apps/web/src/people/typed.js';

const asks = new Set<(event: Event) => void>();
beforeEach(() => {
  vi.stubGlobal('addEventListener', (type: string, ask: (event: Event) => void) => {
    if (type === 'beforeunload') asks.add(ask);
  });
  vi.stubGlobal('removeEventListener', (_type: string, ask: (event: Event) => void) =>
    asks.delete(ask),
  );
  // Any use of the browser's storage would throw here.
  vi.stubGlobal('localStorage', undefined);
  vi.stubGlobal('sessionStorage', undefined);
});
afterEach(() => vi.unstubAllGlobals());

test('a text stays until it was sent; what was typed meanwhile stays after', () => {
  setTyped('own:1', { text: 'Five tries' });
  // Another call that ended says nothing of this one.
  sentTyped('own:1', 'Four tries');
  expect(getTyped('own:1')).toEqual({ text: 'Five tries' });
  setTyped('own:1', { text: 'Five tries, I think' });
  sentTyped('own:1', 'Five tries');
  expect(getTyped('own:1')).toEqual({ text: 'Five tries, I think' });
  sentTyped('own:1', 'Five tries, I think');
  expect(getTyped('own:1')).toBeNull();
});

test('closing the tab asks while anything is typed, on any page, and not after', () => {
  expect(asks.size).toBe(0);
  setTyped('ask:ben', { text: 'Which port?' });
  setTyped('draft:1', { text: 'Mine', of: 3 });
  expect(asks.size).toBe(1);
  const event = { preventDefault: vi.fn() };
  for (const ask of asks) ask(event as unknown as Event);
  expect(event.preventDefault).toHaveBeenCalled();
  setTyped('ask:ben', null);
  expect(asks.size).toBe(1);
  setTyped('draft:1', null);
  setTyped('draft:1', null);
  expect(asks.size).toBe(0);
});
