// Every page of the local app (`mypi ui`) in a real browser, against a real background service in
// a scratch HOME: each entry of PAGES at 1280 and at 390 pixels wide, with the system scheme light
// and dark. Each must show its heading inside the shell (the rail on the left, or on a phone the bar
// along the bottom), log no error, not scroll sideways, and follow the scheme.
// A page loads once per width and the scheme changes on the open page, as it does at sunset.
// A theme chosen in Settings must win over the system's scheme, at once and after a reload.
// The walk through all of them is in pages-wide and pages-phone, with the pages about people in people-wide and
// people-phone; runs, watches and the theme are in pages-runs.
import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from '@mypi/memory';
import { TaskStore } from '@mypi/research';
import { pageHash } from '../../apps/web/src/routes.js';
import { ALLOW, ASKING } from '../helpers/people-pages.js';
import { git } from '../helpers/tmp.js';
import {
  ANSWERED,
  ASKED,
  ATTEMPT,
  CLAUDE_ROW,
  DIRECTION,
  IDEA,
  IDEA_WHY,
  MEASURED,
  PAINTED,
  PI_SESSION,
  QUESTION,
  SCHEMES,
  SHOTS,
  SITE_RUN,
  SIZES,
  SMOKE,
  SPEC,
  both,
  button,
  byTitle,
  choose,
  chrome,
  closePanel,
  entry,
  env,
  filtered,
  h1,
  has,
  ids,
  inView,
  kindIs,
  open,
  pages,
  pick,
  post,
  press,
  pressIn,
  repo,
  runAt,
  runNow,
  says,
  shown,
  shows,
  siteProject,
  tall,
  texts,
  today,
  typeIn,
  typeInto,
  work,
  workRows,
  type Measured,
} from '../helpers/local-pages.js';

