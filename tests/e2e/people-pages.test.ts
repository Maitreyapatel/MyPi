// The pages of people, threads and Your MyPi (0.35, STEP3 A8) with two real background services, a browser
// each, the stand-in server and a stand-in model: Ann asks Ben's MyPi and reads the answer; a question
// it cannot answer comes to Ben with a draft that only he sees. What either of them typed is never lost.
// tests/e2e/pages.test.ts has how every state looks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MyPiView, ThreadItem, ThreadPage } from '@mypi/shared';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { mypi, ROOT, type Env } from '../helpers/cli.js';
import { messageText } from '../helpers/fake-openai.js';
import { service, twoServices, type TwoServices } from '../helpers/two-services.js';
import { uiLink } from '../helpers/web.js';

const ready = !!chromePath() && existsSync(join(ROOT, 'apps', 'web', 'dist', 'index.html'));
const DRAFT = 'We try three times since the outage.';
const PRIVATE = 'I want to leave the uploads to someone else.';
const FIRST_PAGE = 'I own\n- The api\n\nNow\n- Uploads';
/** It speaks of him, so it stays with him. BRINDLEMOOR is in nothing but this note and what he may add. */
const SOON = 'I move staging off port 4310 in January, when BRINDLEMOOR opens.';
const ADD = 'From January it is another port, on BRINDLEMOOR.';
const TOKEN = ['ghp', 'abcdefghij0123456789'].join('_');

/** One person: their service, and the page it serves in a browser of their own. */
interface Person {
  env: Env;
  chrome: Chrome;
  base: string;
}
let two: TwoServices;
let ann: Person;
let ben: Person;

const says = (text: string) =>
  `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
const has = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
const go = (who: Person, hash: string) => who.chrome.go(hash);
const value = (who: Person, selector: string) =>
  who.chrome.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).value`);
const texts = (who: Person, selector: string) =>
  who.chrome.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText.trim())`,
  );
const type = (who: Person, selector: string, text: string) =>
  who.chrome.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
/** Press a button or a tick by its words, once it is there and may be pressed. */
const press = async (who: Person, words: string, within = 'main') => {
  const button = `[...document.querySelectorAll(${JSON.stringify(`${within} :is(button, a, label)`)})].find((b) => b.innerText.trim() === ${JSON.stringify(words)} && !b.disabled)`;
  await who.chrome.waitFor(`!!${button}`);
  await who.chrome.evaluate(`${button}.click()`);
};
const list = async (who: Person, body: object = { all: true }) =>
  (await service<{ threads: ThreadItem[] }>(who.env, '/threads/list', body)).threads;
const thread = (who: Person, id: string) => service<ThreadPage>(who.env, '/threads/get', { id });
async function until<T>(what: string, ask: () => Promise<T | false | undefined | null>) {
  for (let i = 0; i < 200; i++) {
    const found = await ask();
    if (found) return found;
    await sleep(100);
  }
  throw new Error(`It did not happen: ${what}`);
}
/** Ann asks from Ben's page, and is at the thread it began. */
async function ask(question: string) {
  await go(ann, `#/people/${two.ids.ben}`);
  await ann.chrome.waitFor(has('main .ask-box textarea'));
  await type(ann, '.ask-box textarea', question);
  await press(ann, 'Ask', 'main .ask-box');
  await ann.chrome.waitFor(`location.hash.startsWith('#/threads/')`);
  return decodeURIComponent(
    (await ann.chrome.evaluate<string>('location.hash')).replace('#/threads/', ''),
  );
}
/** Ben's draft for a thread, once it is there on his page. */
async function drafted(id: string) {
  await until('the draft', async () => (await thread(ben, id)).draft?.state === 'ready');
  await go(ben, `#/threads/${id}`);
  await ben.chrome.waitFor(has('main .draft textarea'));
}

beforeAll(async () => {
  if (!ready) return;
  two = await twoServices('mypi-people-pages-', DRAFT, (request) =>
    messageText(request.messages[0]?.content).includes('first draft of a short page')
      ? FIRST_PAGE
      : messageText(request.messages[0]?.content).includes('Now you look once more')
        ? JSON.stringify({ cites: [1], add: true, text: ADD })
        : null,
  );
  await mypi(two.ben, two.repos.ben, 'remember', '--project', PRIVATE);
  const person = async (env: Env, repo: string): Promise<Person> => {
    const link = await uiLink(env, repo);
    const chrome = await openChrome({ width: 1280, height: 800, scheme: 'light' });
    await chrome.goto(link.url);
    await chrome.waitFor(has('main h1'));
    return { env, chrome, base: link.base };
  };
  ann = await person(two.ann, two.repos.ann);
  ben = await person(two.ben, two.repos.ben);
}, 240_000);
afterAll(async () => {
  await ann?.chrome.close();
  await ben?.chrome.close();
  await two?.close();
}, 60_000);

