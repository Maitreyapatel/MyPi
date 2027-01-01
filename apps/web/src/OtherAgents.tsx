import { useEffect, useState } from 'react';
import { api } from './api.js';
import { host } from './host.js';
import { href } from './routes.js';
import { withCode } from './today/GetStarted.js';
import { toast } from './ui/Toast.js';
import { ago } from './util.js';

interface AgentRow {
  agent: 'claude-code' | 'codex';
  label: string;
  installed: string | null;
  mcp: boolean;
  hooks: boolean;
  learning: boolean;
  backfill: boolean;
  sessions: number;
  learned: number;
  lastHook: { at: number; text: string } | null;
  /** 0.23: its version, sign-in, whether MyPi can run it here, and the one fix if not. */
  version?: string | null;
  signedIn?: boolean | null;
  auth?: string | null;
  canRun?: boolean;
  why?: string | null;
}
/** Which agent does MyPi's own work: its runs, Ask MyPi, and learning (0.23). */
const USES: { key: 'researchModel' | 'chatModel' | 'model'; label: string }[] = [
  { key: 'researchModel', label: 'Runs use' },
  { key: 'chatModel', label: 'Ask MyPi answers with' },
  { key: 'model', label: 'Learning uses' },
];
type Uses = Partial<Record<(typeof USES)[number]['key'], string | null>>;
const agentPart = (ref: string | null | undefined) =>
  ref?.startsWith('claude-code/') ? 'claude-code' : ref?.startsWith('codex/') ? 'codex' : '';
/** Pickers for which agent does MyPi's own work: Pi (your Pi model), or a connected agent. */
export function AgentUses({ settings, save }: { settings: Uses; save: (patch: Uses) => void }) {
  const [agents, setAgents] = useState<AgentRow[]>([]);
  useEffect(
    () =>
      void api<{ agents: AgentRow[] }>('agents/status', {}).then(
        (r) => setAgents(r.agents.filter((a) => a.canRun)),
        () => {},
      ),
    [],
  );
  if (!agents.length) return null;
  return (
    <div className="agent-uses">
      {USES.map((use) => {
        const now = agentPart(settings[use.key]);
        return (
          <label className="setting" key={use.key}>
            <span>{use.label}</span>
            <select
              value={now}
              disabled={!host().canSet(use.key)}
              onChange={(e) =>
                save({ [use.key]: e.target.value ? `${e.target.value}/default` : null })
              }
            >
              <option value="">Pi</option>
              {agents.map((a) => (
                <option key={a.agent} value={a.agent}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <p className="muted small">
        Claude Code and Codex use your own sign-in to them. MyPi gives them only its own tools, so a
        run keeps its sandbox.
      </p>
    </div>
  );
}
interface Preview {
  sessions: number;
  calls: number;
  perDay: number;
  days: number | null;
}
const AFTER: Record<AgentRow['agent'], string> = {
  'claude-code': 'Start a new Claude Code session to use it.',
  codex: 'Start Codex and trust MyPi’s hooks when it says hooks need review.',
};
/** Claude Code and Codex: connect them to MyPi, and what MyPi has learned from their sessions. */
export function OtherAgents() {
  const [agents, setAgents] = useState<AgentRow[] | null>(null);
  const [preview, setPreview] = useState<Record<string, Preview>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const load = () =>
    api<{ agents: AgentRow[] }>('agents/status', {}).then(
      (r) => setAgents(r.agents),
      () => setAgents([]),
    );
  useEffect(() => void load(), []);
  const act = async (agent: AgentRow, what: () => Promise<unknown>, message: string) => {
    setBusy(agent.agent);
    try {
      await what();
      toast(message);
      await load();
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (!agents) return <p className="muted">Loading…</p>;
  return (
    <div className="other-agents">
      {agents.map((a) => {
        const connected = a.mcp && a.hooks;
        const p = preview[a.agent];
        return (
          <div className="setting agent" key={a.agent}>
            <span>
              <strong>{a.label}</strong>
              <span className="muted small">
                {a.version ? `${a.version} · ` : ''}
                {!a.installed
                  ? 'Not installed on this computer.'
                  : connected
                    ? `Connected: MyPi's tools, and your notes with each prompt.${a.lastHook ? ` Notes last added ${ago(a.lastHook.at)}.` : ''}`
                    : 'Not connected.'}
                {a.installed && a.signedIn === false ? ' Not signed in.' : ''}
                {a.installed && a.auth === 'api key' ? ' Uses an API key (billed by use).' : ''}
                {a.learning &&
                  ` Learning from its sessions: ${a.learned} of ${a.sessions} learned${a.backfill ? ', with the 30 days before' : ''}.`}
              </span>
              {a.installed && a.why && <span className="small warn-text">{withCode(a.why)}</span>}
              {p && (
                <span className="small">
                  {p.sessions
                    ? `${p.sessions} earlier session${p.sessions === 1 ? '' : 's'}: about ${p.calls} learning calls${p.days ? `, ${p.days} day${p.days === 1 ? '' : 's'} at ${p.perDay} a day` : ''}. Learning sends a condensed transcript to your learning model.`
                    : 'No earlier sessions from the 30 days before.'}
                </span>
              )}
            </span>
            <span className="actions" hidden={!host().can('agents/connect')}>
              {a.installed && (
                <button
                  className={connected ? '' : 'primary'}
                  disabled={busy === a.agent}
                  onClick={() =>
                    void act(
                      a,
                      () => api('agents/connect', { agent: a.agent, remove: connected }),
                      connected
                        ? `${a.label}: MyPi taken out. Your notes stay.`
                        : `${a.label} connected. ${AFTER[a.agent]}`,
                    )
                  }
                >
                  {connected ? 'Disconnect' : 'Connect'}
                </button>
              )}
              {a.learning && !a.backfill && !p && (
                <button
                  disabled={busy === a.agent}
                  onClick={() =>
                    void api<Preview>('sources/preview', { agent: a.agent }).then(
                      (r) => setPreview({ ...preview, [a.agent]: r }),
                      (e: Error) => toast(e.message),
                    )
                  }
                >
                  Learn from the 30 days before…
                </button>
              )}
              {p && p.sessions > 0 && !a.backfill && (
                <button
                  className="primary"
                  disabled={busy === a.agent}
                  onClick={() =>
                    void act(
                      a,
                      () => api('sources/backfill', { agent: a.agent, on: true }),
                      'Learning from them in the background.',
                    )
                  }
                >
                  Learn from them
                </button>
              )}
            </span>
          </div>
        );
      })}
      <p className="small muted">
        Sessions from before, of any age, from another computer, or from OpenCode, ChatGPT or
        Claude.ai: <a href={href({ page: 'import' })}>import them</a>. You see what MyPi would learn
        before anything joins your memory.
      </p>
    </div>
  );
}
