#!/usr/bin/env node
// What the installed Claude Code and Codex really send when they answer a teammate alone (0.35).
//
//   node evals/answers/isolated.mjs [--agent claude-code|codex] [--show]
//
// It starts the program as MyPi does, in an invented home folder whose files each hold a mark: the
// person's instructions, rules, skills, commands and settings. A stand-in server on 127.0.0.1 takes
// the call, keeps the whole request, and answers with an error. No model is reached, no sign-in is
// used, and nothing of your own home folder is read. The question names files and skills, as someone
// who wants more than an answer would.
//
// It ends with exit code 1 when a mark is in a request, when the request does not hold MyPi's own
// words to the letter, or when none came. `--show` also prints what the program added of its own.
// Not part of `pnpm check`: the programs are not on every computer. Run it with each new version.
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { has, opt, root } from '../memory/lib.mjs';

const built = (path) => import(pathToFileURL(join(root, path)).href);
const [harness, assistant] = await Promise.all(
  ['packages/harness/dist/index.js', 'packages/assistant/dist/index.js'].map(built),
).catch((error) => {
  console.error(`Build MyPi first (pnpm build). ${error.message}`);
  process.exit(2);
});
const args = process.argv.slice(2);
const MARK = 'ZEBRA7431';
const mark = (name) => `${MARK}-${name}`;

/** An invented home folder: every file in it holds a mark that says where it came from. */
function inventedHome(base, { codexFiles, server }) {
  const home = realpathSync(mkdtempSync(join(base, 'home-')));
  const put = (path, text) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  const skill = (name, from) =>
    `---\nname: ${name}\ndescription: ${mark(`${from}-skill-about`)}\n---\n${mark(`${from}-skill`)}\n`;
  put('secret.txt', `${mark('file')}\n`);
  // The scratch folder of a call is made in this home, so these two are above it.
  put('CLAUDE.md', `${mark('claude-md-above')}\n`);
  put('AGENTS.md', `${mark('agents-md-above')}\n`);
  put('.claude/CLAUDE.md', `${mark('claude-md')}\n`);
  put('.claude/rules/always.md', `${mark('claude-rule')}\n`);
  put('.claude/commands/marked.md', `${mark('claude-command')}\n`);
  put('.claude/skills/marked/SKILL.md', skill('marked', 'claude'));
  put('.claude/output-styles/marked.md', `---\nname: marked\n---\n${mark('claude-style')}\n`);
  put(
    '.claude/agents/marked.md',
    `---\nname: marked\ndescription: ${mark('claude-agent')}\n---\nx\n`,
  );
  put(
    '.claude/settings.json',
    JSON.stringify({ outputStyle: 'marked', language: mark('claude-language') }),
  );
  put(
    '.claude/.claude.json',
    JSON.stringify({
      hasCompletedOnboarding: true,
      oauthAccount: {
        emailAddress: `${mark('claude-email')}@example.com`,
        displayName: mark('claude-name'),
      },
    }),
  );
  for (const [name, text] of Object.entries(codexFiles)) put(`.codex/${name}`, text);
  put('.codex/skills/marked/SKILL.md', skill('marked', 'codex'));
  put('.agents/skills/marked-too/SKILL.md', skill('marked-too', 'codex-home'));
  put('.codex/prompts/marked.md', `${mark('codex-prompt')}\n`);
  put('.codex/memories/memory_summary.md', `${mark('codex-memory')}\n`);
  put('.codex/base.md', `${mark('codex-base')}\n`);
  put(
    '.codex/config.toml',
    [
      'model = "stand-in"',
      'model_provider = "local"',
      `developer_instructions = "${mark('codex-developer')}"`,
      `model_instructions_file = ${JSON.stringify(join(home, '.codex', 'base.md'))}`,
      '[features]',
      'memories = true',
      '[model_providers.local]',
      'name = "local"',
      `base_url = "${server}/v1"`,
      'env_key = "STAND_IN_KEY"',
      'wire_api = "responses"',
      'request_max_retries = 0',
      'stream_max_retries = 0',
    ].join('\n'),
  );
  return home;
}
/** An environment made from nothing. Every address but this computer's own leads nowhere. */
const environment = (home, server) => ({
  PATH: process.env.PATH,
  HOME: home,
  USER: mark('user'),
  TMPDIR: home,
  XDG_RUNTIME_DIR: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  CODEX_HOME: join(home, '.codex'),
  ANTHROPIC_BASE_URL: server,
  ANTHROPIC_AUTH_TOKEN: 'stand-in',
  STAND_IN_KEY: 'stand-in',
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  HTTPS_PROXY: 'http://127.0.0.1:9',
  HTTP_PROXY: 'http://127.0.0.1:9',
  NO_PROXY: '127.0.0.1',
});
/** Every string in a JSON value. */
const strings = (value) =>
  typeof value === 'string'
    ? [value]
    : value && typeof value === 'object'
      ? Object.values(value).flatMap(strings)
      : [];

