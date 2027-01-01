#!/usr/bin/env node
import { errorMessage, ipc, UserError, withoutHidden } from '@mypi/shared';
import { Contexts } from './context.js';
import { PI_COMMANDS, piCommand } from './pi.js';
import { contextCommand, doctor, settingsCommand, setup, status } from './commands/basics.js';
import { memoryCommand, recall, remember } from './commands/memory.js';
import {
  findCommand,
  helpText,
  isGroup,
  renderCommand,
  renderMarkdown,
  suggest,
} from './commands/registry.js';
import { ensureDaemon } from './daemon/client.js';
import { launchPi, PI_VERSION } from './launch.js';
import { modelStatus } from './models.js';
import { flag, openUrl, out, parseFlags } from './output.js';
import { COMMAND, VERSION } from './version.js';
import { researchCommand } from './commands/research.js';
import { firstRun } from './first-run.js';
import { piToolsNote } from './pi-tools.js';

async function main(argv: string[]) {
  // --context NAME works with every command (the same as MYPI_CONTEXT=NAME).
  const args = [...argv];
  const at = args.indexOf('--context');
  if (at >= 0 && args[at + 1] && args[0] !== '--') {
    process.env.MYPI_CONTEXT = args[at + 1];
    args.splice(at, 2);
  }
  const contexts = new Contexts();
  const [command, ...rest] = args;
  if (command === 'help' || command === '--help' || command === '-h')
    return out(rest[0] === '--markdown' ? renderMarkdown(COMMAND) : helpText(rest[0]));
  // `mypi <command> --help` explains that command; Pi's own commands answer for themselves.
  const asked = rest.includes('--help') || rest.includes('-h');
  const known = command && asked ? findCommand(args) : null;
  if (asked && !known && isGroup(command ?? '')) return out(helpText(command));
  if (known && known.spec.group !== 'Pi packages') return out(renderCommand(known.spec, COMMAND));
  // Pi's own command line: packages, settings, MCP, and `mypi pi …` for anything else.
  if (command && (PI_COMMANDS.has(command) || command === 'pi')) {
    process.exitCode = await piCommand(command, rest);
    return;
  }
  switch (command) {
    case '--version':
    case '-v':
      return out(`mypi ${VERSION} (Pi ${PI_VERSION})`);
    case 'setup':
      return setup(contexts, rest);
    case 'status':
      return status(contexts, rest);
    case 'doctor':
      return doctor(contexts);
    case 'try': {
      const { tryCommand } = await import('./commands/try.js');
      return tryCommand(contexts, rest);
    }
    case 'upgrade': {
      const { upgradeCommand } = await import('./commands/upgrade.js');
      return upgradeCommand(contexts, rest);
    }
    case 'connect': {
      const { connectCommand } = await import('./commands/connect.js');
      return connectCommand(contexts, rest);
    }
    case 'evidence': {
      const { evidenceCommand } = await import('./commands/evidence.js');
      return evidenceCommand(contexts, rest);
    }
    case 'board': {
      const { boardCommand } = await import('./commands/board.js');
      return boardCommand(contexts, rest);
    }
    case 'experts': {
      const { expertsCommand } = await import('./commands/experts.js');
      return expertsCommand(contexts, rest);
    }
    case 'import': {
      const { importCommand } = await import('./commands/import.js');
      return importCommand(contexts, rest);
    }
    case 'remember':
      return remember(contexts, rest);
    case 'recall':
      return recall(contexts, rest);
    case 'memory':
      return rest[0] === 'help' ? out(helpText('memory')) : memoryCommand(contexts, rest);
    case 'context':
      return contextCommand(contexts, rest);
    case 'settings':
      return settingsCommand(contexts, rest);
    case 'notify': {
      if (rest[0] !== 'test') throw new UserError(`Usage: ${COMMAND} notify test`);
      const { call } = await import('./daemon/client.js');
      const { sent, notes = [] } = await call<{ sent: string[]; notes?: string[] }>(
        await contexts.require(),
        '/notify/test',
      );
      out(
        sent.length
          ? `Sent to: ${sent.join(', ')}.`
          : 'No alerts are set up. See `mypi settings` (Alerts).',
      );
      for (const note of notes) out(note);
      return;
    }
    case 'ui': {
      const context = await contexts.require();
      const { call } = await import('./daemon/client.js');
      // With remote use on, MyPi lives in the dashboard: open it there (a paired browser goes
      // straight to this computer; another pairs in one click). --local opens it here.
      if (!rest.includes('--local')) {
        const remote = await call<{ mode: string; server: string | null; state: string }>(
          context,
          '/remote/status',
        ).catch(() => null);
        if (remote?.server && remote.mode !== 'off' && remote.state === 'online') {
          const pair = await call<{ address: string }>(context, '/remote/pair').catch(() => null);
          if (pair) {
            if (!rest.includes('--print')) openUrl(pair.address);
            return out(
              `MyPi is open in the dashboard: ${remote.server}/app\nThis computer's own page there is the same as \`${COMMAND} ui --local\`.${rest.includes('--print') ? `\n${pair.address}` : ''}`,
            );
          }
        }
      }
      const { url } = await call<{ url: string }>(context, '/ui/open');
      if (!rest.includes('--print')) openUrl(url);
      return out(
        `MyPi is open at ${url}\nBookmark ${url.split('#')[0]} — it keeps working for 7 days while MyPi runs.`,
      );
    }
    case 'team': {
      const { teamCommand } = await import('./commands/team.js');
      return teamCommand(contexts, rest);
    }
    case 'login':
    case 'logout': {
      const { teamCommand } = await import('./commands/team.js');
      return teamCommand(contexts, [command, ...rest]);
    }
    case 'cloud': {
      const { cloudCommand } = await import('./commands/team.js');
      return cloudCommand(contexts, rest);
    }
    case 'remote': {
      const { remoteCommand } = await import('./commands/remote.js');
      return remoteCommand(contexts, rest);
    }
    case 'research':
      return rest[0] === 'help' ? out(helpText('research')) : researchCommand(contexts, rest);
    case 'session': {
      // Internal (0.18): the process that runs a session started from a browser.
      if (rest[0] !== 'host')
        throw new UserError(`Unknown command: ${COMMAND} session ${rest[0] ?? ''}`);
      const flags = parseFlags(rest.slice(1), ['approvals', 'fork']);
      const context = await contexts.require();
      const agent = flag(flags, 'agent');
      if (agent === 'claude-code' || agent === 'codex') {
        // 0.23: a Claude Code or Codex session, spoken for by this process.
        const { agentSessionHost } = await import('./agent-host.js');
        process.exitCode = await agentSessionHost(context, {
          id: flag(flags, 'id') ?? '',
          agent,
          resume: flag(flags, 'resume'),
          fork: flags.values.has('fork'),
          model: flag(flags, 'model'),
          approvals: flags.values.has('approvals'),
        });
        return;
      }
      const { sessionHost } = await import('./session-host.js');
      process.exitCode = await sessionHost(context, {
        id: flag(flags, 'id') ?? '',
        file: flag(flags, 'file'),
        model: flag(flags, 'model'),
        approvals: flags.values.has('approvals'),
      });
      return;
    }
    case 'daemon': {
      if (rest[0] === 'start') {
        // What the autostart unit runs: start the service (or take it over into the unit), exit.
        const context = await contexts.require();
        const { daemonStart } = await import('./daemon/start.js');
        process.exitCode = await daemonStart(context);
        return;
      }
      if (rest[0] === 'stop') {
        const context = await contexts.require();
        const { daemonHealth, stopDaemon } = await import('./daemon/client.js');
        // On macOS the login item would start it again within two minutes: unload it until the
        // next login first.
        if (process.platform === 'darwin') {
          const { bootoutAgent, hasAutostart } = await import('@mypi/remote');
          if (hasAutostart(context.id)) {
            bootoutAgent(context.id);
            await stopDaemon(context);
            return out('Stopped the MyPi background service (it starts again at your next login).');
          }
        }
        // Under the unit, stop it through systemd, so it knows the stop was meant.
        if ((await daemonHealth(context))?.supervised) {
          const { hasAutostart, stopUnit } = await import('@mypi/remote');
          if (hasAutostart(context.id)) {
            stopUnit(context.id);
            return out('Stopped the MyPi background service (it starts again at your next login).');
          }
        }
        return out(
          (await stopDaemon(context))
            ? 'Stopped the MyPi background service.'
            : 'The MyPi background service was not running.',
        );
      }
      if (rest[0] === 'restart') {
        const context = await contexts.require();
        const { daemonHealth, replaceDaemon } = await import('./daemon/client.js');
        const now = await daemonHealth(context);
        if (now?.busy && !rest.includes('--force'))
          return out(
            'The MyPi background service is busy (a request, a job or a chat). It restarts by itself once idle; `--force` restarts it now.',
          );
        if (!now) {
          await ensureDaemon(context);
          return out('Started the MyPi background service.');
        }
        const after = await replaceDaemon(context, true);
        if (!after || after.pid === now.pid)
          throw new UserError(
            'The MyPi background service did not restart.',
            `See ${context.dirs.state}/daemon.log or run \`${COMMAND} doctor\`.`,
          );
        return out('Restarted the MyPi background service.');
      }
      if (rest[0] !== 'run') throw new UserError('Usage: mypi daemon run --context ID');
      // `--context ID` was taken off the arguments above (it set MYPI_CONTEXT).
      const context = await contexts.require();
      const takeOver = rest.includes('--take-over') || rest.includes('--restart');
      // One way in while the autostart unit exists (Linux): every start goes through the unit, and
      // a replacement is started by the running service itself, so it stays inside the unit. On
      // macOS a start from a terminal runs directly (with the terminal's access to your files).
      if (!process.env.MYPI_PIDFILE && process.platform === 'linux') {
        const { hasAutostart, startUnit } = await import('@mypi/remote');
        if (hasAutostart(context.id)) {
          const { daemonHealth } = await import('./daemon/client.js');
          const now = await daemonHealth(context);
          if (takeOver && now?.supervised) {
            await ipc(context.dirs.socket, '/daemon/replace', {
              command: [process.execPath, ...process.execArgv, process.argv[1]!],
            });
            return;
          }
          if (!takeOver && !now) {
            try {
              startUnit(context.id);
              return;
            } catch {
              /* no user service manager here: run it directly */
            }
          }
        }
      }
      const { runDaemon } = await import('./daemon/main.js');
      await import('./daemon/plugins.js');
      return runDaemon(context, {
        takeOver,
        restart: rest.includes('--restart'),
      });
    }
  }
  // A bare word that is not a command is almost always a typo, not a prompt for Pi.
  if (command && /^[a-z][a-z0-9-]*$/.test(command)) {
    const hint = suggest(args);
    throw new UserError(
      `Unknown command "${command}".${hint ? ` Did you mean \`${COMMAND} ${hint}\`?` : ''}`,
      `See \`${COMMAND} help\`. To send it to Pi as a prompt: \`${COMMAND} -- ${args.join(' ')}\``,
    );
  }
  const interactive = !args.some((a) => ['--mode', '-p', '--print'].includes(a));
  // The first time in a terminal: sign in to MyPi Cloud, or stay local.
  if (interactive) await firstRun(contexts);
  const context = await contexts.require();
  // In the terminal UI, say what to do when no model can be used yet (usually: /login).
  if (interactive) {
    const model = await modelStatus(context.dirs.agent);
    if (!model.ok) process.stderr.write(`${model.fix}\n`);
    const tools = piToolsNote(context.dirs.agent);
    if (tools) process.stderr.write(`${tools}\n`);
  }
  const socket = await ensureDaemon(context);
  process.exitCode = await launchPi(context, socket, args);
}
/**
 * A message as the terminal shows it: its lines, with no control character or hidden mark. A
 * message can hold a server's words, and those never steer the terminal (0.33).
 */
const printable = (text: string) =>
  text
    .split('\n')
    .map((line) => withoutHidden(line).trimEnd())
    .join('\n');
main(process.argv.slice(2)).catch((error) => {
  if (error instanceof UserError) {
    process.stderr.write(`${printable(`${error.message}${error.fix ? `\n${error.fix}` : ''}`)}\n`);
  } else process.stderr.write(`MyPi failed: ${printable(errorMessage(error))}\n`);
  process.exitCode = 1;
});