describe.skipIf(!ready)('Ann asks Ben from the pages', () => {
  it('People is in the rail, and says whose MyPi answers', async () => {
    await press(ann, 'People', '.shell-foot');
    await ann.chrome.waitFor(says('Ben Ode'));
    expect(await texts(ann, 'main .person-main')).toEqual([
      'You: Your MyPi\nOff: teammates cannot ask it yet',
      'Ben Ode\nTheir MyPi answers and takes on work',
    ]);
    expect(await texts(ann, ".shell-foot a[aria-current='page']")).toEqual(['People']);
  }, 60_000);

  it('the answer comes on the page, as his MyPi’s, with where it comes from; it is no news after', async () => {
    const id = await ask('Which port does staging use?');
    await ann.chrome.waitFor(says('Staging listens on 4310.'));
    const [mine, answer] = await texts(ann, 'main .said');
    expect(mine).toContain('You');
    expect(answer).toContain("Ben Ode's MyPi");
    expect(answer).toContain('Staging listens on port 4310.');
    await ann.chrome.waitFor(has('main .said:last-child .mark.mypi svg'));
    // She has read it here, so Today has nothing to tell her.
    await until('that it is seen', async () => !(await list(ann, { needs: true })).length);
    // His own list says what was sent for him.
    await go(ben, '#/you/agent/did');
    await ben.chrome.waitFor(says('Ann asked'));
    expect((await texts(ben, 'main .did > li'))[0]).toContain('Staging listens on 4310.');
    expect((await thread(ann, id)).state).toBe('answered');
  }, 60_000);

  it('a question that is refused stays in the box, with why', async () => {
    await go(ann, `#/people/${two.ids.ben}`);
    await ann.chrome.waitFor(has('main .ask-box textarea'));
    const question = `Does ${TOKEN} still work?`;
    await type(ann, '.ask-box textarea', question);
    await press(ann, 'Ask', 'main .ask-box');
    await ann.chrome.waitFor(has('main .ask-box .notice.error'));
    expect(await value(ann, '.ask-box textarea')).toBe(question);
    // Also after a look at another page.
    await go(ann, '#/settings');
    await ann.chrome.waitFor(has('main .settings'));
    await go(ann, `#/people/${two.ids.ben}`);
    await ann.chrome.waitFor(has('main .ask-box textarea'));
    expect(await value(ann, '.ask-box textarea')).toBe(question);
    expect(await list(ann)).toHaveLength(1);
    // Nothing of it is in the browser's storage.
    expect(await ann.chrome.evaluate<string>('JSON.stringify({...localStorage})')).not.toContain(
      TOKEN,
    );
    await type(ann, '.ask-box textarea', '');
  }, 60_000);
});

