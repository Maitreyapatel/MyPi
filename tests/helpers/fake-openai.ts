import { createServer, type Server } from 'node:http';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export interface FakeRequest {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}
export type Reply = {
  text?: string;
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  /** Stream the text in these pieces instead of one chunk. */
  chunks?: string[];
  /** Wait before answering (to keep an agent busy). */
  delayMs?: number;
  /** Answer with an HTTP error instead (e.g. 429 with a message). */
  status?: number;
  error?: string;
};
export interface FakeOpenAI {
  url: string;
  requests: FakeRequest[];
  close(): Promise<void>;
}
export const messageText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part as { text?: string }).text ?? '').join('')
      : '';
/** A local OpenAI-compatible chat-completions server that streams scripted replies. */
export async function fakeOpenAI(
  reply: (request: FakeRequest, index: number) => Reply | Promise<Reply>,
): Promise<FakeOpenAI> {
  const requests: FakeRequest[] = [];
  const server: Server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}') as FakeRequest;
    requests.push(body);
    const answer = await reply(body, requests.length - 1);
    if (answer.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
    if (answer.status) {
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({ error: { message: answer.error ?? 'error', type: 'error' } }),
      );
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta: unknown, finish: string | null = null) =>
      res.write(
        `data: ${JSON.stringify({ id: 'f', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    if (answer.toolCalls?.length) {
      chunk({
        role: 'assistant',
        tool_calls: answer.toolCalls.map((call, index) => ({
          index,
          id: `call-${requests.length}-${index}`,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      });
      chunk({}, 'tool_calls');
    } else {
      for (const piece of answer.chunks ?? [answer.text ?? 'ok']) {
        chunk({ role: 'assistant', content: piece });
        if (answer.chunks) await new Promise((r) => setTimeout(r, 20));
      }
      chunk({}, 'stop');
    }
    res.write(
      `data: ${JSON.stringify({ id: 'f', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
/** Point a Pi agent dir at the fake server as its default model. */
export async function configureAgent(agentDir: string, url: string) {
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: url,
          api: 'openai-completions',
          apiKey: 'fixture-local-only',
          models: [
            {
              id: 'fixture',
              name: 'Fixture',
              reasoning: false,
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 8192,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, 'settings.json'),
    JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'fixture' }),
  );
}
