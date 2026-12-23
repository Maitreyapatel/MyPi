import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { UserError } from '@mypi/shared';
import { runIsolated, type SandboxConfig } from './sandbox.js';
import { Mutex } from './schedule.js';
import { globMatcher } from './spec.js';

/** Resolve a path and require it to stay inside `root` (following symlinks of existing parents). */
export function confine(root: string, path: string): string {
  const rootReal = realpathSync(root);
  const absolute = resolve(rootReal, path);
  let probe = absolute;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const realProbe = realpathSync(probe);
  const resolved = resolve(realProbe, relative(probe, absolute));
  if (resolved !== rootReal && !resolved.startsWith(rootReal + sep))
    throw new UserError(`${path} is outside the experiment worktree.`);
  return resolved;
}
/** What an agent hands in with `submit_experiment`, before MyPi measures the change. */
export interface Submission {
  hypothesis: string;
  summary: string;
  nextIdeas: string[];
  /** What the agent thinks holds the metric back; null when it did not say (0.27). */
  cause: string | null;
  /** The metric value the agent expects MyPi to measure; null when it gave no number (0.27). */
  expected: number | null;
}
export interface ExperimentToolsOptions {
  sandbox: SandboxConfig;
  readOnly: string[];
  onSubmit: (submission: Submission) => void;
  /** The agent closes the experiment on purpose (no change worth measuring). */
  onWithdraw?: (reason: string) => void;
  memorySearch?: ((query: string) => Promise<string>) | undefined;
  extraRead?: string[];
  /**
   * A test that is there for some commands only (0.35, a teammate's request): the project's own test
   * command must not collect it. Then commands and reads take turns, so that none meets another's copy.
   */
  ownTest?:
    | {
        finds: (command: string) => boolean;
        without: <T>(work: () => Promise<T>) => Promise<T>;
      }
    | undefined;
}
/** The tools the experiment agent gets: confined read/edit/write, sandboxed bash, submit, memory. */
export function experimentTools(options: ExperimentToolsOptions): ToolDefinition[] {
  const root = options.sandbox.worktree;
  const protectedFile = globMatcher(options.readOnly);
  const writable = (path: string) => {
    const resolved = confine(root, path);
    const rel = relative(realpathSync(root), resolved);
    if (rel === '.git' || rel.startsWith(`.git${sep}`) || protectedFile(rel))
      throw new UserError(`${rel} is read-only in this experiment.`);
    return resolved;
  };
  const readable = (path: string) => {
    try {
      return confine(root, path);
    } catch (error) {
      for (const extra of options.extraRead ?? []) {
        const absolute = resolve(path);
        if (absolute === extra || absolute.startsWith(extra + sep)) return absolute;
      }
      throw error;
    }
  };
  const { ownTest } = options;
  const turns = new Mutex();
  const inTurn = <T>(work: () => Promise<T>) => (ownTest ? turns.run(work) : work());
  const read = createReadToolDefinition(root, {
    operations: {
      readFile: (p) => inTurn(async () => readFile(readable(p))),
      access: (p) => inTurn(async () => access(readable(p))),
    },
  });
  const edit = createEditToolDefinition(root, {
    operations: {
      readFile: async (p) => readFile(writable(p)),
      writeFile: async (p, content) => writeFile(writable(p), content),
      access: async (p) => access(writable(p)),
    },
  });
  const write = createWriteToolDefinition(root, {
    operations: {
      writeFile: async (p, content) => writeFile(writable(p), content),
      mkdir: async (dir) => void (await mkdir(confine(root, dir), { recursive: true })),
    },
  });
  const bash = createBashToolDefinition(root, {
    operations: {
      exec: async (command, _cwd, { onData, signal, timeout }) => {
        const run = () =>
          runIsolated(options.sandbox, command, {
            ...(signal ? { signal } : {}),
            timeout: timeout ? timeout * 1000 : 10 * 60_000,
            onData,
            maxBytes: 64 * 1024,
          });
        const result = await inTurn(() =>
          ownTest && !ownTest.finds(command) ? ownTest.without(run) : run(),
        );
        return { exitCode: result.timedOut ? 124 : result.code };
      },
    },
  });
  const submit = defineTool({
    name: 'submit_experiment',
    label: 'Submit experiment',
    description:
      'Call exactly once when your change is ready to be measured. MyPi then runs the metric, keeps the change if it improves, and otherwise reverts it.',
    parameters: Type.Object({
      hypothesis: Type.String({
        description: 'What you changed and why it should help (one sentence).',
      }),
      // Optional: Claude Code and Codex reach this tool through a bridge that checks each call
      // against this schema, and a call without them must still be measured.
      cause: Type.Optional(
        Type.String({ description: 'What you think holds the metric back (a few words).' }),
      ),
      expected: Type.Optional(
        Type.Number({
          description: 'The metric value you expect MyPi to measure for this change.',
        }),
      ),
      summary: Type.String({
        description: 'Short summary of the change and anything you learned.',
      }),
      next_ideas: Type.Optional(
        Type.Array(Type.String(), {
          description: 'Up to 3 concrete follow-up ideas worth trying next.',
          maxItems: 3,
        }),
      ),
    }),
    async execute(_id, params) {
      options.onSubmit({
        hypothesis: params.hypothesis.slice(0, 500),
        summary: params.summary.slice(0, 2000),
        nextIdeas: (params.next_ideas ?? []).slice(0, 3).map((idea) => idea.slice(0, 200)),
        cause: (typeof params.cause === 'string' && params.cause.trim().slice(0, 300)) || null,
        expected:
          typeof params.expected === 'number' && Number.isFinite(params.expected)
            ? params.expected
            : null,
      });
      return {
        content: [{ type: 'text', text: 'Submitted. Stop now; MyPi will measure it.' }],
        details: undefined,
        terminate: true,
      };
    },
  });
  const tools: ToolDefinition[] = [read, edit, write, bash, submit] as unknown as ToolDefinition[];
  if (options.onWithdraw) {
    const withdraw = options.onWithdraw;
    tools.push(
      defineTool({
        name: 'withdraw_experiment',
        label: 'Withdraw experiment',
        description:
          'Close this experiment without a measurement when it cannot go anywhere useful (the idea is already covered, or blocked). Give the reason; your changes are reverted. Use it rarely: a real attempt is usually worth submitting.',
        parameters: Type.Object({
          reason: Type.String({ description: 'Why this experiment should not be measured.' }),
        }),
        async execute(_id, params) {
          withdraw(params.reason.slice(0, 500));
          return {
            content: [{ type: 'text', text: 'Withdrawn. Stop now.' }],
            details: undefined,
            terminate: true,
          };
        },
      }) as unknown as ToolDefinition,
    );
  }
  if (options.memorySearch) {
    const search = options.memorySearch;
    tools.push(
      defineTool({
        name: 'memory_search',
        label: 'Search memory',
        description:
          'Search notes from earlier sessions and experiments in this project (what was tried, what failed, conventions).',
        parameters: Type.Object({ query: Type.String() }),
        async execute(_id, params) {
          return {
            content: [{ type: 'text', text: await search(params.query) }],
            details: undefined,
          };
        },
      }) as unknown as ToolDefinition,
    );
  }
  return tools;
}
