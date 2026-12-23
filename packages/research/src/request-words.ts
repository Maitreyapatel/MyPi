// What a teammate's request (0.35, STEP3 A9) says where its project's people read it: the title, the commit
// and the report under the evidence card. They know nothing of attempts, metrics or noise, and need not.
import { agentLine, redact, workTitle } from '@mypi/shared';
import type { TaskRecord } from './store.js';

/** Said in place of what an agent wrote, when that told something only the agents may know. */
export const UNSAID = 'A change for the goal.';
/** The title for work a teammate asked for: as its plan had it when its person pressed Start. */
export const requestTitle = (task: Pick<TaskRecord, 'goal' | 'pull'>) =>
  task.pull?.title || workTitle(agentLine(task.goal));

/** Lines of at most so many characters, broken between words only. */
function wrapped(text: string, most: number): string {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= most)
      lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.join('\n');
}
/**
 * The commit of a kept change: the title, then what the agent said of it, whole. A code host reads a commit
 * too: `#12` in one closes that issue once it is merged, and `@name` calls somebody.
 */
export function requestCommit(task: Pick<TaskRecord, 'goal' | 'pull'>, said: string): string {
  const body = redact(agentLine(said))
    .replace(/#(?=\d)/g, 'no. ')
    .replace(/@(?=\w)/g, '');
  const title = requestTitle(task);
  return body && body !== UNSAID ? `${title}\n\n${wrapped(body, 72)}` : title;
}
