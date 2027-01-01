import { IMPORTED_SOURCES } from '../import/transcript.js';
import { claudeCodeSource } from './claude-code.js';
import { codexSource } from './codex.js';
import { piSource } from './pi.js';
import type { SessionSource, SourceAgent } from './types.js';

export const SOURCES: Record<SourceAgent, SessionSource> = {
  pi: piSource,
  'claude-code': claudeCodeSource,
  codex: codexSource,
  ...IMPORTED_SOURCES,
};
export { messageText } from './pi.js';
export { clean as cleanClaudeText, INJECTED as CLAUDE_INJECTED } from './claude-code.js';
export type {
  ParsedCall,
  ParsedLine,
  ParsedResult,
  SessionSource,
  SourceAgent,
  SourceEntry,
} from './types.js';
export { previewHistory, type HistoryPreview } from './preview.js';
