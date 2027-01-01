// Daemon feature modules register their routes here.
import { agentRoutes } from './agents.js';
import { chatPlugin } from './chat.js';
import { onRecordedChecks } from './evidence.js';
import { evidenceRoutes } from './evidence-route.js';
import { expertsPlugin } from './experts.js';
import { homePlugin } from './home.js';
import { importRoutes } from './imports.js';
import { findSecret, UserError } from '@mypi/shared';
import { int, optStr } from './body.js';
import { forBrowser, webServer } from './http.js';
import { registerDaemonPlugin, type DaemonContext } from './main.js';
import { memoryMapPlugin } from './memory-map.js';
import { notifier } from './notify.js';
import { researchPlugin } from './research.js';
import { runRoute } from './server.js';
import { sessionsPlugin } from './sessions.js';
import { VERSION } from '../version.js';

registerDaemonPlugin((d) => agentRoutes(d));
// 0.40: past conversations into a draft first.
registerDaemonPlugin((d) => void importRoutes(d));
/** What a teammate's request needs of research (0.35), of the service it is in. */
const research = new WeakMap<DaemonContext, ReturnType<typeof researchPlugin>>();
registerDaemonPlugin((d) => void research.set(d, researchPlugin(d)));
registerDaemonPlugin((d) => evidenceRoutes(d));
registerDaemonPlugin((d) => notifier(d));
registerDaemonPlugin((d) => memoryMapPlugin(d));
registerDaemonPlugin((d) => expertsPlugin(d));
registerDaemonPlugin((d) => void chatPlugin(d));
registerDaemonPlugin((d) => void homePlugin(d));
registerDaemonPlugin((d) => void sessionsPlugin(d));
registerDaemonPlugin(async (d) => {
  const { pageOf, TeamApi, teamPlugin } = await import('@mypi/team');
  TeamApi.client = `mypi/${VERSION}`;
  const sync = await teamPlugin({
    memory: d.memory,
    routes: d.routes,
    state: d.context.dirs.state,
    config: d.context.paths.config,
    log: d.log,
    emit: (event, data) => d.events.emit(event, data),
    addAlive: d.addAlive,
    on: (listener) => void d.events.on(listener),
    lead: d.lead,
    // 0.33: a recorded check schedules a refresh of that work's evidence, after "always".
    onChecks: (listener) => void onRecordedChecks(listener),
    copies: d.context.dirs.worktrees,
  });
  // 0.36: an agent about to change a file hears of a teammate's agent that changed it lately.
  d.headsUp = (edit) => sync.files!.atEdit(edit);
  d.goalsAt = (project) => sync.goals!.atWork(project);
  // 0.35: the first draft of the page of Your MyPi, by the learning model.
  // A page that came from another computer with a secret in it counts as none, as for answers.
  d.myPage = () => {
    const page = pageOf(sync);
    return page && !findSecret(page.text) ? page : null;
  };
  const { agentDraftRoute } = await import('./agent-draft.js');
  agentDraftRoute(d, sync);
  // 0.35: teammates' questions, answered or passed to the person with a draft.
  const { answeringPlugin } = await import('./answering.js');
  const { planDeps } = answeringPlugin(d, sync.threads!);
  // Its requests for work, which only the person starts.
  const { requestsPlugin } = await import('./requests.js');
  const runs = research.get(d)!;
  requestsPlugin(d, { threads: sync.threads!, plan: planDeps, ...runs });
  // Goals of a team's board as work here (0.36): a run that tries one, and its check seen in a session.
  const { goalWorkPlugin } = await import('./goal-work.js');
  goalWorkPlugin(d, { goals: sync.goals!, startTask: runs.startTask, store: runs.store });
  // What a run, and a chat that writes for one, reads when its result goes to a team.
  const { chatReads, runReads } = await import('./run-reads.js');
  runReads(d, sync, runs.store);
  d.runReads = chatReads(d, sync, runs.store);
  // Remote use rides on the team sign-in: the same server, the same account.
  const { remotePlugin } = await import('@mypi/remote');
  await remotePlugin({
    state: d.context.dirs.state,
    routes: d.routes,
    memoryName: d.context.name,
    version: VERSION,
    run: (path, body) => runRoute(d.routes, path, body, d.log),
    forBrowser,
    on: (listener) => d.events.on(listener),
    emit: (type, data) => d.events.emit(type, data),
    log: d.log,
    addAlive: d.addAlive,
    addBusy: d.addBusy,
    lead: d.lead,
    onStop: d.onStop,
    sync,
    topics: d.topics,
    knownRoots: () => {
      const known = d.routes.get('/research/roots')?.({}) as { roots: string[] } | undefined;
      return known?.roots ?? [];
    },
  });
});
registerDaemonPlugin((d) => {
  const open = webServer(d);
  // 0.32: `page` (`/research/ID`) opens that page; `minutes` (at most 15) is how long it works.
  d.routes.set('/ui/open', async (b) => {
    const body = (b ?? {}) as Record<string, unknown>;
    const page = optStr(body, 'page', 200);
    if (page !== undefined && !/^\/[\w\-./%]*$/.test(page))
      throw new UserError('That is not a page of MyPi.', undefined, 'BAD_REQUEST');
    const minutes = body.minutes === undefined ? undefined : int(body, 'minutes');
    return { url: await open({ ...(page ? { page } : {}), ...(minutes ? { minutes } : {}) }) };
  });
});
