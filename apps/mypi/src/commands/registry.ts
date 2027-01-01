/**
 * Every MyPi command in one table: help, `<command> --help`, typo suggestions and the generated
 * docs/user/commands.md all come from here. Lines: a marker (`*` short help, `-` internal, `/`
 * inside Pi, space otherwise), words (`a|b` for aliases), arguments, two spaces, a summary.
 * Indented lines starting with `--` are that command's flags.
 */
import { distance, SETTINGS, UserError } from '@mypi/shared';
import { COMMAND, VERSION } from '../version.js';

const TABLE = `
# Start
* [PROMPT]                      Start Pi with memory; every Pi option works
* status                        What MyPi knows and is doing, and what to do next
* try                           Find goals MyPi can measure in this repository and start a first run
    --pick N                    Start goal N without asking
    --sample                    Use a small sample project (made in ~/mypi-sample)
    --agent AGENT               Who does the work: pi, claude-code or codex (default: the first ready)
    --model REF                 The model, which names the agent: codex/MODEL, claude-code/MODEL or a Pi model
    --no-follow                 Start the run and return
    --fresh                     Measure the goals again, even if this commit was measured in the last hour
* doctor                        Check the install and show how to fix problems
* upgrade                       Install the newest MyPi (its signature and files are checked first)
    --check                     Only say whether a newer MyPi is out, and what changed
    --now                       Install without asking
    --from URL                  Read the release list from another address
* ui                            Open the browser view (Today, Work, Knowledge, Team, Help, Ask MyPi)
    --print                     Print the address instead of opening a browser
    --local                     Open it on this computer, even with remote use on (else the dashboard)
* help [all|GROUP]              This help; help all lists every command
# Other agents
* connect [claude-code|codex|all]  Use MyPi in Claude Code and Codex: tools, notes with each prompt, learning
    --remove                    Take MyPi out of them again (your notes stay)
    --dry-run                   Show what would change and change nothing
    --backfill                  Also learn from the 30 days before, without asking
    --no-backfill               Only learn from sessions from now on
* import [FOLDER]               Past sessions of Claude Code, Codex, Pi and OpenCode here, or in a folder: a draft first
  import status                 What the draft found and learned
  import start                  Learn from all of it, newest first, with no daily cap (daily learning goes first)
  import pause                  Stop learning for now
  import show                   What keeping would bring, by project, and the notes about you
  import keep                   Keep all of it: notes, and sessions for search in past sessions
    --project NAME              Only this project (give it again for more)
    --about                     Only the notes about you
  import drop                   Throw the draft away (what you kept stays)
  import forget ID              Take an import back: its notes, sessions and lines for search
- mcp-server                    Internal: MyPi's MCP server, started by Claude Code and Codex
- hook                          Internal: brings notes to each prompt, run by Claude Code and Codex
# Memory
* remember "TEXT"               Save a note: for the project you are in, or about you
    --global                    About you, in every project
    --project                   Only for this repository
    --team                      For your whole team: the handbook every team project recalls (--team=NAME picks a team)
    --type TYPE                 preference, convention, decision, lesson, fact or command
    --paths PATTERNS            Where it applies, like "tests/**,src/db/*.ts" (give it again to add more)
* recall "WORDS"                Search your notes
    --all                       Also search past conversations
  memory list                   Notes for this project and about you
    --everywhere                Notes from every project
    --all                       Include replaced and retired notes
    --usage                     Also show how often each was recalled, cited and acted on
  memory map                    Your memories by project and topic, with summaries
  memory organize               Group each project's notes into topics now (undo with memory undo)
* experts                       This project's experts: topics of your notes that come along when an agent works here
    --all                       Those of every project
  experts show NAME             All that an expert knows, with each note's source
  experts use NAME              Let an expert come along at the start of each session here
  experts set-aside NAME        Stop it coming along, at the start and by @NAME
  experts rename NAME "NEW"     Give it another name, and with it another @NAME
  memory show N                 One note with its source and its record: recalled, cited, acted on, confirmed
  memory edit N "TEXT"          Correct a note (the old text is kept as replaced)
  memory forget N               Delete a note (undo brings it back)
    --purge                     Also delete the undo copy
    --yes                       Do not ask
  memory private N              Keep a note to your own computers, never the team (removes it there if it was shared)
    --here                      Keep it on this computer only
  memory share N                Share a project note: one you kept, one that looked personal, or one your team does not have yet
  memory team-wide N            Move a note to your team's handbook, recalled in every team project
  memory wrong N                Mark a note wrong so it is no longer recalled (also for teammates' notes)
  memory ok N                   OK a teammate's note learned from research or the web, so agents recall it
  memory pin N                  Always recall this note
  memory unpin N                Recall it only when relevant again
  memory undo [ID]              Undo the last change, or the change with this id from memory journal
  memory journal                Recent changes, including automatic ones
  memory backups                Copies of this memory: daily, and before each upgrade that changed it
  memory restore NAME           Put a copy back (what is there now is kept in a copy first)
    --yes                       Do not ask
    --limit N                   How many changes to show
  memory pause                  Stop learning new notes (recall keeps working)
  memory resume                 Start learning again
  memory learn                  Learn from the latest session now
    --session ID                Learn from a specific session
  memory tidy                   Merge duplicate notes and drop weak ones (uses the model)
    --calls N                   At most N model calls
  memory eval                   Measure how well recall finds the right notes
    --build                     Create the test set first
    --full                      Also run each prompt through the whole recall (brief, notes, sessions)
    --calls N                   At most N model calls
    --replay                    Replay recent messages through recall as of when they were typed
    --days N                    With --replay: how many days back (default 14)
    --until ISO                 With --replay: when the period ends (default now), so two runs match
    --judge                     With --replay: ask your model which notes helped (verdicts are saved)
    --max N                     With --judge: at most N messages (default 100)
    --hook-brief start|prompt   With --replay: when Claude Code and Codex get the brief
    --learning                  Learn again from recent sessions and show what would be added (saves nothing)
    --sessions N                With --learning: how many recent sessions (default 10)
  memory install-search         Download the local search model (about 90 MB; better matching)
- memory settings               The same as settings
# Evidence
* evidence                      The evidence card of the work on this branch; posts it on the pull request where you said yes
    --print                     Print the card's markdown, as a pull request would show it (posts nothing)
    --run NAME                  The card of a run
    --session ID                The card of a session
  evidence choose ANSWER        Post this project's cards on pull requests: always, ask (each time) or never
  evidence repeat PR            Repeat a pull request's check on its base and head, in the sandbox, and add the result to its card
    --pairs N                   Pairs to measure a number with (default: as many as a run's end check, 3 to 8)
    --yes                       Run it without asking (the command and both commits are still shown)
# Research
* research setup [GOAL]         Agree on a goal and a metric with an agent; it starts the run
  research init [NAME]          Write a spec template to .mypi/research/NAME.md
  research run|start [NAME]     Start or resume a run in the background
    --agents N                  How many agents work at once
    --with AGENT                Who does the experiments: pi, claude-code or codex
    --model PROVIDER/MODEL      Or a model: claude-code/opus, codex/gpt-6.2-sol, a Pi model
    --checker AGENT             A second opinion on its changes: claude-code, codex, pi or provider/model; off for none
    --mode ask|auto|full        How much the run waits for you
    --lead                      Use a lead agent that plans the work
    --no-lead                   Run without a lead
    --host NAME                 Run commands on a machine added with research hosts add
    --fresh                     Start over instead of resuming
    --worktree-only             Use git worktrees without the sandbox
    --private                   Your team gets nothing of this run, and it may read all your notes
    --follow                    Keep printing progress
* research status|list [NAME]   All runs, or one run's agents and experiments
    --follow                    Keep printing progress
    --all                       Every experiment, not just the last 12
  research steer|tell NAME "NOTE"  Tell the team something; running agents see it after their current step
    --agent N                   Tell only agent N (the number in research status)
  research inbox [NAME]         Questions waiting for you
  research answer ID "TEXT"     Answer a question
    --default                   Accept its default
  research mode NAME MODE       ask, auto or full
  research agents NAME N        How many agents work at once
  research pause NAME           Pause after the current step
  research resume NAME          Continue a paused, stopped or failed run
  research confirm NAME         Check a finished result again: measure baseline and best alternately
    --pairs N                   How many more pairs (1 to 8, default 3)
  research stop NAME            Stop; agents get 2 minutes to submit
    --now                       Stop at once
  research log NAME             Timeline of the run
  research report NAME          The report (also written to disk)
  research pr NAME              Open a draft pull request from the result branch, with its evidence (needs gh). For a teammate's request it asks first
  research remove NAME          Delete the run's records (its branch and the record of what was tried stay)
    --yes                       Do not ask
  research ask "QUESTION"       A background investigation of the repo and the web with a cited report
    --private                   As for run
    --checker AGENT             As for run, but an investigation makes no change for it to read
    --follow                    Keep printing progress
  research hosts|machines       Machines that can run experiment commands over ssh
  research hosts add NAME TARGET  Add a machine (TARGET is user@host)
    --dir PATH                  Folder for runs on that machine
    --gpus LIST                 GPUs to use, one per agent (for example 0,1)
  research hosts test NAME      Check that a machine works
  research hosts remove NAME    Forget a machine
  research watch NAME           Measure a run spec's result again on a schedule; hear when it gets worse
    --every DURATION            How often, like 24h or 6h (at least 1h; default 24h)
    --at HH:MM                  Or once a day at this time
    --branch NAME               The branch to measure (default: the current one)
    --repo DIR                  The repository (default: the one you are in)
    --now                       Measure now
    --pause                     Stop measuring for now
    --resume                    Measure on schedule again
    --off                       Stop watching, and forget its measurements
    --fine                      It got worse on purpose: its new value becomes the good one
    --investigate               Start a run that finds which commit made it worse
  research watches              Every watch on this computer: state, good and last values, next time
- research worker               Internal: runs one research task
- research watch-worker         Internal: measures one watch once
# Cloud
* login [SERVER]                Sign in to MyPi Cloud, or to the server you name (opens the browser)
    --no-browser                Approve this computer with a code on another device
  logout                        Sign this computer out (your notes stay)
    --all                       Sign out on every computer
  cloud                         What syncs, what can't and why: your account, projects and this folder
  cloud on [NAME]               Sync this project to your private workspace, on all your computers (projects join on their own)
    --all                       Every project MyPi has notes for
  cloud off [NAME]              Stop syncing this project on all your computers, and delete its copy on the server
  cloud me ON|OFF               Notes about you and session summaries on your other computers (on by default)
  cloud link [NAME]             This folder is a project from your other computer (answers MyPi's question)
    --not                       It is not: keep it apart
# Remote use
* remote                        Use this computer from the dashboard: status, paired browsers, recent use
  remote on                     Turn it on for this memory (only ever here, at this computer)
    --view                      Viewing only: nothing can be changed or started from a browser
    --autostart                 Also start MyPi at login without asking (Linux, macOS)
    --no-autostart              Do not set up starting at login
    --sessions                  Also let paired browsers type into and start Pi sessions, without asking
    --no-sessions               Watching sessions only, without asking
  remote sessions [on|off]      Whether paired browsers may type into and start Pi sessions here (agents then run commands as you)
    --yes                       Do not ask
  remote off                    Turn it off and stop starting at login (paired browsers stay paired)
  remote pair [CODE]            Pair this computer's browser (opens it), or the device that shows CODE
    --no-browser                Print the address instead of opening it
  remote forget NAME|all        Forget a paired browser: it can no longer use this computer
# Team
* team join LINK                Join your team with an invite link (opens the browser)
    --no-browser                Create the account on another device and approve this computer with a code
  team login [SERVER]           The same as login
  team create NAME              Create a team (on servers where people create teams)
  team logout                   Sign this computer out (your notes stay)
    --all                       Sign out on every computer
  team status                   Your team, your projects and who is in them
* team share                    Share this repository's notes with your team (shows what goes first)
    --team NAME                 The team to share with (moves the repository out of your private workspace)
    --yes                       Do not ask
* team invite                   Make an invite link for this repository's team project
    --team NAME                 For the whole team instead: all its projects, and asking each other's MyPi
    --owner                     The person becomes an owner (can remove people)
    --days N                    How long the link works (default 7 for a team, 3 for one repository)
  team members                  Who is in this repository's team project
  team handbook                 Your team's handbook: notes recalled in every project the team shares
    --team NAME                 Another of your teams
  team handoff                  Hand your latest session here to teammates: goal, what was done, next step
    --to NAME                   One teammate (default: everyone in the project)
    --session ID                Another session than the latest
    --yes                       Do not ask
  team handoffs                 Work teammates handed to you in the last 30 days
  team runs                     Research results your teammates shared
  team experts "WORDS"          Who on the team knows about something (from their notes and runs)
  team review-repeats           Review remarks made more than once, read with your own gh; each can become a rule here
    --repo OWNER/NAME           The repository to read (default: this folder's origin)
    --days N                    How far back to read (default 90)
    --handbook [TEAM]           Make the rules in your team's handbook instead, for every repository
* board                         Your team's board: goals, who has each, and whether its check passed
    --all                       Also what is set aside, and what was done long ago
  board show N                  One goal: when it is done, and what happened
* board add "WHAT"              Put a goal on the board of the project you are in
    --check "COMMAND"           It is done when this command passes
    --look [NAME]               It is done when someone looks at it: you, or a teammate (default)
    --why "TEXT"                Why it is worth doing
    --for NAME                  Offer it to a teammate
    --take                      It is yours
* board take N                  Take a goal
    --run                       Let your MyPi try it: it shows the check, and asks first
    --model REF                 The model for that run: codex/MODEL, claude-code/MODEL or a Pi model
    --yes                       Do not ask
  board check N                 Check your goal now: its command, once, in a fresh copy of your last commit
  board hand N NAME             Hand your goal to a teammate; it is theirs once they take it
  board refuse N                Say no to a goal that is offered to you
  board free N                  Give your goal back
  board aside N                 Set a goal aside
  board back N                  Bring one back that was set aside
  board done N                  Say that your goal is done
  board again N                 Open a goal again that was done
  board good N                  You looked at it, and it is good
  board not-good N              You looked at it, and it is not there yet
  board delete N                Delete a goal for everyone
    --yes                       Do not ask
  board heads-up [on|off|status]  Hear when a teammate's agent changed the same file: names of files go to the team, for this project
* team ask NAME "QUESTION"      Ask a teammate's MyPi. It waits a minute for the answer, then leaves it to Today
    --project NAME              The project it is about (its name here, or its address)
    --team NAME                 Which team, when they are in two of yours
* team request NAME "WHAT"      Ask a teammate to get something done; they decide before anything starts
    --project NAME              The project it is about (its name here, or its address)
    --team NAME                 Which team, when they are in two of yours
  team threads                  Your open threads with teammates, and those with news
    --all                       Every thread
  team thread ID                One thread, with the draft or the plan your MyPi wrote for you
  team reply ID "TEXT"          Write in a thread: your answer, or more to your question
    --draft                     Send the draft as it is, instead of a text
  team start ID                 Start the work a teammate asked you for: it shows the plan, and asks first
  team decline ID ["WHY"]       Say "not now" to a request for work, with why if you like
  team agent                    Your MyPi: the page about you, whether it is on for a team, and who gets what
* team agent on|off             Turn your MyPi on or off for a team, so that teammates can ask it
    --team NAME                 Which team (default: your only one)
    --autostart                 Also start MyPi at login without asking (Linux, macOS)
    --no-autostart              Do not ask about starting at login
  team agent edit               Write the page about you, in your editor ($EDITOR)
    --file FILE                 Take the text from a file instead (- or a pipe: standard input)
  team agent draft              Start the page from a draft, written from your notes and recent sessions
  team agent use PROJECT people|team|ask|never  Who gets an answer from a project without you: its people, anyone in the team, nobody (ask), or not even a draft (never)
  team agent allow NAME         Let one teammate get more: private notes and session summaries of a project. It shows them first
    --project NAME              The project (its name or address)
    --about-me                  Notes about you too
    --team NAME                 Which team, for a project of your private workspace
    --yes                       Do not ask, after showing them
  team agent disallow NAME      Take that back
    --project NAME              The project
    --team NAME                 Which team, when the rule is in two
  team remove EMAIL             Remove someone from this repository's team project (owners)
    --notes                     Also delete the notes they shared
  team leave                    Leave this repository's team project (your notes stay here)
    --yes                       Do not ask
# Pi packages
* install SOURCE                Install a Pi package (npm:name, git:host/repo, a URL or a folder)
    -l                          Only for this project
  remove|uninstall SOURCE       Remove a package
  list|packages                 Installed packages
  update [SOURCE]               Update packages (MyPi updates Pi itself)
    --all                       Also refresh model lists
  config                        Choose which parts of installed packages load
  mcp ARGS                      MCP servers (Pi's mcp command)
  pi [ARGS]                     Pi's own command line, for example pi --help; alone, Pi without memory
# Settings
* settings [NAME [VALUE]]       Show or change MyPi settings (models, learning, alerts, browser)
  notify test                   Send a test alert to your desktop and phone
# Advanced
  setup                         Create or select a memory by name (the first mypi does this for you)
    --name NAME                 Memory name (default Personal)
    --path PATH                 Memory folder (default ~/MyPi/NAME)
    --cloud                     Sign in right away (for scripts; the first mypi asks otherwise)
    --local                     Stay local and never ask
    --server URL                With --cloud: the server to sign in to
  context [list]                Your memories (most people have one)
  context use NAME              Switch to another memory (or add --context NAME to any command)
  daemon stop                   Stop the background service (it starts again when needed)
  daemon restart                Restart the background service (waits while it is busy)
    --force                     Restart it even while it is busy
- daemon run                    Internal: the background service
- session host                  Internal: runs a Pi session started from a browser
    --id ID                     The session's id
    --file FILE                 Continue this session file
    --model MODEL               The model to use
    --approvals                 Ask before commands and file changes
# Inside Pi
/ /memory                       What was recalled for your last message, and fixes
/ /remember TEXT                Save a note now
/ /forget N                     Forget the Nth recalled note (or /forget words)
/ /research                     Research commands inside Pi (/research help)
/ /mypi                         Status
`;
export interface Flag {
  names: string[];
  arg: string;
  summary: string;
}
export interface CommandSpec {
  words: string[];
  aliases: string[][];
  args: string;
  summary: string;
  group: string;
  flags: Flag[];
  top: boolean;
  hidden: boolean;
  slash: boolean;
}
/** Flags every command accepts. */
export const GLOBAL_FLAGS = ['--json', '--help', '--context'];
function parse(): CommandSpec[] {
  const specs: CommandSpec[] = [];
  let group = '';
  for (const line of TABLE.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('# ')) {
      group = line.slice(2);
      continue;
    }
    const [usage = '', summary = ''] = line
      .slice(2)
      .trim()
      .split(/\s{2,}/);
    if (/^\s{4}-/.test(line)) {
      const tokens = usage.split(/\s+/);
      const names: string[] = [];
      while (tokens[0]?.startsWith('-')) names.push(tokens.shift()!.replace(/,$/, ''));
      specs.at(-1)!.flags.push({ names, arg: tokens.join(' '), summary });
      continue;
    }
    const tokens = usage.trim().split(/\s+/);
    const words: string[] = [];
    while (tokens.length && /^[a-z/][a-z0-9|/-]*$/.test(tokens[0]!)) words.push(tokens.shift()!);
    const variants = words.map((w) => w.split('|'));
    const main = variants.map((v) => v[0]!);
    const aliases = variants.flatMap((v, i) =>
      v.slice(1).map((alt) => main.map((m, j) => (j === i ? alt : m))),
    );
    specs.push({
      words: main,
      aliases,
      args: tokens.join(' '),
      summary,
      group,
      flags: [],
      top: line[0] === '*',
      hidden: line[0] === '-',
      slash: line[0] === '/',
    });
  }
  return specs;
}
export const COMMANDS = parse();
const names = (s: CommandSpec) => [s.words, ...s.aliases];
/** The command a list of arguments names (longest match), and the arguments after it. */
export function findCommand(args: string[]): { spec: CommandSpec; rest: string[] } | null {
  let best: { spec: CommandSpec; rest: string[] } | null = null;
  for (const spec of COMMANDS.filter((s) => !s.slash && s.words.length))
    for (const words of names(spec))
      if (words.every((w, i) => args[i] === w) && (!best || words.length > best.spec.words.length))
        best = { spec, rest: args.slice(words.length) };
  return best;
}
/** Whether commands begin with this word (`daemon`, `context`): their help says which. */
export const isGroup = (word: string): boolean =>
  COMMANDS.some(
    (s) => !s.hidden && !s.slash && names(s).some((n) => n.length > 1 && n[0] === word),
  );
