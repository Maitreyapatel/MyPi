import { expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import prettier from 'prettier';
import {
  COMMANDS,
  findCommand,
  GLOBAL_FLAGS,
  helpText,
  renderMarkdown,
  suggest,
} from '../../apps/mypi/src/commands/registry.js';
import { MYPI, ROOT, testEnv } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';

const src = (path: string) => readFile(join(ROOT, path), 'utf8');

test('docs/user/commands.md is generated from the registry (run pnpm docs:commands)', async () => {
  const file = join(ROOT, 'docs/user/commands.md');
  const options = (await prettier.resolveConfig(file)) ?? {};
  const expected = await prettier.format(renderMarkdown('mypi'), {
    ...options,
    parser: 'markdown',
  });
  expect(await readFile(file, 'utf8')).toBe(expected);
});

test("`mypi --help` starts with the README's pitch (0.32)", async () => {
  const pitch = /^\*\*(.+)\*\*$/m.exec(await src('README.md'))?.[1];
  expect(pitch).toBe(
    'One harness for the whole team: memory and autoresearch for you, and for everyone you work with.',
  );
  const first = helpText().split('\n')[0]!;
  expect(first.startsWith('MyPi ')).toBe(true);
  expect(first.endsWith(`: ${pitch}`)).toBe(true);
});

test('every command in the registry has a handler', async () => {
  const sources = {
    memory: await src('apps/mypi/src/commands/memory.ts'),
    research: await src('apps/mypi/src/commands/research.ts'),
    // `hook` and `mcp-server` are answered in main.ts, before the CLI loads.
    top: (await src('apps/mypi/src/index.ts')) + (await src('apps/mypi/src/main.ts')),
    pi: await src('apps/mypi/src/pi.ts'),
    agent: await src('packages/team/src/agent-cli.ts'),
  };
  for (const spec of COMMANDS.filter((s) => !s.slash && s.words.length)) {
    const [first, , third] = spec.words;
    for (const words of [spec.words, ...spec.aliases]) {
      const word = (first === 'memory' || first === 'research' ? words[1] : words[0])!;
      const where =
        first === 'memory'
          ? sources.memory
          : first === 'research'
            ? sources.research
            : `${sources.top}${sources.pi}`;
      expect(where.includes(`'${word}'`), `${words.join(' ')} has no handler`).toBe(true);
    }
    if (third) {
      // `research hosts add`, `team agent on` (0.35).
      const where = first === 'team' ? sources.agent : sources.research;
      expect(where.includes(`'${third}'`), `${spec.words.join(' ')}`).toBe(true);
    }
  }
});

/** `mypi …` commands written in the docs (inline code and shell blocks). */
async function documented(): Promise<{ file: string; command: string }[]> {
  const files = [
    'README.md',
    ...(await readdir(join(ROOT, 'docs/user'))).map((f) => `docs/user/${f}`),
  ];
  const found: { file: string; command: string }[] = [];
  for (const file of files.filter((f) => f.endsWith('.md') && !f.endsWith('commands.md'))) {
    const text = await src(file);
    const blocks = [...text.matchAll(/```(?:sh|bash)?\n([\s\S]*?)```/g)].flatMap((m) =>
      m[1]!.split('\n'),
    );
    const inline = [...text.replace(/```[\s\S]*?```/g, '').matchAll(/`(mypi(?: [^`]*)?)`/g)].map(
      (m) => m[1]!,
    );
    for (const line of [...blocks, ...inline]) {
      const command = line.replace(/#.*$/, '').trim();
      if (/^mypi( |$)/.test(command)) found.push({ file, command });
    }
  }
  return found;
}
test('every mypi command mentioned in README and docs/user exists, with real flags', async () => {
  const problems: string[] = [];
  for (const { file, command } of await documented()) {
    const tokens = command.split(/\s+/).slice(1);
    if (!tokens.length || /^[-"'@]/.test(tokens[0]!)) continue; // starting Pi with options or a prompt
    const found = findCommand(tokens);
    if (!found) {
      problems.push(`${file}: \`${command}\` is not a command`);
      continue;
    }
    if (found.spec.group === 'Pi packages' || found.spec.words.join(' ') === 'memory settings')
      continue;
    const allowed = new Set([...GLOBAL_FLAGS, ...found.spec.flags.flatMap((f) => f.names)]);
    for (const flag of found.rest.filter((t) => t.startsWith('-')))
      if (!allowed.has(flag.split('=')[0]!))
        problems.push(`${file}: \`${command}\` has no flag ${flag}`);
  }
  expect(problems).toEqual([]);
});