describe.skipIf(!ready)('Ben gets the question with a draft', () => {
  let id = '';
  it('Ann reads that it was passed on, and no word of a draft', async () => {
    id = await ask('Why do uploads fail at night?');
    await ann.chrome.waitFor(says("I've passed this to Ben Ode."));
    await until('the draft', async () => (await thread(ben, id)).draft?.state === 'ready');
    await sleep(300);
    expect(await ann.chrome.evaluate<string>('document.body.innerText')).not.toMatch(
      /draft|private/i,
    );
  }, 60_000);

  it('Today has it as his alone, and Open leads to the draft', async () => {
    await go(ben, '#/');
    await ben.chrome.waitFor(says('Ann asks: Why do uploads fail at night?'));
    await ben.chrome.waitFor(says(`Only you see this draft: ${DRAFT}`));
    await press(ben, 'Open', 'main .need');
    await ben.chrome.waitFor(has('main .draft textarea'));
    expect(await value(ben, 'main .draft textarea')).toBe(DRAFT);
    expect(await texts(ben, 'main .draft .draft-only')).toEqual(['Only you see this']);
    // It is not among the messages, and it says that it was not sent.
    expect(await texts(ben, 'main .said')).toHaveLength(1);
    await ben.chrome.waitFor(says('Not sent'));
  }, 60_000);

  it('his changes are kept when Ann writes on and the draft gives way to a new one', async () => {
    const mine = 'We try three times, and then it stops until morning.';
    await type(ben, 'main .draft textarea', mine);
    await go(ben, '#/people');
    await ben.chrome.waitFor(says('Open threads'));
    await go(ben, `#/threads/${id}`);
    await ben.chrome.waitFor(has('main .draft textarea'));
    expect(await value(ben, 'main .draft textarea')).toBe(mine);
    await go(ann, `#/threads/${id}`);
    await ann.chrome.waitFor(has('#own-words'));
    await type(ann, '#own-words', 'I mean the large ones.');
    await press(ann, 'Send', 'main .own-words');
    await ben.chrome.waitFor(says('I mean the large ones.'));
    // His words are in the box of his own words, and nothing of them went.
    await ben.chrome.waitFor(
      `document.querySelector('#own-words')?.value === ${JSON.stringify(mine)}`,
    );
    await drafted(id);
    expect(await value(ben, 'main .draft textarea')).toBe(DRAFT);
    expect(await value(ben, '#own-words')).toBe(mine);
    expect((await thread(ann, id)).messages).toHaveLength(2);
  }, 60_000);

  it('Drop asks first, then puts the keyboard in the box; his own words go out and are kept as a note', async () => {
    await press(ben, 'Drop', 'main .draft');
    await ben.chrome.waitFor(says('Drop this draft? The question stays.'));
    expect((await thread(ben, id)).draft?.state).toBe('ready');
    // The keyboard is at the yes; Cancel gives it back to the button.
    expect(await ben.chrome.evaluate<string>('document.activeElement.innerText')).toBe('Drop');
    await press(ben, 'Cancel', 'main .draft');
    await press(ben, 'Drop', 'main .draft');
    await press(ben, 'Drop', 'main .draft .sure');
    await ben.chrome.waitFor(`!${has('main .draft')}`);
    await ben.chrome.waitFor(`document.activeElement?.id === 'own-words'`);
    await type(ben, '#own-words', 'Large files stop after three tries.');
    await press(ben, 'Keep this for the project api', 'main .own-words');
    await press(ben, 'Send', 'main .own-words');
    await ben.chrome.waitFor(`document.querySelector('#own-words')?.value === ''`);
    // It is in the thread, as his, and the keyboard is at it.
    await ben.chrome.waitFor(`document.activeElement?.innerText.includes('Large files stop')`);
    await ann.chrome.waitFor(says('Large files stop after three tries.'));
    const last = (await texts(ann, 'main .said')).at(-1)!;
    expect(last).toMatch(/^BO?\n+Ben Ode\n/);
    expect(last).not.toContain('MyPi');
    const notes = await service<{ text: string }[]>(ben.env, '/memory/list', { everywhere: true });
    expect(notes.map((n) => n.text)).toContain('Large files stop after three tries.');
  }, 60_000);

  it('a changed draft is sent as it stands in the box', async () => {
    const next = await ask('Who looks after the queue?');
    await drafted(next);
    await type(ben, 'main .draft textarea', 'Dara does, since May.');
    await press(ben, 'Send to Ann', 'main .draft');
    await ann.chrome.waitFor(says('Dara does, since May.'));
    const { messages } = await thread(ann, next);
    expect(messages.at(-1)).toMatchObject({ by: 'Ben Ode', via: 'person', sources: [] });
    expect(JSON.stringify(messages)).not.toContain(DRAFT);
    // He takes it back, asked first: it is gone for both, and the question is his again.
    await press(ben, 'Take back');
    await ben.chrome.waitFor(says('Take this back? Ann will no longer see it.'));
    await press(ben, 'Take back', 'main .sure');
    await ann.chrome.waitFor(`!${says('Dara does, since May.')}`);
    await ben.chrome.waitFor(says('needs you'));
  }, 60_000);

  it('a request for work waits for his word, and Not now tells her', async () => {
    await go(ann, `#/people/${two.ids.ben}`);
    await ann.chrome.waitFor(has('main .ask-box textarea'));
    await type(ann, '.ask-box textarea', 'Add a retry button');
    await press(ann, 'Request work', 'main .ask-box');
    await ann.chrome.waitFor(says("I've passed this to Ben Ode."));
    const work = (await list(ben)).find((t) => t.kind === 'work')!;
    await go(ben, `#/threads/${work.id}`);
    // No plan came of it here (tests/e2e/work-request.test.ts has one). He may say no all the same.
    await ben.chrome.waitFor(says('No plan yet'));
    await press(ben, 'Not now');
    await ben.chrome.waitFor(has('main .not-now textarea'));
    await type(ben, 'main .not-now textarea', 'After the release, please.');
    await press(ben, 'Say not now');
    await ann.chrome.waitFor(says('Ben Ode said: not now.'));
    await ann.chrome.waitFor(says('After the release, please.'));
  }, 60_000);

  it('Delete asks first; then it is gone for both, and the keyboard is at the person’s name', async () => {
    await go(ann, `#/threads/${id}`);
    await press(ann, 'Delete thread');
    await ann.chrome.waitFor(says('Delete this thread for you and Ben Ode? It cannot be undone.'));
    expect(await thread(ann, id)).toBeTruthy();
    // Ben is writing more on it meanwhile. It is no answer to a question, so no tick to keep it.
    await go(ben, `#/threads/${id}`);
    await ben.chrome.waitFor(says('Write to Ann'));
    await type(ben, '#own-words', 'Not sent yet.');
    await ben.chrome.waitFor(has('main .own-words input[type="checkbox"]'));
    expect(
      await ben.chrome.evaluate('document.querySelector("main .own-words input").checked'),
    ).toBe(false);
    await go(ben, '#/people');
    await press(ann, 'Delete', 'main .sure');
    await ann.chrome.waitFor(`location.hash.startsWith('#/people/')`);
    await ann.chrome.waitFor(`document.activeElement?.localName === 'h1'`);
    await until('that it is gone', async () => !(await list(ben)).some((t) => t.id === id));
    await go(ben, `#/threads/${id}`);
    await ben.chrome.waitFor(says('No such thread. It may be gone.'));
    // What he had typed there and never sent is still his to copy.
    expect(await value(ben, 'main .own-words textarea')).toBe('Not sent yet.');
    // Then he may clear it, and nothing holds the tab open any more.
    await press(ben, 'Clear it');
    await press(ben, 'Clear', 'main .sure');
    await ben.chrome.waitFor(`!${has('main .own-words')}`);
  }, 60_000);
});