/** What people type for a command of another name. Inside Pi, searching notes is `/memory search`. */
const OTHER_NAMES = new Map([
  ['search', 'recall'],
  ['memory search', 'recall'],
]);
/**
 * "Did you mean": the command that has another name here, a close spelling, or the same word under
 * another command (`forget` → `memory forget`).
 */
export function suggest(words: string[], prefix: string[] = []): string | null {
  const word = words[0] ?? '';
  const meant = OTHER_NAMES.get([...prefix, word].join(' '));
  if (meant) return usage(findCommand([meant])!.spec, '');
  const candidates = COMMANDS.filter(
    (s) => !s.hidden && !s.slash && s.words.length > prefix.length,
  ).flatMap(names);
  const scoped = candidates.filter((c) => prefix.every((p, i) => c[i] === p));
  const next = (c: string[]) => c[prefix.length]!;
  const close = scoped.filter((c) => distance(next(c), word) <= (word.length > 4 ? 2 : 1));
  // The same word in two groups: the team's first (`ask`), which a person types by itself; an import's last (`forget`),
  // which means a note far more often than an import.
  const rank = (c: string[]) => (c[0] === 'team' ? 0 : c[0] === 'import' ? 2 : 1);
  const elsewhere = (
    prefix.length ? [] : candidates.filter((c) => c.length > 1 && c[1] === word)
  ).sort((a, b) => rank(a) - rank(b));
  const hit =
    close.sort((a, b) => distance(next(a), word) - distance(next(b), word))[0] ?? elsewhere[0];
  return hit
    ? hit.slice(0, Math.max(prefix.length + 1, hit === elsewhere[0] ? 2 : 1)).join(' ')
    : null;
}
const usage = (s: CommandSpec, command: string) =>
  s.slash
    ? s.words.join(' ') + (s.args ? ` ${s.args}` : '')
    : [command, ...s.words, s.args].filter(Boolean).join(' ');
