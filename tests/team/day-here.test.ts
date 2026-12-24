// "Note · Dec 23" on a page and "from a note, 2026-12-24" in the terminal beside it (0.35): in the evening
// the terminal was a day ahead in half of the world. A day is the one of the person's own calendar.
import { afterEach, expect, it } from 'vitest';
import { dayHere, sourceWords } from '@mypi/shared';

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

it('names the day that the person’s calendar shows', () => {
  const evening = Date.UTC(2026, 11, 24, 4, 2); // 21:02 on the 23rd in Phoenix, 05:02 on the 24th in Berlin
  process.env.TZ = 'America/Phoenix';
  expect(dayHere(evening)).toBe('2026-12-23');
  process.env.TZ = 'Europe/Berlin';
  expect(dayHere(evening)).toBe('2026-12-24');
  process.env.TZ = 'America/Phoenix';
  expect(
    sourceWords(
      { kind: 'note', uid: 'n1', project: 'api', text: 'Staging runs on port 4310', at: evening },
      "Ben's",
    ),
  ).toBe('a note in api, 2026-12-23: Staging runs on port 4310');
});