describe.skipIf(!ready)('Ben may want to add something to an answer that went by itself', () => {
  let id = '';
  let note = '';
  /** Every file under a folder that holds a word, by its path there. */
  const holding = (root: string, word: string, only: RegExp = /./) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && only.test(f.name))
      .map((f) => join(f.parentPath, f.name))
      .filter((path) => readFileSync(path).includes(word));

  it('Ann reads the whole answer, and nothing of what changes it', async () => {
    const said = await mypi(two.ben, two.repos.ben, 'remember', '--project', SOON);
    expect(said).toContain('It looks personal, so your team does not get it.');
    note = /#(\d+)/.exec(said)![1]!;
    id = await ask('Which port does staging use?');
    await ann.chrome.waitFor(says('Staging listens on 4310.'));
    // Her page says that she has read it: that is her own change, and comes a moment later.
    const before = await until('she has read it', async () => {
      const read = await thread(ann, id);
      return !read.unread && read;
    });
    await until('the second look', async () => (await thread(ben, id)).draft?.state === 'ready');
    await sleep(500);
    expect(await thread(ann, id)).toEqual(before);
    expect(await ann.chrome.evaluate<string>('document.body.innerText')).not.toMatch(
      /BRINDLEMOOR|January|draft|private|add:/,
    );
  }, 60_000);

  it('Ben’s Today says that there is something, and Open leads to it', async () => {
    await go(ben, '#/');
    await ben.chrome.waitFor(says('Your MyPi answered Ann. You may want to add something.'));
    const item = (await texts(ben, 'main .need')).find((t) => t.includes('You may want to add'))!;
    expect(item).toContain('Ann asked: Which port does staging use?');
    expect(item).toMatch(/^After an answer/);
    for (const button of ['Open', 'Drop']) expect(item.split(/\s+/)).toContain(button);
    expect(item).not.toMatch(/BRINDLEMOOR|Send/);
    await ben.chrome.evaluate(
      `[...document.querySelectorAll('main .need')].find((n) => n.innerText.includes('You may want to add')).querySelector('a.button').click()`,
    );
    await ben.chrome.waitFor(has('main .draft textarea'));
    await ben.chrome.waitFor(says('Your MyPi answered this. You may want to add:'));
    expect(await value(ben, 'main .draft textarea')).toBe(ADD);
    expect((await texts(ben, 'main .draft-used li'))[0]).toMatch(/^private\s+I move staging off/);
    await ben.chrome.waitFor(says('Your words, with no source under them.'));
    // Keeping it for the project is his to say: the tick is off.
    expect(await ben.chrome.evaluate('document.querySelector("main .draft input").checked')).toBe(
      false,
    );
  }, 60_000);

  it('until he sends it, no file of hers, no log and nothing on the server holds a word of it', async () => {
    const homes = { ann: join(two.dir.path, 'ann'), ben: join(two.dir.path, 'ben') };
    expect(holding(homes.ann, 'BRINDLEMOOR')).toEqual([]);
    const logs = /\.(log|jsonl)$/;
    expect(holding(homes.ben, 'staging', /\.sqlite/).length).toBeGreaterThan(0);
    expect(holding(homes.ben, 'BRINDLEMOOR', logs)).toEqual([]);
    const { fake } = two.server;
    const threads = JSON.stringify([
      [...fake.threads.threads.values()],
      fake.seen.filter((c) => c.path.startsWith('threads') || c.path.startsWith('teams')),
    ]);
    expect(threads).toContain('Staging listens on 4310.');
    expect(threads).not.toContain('BRINDLEMOOR');
    // Only his private workspace may have the note itself, as it may have all he keeps to himself.
    await service(ben.env, '/team/sync');
    const places = [...fake.records.values()]
      .filter((r) => JSON.stringify(r.data).includes('BRINDLEMOOR'))
      .map((r) => fake.projects.get(r.project)?.remote);
    expect(places.filter((remote) => remote !== 'me:')).toEqual([]);
  }, 60_000);

  it('he changes it and sends it: an ordinary message of his, under the answer', async () => {
    await type(ben, 'main .draft textarea', 'It is another port from January.');
    await press(ben, 'Send to Ann', 'main .draft');
    await ann.chrome.waitFor(says('It is another port from January.'));
    const { messages, state } = await thread(ann, id);
    expect(state).toBe('answered');
    expect(messages.map((m) => m.by)).toEqual(['You', "Ben Ode's MyPi", 'Ben Ode']);
    expect(messages.at(-1)).toMatchObject({ via: 'person', sources: [] });
    await ben.chrome.waitFor(`!${has('main .draft')}`);
  }, 60_000);

  it('Drop takes the next one away, and the answer stays as it is', async () => {
    const next = await ask('Which port does staging use now?');
    await ann.chrome.waitFor(says('Staging listens on 4310.'));
    await drafted(next);
    await press(ben, 'Drop', 'main .draft');
    await ben.chrome.waitFor(says('Drop this? The answer stays as it is.'));
    await press(ben, 'Drop', 'main .draft .sure');
    await ben.chrome.waitFor(`!${has('main .draft')}`);
    expect((await thread(ann, next)).messages).toHaveLength(2);
    expect((await list(ben, { needs: true })).some((t) => t.id === next)).toBe(false);
    await mypi(two.ben, two.repos.ben, 'memory', 'forget', note, '--yes');
  }, 60_000);
});

