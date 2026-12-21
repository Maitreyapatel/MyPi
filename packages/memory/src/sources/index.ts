import type { Agent } from '@mypi/shared';
import { claudeCodeSource } from './claude-code.js';
import { codexSource } from './codex.js';
import { piSource } from './pi.js';
import type { SessionSource } from './types.js';

export const SOURCES: Record<Agent, SessionSource> = {
  pi: piSource,
  'claude-code': claudeCodeSource,
  codex: codexSource,
};
export { messageText } from './pi.js';
export { clean as cleanClaudeText, INJECTED as CLAUDE_INJECTED } from './claude-code.js';
export type { ParsedCall, ParsedLine, ParsedResult, SessionSource, SourceEntry } from './types.js';
export { previewHistory, type HistoryPreview } from './preview.js';