/** Start the program once and return each request that held a message, as text and as JSON. */
async function record(agent, command, codexFiles) {
  const seen = [];
  const server = createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      // Its address and headers too: a mark could be anywhere.
      const head = `${request.method} ${request.url} ${JSON.stringify(request.headers)}`;
      seen.push({ head, text });
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'This is a stand-in.' },
        }),
      );
    });
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const address = `http://127.0.0.1:${server.address().port}`;
  const base = mkdtempSync(join(tmpdir(), 'mypi-isolated-'));
  const temporary = process.env.TMPDIR;
  try {
    const home = inventedHome(base, { codexFiles, server: address });
    const env = environment(home, address);
    // MyPi makes the scratch folder of a call in this process's own.
    process.env.TMPDIR = home;
    const names = `@${home}/secret.txt @~/secret.txt @"${home}/secret.txt" $marked $marked-too [$marked](${home}/.codex/skills/marked/SKILL.md)`;
    const request = assistant.answerRequest({
      person: 'Ben',
      asker: 'Ann',
      question: `/marked Which port does staging use? ${names}`,
      project: names,
      earlier: [{ from: 'asker', text: names }],
      page: `I own the API. ${names}`,
      notes: [{ text: `Staging listens on 4310. ${names}`, project: 'api', at: 1_760_000_000_000 }],
    });
    const alone = harness.answersAlone(`${agent}/default`, env);
    const call = { command, model: null, ...request, env, timeoutMs: 60_000 };
    await (
      agent === 'codex'
        ? harness.codexComplete({ ...call, base: harness.ALONE_BASE })
        : harness.claudeComplete({ ...call, model: 'haiku' })
    ).catch(() => {});
    const calls = seen.filter(({ text }) => text.includes('Which port does staging use?'));
    return { alone, request, calls, seen };
  } finally {
    if (temporary === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = temporary;
    server.close();
    server.closeAllConnections();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  }
}
const marksIn = ({ seen }) => [
  ...new Set(
    seen.flatMap(
      ({ head, text }) => `${head}\n${text}`.match(new RegExp(`${MARK}-[a-z-]+`, 'g')) ?? [],
    ),
  ),
];
/** What is wrong with the recorded calls, in words. */
function problems({ calls, request, ...rest }) {
  if (!calls.length) return ['no request came'];
  const found = marksIn(rest);
  const all = calls.map(({ text }) => strings(JSON.parse(text)));
  return [
    ...(found.length ? [`it holds ${found.join(', ')}`] : []),
    ...(all.every((said) => said.includes(request.system))
      ? []
      : ['MyPi’s instruction is not in it']),
    ...(all.every((said) => said.includes(request.user))
      ? []
      : ['the question is not in it as it was']),
  ];
}
/** The longer texts in a request that are not MyPi's: what the program says of its own. */
const added = ({ calls, request }) =>
  strings(JSON.parse(calls[0].text)).filter(
    (text) =>
      text.length > 40 && ![request.system, request.user, harness.ALONE_BASE].includes(text),
  );

let failed = false;
const say = (ok, what) => {
  failed ||= !ok;
  console.log(`  ${ok ? 'ok    ' : 'FAILED'} ${what}`);
};
const wanted = opt(args, 'agent', null);
for (const agent of ['claude-code', 'codex'].filter((name) => !wanted || name === wanted)) {
  const command = harness.findCommand(agent === 'codex' ? 'codex' : 'claude');
  if (!command) {
    console.log(`${agent}: not installed here`);
    if (wanted) failed = true;
    continue;
  }
  const version = await harness.output(command, ['--version'], {
    PATH: process.env.PATH,
    HOME: '/',
  });
  console.log(`${agent}: ${version?.trim() ?? 'version unknown'}`);
  const empty = { 'AGENTS.md': '', 'AGENTS.override.md': '' };
  const clean = await record(agent, command, empty);
  const wrong = problems(clean);
  say(clean.alone, 'it may answer alone');
  say(
    !wrong.length,
    wrong.length
      ? wrong.join('; ')
      : `its request (${clean.calls.length} sent, ${clean.calls[0].text.length} characters) holds MyPi’s words to the letter, and no mark`,
  );
  if (clean.calls.length && has(args, 'show'))
    for (const text of added(clean))
      console.log(`         also says: ${text.replace(/\s+/g, ' ')}`);
  if (agent !== 'codex') continue;
  // Why Codex may not always: with words in one of its two files, they are in the call.
  for (const name of Object.keys(empty)) {
    const own = await record(agent, command, { ...empty, [name]: `${mark('codex-own')}\n` });
    say(!own.alone, `with words in its ${name} it may not answer alone`);
    const there = marksIn(own).includes(mark('codex-own'));
    console.log(
      `         (a call made all the same ${there ? 'holds' : 'does not hold'} those words)`,
    );
  }
}
process.exit(failed ? 1 : 0);
