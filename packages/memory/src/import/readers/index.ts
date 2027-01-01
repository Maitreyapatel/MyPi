// The readers of conversations MyPi reads no other way (0.40): OpenCode's database and the ChatGPT and Claude.ai
// chat exports. Each says from a file's first bytes, or a database's tables, whether the file is its kind.
import type { ConversationReader } from '../conversation.js';
import { chatgptReader } from './chatgpt.js';
import { claudeAiReader } from './claude-ai.js';
import { opencodeReader } from './opencode.js';

export const READERS: ConversationReader[] = [opencodeReader, chatgptReader, claudeAiReader];
export { chatgptReader, claudeAiReader, opencodeReader };
export { opencodeData } from './opencode.js';
export { readJsonArray } from './json-array.js';