/** Plain-text help: short (the essentials), all, or one group or command word. */
export function renderHelp(scope: string, command: string, title: string): string {
  const groups = [...new Set(COMMANDS.map((s) => s.group))];
  const pick = (s: CommandSpec) =>
    !s.hidden &&
    (scope === 'all' ||
      (scope === 'short' ? s.top : s.group.toLowerCase() === scope || s.words[0] === scope));
  const lines: string[] = scope === 'short' || scope === 'all' ? [title, ''] : [];
  for (const group of groups) {
    const specs = COMMANDS.filter((s) => s.group === group && pick(s));
    if (!specs.length) continue;
    lines.push(`${group}:`);
    const width = Math.min(44, Math.max(...specs.map((s) => usage(s, command).length)) + 2);
    for (const s of specs) {
      const u = usage(s, command);
      lines.push(
        `  ${u.padEnd(width)}${u.length >= width ? '\n' + ' '.repeat(width + 2) : ''}${s.summary}`,
      );
      if (scope !== 'short')
        for (const f of s.flags)
          lines.push(
            `      ${[f.names.join(', '), f.arg]
              .filter(Boolean)
              .join(' ')
              .padEnd(width - 4)}${f.summary}`,
          );
    }
    lines.push('');
  }
  if (scope === 'short')
    lines.push(
      `More: ${command} help all · ${command} help team · ${command} help memory · ${command} help research · ${command} <command> --help`,
    );
  return lines.join('\n').trimEnd();
}
/** `mypi help [all|GROUP]`. */
export const helpText = (scope = 'short') =>
  renderHelp(
    scope,
    COMMAND,
    `MyPi ${VERSION}: One harness for the whole team: memory and autoresearch for you, and for everyone you work with.`,
  );
