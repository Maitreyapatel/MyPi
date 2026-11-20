// The coding agents a session can run in (0.23), named for the page. Kept here, not imported: the
// cloud dashboard vendors these pages, which may take only types from @mypi/shared.
import type { SessionAgent, SessionCan, SessionView } from '@mypi/shared';

export const AGENT_NAME: Record<SessionAgent, string> = {
  pi: 'Pi',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};
export const agentOf = (s: Pick<SessionView, 'agent'>): SessionAgent => s.agent ?? 'pi';
/** What a page may do with a session: all a Pi session offers, unless it says otherwise. */
export const canOf = (s: Pick<SessionView, 'can'>): SessionCan =>
  s.can ?? { send: true, steer: true, stop: true, approvals: true, continue: true };