describe.skipIf(!ready)('Ben’s own page', () => {
  const view = () => service<MyPiView>(ben.env, '/team/agent');
  const box = 'main .my-page textarea';

  it('a first draft is asked for over unsaved text, saves nothing, and Undo brings the text back', async () => {
    await go(ben, '#/you/agent');
    await ben.chrome.waitFor(has(box));
    await type(ben, box, 'I own the api');
    await press(ben, 'Write a first draft for me');
    await ben.chrome.waitFor(says('Replace what you wrote? It is not saved.'));
    await press(ben, 'Replace');
    await ben.chrome.waitFor(
      `document.querySelector(${JSON.stringify(box)}).value.includes('Uploads')`,
    );
    expect((await view()).page).toBeNull();
    await press(ben, 'Undo', '.toast');
    await ben.chrome.waitFor(
      `document.querySelector(${JSON.stringify(box)}).value === 'I own the api'`,
    );
  }, 60_000);

  it('a page with a secret is not saved, and stays in the box; without it, it is', async () => {
    await type(ben, box, `I own the api\nThe key is ${TOKEN}`);
    await press(ben, 'Save');
    await ben.chrome.waitFor(says('Not saved: line 2 seems to contain'));
    expect(await value(ben, box)).toContain(TOKEN);
    // On another tab of the page, and back.
    await press(ben, 'Projects', 'main .tabs');
    await ben.chrome.waitFor(says('Who gets more'));
    await press(ben, 'About you', 'main .tabs');
    await ben.chrome.waitFor(has(box));
    expect(await value(ben, box)).toContain(TOKEN);
    await type(ben, box, 'I own the api');
    await press(ben, 'Save');
    await ben.chrome.waitFor(says('Saved just now'));
    expect((await view()).page!.text).toBe('I own the api');
  }, 60_000);

  it('the switch, a project’s choice and who gets more, each as the terminal has them', async () => {
    await go(ben, '#/you/agent/team');
    await ben.chrome.waitFor(says('It answers with fixture/fixture.'));
    // Off and on again at once: the tick shows what was chosen, not what was read last.
    const tick = 'main .team-ticks input';
    const flip = () =>
      ben.chrome.evaluate<boolean>(
        `(() => { document.querySelector('${tick}').click(); return new Promise((r) => setTimeout(() => r(document.querySelector('${tick}').checked), 30)); })()`,
      );
    expect(await flip()).toBe(false);
    await until('answers off', async () => !(await view()).teams[0]!.answers);
    expect(await flip()).toBe(true);
    await until('answers on', async () => (await view()).teams[0]!.answers);
    await go(ben, '#/you/agent/projects');
    await ben.chrome.waitFor(says('Nobody gets more.'));
    const choose = (selector: string, option: string) =>
      ben.chrome.evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        const found = [...field.options].find((o) => o.innerText.trim().startsWith(${JSON.stringify(option)}));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(field, found.value);
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    await choose(`main select[aria-label='Who gets an answer from api']`, 'Ask me first');
    await until('ask', async () =>
      (await view()).teams[0]!.projects.some((p) => p.name === 'api' && p.use === 'ask'),
    );
    await press(ben, 'Let someone get more');
    await choose('main .add-more label:nth-of-type(1) select', 'Ann');
    await choose('main .add-more label:nth-of-type(2) select', 'api');
    await press(ben, 'Show what this opens');
    await ben.chrome.waitFor(has('main .opens'));
    // The private note that reads as personal is not opened, and said to be there.
    expect(await ben.chrome.evaluate(says(PRIVATE))).toBe(false);
    await ben.chrome.waitFor(says('Not opened: 1 private note that looks personal.'));
    expect((await view()).teams[0]!.allow).toEqual([]);
    // Nothing private is there, and still it opens something: she is not in the project.
    expect((await texts(ben, '#opens-head'))[0]).toMatch(
      /^Without asking you, Ann would get answers from the \d notes you shared in api$/,
    );
    await press(ben, 'Open them to Ann');
    await ben.chrome.waitFor(says('Ann, from api: your private notes and session summaries'));
    expect((await view()).teams[0]!.allow).toMatchObject([{ name: 'Ann', notes: true }]);
    await press(ben, 'Take away');
    await press(ben, 'Take away', 'main .sure');
    await ben.chrome.waitFor(says('Nobody gets more.'));
    expect((await view()).teams[0]!.allow).toEqual([]);
  }, 60_000);

  it('a choice stands while an older reading is still on its way', async () => {
    await go(ben, '#/you/agent/team');
    await ben.chrome.waitFor(has('main .team-ticks input:checked'));
    // Every reading of the page comes late, as from a busy computer. Then off, and on again before it is there.
    const seen = await ben.chrome.evaluate<boolean[]>(`(async () => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const answer = await real(...args);
        if (String(args[0].url ?? args[0]).endsWith('/api/team/agent')) await new Promise((r) => setTimeout(r, 400));
        return answer;
      };
      try {
        const tick = () => document.querySelector('main .team-ticks input');
        tick().click();
        await new Promise((r) => setTimeout(r, 200));
        tick().click();
        const seen = [];
        for (let i = 0; i < 100; i++) {
          await new Promise((r) => setTimeout(r, 10));
          seen.push(tick().checked);
        }
        return seen;
      } finally {
        window.fetch = real;
      }
    })()`);
    expect(seen.filter((on) => !on)).toEqual([]);
    await until('answers on', async () => (await view()).teams[0]!.answers);
  }, 60_000);

  it('neither browser logged an error of the page itself', () => {
    const own = (who: Person) =>
      who.chrome.errors.filter((line) => !/status of (?:400|404)|'beforeunload'/.test(line));
    expect([own(ann), own(ben)]).toEqual([[], []]);
  });
});
