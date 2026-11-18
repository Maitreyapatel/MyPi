// Remote use on the background service: the link, and the routes `mypi remote` calls.
import { UserError } from '@mypi/shared';
import { RemoteLink, type RemoteHost } from './link.js';
import { recentActivity } from './log.js';

export async function remotePlugin(host: RemoteHost) {
  const link = new RemoteLink(host);
  const { routes } = host;
  const status = () => ({ ...link.status(), activity: recentActivity(host.state, 10) });
  routes.set('/remote/status', async () => {
    await link.load();
    return status();
  });
  routes.set('/remote/on', async (b) => {
    await link.load();
    // The sign-in comes up with the background service; give it a moment.
    for (let i = 0; i < 50 && !host.sync.api; i++) await new Promise((r) => setTimeout(r, 100));
    await link.setMode(b.view === true ? 'view' : 'full');
    if (typeof b.autostart === 'boolean') await link.setAutostart(b.autostart);
    // Viewing only never types into sessions.
    if (b.view === true) await link.setSessions(false);
    else if (typeof b.sessions === 'boolean') await link.setSessions(b.sessions);
    // Give the link a moment to connect, so the answer says where things are.
    for (let i = 0; i < 50 && link.state !== 'online' && link.state !== 'unsupported'; i++)
      await new Promise((r) => setTimeout(r, 100));
    return status();
  });
  // Typing into and starting Pi sessions from paired browsers: only ever at this computer.
  routes.set('/remote/sessions', async (b) => {
    await link.load();
    if (b.on === true && link.mode !== 'full')
      throw new UserError(
        link.mode === 'view'
          ? 'This computer allows viewing only.'
          : 'Remote use is off for this memory.',
        'Turn it on first with `mypi remote on`.',
      );
    await link.setSessions(b.on === true);
    return status();
  });
  routes.set('/remote/off', async () => {
    await link.load();
    await link.setMode('off');
    return status();
  });
  routes.set('/remote/pair', async (b) => {
    await link.load();
    if (link.mode === 'off')
      throw new UserError(
        'Remote use is off for this memory.',
        'Turn it on with `mypi remote on`.',
      );
    return typeof b.code === 'string' && b.code ? link.accept(b.code) : link.pairAddress();
  });
  routes.set('/remote/forget', async (b) => {
    const which = typeof b.which === 'string' ? b.which.trim() : '';
    if (!which) throw new UserError('Say which browser: its name, its id, or all.');
    await link.load();
    return { forgotten: await link.forget(which), ...status() };
  });
  return link;
}