/** The `mypi …` commands named in the strings of the team client, each as a person would type it. */
async function named() {
  const folder = 'packages/team/src';
  const found: { file: string; command: string; quoted: boolean; value: boolean }[] = [];
  for (const file of (await readdir(join(ROOT, folder))).filter((f) => f.endsWith('.ts'))) {
    const text = (await src(`${folder}/${file}`))
      // Comments are for whoever reads the code. In a string, `//` stands only after `https:`.
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
      // The command's own name, as the person has it, and any other value.
      .replace(/\$\{(?:\w+\.)?(?:command|COMMAND|commandName\(\))\}/g, 'mypi')
      .replace(/\$\{[^{}]*\}/g, 'X')
      .replaceAll('\\`', '`');
    for (const m of text.matchAll(/(`?)\bmypi((?: [a-z][\w-]*)+)( X)?/g))
      found.push({ file, command: m[2]!.trim(), quoted: m[1] === '`', value: !!m[3] });
  }
  return found;
}
test('every mypi command named in a message of the team client exists', async () => {
  const problems: string[] = [];
  const commands = await named();
  // The names are really read: from a string, a template and a line that wraps them in backticks.
  expect(commands.length).toBeGreaterThan(60);
  for (const { file, command, quoted, value } of commands) {
    const words = command.split(' ');
    const known = findCommand(words);
    // `mypi team ${sub}`: the word that is missing here is a value of the code.
    if (!known && value && COMMANDS.some((s) => words.every((w, i) => s.words[i] === w))) continue;
    // `mypi cloud sync` is no command either: `cloud` takes no word after it.
    const extra = quoted && known && !known.spec.args && known.rest.length > 0;
    if (!known || extra) problems.push(`${file}: \`mypi ${command}\``);
  }
  expect(problems).toEqual([]);
});

/** How the program refuses these words, on a computer that has nothing of MyPi yet. */
async function refused(...args: string[]) {
  const dir = await tempDir('mypi-typo-');
  try {
    return await new Promise<{ code: number; stderr: string }>((resolve) =>
      execFile(MYPI, args, { env: testEnv(dir.path), timeout: 30_000 }, (error, _o, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stderr }),
      ),
    );
  } finally {
    await dir.cleanup();
  }
}
test('typos get a suggestion instead of starting Pi', async () => {
  expect(suggest(['stauts'])).toBe('status');
  expect(suggest(['forget', '42'])).toBe('memory forget');
  // A word of two groups: a teammate's MyPi is what a person asks, a run is asked by its name.
  expect(suggest(['ask', 'Ben', 'hello'])).toBe('team ask');
  expect(suggest(['reserch'])).toBe('research');
  expect(suggest(['frogtet'], ['memory'])).toBe(null);
  expect(suggest(['forgte'], ['memory'])).toBe('memory forget');
  expect(suggest(['stats'], ['research'])).toBe('research status');
  const result = await refused('stauts');
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('Did you mean `mypi status`?');
  expect(result.stderr).toContain('mypi -- stauts');
});
test('`memory search`, as it is called inside Pi, names the command that searches notes', async () => {
  const result = await refused('memory', 'search', 'port');
  expect(result.code).toBe(1);
  expect(result.stderr).toBe(
    'Unknown memory command "search". Did you mean `mypi recall "WORDS"`?\nSee `mypi help memory`.\n',
  );
  // `research` is only two letters away, but it is something else.
  expect(suggest(['search', 'port'])).toBe('recall "WORDS"');
  // A word that every object in JavaScript has is no command of another name.
  expect(suggest(['constructor'], ['memory'])).toBe(null);
});