/** The error for an unknown subcommand, with a suggestion. */
export function unknown(group: string, sub: string) {
  const hint = suggest([sub], [group]);
  return new UserError(
    `Unknown ${group} command "${sub}".${hint ? ` Did you mean \`${COMMAND} ${hint}\`?` : ''}`,
    `See \`${COMMAND} help ${group}\`.`,
  );
}
/** Help for one command: usage, summary, flags. */
export function renderCommand(spec: CommandSpec, command: string): string {
  const flag = (f: Flag) => [f.names.join(', '), f.arg].filter(Boolean).join(' ');
  const width = Math.max(0, ...spec.flags.map((f) => flag(f).length)) + 2;
  return [
    usage(spec, command),
    `  ${spec.summary}`,
    ...spec.aliases.map((a) => `  Also: ${command} ${a.join(' ')}`),
    ...spec.flags.map((f) => `  ${flag(f).padEnd(width)}${f.summary}`),
  ].join('\n');
}
/** Throw for a subcommand that does not exist (before asking for anything else). */
export function requireKnown(group: string, sub: string) {
  if (!findCommand([group, sub])) throw unknown(group, sub);
}
/** docs/user/commands.md: every command, grouped, with flags (generated; do not edit by hand). */
export function renderMarkdown(command = 'mypi'): string {
  const out = [
    '# Commands',
    '',
    `<!-- Generated by \`pnpm docs:commands\` from apps/mypi/src/commands/registry.ts. Do not edit. -->`,
    '',
    `Every command also takes \`--json\` (where it prints data), \`--context NAME\` and \`--help\`.`,
  ];
  for (const group of [...new Set(COMMANDS.map((s) => s.group))]) {
    out.push('', `## ${group}`, '', '| Command | What it does |', '| --- | --- |');
    for (const s of COMMANDS.filter((c) => c.group === group && !c.hidden)) {
      const flags = s.flags.map(
        (f) =>
          `\`${[f.names.join(', '), f.arg].filter(Boolean).join(' ')}\` ${f.summary.toLowerCase()}`,
      );
      const also = s.aliases.map((a) => `\`${[command, ...a].join(' ')}\``);
      const extra = [...(also.length ? [`Also ${also.join(', ')}.`] : []), ...flags];
      out.push(
        `| \`${usage(s, command).replace(/\|/g, '\\|')}\` | ${s.summary}${extra.length ? `<br>${extra.join('<br>')}` : ''} |`,
      );
    }
  }
  out.push(
    '',
    '## Every setting',
    '',
    `Change one with \`${command} settings NAME VALUE\`; \`default\` resets it.`,
    '',
    '| Setting | Default | What it does |',
    '| --- | --- | --- |',
    ...SETTINGS.map(
      (x) =>
        `| \`${x.cli}\` | ${x.default === null ? '-' : x.default === true ? 'on' : x.default === false ? 'off' : String(x.default)} | ${x.summary} |`,
    ),
  );
  return `${out.join('\n')}\n`;
}
