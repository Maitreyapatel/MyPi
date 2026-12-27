// 0.35 (STEP3 A9): the pull request is open, and the server does not take its address for the thread.
import { describe, expect, it, vi } from 'vitest';
import type { RequestView } from '@mypi/shared';
import { planLines } from '@mypi/team';
import { inState } from '../helpers/request-work.js';
import { API, page, until } from '../helpers/two-projects.js';
import { world, ann, ben, worked, press, runOf, URL7 } from '../helpers/pull-requests.js';

describe('the server does not take the address', () => {
  const messages = () =>
    world.server.fake.seen.filter((c) => c.method === 'POST' && c.path.endsWith('/messages'))
      .length;
  /** What Ben reads of it, on the request's page and in the terminal. */
  const why = async (id: string) => {
    const view = await ben.route<RequestView>('/threads/plan', { id });
    const { unheard } = view.run!.pull!;
    const said = unheard ? `${unheard.text} ${unheard.fix}` : null;
    const lines = planLines(view, await page(ben, id));
    expect(lines.some((line) => line.includes('has not heard of it'))).toBe(!!said);
    if (said) expect(lines).toContain(`  ${said}`);
    return said;
  };

  it('since his MyPi is off: Ben reads so, and Ann hears of it once it is on again', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    await ben.route('/team/agent/switch', { on: false });
    const before = messages();
    expect(await press(task)).toEqual({ url: URL7, number: 7 });
    await work.requests.follow();
    // It is not even asked: the server would only say the same.
    expect(messages()).toBe(before);
    expect(await why(id)).toBe(
      'Ann has not heard of it yet: your MyPi is off in Acme. Turn it on again, and MyPi tells them.',
    );
    await ben.route('/team/agent/switch', { on: true });
    work.requests.switched();
    const told = await inState(ann, id, 'proposed');
    expect(told.messages.at(-1)!.text).toBe(`The pull request is open: ${URL7}`);
    expect([await why(id), messages()]).toEqual([null, before + 1]);
  }, 90_000);

  it('turned off on another computer of his: refused once, and it goes when that is over', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    const agent = [...world.server.fake.threads.agents.values()][0]!;
    agent.on = false;
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    for (let i = 0; i < 5; i++) await work.requests.follow();
    // Asked once, not again and again, and nothing says "not sent" of words that were not his.
    expect([messages(), ben.threads.notSent()]).toEqual([before + 1, []]);
    expect((await page(ben, id)).state).toBe('checked');
    expect(await why(id)).toContain('Ann has not heard of it yet: your MyPi is off in Acme.');
    expect((await runOf(task)).pull).toMatchObject({ url: URL7 });
    expect((await runOf(task)).pull!.told).toBeUndefined();
    agent.on = true;
    work.requests.switched();
    await inState(ann, id, 'proposed');
    expect(await why(id)).toBeNull();
  }, 90_000);

  it('its project is not the team’s there: he reads that, and it is tried again later, not at once', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    const project = [...world.server.fake.projects.values()].find((p) => p.remote === API)!;
    project.remote = 'github.com/acme/moved';
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    expect(await why(id)).toBe(
      'Ann has not heard of it yet: your server knows no project of this team at that address. Look at the project under Team. MyPi tries again by itself.',
    );
    project.remote = API;
    work.requests.switched();
    await work.requests.follow();
    expect(messages()).toBe(before + 1);
    const { now } = Date;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 6 * 60_000);
    await work.requests.follow();
    vi.restoreAllMocks();
    await inState(ann, id, 'proposed');
    expect(await why(id)).toBeNull();
  }, 90_000);

  it('Ann closed the thread first: he reads so, and nothing is sent into it', async () => {
    const { work, id, task } = await worked();
    await inState(ann, id, 'checked');
    // His computer has not heard of it yet.
    vi.spyOn(ben.threads, 'pull').mockResolvedValue(undefined);
    await ann.route('/threads/state', { id, state: 'closed' });
    const before = messages();
    await press(task);
    await until(() => ben.threads.mine().length === 0 && messages() > before);
    expect(await why(id)).toBe(
      'Ann has not heard of it: the thread is closed, or went on meanwhile. Tell them yourself.',
    );
    vi.restoreAllMocks();
    await ben.threads.pull();
    await work.requests.follow();
    expect(messages()).toBe(before + 1);
    expect((await page(ann, id)).messages.map((m) => m.text)).not.toContain(URL7);
  }, 90_000);
});
