// Daemon feature modules register their routes here.
import { agentRoutes } from './agents.js';
import { chatPlugin } from './chat.js';
import { homePlugin } from './home.js';
import { webServer } from './http.js';
import { registerDaemonPlugin } from './main.js';
import { memoryMapPlugin } from './memory-map.js';
import { notifier } from './notify.js';
import { researchPlugin } from './research.js';
import { VERSION } from '../version.js';

registerDaemonPlugin((d) => agentRoutes(d));
registerDaemonPlugin((d) => void researchPlugin(d));
registerDaemonPlugin((d) => notifier(d));
registerDaemonPlugin((d) => memoryMapPlugin(d));
registerDaemonPlugin((d) => void chatPlugin(d));
registerDaemonPlugin((d) => void homePlugin(d));
registerDaemonPlugin(async (d) => {
  const { TeamApi, teamPlugin } = await import('@mypi/team');
  TeamApi.client = `mypi/${VERSION}`;
  await teamPlugin({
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
});
registerDaemonPlugin((d) => {
  const open = webServer(d);
  d.routes.set('/ui/open', async () => ({ url: await open() }));
});
