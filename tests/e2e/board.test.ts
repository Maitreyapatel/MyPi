// A team's board (0.36, STEP4): Ann writes goals and does everything the page offers, and the server has each of it. A
// goal at work, Today and what comes from an agent are in board-work.test.ts. How it looks in every state is in
// board-wide and board-phone.
import { describe, expect, it } from 'vitest';
import {
  ann,
  ben,
  chrome,
  field,
  fill,
  goalIs,
  goals,
  has,
  isAt,
  open,
  press,
  ready,
  says,
  steps,
  texts,
  type,
} from '../helpers/board-team.js';

describe.skipIf(!ready)('the board of a team', () => {
  it("is under Work, and Work's old Team address leads to it", async () => {
    await open('#/work', has('.shell-places ul ul'));
    await chrome.waitFor(
      `[...document.querySelectorAll('.shell-places ul ul a')].map((a) => a.innerText).join() === 'Board,Research runs,Sessions'`,
    );
    // Work is one's own now: nothing there chooses whose.
    expect(await chrome.evaluate(has("main [aria-label='Whose work']"))).toBe(false);
    await open('#/work?who=team&kind=runs', has('main .board-columns'));
    expect(await chrome.evaluate('location.hash')).toBe('#/board');
    // The rail's Board link comes when the team's server has answered, which can be after the columns.
    await chrome.waitFor(
      `[...document.querySelectorAll('.shell-places a[aria-current="page"]')].map((a) => a.innerText).join() === 'Board'`,
    );
    expect((await texts('main .board-column h2')).map((h) => h.replace(/\s+/g, ' '))).toEqual([
      'To take 0',
      'At work 0',
      'Checked 0',
      'Done 0',
    ]);
    expect(chrome.errors).toEqual([]);
  }, 30_000);

  it('a goal costs one sentence. A command or a number says more, and what is missing is asked for', async () => {
    await open('#/board', has('main .board-columns'));
    await press('New goal');
    await press('Put it on the board');
    await chrome.waitFor(says('Say in one sentence what is wanted.'));
    await type('.board-form textarea', 'A calmer sign-in page');
    await press('Put it on the board');
    const plain = await goalIs('A calmer sign-in page');
    expect(plain).toMatchObject({
      check: { kind: 'look' },
      owner: null,
      author: ann.id,
      why: null,
    });
    await chrome.waitFor(`!${has('.board-form')} && ${says('done when Ann looks at it')}`);

    await press('New goal');
    await type('.board-form textarea', 'Say why an import failed');
    await chrome.evaluate(`${field('A command passes')}.click()`);
    await press('Put it on the board');
    await chrome.waitFor(says('Write the command that has to pass.'));
    await fill('The command', 'pnpm test imports');
    await fill('Why (optional)', 'People ask us each week');
    await fill('Who does it', 'me');
    await press('Put it on the board');
    expect(await goalIs('Say why an import failed')).toMatchObject({
      check: { kind: 'command', command: 'pnpm test imports' },
      why: 'People ask us each week',
      owner: ann.id,
    });

    await press('New goal');
    await type('.board-form textarea', 'Run the tests in half a minute');
    // Numbers are for goals that MyPi finds: by hand nobody could say how one is measured.
    await chrome.waitFor(says('MyPi finds and measures those'));
    await fill('Who does it', ben.id);
    await press('Put it on the board');
    expect(await goalIs('Run the tests in half a minute')).toMatchObject({
      check: { kind: 'look' },
      offered: ben.id,
    });
    await chrome.waitFor(says('offered to Ben'));
    expect(chrome.errors).toEqual([]);
  }, 40_000);

  it('everything that Ann may do with a goal of hers has a button, and each does it', async () => {
    const goal = await goalIs('A calmer sign-in page');
    await open(`#/board/${goal.id}`, says('Written by you'));
    expect(await steps()).toEqual(['To take']);
    // Somebody looks at it, so no run can.
    expect(await chrome.evaluate(says('Let your MyPi try it'))).toBe(false);

    await press('Change it');
    await chrome.waitFor(has('.board-form'));
    expect(
      await chrome.evaluate<string>(`document.querySelector('.board-form textarea').value`),
    ).toBe('A calmer sign-in page');
    await type('.board-form textarea', 'A quiet sign-in page');
    await fill('Who looks', ben.id);
    await press('Save');
    const changed = await goalIs('A quiet sign-in page');
    expect(changed.check).toEqual({ kind: 'look', who: ben.id });

    await press('Take it');
    await isAt('At work');
    expect(changed.owner).toBe(ann.id);

    await press('Hand it over');
    await press('Offer it');
    await chrome.waitFor(says('It changes hands when Ben takes it.'));
    expect(changed).toMatchObject({ owner: ann.id, offered: ben.id });

    await press('Give it back');
    await press('Give it back', 'main .sure');
    await isAt('To take');
    expect(changed).toMatchObject({ owner: null, offered: null });

    await press('Set aside');
    await press('Set aside', 'main .sure');
    await chrome.waitFor(says('Set aside, so it is not on the board'));
    await open('#/board/older', says('A quiet sign-in page'));
    await chrome.evaluate(`document.querySelector('main .board-older a.board-card').click()`);
    await press('Bring it back');
    await isAt('To take');

    await press('Take it');
    await isAt('At work');
    await press('Done');
    await chrome.waitFor(says('Its check has not passed.'));
    await press('It is done');
    await isAt('Done');
    expect(changed.done).toMatchObject({ how: 'said', by: ann.id });
    await press('Open it again');
    await isAt('At work');

    await press('Delete');
    await press('Delete', 'main .sure');
    await chrome.waitFor(`location.hash === '#/board' && ${has('main .board-columns')}`);
    expect(goals().some((one) => one.id === goal.id)).toBe(false);
    expect(chrome.errors).toEqual([]);
  }, 45_000);
});
