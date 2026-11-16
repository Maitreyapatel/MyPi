import { expect, test } from 'vitest';
import type { QuestionView } from '@mypi/shared';
import { registerResearch } from '../../packages/extension/src/research.js';

const question = (id: number, options: string[] = []): QuestionView => ({
  id,
  task: 't1',
  taskName: 'speed',
  agent: 'a1',
  idea: null,
  askedBy: 'worker',
  kind: 'question',
  text: `Question ${id}?`,
  options,
  defaultAnswer: 'no',
  blocking: false,
  deadline: null,
  status: 'open',
  answer: null,
  answeredBy: null,
  answeredVia: null,
  created: Date.now(),
  answeredAt: null,
});

test('/research inbox answers in the TUI; a question answered elsewhere closes its dialog', async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const pi = {
    on: () => {},
    events: {
      on: (name: string, fn: (event: unknown) => void) => handlers.set(name, fn),
      emit: () => {},
    },
    registerCommand: (
      name: string,
      command: { handler: (args: string, ctx: unknown) => Promise<void> },
    ) => commands.set(name, command),
    registerTool: () => {},
    sendUserMessage: () => {},
  };
  const answers: unknown[] = [];
  const daemon = {
    call: async (path: string, body: Record<string, unknown>) => {
      if (path === '/research/questions')
        return { questions: [question(2), question(1, ['yes', 'no'])] };
      if (path === '/research/answer') return void answers.push(body);
      return { tasks: [] };
    },
  };
  registerResearch(
    pi as never,
    daemon as never,
    () => '/repo',
    () => {},
  );
  const notes: string[] = [];
  const ui = {
    notify: (text: string) => notes.push(text),
    setWidget: () => {},
    input: async () => undefined,
    select: (title: string, options: string[], opts: { signal?: AbortSignal }) => {
      if (title.includes('#1')) return Promise.resolve(options[0]); // pick "yes"
      // #2 stays open until another surface answers it.
      return new Promise<string | undefined>((resolve) => {
        opts.signal?.addEventListener('abort', () => resolve(undefined));
        setTimeout(
          () => handlers.get('mypi:daemon-event')!({ type: 'research.question.closed', id: 2 }),
          50,
        );
      });
    },
  };
  await commands.get('research')!.handler('inbox', { ui, hasUI: true });
  expect(answers).toEqual([{ question: 1, answer: 'yes', via: 'tui' }]);
  expect(notes).toContain('Answered #1.');
});
