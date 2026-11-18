// Daemon feature modules register their routes here.
import { agentRoutes } from './agents.js';
import { chatPlugin } from './chat.js';
import { homePlugin } from './home.js';
import { forBrowser, webServer } from './http.js';
import { registerDaemonPlugin } from './main.js';
import { memoryMapPlugin } from './memory-map.js';
import { notifier } from './notify.js';
import { researchPlugin } from './research.js';
import { runRoute } from './server.js';
import { sessionsPlugin } from './sessions.js';
import { VERSION } from '../version.js';

registerDaemonPlugin((d) => agentRoutes(d));
registerDaemonPlugin((d) => void researchPlugin(d));
registerDaemonPlugin((d) => notifier(d));
registerDaemonPlugin((d) => memoryMapPlugin(d));
registerDaemonPlugin((d) => void chatPlugin(d));
registerDaemonPlugin((d) => void homePlugin(d));
registerDaemonPlugin((d) => void sessionsPlugin(d));
registerDaemonPlugin(async (d) => {
  const { TeamApi, teamPlugin } = await import('@mypi/team');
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
  });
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
  d.routes.set('/ui/open', async () => ({ url: await open() }));
});