pages(() => {
  it('shows the Ask MyPi chat in its panel on a wide window', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/');
    await shown('home');
    const panel = await chrome.waitFor<string>(
      `document.querySelector('aside.rail')?.innerText.includes(${JSON.stringify(ANSWERED)}) && document.querySelector('aside.rail').innerText`,
    );
    expect(panel).toContain(ASKED);
  }, 60_000);

  it('Ask MyPi shows the whole question for a teammate before the click; the click sends it and opens its page (0.35)', async () => {
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        await chrome.answer(ASKING.answers());
        await open('#/people');
        // On a phone the panel opens over the page.
        await chrome.waitFor(says('Nothing is open. Choose a person to ask.'));
        if (size.mobile) await chrome.evaluate(`document.querySelector('.shell-ask').click()`);
        const card = `document.querySelector('.rail .proposal')`;
        await chrome.waitFor(`!!${card}`);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          if (SHOTS)
            await writeFile(
              join(SHOTS, `people-ask-mypi-${scheme}-${size.width}.png`),
              await chrome.screenshot(false),
            );
        }
        // All of it is in sight, with who will read it.
        expect(await chrome.evaluate<boolean>(`${card}.querySelector('details').open`)).toBe(true);
        expect(await chrome.evaluate<string>(`${card}.querySelector('pre').innerText`)).toBe(
          ASKING.question,
        );
        expect(await chrome.evaluate<string>(`${card}.innerText`)).toContain(
          'They will read this, with your name',
        );
        chrome.asked.length = 0;
        await chrome.evaluate(
          `[...${card}.querySelectorAll('button')].find((b) => b.innerText === 'Ask').click()`,
        );
        await chrome.waitFor(`location.hash === '#/threads/th_example0000000001'`);
        expect(chrome.asked.find((a) => a.route === 'chat/decide')?.body).toEqual({
          chat: 'c_1',
          action: 1,
          apply: true,
        });
      }
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 60_000);

  it('who gets more: all that a rule opens is there to read before the yes, and only the yes opens it (0.35)', async () => {
    const asked = () =>
      chrome.asked.filter((a) => a.route === 'team/agent/allow').map((a) => a.body as object);
    try {
      for (const size of SIZES) {
        await chrome.resize(size);
        await chrome.setScheme('light');
        await chrome.answer(ALLOW.answers);
        await open(ALLOW.hash);
        await chrome.waitFor(says('Nobody gets more.'));
        chrome.asked.length = 0;
        await pressIn('Let someone get more');
        await chrome.waitFor(has('main .add-more select'));
        await typeInto('main .add-more label:nth-of-type(1) select', ALLOW.person);
        await typeInto('main .add-more label:nth-of-type(2) select', ALLOW.project);
        await pressIn('Show what this opens');
        await chrome.waitFor(has('main .opens'));
        const wanted = { person: ALLOW.person, project: ALLOW.project, notes: true, about: false };
        // Only a look so far.
        expect(asked()).toEqual([{ team: 't_acme', ...wanted, preview: true }]);
        const list = await chrome.evaluate<{
          text: string;
          scrolls: boolean;
          items: number;
        }>(`(() => {
          const box = document.querySelector('main .opens-list');
          return { text: box.innerText, scrolls: box.scrollHeight > box.clientHeight, items: box.querySelectorAll('li').length };
        })()`);
        const { notes, summaries } = ALLOW.answers['team/agent/allow'].opens;
        // Each of them whole, in a box that scrolls, and the page says that there is more below.
        for (const note of notes) expect(list.text).toContain(note.text);
        for (const s of summaries)
          for (const text of [s.goal!, s.summary, ...s.decisions])
            expect(list.text).toContain(text);
        expect([list.scrolls, list.items]).toEqual([true, notes.length + summaries.length]);
        expect(await texts('main .opens-count')).toEqual([
          '7 private notes and 2 session summaries',
        ]);
        expect((await texts('main .opens-below'))[0]).toMatch(/^[3-8] more below/);
        // The keyboard is at the question, not at the yes.
        expect(await chrome.evaluate<string>('document.activeElement.id')).toBe('opens-head');
        for (const line of [
          'Also opened: the 14 notes you shared in api, which its people have already.',
          'Later: what you add there is opened too, without asking you again.',
          'Not opened: 2 private notes that look personal.',
          'Not opened: notes about you.',
        ])
          expect(await chrome.evaluate<boolean>(says(line)), line).toBe(true);
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          const seen = await chrome.evaluate<Measured>(MEASURED);
          expect(seen.scrollWidth, `the list at ${size.width}`).toBeLessThanOrEqual(
            seen.clientWidth,
          );
          if (SHOTS)
            await tall(size, async () =>
              writeFile(
                join(SHOTS!, `people-your-mypi-opens-${scheme}-${size.width}.png`),
                await chrome.screenshot(true),
              ),
            );
        }
        await chrome.evaluate(
          `(() => { const box = document.querySelector('main .opens-list'); box.scrollTop = box.scrollHeight; })()`,
        );
        await chrome.waitFor(`!${has('main .opens-below')}`);
        // Back changes nothing; the yes opens exactly what was shown.
        await pressIn('Back');
        await chrome.waitFor(has('main .add-more'));
        expect(asked()).toHaveLength(1);
        await pressIn('Show what this opens');
        await chrome.waitFor(has('main .opens'));
        await pressIn('Open all this to Ann');
        await chrome.waitFor(`!${has('main .opens')}`);
        expect(asked().slice(2)).toEqual([{ team: 't_acme', ...wanted }]);
      }
    } finally {
      await open('#/');
      await chrome.answer({});
    }
  }, 120_000);

  // Answered here, so the run reads done again in the checks after this one.
  it('Today: a question is answered from its card, asked first; it leaves at once and the count drops', async () => {
    await chrome.resize(SIZES[1]!);
    await open('#/');
    await shown('home');
    const count = () => texts("nav.shell-tabs a[aria-current='page'] .count");
    // The question, the note to review, and the watch that got worse.
    expect(await count()).toEqual(['3']);
    const card = `[...document.querySelectorAll('main ul.needs > li')].find((li) => li.innerText.includes(${JSON.stringify(QUESTION)}))`;
    // Its kind, project and age; what it asks and the run's name; its answers, and Open.
    const lines = (await chrome.evaluate<string>(`${card}.innerText`)).split('\n').filter(Boolean);
    expect(lines[2]).toMatch(/ago|just now/);
    expect(lines.filter((_, i) => i !== 2)).toEqual([
      'Question',
      'toy',
      QUESTION,
      'Asked in speed by the lead',
      'Yes',
      'Not now',
      'Open',
    ]);
    const click = (label: string) =>
      chrome.evaluate(
        `[...${card}.querySelectorAll('button')].find((b) => b.innerText === ${JSON.stringify(label)}).click()`,
      );
    await click('Yes');
    // Asked first: nothing is answered until the person says so.
    await chrome.waitFor(`${card}.innerText.includes('Answer “Yes”? The agents act on it.')`);
    if (SHOTS) await writeFile(join(SHOTS, 'today-ask-390.png'), await chrome.screenshot(false));
    await click('Yes');
    await chrome.waitFor(`!${card}`);
    today.answered = true;
    await chrome.waitFor(`document.querySelector('.toast')?.innerText.includes('Answered.')`);
    expect(await count()).toEqual(['2']);
  }, 60_000);

  it('on a phone, More opens Work, the projects and the foot of the rail, and a link there closes it', async () => {
    await chrome.resize(SIZES[1]!);
    await open('#/');
    await shown('home');
    // Today with what still waits there: the note to review, and the watch that got worse.
    expect(await texts('nav.shell-tabs > *')).toEqual(['Today\n2', 'Work', 'Knowledge', 'More']);
    expect(await texts("nav.shell-tabs [aria-current='page']")).toEqual(['Today\n2']);
    await chrome.evaluate(`document.querySelector('nav.shell-tabs button').click()`);
    await chrome.waitFor(`!!document.querySelector('dialog.shell-sheet')?.open`);
    const sheet = 'dialog.shell-sheet a';
    // Work's two lists, the projects (most recent first), then the foot of the rail.
    const links = await texts(sheet);
    expect(links.slice(0, 2)).toEqual(['Research runs', 'Sessions']);
    // The first project needs you: its watch got worse (0.31).
    expect(links.slice(2, -3).sort()).toEqual(['site', 'toy\n, needs you']);
    expect(links.slice(-3)).toEqual(['Team', 'Settings', 'Help']);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll(${JSON.stringify(sheet)})].slice(0, 2).map((a) => a.getAttribute('href'))`,
      ),
    ).toEqual(['#/work?kind=runs', '#/work?kind=sessions']);
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `more-${scheme}-390.png`), await chrome.screenshot(false));
      }
    await chrome.evaluate(
      `[...document.querySelectorAll(${JSON.stringify(sheet)})].find((a) => a.innerText === 'Settings').click()`,
    );
    await shown('settings');
    expect(await chrome.evaluate<boolean>(has('dialog.shell-sheet'))).toBe(false);
    // Settings is at the foot of the rail, so More is the open tab now.
    expect(await texts('nav.shell-tabs button.on')).toEqual(['More']);
  }, 60_000);

  it("a run's page has four tabs, and the address of one of its old seven opens where that is now", async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    expect(await texts('main nav.tabs a')).toEqual(['Overview', 'Attempts', 'Agents', 'Report']);
    // The run in four figures, above the tabs: its start, the best it kept, its attempts.
    expect(await texts('main dl.stat-tiles dt')).toEqual([
      'Started at',
      'Best kept',
      'Attempts',
      'Budget',
    ]);
    expect((await texts('main dl.stat-tiles dd:not(.detail)')).slice(0, 3)).toEqual([
      '1,000',
      '500',
      '2',
    ]);
    expect((await texts('main dl.stat-tiles dd.detail')).slice(1, 3)).toEqual([
      '-50.0% · measured 1 time',
      'of 2 · 1 kept',
    ]);
    // Overview: what next, as the run has finished (0.32); under the chart, how sure the result
    // is, its evidence (0.33, read after the page is drawn), the latest attempts, and the
    // playbook, which was a tab of its own. (What the run learned is listed when it wrote findings
    // down.) A heading's first line: Evidence's word is beside it.
    await chrome.waitFor(has('main .overview #run-evidence h3'));
    expect((await texts('main .overview h3')).map((h) => h.split('\n')[0])).toEqual([
      'What next',
      'How sure',
      'Evidence',
      'Latest attempts',
      'Playbook',
      'Timeline',
    ]);
    expect(
      await chrome.evaluate<boolean>(`!!${button('Check again', 'main .overview .rigor')}`),
    ).toBe(true);
    // The latest attempts, newest first; each leads to its row in Attempts.
    expect(await texts('main .overview table.latest tbody td:last-child')).toEqual([
      'worse',
      'kept',
    ]);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main .overview table.latest tbody a')].map((a) => a.getAttribute('href'))`,
      ),
    ).toEqual([runAt('/attempts/2'), runAt('/attempts/1')]);
    // Each old address opens its content's new place, and the address bar says where that is.
    for (const [old, now, name] of [
      ['/board', '/attempts/next', 'run-next'],
      ['/plan', '/attempts/next', 'run-next'],
      ['/experiments', '/attempts', 'run-attempts'],
      [`/experiments/${ids.experiment}`, `/attempts/${ids.experiment}`, 'run-attempt'],
      ['/items', '/attempts/items', 'run-items'],
      ['/playbook', '/overview/playbook', 'run-playbook'],
    ] as const) {
      await open(runAt(old));
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), old).toBe(runAt(now));
    }
    // The playbook is at the foot of Overview: its address opens there, with the way to add to it.
    await chrome.waitFor(inView('main #run-playbook'));
    expect(
      await chrome.evaluate<boolean>(has("main #run-playbook input[aria-label='Playbook entry']")),
    ).toBe(true);
    // A link on a page to an old address (one in a chat from before) does the same.
    await chrome.evaluate(`void (location.hash = ${JSON.stringify(runAt('/board'))})`);
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts/next'))} && ${shows('run-next')}`,
    );
    // A tab the page never had opens Overview.
    await open(runAt('/nope'));
    await shown('run');
  }, 90_000);

  it('Ask MyPi opens beside a run on a wide window, to ask its lead or tell its agents; on a phone it stays closed', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    const voices = "aside.rail [role='radiogroup'][aria-label='Talk to this run'] [role='radio']";
    await chrome.waitFor(has(voices));
    expect(await texts(voices)).toEqual(['Ask the lead', 'Tell the agents']);
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Ask the lead']);
    // The conversation is the run's own. The page's button to open the panel is not needed now.
    const conversation = `document.querySelector("aside.rail select[aria-label='Conversation']").selectedOptions[0].innerText`;
    expect(await chrome.evaluate<string>(conversation)).toBe('This run');
    expect(await chrome.evaluate<boolean>(`!!${button('Talk to this run')}`)).toBe(false);
    // Asking the lead is a chat: it is made with the first message, not by looking at the run.
    expect(await chrome.evaluate<boolean>(has('aside.rail form.composer textarea'))).toBe(true);
    const leadChats = async () =>
      ((await post('chat/list')).body.chats as { scope: string }[]).filter((c) => c.scope === 'run')
        .length;
    expect(await leadChats()).toBe(0);
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-ask-${scheme}-1280.png`), await chrome.screenshot(false));
      }
    // Tell the agents: a direction every agent of the run reads, with whether running agents hear
    // it now. The run page had its own box for this until 0.29.
    await press('Tell the agents', 'aside.rail');
    const direction = "aside.rail textarea[aria-label='Direction for the agents']";
    await chrome.waitFor(has(direction));
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Tell the agents']);
    expect(
      await chrome.evaluate<[string, boolean]>(
        `(() => { const label = document.querySelector('aside.rail .tell-now label'); return [label.innerText.trim(), label.querySelector('input').checked]; })()`,
      ),
    ).toEqual(['Also tell running agents now', true]);
    expect(await chrome.evaluate<boolean>(`${button('Send', 'aside.rail')}.disabled`)).toBe(true);
    await typeIn(direction, DIRECTION);
    await press('Send', 'aside.rail');
    await chrome.waitFor(
      `[...document.querySelectorAll('aside.rail .chat-log .bubble.user')].some((p) => p.innerText === ${JSON.stringify(DIRECTION)})`,
    );
    // It is a note to the whole run, from its owner; no chat was made, so no model was asked.
    expect((await runNow()).notes.filter((n) => n.text === DIRECTION)).toMatchObject([
      { author: 'owner', target: 'task' },
    ]);
    expect(await leadChats()).toBe(0);
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(direction)}).value`),
    ).toBe('');
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-tell-${scheme}-1280.png`), await chrome.screenshot(false));
      }
    // Another conversation can be chosen there, and the run is one step back.
    await chrome.evaluate(
      `document.querySelector("aside.rail button[title='New conversation']").click()`,
    );
    await chrome.waitFor(`!${has(voices)} && !!${button('Talk to this run', 'aside.rail')}`);
    await press('Talk to this run', 'aside.rail');
    await chrome.waitFor(has(voices));
    expect(await chrome.evaluate<string>(conversation)).toBe('This run');
    // Closed, the page's header opens it again.
    await chrome.evaluate(`document.querySelector("aside.rail button[title='Close']").click()`);
    await chrome.waitFor(`!${has('aside.rail')} && !!${button('Talk to this run')}`);
    await press('Talk to this run');
    await chrome.waitFor(has(voices));
    expect(await texts(`${voices}[aria-checked='true']`)).toEqual(['Ask the lead']);
    // On a phone the panel stays closed, and the page offers it.
    await chrome.resize(SIZES[1]!);
    await open(runAt());
    await shown('run');
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(false);
    expect(await chrome.evaluate<boolean>(`!!${button('Talk to this run')}`)).toBe(true);
    await press('Talk to this run');
    await chrome.waitFor(has(voices));
    if (SHOTS)
      for (const scheme of SCHEMES) {
        await chrome.setScheme(scheme);
        await chrome.evaluate(PAINTED);
        await writeFile(join(SHOTS, `run-ask-${scheme}-390.png`), await chrome.screenshot(false));
      }
  }, 90_000);

  it('a new conversation leaves Ask MyPi closed when you closed it first, and is there when you open it', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt());
    await shown('run');
    await chrome.waitFor(has('aside.rail'));
    // The server's answer arrives in the very moment the panel is closed: what a slow one does by chance.
    await chrome.evaluate(`(() => {
      const real = window.fetch;
      const closed = new Promise((go) => addEventListener('click', (e) =>
        e.target.closest?.("aside.rail button[title='Close']") && go()));
      window.fetch = async (...sent) => {
        const answer = await real(...sent);
        if (!String(sent[0]?.url ?? sent[0]).includes('chat/new')) return answer;
        window.newChat = (await answer.clone().json()).chat.id;
        await closed;
        return answer;
      };
    })()`);
    const click = (title: string) =>
      chrome.evaluate(`document.querySelector("aside.rail button[title='${title}']").click()`);
    await click('New conversation');
    await chrome.waitFor('!!window.newChat');
    await click('Close');
    // It is the chosen one by now. The panel is as it was left.
    await chrome.waitFor(
      `Object.entries(localStorage).some(([key, kept]) => key.includes('rail') && JSON.parse(kept).chat === window.newChat)`,
    );
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(false);
    await press('Talk to this run');
    await chrome.waitFor(has('aside.rail'));
  }, 60_000);

  it('says a run state and an attempt result in the words people read', async () => {
    await chrome.resize(SIZES[0]!);
    await open(pageHash(entry('run-attempts'), ids));
    await shown('run-attempts');
    // Newest first. The second attempt raised a score that should fall; the first was kept.
    // Stored, they are still `discarded` and `kept`: the rows' classes say so.
    const results = `${ATTEMPT} td:nth-child(3)`;
    expect(await texts(results)).toEqual(['worse', 'kept']);
    expect(await texts(`${ATTEMPT}.discarded td:nth-child(3)`)).toEqual(['worse']);
    expect(await texts('main .ws-head h1 .badge')).toEqual(['done']);
    // The filters are the four results; a state shows only while an attempt is in it. This run
    // has no plan (no idea, no lead), so nothing is "up next".
    const filters = 'main .filters button';
    expect(await texts(filters)).toEqual(['all', 'kept', 'no real gain', 'worse', 'broke']);
    const choose = (label: string) => press(label, 'main .filters');
    await choose('worse');
    await chrome.waitFor(`document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 1`);
    expect(await texts(results)).toEqual(['worse']);
    await choose('broke');
    await chrome.waitFor(says('No attempts here yet.'));
    // The agent that made each attempt ended with its attempt's result. So did the reviewer that
    // read the kept change: its cost counts since 0.31, on a row of its own.
    await open(pageHash(entry('run-agents'), ids));
    await shown('run-agents');
    expect((await texts('main ul.finished .badge')).sort()).toEqual(['kept', 'kept', 'worse']);
    expect((await texts('main ul.finished > li > a')).filter((a) => a === 'Reviewer')).toEqual([
      'Reviewer',
    ]);
    // The run says its state the same way on Today's card and in the Work list.
    await open(pageHash(entry('home'), ids));
    await shown('home');
    expect(await texts('main a.run-card .row.spread > .badge')).toEqual(['done']);
    await open(pageHash(entry('work-runs'), ids));
    await shown('work-runs');
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main a.work-row')].filter((a) => a.querySelector('strong').innerText === 'speed').map((a) => a.querySelector('.badge').innerText)`,
      ),
    ).toEqual(['done']);
  }, 60_000);

  it('Work lists the runs and sessions of both projects; each filter narrows it and is in the address', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/work');
    await shown('work');
    // Kind, project, agent and state of each. The run that asked was answered above. The watches
    // (0.31) have their own words; the one that got worse was measured last.
    const all = await work();
    expect(byTitle(all)).toEqual([
      ['latency', 'Watch', 'toy', '', 'got worse'],
      ['latency', 'Watch', 'toy', '', 'watching'],
      [...CLAUDE_ROW, 'stopped'],
      [SITE_RUN, 'Investigate', 'site', 'Pi', 'stopped'],
      ['smoke', 'Watch', 'toy', '', 'paused'],
      ['speed', 'Improve', 'toy', 'Pi', 'done'],
      [PI_SESSION, 'Session', 'toy', 'Pi', 'done'],
    ]);
    // Newest activity first: the run stopped days ago comes after the one that just finished.
    const titles = all.map((row) => row[0]);
    expect(titles.indexOf('speed')).toBeLessThan(titles.indexOf(SITE_RUN));
    // The setup chat of the first project is above the list; nobody is in a team here.
    expect(await texts('main .work-setup li strong')).toEqual(['New run']);
    expect(await chrome.evaluate<boolean>(has("main .work-filters [role='radiogroup']"))).toBe(
      false,
    );
    // Work is the open place in the rail; with a kind, Research runs or Sessions under it is.
    const open_ = () => texts(".shell-places a[aria-current='page']");
    expect((await open_()).map((text) => text.split('\n')[0])).toEqual(['Work']);

    await choose('Kind', 'runs');
    expect(byTitle(await filtered('#/work?kind=runs', 2)).map((row) => row[0])).toEqual([
      SITE_RUN,
      'speed',
    ]);
    expect(await open_()).toEqual(['Research runs']);
    await choose('Kind', 'explore');
    expect((await filtered('#/work?kind=explore', 1)).map((row) => row[1])).toEqual([
      'Investigate',
    ]);
    await choose('Kind', 'sessions');
    expect((await filtered('#/work?kind=sessions', 2)).map((row) => row[1])).toEqual([
      'Session',
      'Session',
    ]);
    expect(await open_()).toEqual(['Sessions']);
    await choose('Agent', 'claude-code');
    expect(await filtered('#/work?kind=sessions&agent=claude-code', 1)).toEqual([
      [...CLAUDE_ROW, 'stopped'],
    ]);
    // Nothing matches: the page says so, and offers the way back.
    await choose('State', 'running');
    await chrome.waitFor(
      `location.hash === '#/work?kind=sessions&agent=claude-code&state=running' && ${says('Nothing matches these filters.')}`,
    );
    await chrome.evaluate(
      `[...document.querySelectorAll('main .work button.link')].find((b) => b.innerText === 'Clear filters').click()`,
    );
    expect(await filtered('#/work', 7)).toHaveLength(7);
    // The watches are a kind of their own; a state filter, of runs and sessions, leaves them out.
    await choose('Kind', 'watches');
    expect((await filtered('#/work?kind=watches', 3)).map((row) => row[4]).sort()).toEqual([
      'got worse',
      'paused',
      'watching',
    ]);
    expect((await open_()).map((text) => text.split('\n')[0])).toEqual(['Work']);
    if (SHOTS) {
      await chrome.setScheme('light');
      await chrome.evaluate(PAINTED);
      await writeFile(join(SHOTS, 'work-watches-light-1280.png'), await chrome.screenshot());
    }
    await choose('Kind', '');
    expect(await filtered('#/work', 7)).toHaveLength(7);

    await choose('State', 'stopped');
    expect(byTitle(await filtered('#/work?state=stopped', 2)).map((row) => row[0])).toEqual([
      CLAUDE_ROW[0],
      SITE_RUN,
    ]);
    await choose('State', 'done');
    expect(byTitle(await filtered('#/work?state=done', 2)).map((row) => row[0])).toEqual([
      'speed',
      PI_SESSION,
    ]);
    await choose('Project', siteProject);
    const inSite = `#/work?state=done&project=${encodeURIComponent(siteProject)}`;
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(inSite)} && ${says('Nothing matches these filters.')}`,
    );
    await choose('State', '');
    expect(
      (await filtered(`#/work?project=${encodeURIComponent(siteProject)}`, 2)).map((row) => row[2]),
    ).toEqual(['site', 'site']);

    // The filters are the address: opened afresh, the list is the same.
    await open('#/work?kind=explore&state=stopped');
    await chrome.waitFor(both(h1('Work'), kindIs('explore'), workRows(1)));
    expect((await work())[0]!.slice(0, 2)).toEqual([SITE_RUN, 'Investigate']);
    if (SHOTS) {
      await writeFile(join(SHOTS, 'work-filtered-1280.png'), await chrome.screenshot());
      // On a wider window the list has a column for each part of a row.
      await chrome.resize({ width: 1680, height: 900, mobile: false });
      await open('#/work');
      await shown('work');
      await writeFile(join(SHOTS, 'work-light-1680.png'), await chrome.screenshot());
      await chrome.resize(SIZES[0]!);
    }

    // A project's Work tab is the same list with the project fixed: no project to choose.
    await open(`#/p/${encodeURIComponent(siteProject)}/work`);
    await chrome.waitFor(both(h1('site'), workRows(2)));
    expect(byTitle(await work()).map((row) => [row[0], row[2]])).toEqual([
      [CLAUDE_ROW[0], ''],
      [SITE_RUN, ''],
    ]);
    expect(
      await chrome.evaluate<boolean>(has("main .work-filters select[aria-label='Project']")),
    ).toBe(false);
    await choose('Kind', 'sessions');
    const tab = `#/p/${encodeURIComponent(siteProject)}/work?kind=sessions`;
    expect((await filtered(tab, 1)).map((row) => row[1])).toEqual(['Session']);
    // The project is the open one in the rail, and no place is.
    expect(await texts(".shell-projects a[aria-current='page']")).toEqual(['site']);
    expect(await open_()).toEqual([]);
    // Its Overview: nothing runs there; its run, and the session that ended, each in a row.
    await open(`#/p/${encodeURIComponent(siteProject)}`);
    await chrome.waitFor(both(h1('site'), workRows(2)));
    expect(await texts('main .project-overview h2')).toEqual([
      'Running now',
      'Runs',
      'Last sessions',
    ]);
    expect(await chrome.evaluate<boolean>(says('Nothing is running in this project.'))).toBe(true);
    expect((await work()).map((row) => [row[0], row[1], row[4]])).toEqual([
      [SITE_RUN, 'Investigate', 'stopped'],
      [CLAUDE_ROW[0], 'Session', 'stopped'],
    ]);
    if (SHOTS) await writeFile(join(SHOTS, 'project-site-1280.png'), await chrome.screenshot());
  }, 90_000);

  it("a project's Knowledge tab: each filter narrows it and is in the address, and Clear filters empties it", async () => {
    await chrome.resize(SIZES[0]!);
    const at = `#/p/${encodeURIComponent(ids.project)}/knowledge`;
    await open(at);
    await shown('project-knowledge');
    const set = (filter: string, value: string) =>
      chrome.evaluate(`(() => {
        const select = document.querySelector("main .knowledge-filters select[aria-label='${filter}']");
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    const kinds = () => texts('main .knowledge-filters select[aria-label="Kind"] option');
    expect(await kinds()).toEqual([
      'All notes',
      'How we work',
      'What was tried',
      'Commands',
      'Needs a look',
    ]);
    await set('Kind', 'tried');
    await chrome.waitFor(`location.hash === ${JSON.stringify(`${at}?show=tried`)}`);
    await shown('project-knowledge-tried');
    await set('From', 'team');
    await chrome.waitFor(`location.hash === ${JSON.stringify(`${at}?show=tried&from=team`)}`);
    await shown('project-knowledge-team');
    // Ann wrote no note that needs a look: the page says so, and offers the way back.
    await set('Kind', 'review');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(`${at}?show=review&from=team`)} && ${says('No notes here match these filters.')}`,
    );
    await chrome.evaluate(
      `[...document.querySelectorAll('main .project-knowledge button.link')].find((b) => b.innerText === 'Clear filters').click()`,
    );
    await chrome.waitFor(`location.hash === ${JSON.stringify(at)}`);
    await shown('project-knowledge');
    // The Overview leads to what was tried, and Learned this week to where each thing lives.
    await open(`#/p/${encodeURIComponent(ids.project)}`);
    await shown('project');
    expect(
      await chrome.evaluate<string | null>(
        `document.querySelector('main #project-tried ~ p a')?.getAttribute('href') ?? null`,
      ),
    ).toBe(`${at}?show=tried`);
    await open('#/knowledge');
    await shown('knowledge');
    const learned = await chrome.evaluate<string[]>(
      `[...document.querySelectorAll('main ul.learned a')].map((a) => a.getAttribute('href'))`,
    );
    expect(learned).toContain(`${at}?show=tried`);
    expect(learned).toContain(`#/memories/note/${ids.note}`);
    if (SHOTS) {
      // On a wider window the projects take a column of their own.
      await chrome.resize({ width: 1680, height: 900, mobile: false });
      await chrome.setScheme('light');
      await open('#/knowledge');
      await shown('knowledge');
      await writeFile(join(SHOTS, 'knowledge-light-1680.png'), await chrome.screenshot());
      await chrome.resize(SIZES[0]!);
    }
  }, 60_000);

  it('an address from before 0.29 opens where its page moved, and the address bar says so', async () => {
    await chrome.resize(SIZES[0]!);
    const scope = encodeURIComponent(ids.project);
    for (const [from, to, name] of [
      ['#/research', '#/work?kind=runs', 'work-runs'],
      ['#/sessions', '#/work?kind=sessions', 'work-sessions'],
      ['#/research/inbox', '#/', 'home'],
      [`#/memories/${scope}`, `#/p/${scope}/knowledge`, 'project-knowledge'],
    ] as const) {
      await open(from);
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), from).toBe(to);
    }
    // A link on the page to an old address (one in a chat from before) does the same.
    await chrome.evaluate(`void (location.hash = '#/sessions')`);
    await chrome.waitFor(`location.hash === '#/work?kind=sessions' && ${shows('work-sessions')}`);
    // Knowledge has a page of its own (0.30): `#/memories` leads there. The pages under it keep
    // their addresses.
    await open('#/memories');
    await shown('knowledge');
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/knowledge');
    for (const [hash, name] of [
      ['#/memories/you', 'memories-you'],
      ['#/memories/all', 'memories-all'],
      ['#/memories/history', 'history'],
    ] as const) {
      await open(hash);
      await shown(name);
      expect(await chrome.evaluate<string>('location.hash'), hash).toBe(hash);
    }
    // Knowledge lists each project's notes, and leads to them on the project's page.
    const projects = (where: string) =>
      chrome.evaluate<string[]>(
        `[...document.querySelectorAll("main ${where} a[href^='#/p']")].map((a) => a.getAttribute('href')).sort()`,
      );
    expect(await projects('.mem-list nav')).toEqual(
      ['#/p', `#/p/${scope}/knowledge`, `#/p/${encodeURIComponent(siteProject)}/knowledge`].sort(),
    );
    await open('#/knowledge');
    await shown('knowledge');
    expect(await projects('.knowledge-project-rows')).toEqual(
      [`#/p/${scope}/knowledge`, `#/p/${encodeURIComponent(siteProject)}/knowledge`].sort(),
    );
    // The shell's Knowledge place opens it.
    expect(
      await chrome.evaluate<string | null>(
        `document.querySelector(".shell-places a[aria-current='page']")?.getAttribute('href') ?? null`,
      ),
    ).toBe('#/knowledge');
  }, 60_000);

  it('in no team: Work has no Team switch, Knowledge no handbook, and Team says how to join', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/work');
    await shown('work');
    expect(await chrome.evaluate<boolean>(has("main [aria-label='Whose work']"))).toBe(false);
    await open('#/knowledge');
    await shown('knowledge');
    expect(await chrome.evaluate<boolean>(has("main a[href='#/memories/handbook']"))).toBe(false);
    await open('#/memories/all');
    await shown('memories-all');
    expect(await chrome.evaluate<boolean>(has("main a[href='#/memories/handbook']"))).toBe(false);
    await open('#/team');
    await shown('team');
    expect(await chrome.evaluate<boolean>(says('mypi team join LINK'))).toBe(true);
    expect(await chrome.evaluate<boolean>(says('you can create a team there'))).toBe(true);
  }, 60_000);

  it('shows what an agent expected beside what MyPi measured, and an attempt that said nothing', async () => {
    await chrome.resize(SIZES[0]!);
    await open(pageHash(entry('run-attempts'), ids));
    await shown('run-attempts');
    const column = (n: number) => texts(`${ATTEMPT} td:nth-child(${n})`);
    expect(await texts('main .attempts > .table-wrap thead th')).toEqual([
      '#',
      'Agent',
      'Result',
      'score',
      'Expected',
      'Change',
      'Hypothesis',
      'When',
      '',
    ]);
    // Newest first. The second agent said nothing; the first expected 480 and MyPi measured 500.
    expect(await column(4)).toEqual(['900', '500']);
    expect(await column(5)).toEqual(['', '480']);
    expect(await column(6)).toEqual(['+400', '-500']);
    const [dropped, kept] = await column(7);
    // The kept attempt: its cause, then its gain against the gain it needed, from the decision.
    // The metric reports its parts, so the keep rule's note says which part moved.
    expect(kept!.split('\n')).toEqual([
      'Set iterations to 500',
      'Cause: Too many iterations',
      'gain +500, needed 0 · per task: +500 on task #1 (no earlier version reached it)',
    ]);
    // The dropped one says the same in the note the keep rule wrote.
    expect(dropped!.split('\n')).toEqual([
      'Set iterations to 900',
      '900 vs 500 (1 run): −400, needed 0 (±0, 4 df); per task: −400 on task #1',
    ]);
    // Beside the Ask panel the table still fits the page: the Diff of a row needs no scrolling.
    expect(await chrome.evaluate<boolean>(has('aside.rail'))).toBe(true);
    expect(
      await chrome.evaluate<number[]>(
        `(() => { const wrap = document.querySelector('main .attempts > .table-wrap'); return [wrap.scrollWidth, wrap.clientWidth]; })()`,
      ),
    ).toSatisfy(([scroll, client]: number[]) => scroll! <= client!);
  }, 60_000);

  it('Attempts shows the results item by item when the metric reports them, the diff of an attempt and the agent that made it', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt('/attempts/items'));
    await shown('run-items');
    // The section follows the table, and the address opens at it. It was the Items tab.
    const section = 'main .attempts #run-items';
    await chrome.waitFor(inView(section));
    expect(await texts(`${section} h3`)).toEqual(['Notes from the metric', 'Per item']);
    // What the metric wrote with its latest measurements, newest first: one line for each.
    const notes = await texts(`${section} ul li`);
    expect(notes.length).toBeGreaterThan(1);
    expect(notes.every((line) => /(ago|just now) (1000|900|500) iterations$/.test(line))).toBe(
      true,
    );
    // One item moved with the score; the other gave 12 every time, so it is put away.
    const items = () =>
      chrome.evaluate<string[][]>(
        `[...document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)})].map((tr) => [...tr.cells].slice(0, 4).map((td) => td.innerText.trim()))`,
      );
    expect(await texts(`${section} thead th`)).toEqual([
      'Item',
      'Baseline',
      'Best',
      'Range',
      'Runs',
    ]);
    expect(await items()).toEqual([['loop', '1,000', '500', '500–1,000']]);
    expect(
      await chrome.evaluate<boolean>(says('1 of 2 items gave the same result in every run')),
    ).toBe(true);
    await press('Show them', section);
    await chrome.waitFor(
      `document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)}).length === 2`,
    );
    expect(await items()).toEqual([
      ['loop', '1,000', '500', '500–1,000'],
      ['startup', '12', '12', '12–12'],
    ]);
    await press('Hide them', section);
    await chrome.waitFor(
      `document.querySelectorAll(${JSON.stringify(`${section} tbody tr`)}).length === 1`,
    );
    // The diff of an attempt opens under the table, and closes.
    await chrome.evaluate(`${button('Diff', 'main .attempts tr#attempt-1')}.click()`);
    await chrome.waitFor(has('main .attempts .diff pre .add'));
    expect(await texts('main .attempts .diff strong')).toEqual(['Attempt 1']);
    expect(await texts('main .attempts .diff pre .del')).toContain('-{"iterations": 1000}');
    expect(await texts('main .attempts .diff pre .add')).toContain('+{"iterations": 500}');
    await press('Close', 'main .attempts .diff');
    await chrome.waitFor(`!${has('main .attempts .diff')}`);
    // Each attempt names its agent, and the name opens that agent's transcript.
    const agent = `main .attempts tr#attempt-${ids.experiment} td:nth-child(2) a`;
    expect(
      await chrome.evaluate<string>(
        `document.querySelector(${JSON.stringify(agent)}).getAttribute('href')`,
      ),
    ).toBe(runAt(`/agents/${ids.agent}`));
    await chrome.evaluate(`document.querySelector(${JSON.stringify(agent)}).click()`);
    await shown('run-agent');
  }, 60_000);

  // It changes the run's plan, so it comes after the checks that read the run as it finished.
  it('Attempts lists what is up next after what was measured: an idea is added there and moved from its row', async () => {
    await chrome.resize(SIZES[0]!);
    await open(runAt('/attempts/next'));
    await shown('run-next');
    const groups = () => texts('main .attempts tbody.ideas tr.group th');
    const plan = async () => (await runNow()).ideas.map((i) => [i.title, i.status, i.priority]);
    // Nothing is planned yet. The group is there all the same, with the place for a new idea.
    expect(await groups()).toEqual(['Up next 0']);
    expect(await chrome.evaluate<boolean>(says('No idea waits to be tried.'))).toBe(true);
    expect(await plan()).toEqual([]);
    expect(await chrome.evaluate<boolean>(`${button('Add idea')}.disabled`)).toBe(true);
    // Add idea: what to try, and why. It was on the Board.
    await typeIn("main form.add-idea input[aria-label='New idea']", IDEA);
    await typeIn("main form.add-idea input[aria-label='Why or how']", IDEA_WHY);
    await press('Add idea');
    const row = 'main .attempts tbody.ideas tr.idea-row';
    const line = (text: string) =>
      `[...document.querySelectorAll(${JSON.stringify(row)})].some((tr) => tr.innerText.includes(${JSON.stringify(text)}))`;
    await chrome.waitFor(line(IDEA));
    // Its row: the idea, why, and where it stands. An idea of yours is queued, first in line.
    expect(await groups()).toEqual(['Up next 1']);
    expect((await texts(`${row} .idea-text`))[0]!.split('\n')).toEqual([
      IDEA,
      IDEA_WHY,
      'queued · p1 · 0 tried · 0 kept · owner',
    ]);
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
    expect(
      await chrome.evaluate<string>(`document.querySelector("main form.add-idea input").value`),
    ).toBe('');
    // Move: the five choices an idea's card had, in its row.
    const menu = "main .attempts select[aria-label='Move idea']";
    expect(await texts(`${menu} option`)).toEqual([
      'Move…',
      'Queue it',
      'Do it first',
      'Lower priority',
      'Pause',
      'Drop',
    ]);
    const move = (to: string) =>
      chrome.evaluate(`(() => {
        const select = document.querySelector(${JSON.stringify(menu)});
        select.value = ${JSON.stringify(to)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    await move('later');
    await chrome.waitFor(line('queued · p3 · '));
    expect(await plan()).toEqual([[IDEA, 'queued', 3]]);
    await move('pause');
    await chrome.waitFor(line('paused · p3 · '));
    expect(await plan()).toEqual([[IDEA, 'paused', 3]]);
    await move('first');
    await chrome.waitFor(line('queued · p1 · '));
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
    if (SHOTS) await writeFile(join(SHOTS, 'run-up-next-1280.png'), await chrome.screenshot(true));
    // The whole table: the measured attempts, newest first, then what is up next. The run plans
    // now, so "up next" is one of the filters, with an address of its own.
    await press('all', 'main .filters');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts'))} && document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 2`,
    );
    expect(await texts('main .filters button')).toEqual([
      'all',
      'kept',
      'no real gain',
      'worse',
      'broke',
      'up next',
    ]);
    expect(
      await chrome.evaluate<string[]>(
        `[...document.querySelectorAll('main .attempts > .table-wrap tbody tr')].map((tr) => tr.id || tr.className)`,
      ),
    ).toEqual(['attempt-2', 'attempt-1', 'group', 'idea-row queued']);
    if (SHOTS) await writeFile(join(SHOTS, 'run-table-1280.png'), await chrome.screenshot(true));
    // A result's filter shows measured attempts only.
    await press('kept', 'main .filters');
    await chrome.waitFor(
      `!${has('main .attempts tbody.ideas')} && document.querySelectorAll(${JSON.stringify(ATTEMPT)}).length === 1`,
    );
    expect(await chrome.evaluate<boolean>(has('main .attempts form.add-idea'))).toBe(false);
    await press('up next', 'main .filters');
    await chrome.waitFor(
      `location.hash === ${JSON.stringify(runAt('/attempts/next'))} && ${shows('run-next')}`,
    );
    // Dropped, it leaves "Up next" for the ideas that were tried or dropped: one step away.
    await move('drop');
    await chrome.waitFor(says('1 idea was tried or dropped.'));
    expect(await groups()).toEqual(['Up next 0']);
    expect(await plan()).toEqual([[IDEA, 'abandoned', 1]]);
    await press('Show them', 'main .attempts > p.tried');
    await chrome.waitFor(line(IDEA));
    expect(await groups()).toEqual(['Up next 0', 'Did not work 1']);
    // From there it can be queued again: every idea keeps the menu.
    await move('queue');
    await chrome.waitFor(`!${says('tried or dropped')} && ${line('queued · p1 · ')}`);
    expect(await groups()).toEqual(['Up next 1']);
    expect(await plan()).toEqual([[IDEA, 'queued', 1]]);
  }, 60_000);

  it('New run is one form: the kind of run, the repository, the spec, then the setup check before Start', async () => {
    await chrome.resize(SIZES[0]!);
    await open('#/research/new');
    await shown('research-new');
    const kinds = "main [role='radiogroup'][aria-label='Kind of run'] [role='radio']";
    const kind = () => texts(`${kinds}[aria-checked='true'] strong`);
    expect(await texts(`${kinds} strong`)).toEqual([
      'Improve a number',
      'Build to a check',
      'Investigate a question',
    ]);
    expect(await kind()).toEqual(['Improve a number']);
    // One step until the repository is chosen.
    const steps = () => texts('main ol.steps > li > h2');
    expect(await steps()).toEqual(['Repository']);
    const useToy = () =>
      chrome.evaluate(
        `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
      );
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await useToy();
    const paths = "main [role='group'][aria-label='How to write the spec'] button";
    await chrome.waitFor(has(paths));
    // The three ways to a spec, in this order. The repository has a spec, so it is picked.
    expect(await texts(paths)).toEqual(['Talk it through', 'Pick a spec', 'Write a spec']);
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Pick a spec']);
    expect(await steps()).toEqual([
      'Repository',
      'What to improve',
      'How it runs',
      'Check, then start',
    ]);
    const spec = "main textarea[aria-label='The spec']";
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toBe(SPEC);
    // Start waits for the check. The check waits until the spec reads.
    const disabled = (label: string) => `${button(label)}?.disabled`;
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(true);
    await press('Check setup');
    await chrome.waitFor(says('The setup works.'), 60_000);
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(false);
    expect(await chrome.evaluate<boolean>(says('Start anyway'))).toBe(false);
    if (SHOTS)
      for (const size of SIZES) {
        await chrome.resize(size);
        // On a phone the Ask panel covers the page: put it away, as a phone has it.
        if (size.mobile) await closePanel();
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          await writeFile(
            join(SHOTS, `new-checked-${scheme}-${size.width}.png`),
            await chrome.screenshot(true),
          );
        }
      }
    await chrome.resize(SIZES[0]!);
    // A setup that fails. The spec changed, so the check of the old one no longer counts.
    await typeIn(spec, `${SPEC}\n# Setup\ncommand: echo no-such-tool >&2; exit 3\n`);
    await chrome.waitFor(`${disabled('Start the run')} === true && !!${button('Check setup')}`);
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    await press('Check setup');
    await chrome.waitFor(says('The setup does not work yet.'), 60_000);
    // The problem in its parts: what failed, what to change, and what the command printed.
    const problem = 'main ul.check-problems > li';
    expect(await texts(`${problem} > strong`)).toHaveLength(1);
    expect((await texts(`${problem} > strong`))[0]).toMatch(/setup command/i);
    expect((await texts(`${problem} > span`))[0]).not.toBe('');
    expect(
      await chrome.evaluate<string>(
        `document.querySelector(${JSON.stringify(`${problem} details pre`)}).textContent`,
      ),
    ).toContain('no-such-tool');
    // Start stays off until the person says to start anyway.
    expect(await chrome.evaluate<boolean>(disabled('Start the run'))).toBe(true);
    if (SHOTS)
      for (const size of SIZES) {
        await chrome.resize(size);
        // On a phone the Ask panel covers the page: put it away, as a phone has it.
        if (size.mobile) await closePanel();
        for (const scheme of SCHEMES) {
          await chrome.setScheme(scheme);
          await chrome.evaluate(PAINTED);
          await writeFile(
            join(SHOTS, `new-failed-${scheme}-${size.width}.png`),
            await chrome.screenshot(true),
          );
        }
      }
    await chrome.resize(SIZES[0]!);
    const anyway = `[...document.querySelectorAll('main ol.steps label')].find((l) => l.innerText.trim() === 'Start anyway').querySelector('input')`;
    await chrome.evaluate(`${anyway}.click()`);
    await chrome.waitFor(`${disabled('Start the run')} === false`);
    await chrome.evaluate(`${anyway}.click()`);
    await chrome.waitFor(`${disabled('Start the run')} === true`);
    // A check can take minutes, so the person may leave the page. The result is said where they
    // are, and waits in the form with the spec as it was.
    const slow = `${SPEC}\n# Setup\ncommand: sleep 2\n`;
    await typeIn(spec, slow);
    await chrome.waitFor(`${disabled('Check setup')} === false`);
    await press('Check setup');
    await chrome.waitFor(says('You can leave this page'));
    expect(await chrome.evaluate<boolean>(disabled('Checking…'))).toBe(true);
    await chrome.evaluate(`void (location.hash = '#/')`);
    await shown('home');
    const toast = `document.querySelector('.toast')`;
    await chrome.waitFor(
      `${toast}?.innerText.includes('The setup check of speed passed.')`,
      60_000,
    );
    await chrome.evaluate(`${toast}.querySelector('button').click()`);
    await chrome.waitFor(`location.hash === '#/research/new' && ${says('The setup works.')}`);
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toBe(slow);
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Write a spec']);
    await chrome.waitFor(`${disabled('Start the run')} === false`);
    // Nothing was started, and nothing was written to the repository.
    expect(await readFile(join(repo, '.mypi', 'research', 'speed.md'), 'utf8')).toBe(SPEC);
    expect(((await post('research/list')).body.tasks as unknown[]).length).toBe(2);

    // The kind chosen in Today's start box is the card that is on, and the first way offered is to
    // talk it through. "Write a spec" starts from that kind's template.
    await open('#/research/new?kind=build');
    await shown('research-new');
    expect(await kind()).toEqual(['Build to a check']);
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await useToy();
    await chrome.waitFor(has(paths));
    expect(await texts(`${paths}[aria-pressed='true']`)).toEqual(['Talk it through']);
    expect(await steps()).toEqual(['Repository', 'What to build']);
    expect(await chrome.evaluate<boolean>(has("main input[aria-label='Your goal']"))).toBe(true);
    await press('Write a spec');
    await chrome.waitFor(has(spec));
    expect(
      await chrome.evaluate<string>(`document.querySelector(${JSON.stringify(spec)}).value`),
    ).toContain('# Acceptance');
    expect(await kind()).toEqual(['Build to a check']);
    // Another card is a new spec of that kind, while nothing was written yet.
    await chrome.evaluate(`document.querySelectorAll(${JSON.stringify(kinds)})[2].click()`);
    await chrome.waitFor(
      `document.querySelector(${JSON.stringify(spec)}).value.includes('# Question')`,
    );
    expect(await kind()).toEqual(['Investigate a question']);
    expect(await steps()).toEqual([
      'Repository',
      'What to find out',
      'How it runs',
      'Check, then start',
    ]);
  }, 180_000);

  it('Second opinion in the form: off unless chosen, says when it is the same agent, and suggests one for an exit-code Build', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    await open('#/research/new');
    await shown('research-new');
    await chrome.waitFor(has(`main ol.steps button[title="${repo}"]`));
    await chrome.evaluate(
      `document.querySelector(${JSON.stringify(`main ol.steps button[title="${repo}"]`)}).click()`,
    );
    const select = "main ol.steps select[aria-label='Second opinion']";
    const hint = "main ol.steps label:has(> select[aria-label='Second opinion']) > .muted";
    const value = () => chrome.evaluate<string>(`document.querySelector("${select}").value`);
    const said = () =>
      chrome.evaluate<string>(`document.querySelector("${hint}").innerText.trim()`);
    // The Improve spec the repository has: Off, as nothing chose one.
    await chrome.waitFor(has(select));
    expect((await texts(`${select} option`)).slice(0, 2)).toEqual(['Off', 'Pi']);
    expect(await value()).toBe('');
    expect(await said()).toBe('');
    // Pi checks Pi's work: a different agent would catch more.
    await pick(select, 'pi');
    await chrome.waitFor(
      `document.querySelector("${hint}").innerText.includes('A different agent')`,
    );
    expect(await said()).toBe('A different agent catches more.');
    if (SHOTS) {
      await chrome.evaluate(
        `document.querySelector("${select}").scrollIntoView({ block: 'center' })`,
      );
      await chrome.evaluate(PAINTED);
      await writeFile(join(SHOTS, 'new-second-opinion-light-1280.png'), await chrome.screenshot());
    }
    // A Build scored by its exit code only, with the second opinion off: the form suggests one.
    await press('Write a spec');
    const spec = "main textarea[aria-label='The spec']";
    await chrome.waitFor(has(spec));
    await typeIn(spec, SMOKE);
    await chrome.waitFor(has(select));
    await pick(select, '');
    const SUGGEST = 'A second opinion can catch a change that passes the test but misses the goal.';
    await chrome.waitFor(says(SUGGEST));
    expect(await said()).toBe(SUGGEST);
    if (SHOTS) {
      await chrome.evaluate(
        `document.querySelector("${select}").scrollIntoView({ block: 'center' })`,
      );
      await chrome.evaluate(PAINTED);
      await writeFile(
        join(SHOTS, 'new-second-opinion-build-light-1280.png'),
        await chrome.screenshot(),
      );
    }
    // An investigation makes no change to read: no second opinion to choose.
    await typeIn(spec, `# Goal\nFind out why the loop is slow.\n`);
    await chrome.waitFor(`!document.querySelector("${select}")`);
    // Nothing was started.
    expect(((await post('research/list')).body.tasks as unknown[]).length).toBe(2);
  }, 90_000);

  it('How sure on a Build run with a second opinion: who reads, and each of its rounds', async () => {
    await chrome.resize(SIZES[0]!);
    await chrome.setScheme('light');
    const id = 'build-opinion-1';
    const db = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
    const store = new TaskStore(db);
    try {
      const at = Date.now() - 3_600_000;
      store.create({
        id,
        name: 'smoke',
        project: ids.project,
        repo,
        specPath: join(repo, '.mypi', 'research', 'smoke.md'),
        specHash: 'seeded',
        spec: { goal: 'The metric script runs.', acceptance: 'node metric.js' },
        kind: 'build',
        isolation: 'worktree',
        direction: 'maximize',
        checker: 'claude-code/default',
      });
      const head = git(repo, 'rev-parse', 'main');
      for (const [n, verdict, reasons] of [
        [1, 'fail', ['It only prints the score; the goal asks that the script runs on its own.']],
        [2, 'pass', []],
      ] as const)
        store.addOpinion(id, {
          at: at + n * 600_000,
          experiment: n,
          commit: head,
          verdict,
          reasons: [...reasons],
          model: 'claude-code/default',
        });
      db.prepare(
        `UPDATE tasks SET state = 'done', stop_reason = 'the acceptance command passes',
           confirmation = ?, created = ?, started = ?, ended = ? WHERE id = ?`,
      ).run(
        // As a Build's check again keeps it: no pairs to measure (0.33: its evidence reads them).
        JSON.stringify({
          verdict: 'confirmed',
          line: 'The acceptance command passed 3 of 3 times: confirmed.',
          pairs: [],
        }),
        at,
        at,
        at + 1_800_000,
        id,
      );
    } finally {
      db.close();
    }
    try {
      await open(`#/research/${id}`);
      await chrome.waitFor(h1('smoke'));
      const rounds = "main .overview .rigor ol[aria-label='Second opinion rounds'] > li";
      await chrome.waitFor(has(rounds));
      expect(await texts('main .overview .rigor .opinion > p')).toEqual([
        'Second opinion: Claude Code. It read each change that made the acceptance command pass.',
      ]);
      expect(await texts(`${rounds} .badge`)).toEqual(['Disagrees', 'Agrees']);
      expect((await texts(rounds))[0]).toContain('#1');
      expect((await texts(rounds))[0]).toContain('It only prints the score');
      if (SHOTS) {
        await chrome.evaluate(
          `document.querySelector('main .overview .rigor').scrollIntoView({ block: 'center' })`,
        );
        await chrome.evaluate(PAINTED);
        await writeFile(
          join(SHOTS, 'run-second-opinion-light-1280.png'),
          await chrome.screenshot(),
        );
      }
    } finally {
      // The other tests count the runs: this one goes again.
      const again = openDb(join(env.HOME, 'MyPi', 'Personal', 'mypi.sqlite'));
      try {
        again.prepare('DELETE FROM tasks WHERE id = ?').run(id);
      } finally {
        again.close();
      }
    }
  }, 60_000);
});
