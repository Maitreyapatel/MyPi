import { useEffect, useState } from 'react';
import { api } from './api.js';
import { host } from './host.js';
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
                {!a.installed
                  ? 'Not installed on this computer.'
                  : connected
                    ? `Connected: MyPi's tools, and your notes with each prompt.${a.lastHook ? ` Notes last added ${ago(a.lastHook.at)}.` : ''}`
                    : 'Not connected.'}
                {a.learning &&
                  ` Learning from its sessions: ${a.learned} of ${a.sessions} learned${a.backfill ? ', with the 30 days before' : ''}.`}
              </span>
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
    </div>
  );
}
