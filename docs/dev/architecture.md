# Architecture

```
             ┌──────────────────────── your terminal ─────────────────────────┐
  mypi ───►  │  pi (upstream 1.3.0, unforked; your ~/.pi/agent and packages)   │
             │   └─ @mypi/extension: recall via `context`, renderer, status,  │
             │      /memory /remember /forget /research /mypi, 5 tools         │
             └───────────────┬─────────────────────────────────────────────────┘
  claude / codex ─► mypi hook <agent> (each prompt, Stop) · mypi mcp-server (stdio MCP tools)
  MyPi runs them too (@mypi/harness): session host · research lanes · chats · mcp-relay → tool bridge
                             │ HTTP/JSON over a unix socket (0600, in a private folder)
             ┌───────────────▼──────── mypi daemon (one per context) ─────────┐
             │  @mypi/memory: notes, episodes, archive, search, extract, tidy  │
             │  jobs: index sessions · learn when idle · embed · daily backup  │
             │  research: routes, watchdog, event pump → SSE / Pi / notifiers  │
             │  watches: a due one → `research watch-worker` (one at a time)   │
             │  web: 127.0.0.1 UI (@mypi/web), ticket → cookie + CSRF          │
             │  assistant: chats (Ask MyPi, lead, setup) · home · summary      │
             │  team: guard → outbox → push/pull with a sync server (optional) │
             └───────────────┬─────────────────────────────────────────────────┘
                             │
   <vault>/mypi.sqlite   sessions: <ctx>/sessions (Pi) · ~/.claude/projects · ~/.codex/sessions
                         <ctx>/v5/{research,worktrees,backups,hooks.log}
          ▲
          │ events · agents · notes · questions · ideas · findings (the research bus)
   ┌──────┴──────────────── coordinator (one detached process per run) ────────────────┐
   │ lanes: an agent per experiment (Pi SDK, or Claude Code / Codex through the harness) │
   │        → verify → measure → CAS onto the result branch                              │
   │ planner: ideas, owner answers, failure streaks · lead: short wakes · pacing         │
   │ commands run in bubblewrap here, or on an SSH host (rsync there and back)           │
   └─────────────────────────────────────────────────────────────────────────────────────┘
```

## Packages

| Package              | Role                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`    | Paths (including the shared Pi folder), socket client, streaming JSONL reader, agents, redaction, DTO types, the settings table, `UserError`                                                                                                                                                                                                                                                |
| `packages/memory`    | SQLite schema, notes with journal/undo, session sources (Pi, Claude Code, Codex), indexer, hybrid retrieval, windowed learning, tidy, topics and summaries                                                                                                                                                                                                                                  |
| `packages/mcp`       | `mypi hook` (recall on each prompt in other agents) and `mypi mcp-server` (a hand-written stdio MCP server and its tools)                                                                                                                                                                                                                                                                   |
| `packages/harness`   | Claude Code and Codex for MyPi (0.23): detect, models, drivers, the tool bridge and relay, one-shot answers, research agents, chats ([ADR 0005](../adr/0005-other-agents-run-mypis-work.md))                                                                                                                                                                                                |
| `packages/research`  | Spec, git (CAS), sandbox, hosts, tools, Pi SDK agent, metric and rigor, coordinator, lanes, planner, lead, playbook, the setup prompt, the goal finder (`goals.ts`, `goal-scripts.ts`) and the sample (`sample.ts`)                                                                                                                                                                         |
| `packages/assistant` | Browser chats run in the daemon: tools, chart sources, undoable actions, lead and setup chats                                                                                                                                                                                                                                                                                               |
| `packages/extension` | Loaded by Pi via `--extension`; talks only to the daemon socket                                                                                                                                                                                                                                                                                                                             |
| `packages/team`      | Team client: sign-in, token storage, the sharing guard, sync (outbox, push, pull, apply), team research, views, `mypi team`                                                                                                                                                                                                                                                                 |
| `packages/protocol`  | The contract with sync servers: wire types, limits, the field table, the secret scanner, version constants, the merge rules, the scenario table                                                                                                                                                                                                                                             |
| `apps/mypi`          | CLI (one command table, and `mypi try` in `commands/try.ts`), Pi pass-through, launcher, daemon (routes, jobs, watchdog, notifier, home, web server)                                                                                                                                                                                                                                        |
| `apps/web`           | React UI: shell (a rail on the left, a bar along the bottom of a phone), Ask rail, Today, the first-run page (`#/start`), the board of a team and a goal's page, Work (runs and sessions, and this computer's watches), project pages, a run's page, a watch's page, Knowledge (with the team handbook), People (a teammate, a thread, Your MyPi), Team, Settings, Help (bundled user docs) |

There is no server in this repository. The one server (MyPi Cloud, and MyPi Team for one's own machine) follows
`packages/protocol`. Its code is in [MyPi-team](https://github.com/Maitreyapatel/MyPi-team). See
[ADR 0001](../adr/0001-open-client-closed-platform.md) and [ADR 0014](../adr/0014-server-source-is-public.md).

**Signing in and private workspaces** (`packages/team/src/cloud.ts`, `everywhere.ts`,
`workspaces.ts`, `me.ts`; [ADR 0004](../adr/0004-me-circle.md)). A memory links to one server
(`team.json`). On a server that gives each account a private workspace, a project is added there
the first time any work happens in it. `Memory.workIn` is called by Pi sessions, the hooks for
Claude Code and Codex, research runs and `remember`; `Memory.onWork` joins the project. Its earlier
project notes are sent (`adopt`, `sweep`), and `cantJoin` says why a project can't. Projects are
known by a key (`keyKind` in `packages/protocol`): the git remote, the first commit, a folder id,
or the home folder. Notes about you, notes kept from a team and session summaries go to the
account's own `me:` project (`me.ts`), never to a team. The guard lets notes that look personal
into the private workspace and keeps them from teams; a note its person keeps goes to neither.
`team share --team` moves a private
project into a team (`moveToTeam`).

**Whether a team gets a note** has one answer, `TeamSync.goes` (0.35.7). A note the team has goes on
syncing. Any other needs a reason from the time since this computer knows that the team has the
project (`teamSince`: a number of the journal, and which team, server and account it was): its person
shared it by itself, or read it on the list of `team share` and said yes; or it was written there
since; or it is new words of such a note. The reasons are read from the journal, so an undo, a
sign-out or another project in between change nothing, and each sync asks for what is missing
(`sweepTeams`). What the journal could not say later is written down when it is known: `passed`,
`left` (`Items.noted`), and `waits` for a note that was learned from a session before that time, or
with words that only a waiting note has (`waitsHere` in extract.ts). What was said of a note counts
for its later words, never for those that were there already. A note out of use stays here in any case,
and where a note that the team has was corrected twice, its record names the words that went
(`nextThere`). Changes while nobody is signed in wait in the outbox (`Items.unheard`). The list is
binding: the call that shares names what was shown (`print`), only those notes go at once, and
`LIST_CHANGED` sends the new list instead. On the server a project that moves or merges into a team
leaves notes out of use behind (`leaveBehind`), for every client, and tells their person's other
computers first what each said last. `tests/team/what-a-team-gets*.test.ts` hold both
halves: what must stay, and what must still arrive. The cloud address is one constant
(`packages/shared/src/cloud.ts`); `MYPI_CLOUD_URL` overrides it, and tests set it to nothing.
The first-run question lives in `apps/mypi/src/first-run.ts` and is asked only at a terminal.

**`mypi cloud off`** (0.35.8, `packages/team/src/switched-off.ts`; the contract is `switches.ts` in
`packages/protocol`). The server holds the last word about each project that a person switched off, or on
again: a fingerprint, the word, and when it was said. The newest word counts. Off, the server deletes its
copy, and makes no such project in their private workspace, for an older MyPi neither. Each computer writes
down what was said there or heard (`cloudWords`), and tells the server before anything else goes (`settle`).
Before "off" is told, it reads all that the server has of the project (`readFirst`): that may be nowhere else.
The word says up to where it has read (`seen`), and the server deletes nothing newer (code `not-read`).

A project may be _the same_ under several names: merged into this one, a folder that became this
repository, the repository before it had an address. A word about one counts for all, and is told for the
others as one that only holds: it deletes nothing. Or it is only _alike_, another project that stood in
this folder: then it does not join by itself, on this computer alone. What was written while it was off
stays there when somebody else brings the project (`stayHere`), and goes with `cloud on` (`goesAgain`).

On again, each computer brings what it has, in any order. **Of each part of a note the newer one counts**
(`parts.ts` in `packages/protocol`, `came-back.ts`): its words, its type, its state with what replaced it, its
paths. So each change of a note in a private workspace says how long ago its parts were changed (`ages`), and
the server keeps those times. What an older MyPi brings has none: it takes the place of nothing. Projects that
nobody ever switched are merged as before: `tests/team/never-switched.test.ts`.

**Your MyPi** (0.35, `packages/team/src/agent.ts`, `agent-routes.ts`, `agent-cli.ts`). The page about
a person and the rules for what their MyPi may use live in the table `agent_records`, the truth on
that computer. `writeAgent` gives each change an `at` later than every one before it. They travel as
whole records of kind `agent` through the person's `me:` project: the newest `at` wins in `mergeOp`
on the server and in `applyAgent` here, deleted rules too, and `sweepAgent` settles both ways with
each sync. Since the newest wins, a record dated more than a day ahead counts as none (`AGENT_AHEAD`,
judged by this clock or the server's time on the records, whichever is later). One written here while
this clock was ahead holds (`here`), waits in the outbox, and is dated anew once the clock is right;
`unsentProblem` says so. A rule that opens more and came from another computer is on Today once
(`openedElsewhere`), at this computer only: `TodayItem.here` keeps it from a paired browser. `useOf` and `rulesFor` read the rules, and take a value they do not know as "no".

**Experts on all your computers** (0.39, ADR 0016, `packages/team/src/experts-sync.ts`). One made here gets a
uid when it may first travel, and goes to the `me:` project as a record of kind `expert`, only where the server
offers `experts`. Its two parts each have a time: what this computer wrote (`experts.written`) and what its person
chose (`experts.chosen`); `mergeExpert` on the server and `applyExpertRecord` here keep the newer one of each.
At the same time the part whose fields sort later counts (`laterPart`, the same in protocol and memory), and such a
part is sent too. A choice counts from when it was made here (`choiceAt`), not from the next sync.
`sweepExperts` takes in what came, and queues what changed. One whose topic rests on a note kept here, or whose
words look like a secret, stays here (`keptHere`), and leaves the server if it went. So does one whose topic's
name, own name or `@name` has words of a note kept here in its project (`namedFromKept`, the rule of topic
names). One from another computer lives in `expert_records` (`packages/memory/src/expert-records.ts`):
`listExperts` gives it a number below zero, finds its notes by uid, and gives agents its summary only while each
note it was read from (`read`, uid and the hash of its words) is here and may be read. `named` says whether its
topic's name may be read, `lost` that its topic went. One plan gives each `@name` (`placedExperts`): one in use
first, then one on all your computers before one here only, then by rank and the record's uid, so every computer
gives the same `@name` to the same expert. A record taken back keeps no words (`data = '{}'`).
**`opens` says which private notes and summaries a "who gets more" rule opens. It is part of the
privacy boundary:** its table of `share` and `privateTo` is held by `tests/team/agent-opens.test.ts`.
`sharedBy` gives the shared notes that go with them. `printOf` stands for every rule here
(`rulesPrint`): a server lets a computer answer only when it fits the person's records there, and it
never does while there is a rule of a kind this MyPi does not know. The first draft of the page is
`apps/mypi/src/daemon/agent-draft.ts`.

**Answers to teammates** (0.35, STEP3 A2 to A4). Code picks what a model may read before it reads
anything. The path is short, to be checked in one sitting:

1. `packages/team/src/answer-sources.ts` lists the notes and summaries (`answerSources` for an answer
   that goes by itself, `draftSources` for a draft). Both start empty and only add.
2. `only` in `retrieveItems` and `retrieveSummaries` searches inside that list, within the queries. An
   answer gets the nearest 12 with no floor: a colleague's words are seldom those of the note. The
   newest shared ones fill the places left, since without the search model only shared words find one.
   What a "who gets more" rule opened is private, so it needs a floor (`notesAbout`): near enough in
   meaning, or two words of the question. It never fills a place.
3. `packages/assistant/src/answer-request.ts` makes the whole request from the question, the names,
   the project the thread is about (`mayName` says whether its name may be there), the page, those
   notes and the thread's last 6 messages. The user text is JSON with `@`, `$` and
   `<` escaped: Claude Code would add the file behind an `@/path`, and Codex the skill behind a `$name`.
4. `composeAnswer` (`apps/mypi/src/daemon/answer.ts`) makes one call with no tools, then holds the
   answer against a list of named checks. When one fails, the question goes to its person, and the
   reason stays on that computer. So does half an answer (`"covered": "partly"`): sent, it would close
   the question, and its person would never hear that the rest is open. The model says `why` first, which
   is read by nobody. Each call is counted before it is made, three a day for each answer that may go.

Codex adds `AGENTS.md` of its own folder to every call, so `answersAlone` (`packages/harness`) lets it
answer only while that file and `AGENTS.override.md` are missing or empty. A draft
(`answer-draft.ts`) runs through `readSession`: `note_search` in its own list, and `read`, `grep`,
`find` and `ls` over a copy of the committed files (`packages/research/src/reading.ts`). It is never
logged or stored there. `tests/team/answer-sources.test.ts` holds the lists against a table for every
note that can exist. `evals/answers` has the test set, and the tool that records what the installed
Claude Code and Codex send.

**Threads with teammates** (0.35, STEP3 A5 to A7). The server's copy is the truth; `Threads`
(`packages/team/src/threads.ts`) pulls it on the live event `thread`, after each sync and on reconnect.
What a person or their MyPi writes is a row of `thread_outbox` first, with an id made here, and is
sent until the server answers. A refusal that will not pass is told to its writer and removed.

- `Answering` (`apps/mypi/src/daemon/answering.ts`) takes up the questions that wait: claim, read,
  `composeAnswer`, then the answer, or the claim again and the thread moved to `passed`.
- **Drafts have a lane of their own.** The thread is passed on before its draft is begun, and a slow
  draft holds up no other question: else an asker could tell from the time that there is one. The
  server sees the same calls for every question that is passed on.
- **An answer that went by itself gets a second look,** for its person only (A3b,
  `apps/mypi/src/daemon/second-look.ts`): one call with the question, that answer, and the notes near the
  question that the answer could not have. What it finds is a draft (`kind = 'look'` in `thread_drafts`),
  until anyone writes in the thread. **That there is one says that there is a private note,** so nothing
  that the asker, the server or a log gets by itself may differ by it. Every answer is given one in the step
  that queues it; it is taken in the lane of drafts once the server has the answer, calls nothing there, and
  counts for no limit of answers. A browser the person paired reads it as any draft, when it asks: that
  passes the server and is not kept there (ADR 0002). Its event (`here: true`) goes neither to that browser,
  since the server could tell from its time, nor to the stream Pi reads.
- **A draft is in one table and one route.** `drafts.ts` is all that reads `thread_drafts`; only
  `threads/get` (and the state in `threads/list`) goes to it. Agents get `threads/read`, whose view
  never looks there, and every other thread route refuses a call that names an agent.
- An answer and its row in `agent_answers` are queued in one transaction, which reads the day's
  limits again.

**Requests for work** (0.35, STEP3 A9). `Requests` (`apps/mypi/src/daemon/requests.ts`) turns a request
into a plan, and a plan into a run of the one engine there is.

- `composePlan` (`work-plan.ts`) reads a copy of the last fetched default branch. The model has the same
  tools as for a draft and `submit_plan`; nothing it says runs before MyPi has checked its form.
- **A plan is a row of `thread_drafts`** (`kind = 'plan'`). Its print covers each field, the last message of
  the asker and the person's standards. `threads/start` needs the print they read, and the server to take
  the move to `working`, before a run exists. `start`, `decline` and changes of a plan are `never` for a
  paired browser; agents have no way to them.
- `workSpec` (`packages/research/src/request.ts`) writes the spec by code. It is read again and must be equal
  field by field, so no text of a plan becomes a heading or a second command.
- `tasks.request` and `tasks.base` hold the thread and the commit. Such a run takes no files of the
  person's checkout, recalls only notes the team has, and shares no earlier try.
- **The request's own test and the project's tests never meet.** A test command may collect every test there
  is, dot folders too. So the spec's check runs `withoutOwnTest` (`lanes.ts`), at Start, before the first
  attempt and in each one, and so do the agent's commands that do not name the test. The run's own copy puts
  it back, or the next reset of the lane does.
- **What is committed never leads out of a copy.** `inside.ts` is the one way MyPi writes, copies, deletes and
  reads in a folder that others wrote in: each folder on the way is opened by itself, and no link is followed.
  The sandbox follows links the person made in their folder (`linksOf`, `topLinks`): none that git tracks, and
  none for a request (`foreign`).
  `neverOpened` (`sandbox.ts`) has the places no link opens. Every git call goes through `git.ts`, which lets a
  repository name no program; in a request's copy the person's filters are off too (`holdForeign`).
- `refusedCall` (`refused.ts`) tells a runner that does not know an option from the project's own program,
  where a new option may be the work.
- **The condition and the standards are `directions.json` in the run's folder,** apart from the board. What
  an agent writes is replaced when it says them again, and a change that copies them is rejected
  (`directions.ts`).
- The thread follows the run's state in the store, not its events, so it is right after a restart.
- `chooseChecker` (`second-opinion.ts`) takes who reads the result besides the check: only one that can run and was
  not refused at its last call, and never the model that does the work. The plan names it before Start.
- **One function opens a pull request,** `openPullRequest` (`packages/research/src/pull-request.ts`): for
  `mypi research pr` with the person's terminal, and for `research/pr` in the background service
  (`pull-requests.ts`, class `never`). The service pushes the very commit the end check measured, as
  `COMMIT:refs/heads/BRANCH`, so nothing git is set up to do can force it. A request's goes into its own
  project by name (`--repo`, `--base`), and nothing is pushed when git would push to another address. `tasks.pull` keeps the address, or why there is
  none.
- `request-words.ts` makes what the project's people read: the title, the commit and the report under the card.
  Nothing of a run is in them. No model reviews the check of a request or writes its lessons.
- `threads/start` keeps the person's tick with the run, with the asker's last message. `Requests.propose`
  opens by it once, and only what the check and the second opinion confirmed. The thread then gets one
  message `via: 'mypi'` with the address, which moves it to `proposed`. When the server refuses it, `told`
  is undone, `tasks.pull.unheard` says why, and it goes again later or once the switch is on, never at once.

`tests/app/requests-hostile.test.ts` records every program that starts while hostile requests come in.
`tests/app/pull-requests.test.ts` reads what the stand-in `git` and `gh` (`tests/helpers/fake-hub.ts`) got,
and looks there for a word of each thing that stays with the person.

**The pages of people** (0.35, STEP3 A8) are in `apps/web/src/people`. `model.ts` and `parts.tsx` take
everything as props, so MyPi Cloud can draw the same from its own data. `typed.ts` keeps what a person
typed until it was sent, in the tab's memory only: a draft may hold private notes, so no word of one
is written to a browser's storage. `team/person` gives a teammate's page from what is here already.
Ask MyPi's `ask_teammate` only proposes a question (`packages/assistant/src/tools-team.ts`): the
person's click calls `threads/ask`. `apps/mypi/src/model-health.ts` remembers that a model's last call
was refused for its sign-in or its name, by kind and time, for doctor, Settings and Your MyPi.
`tests/helpers/people-pages.ts` has every state of these pages. `tests/e2e/people-wide.test.ts` and
`tests/e2e/people-phone.test.ts` open them.

`tests/helpers/fake-threads.ts` is the stand-in server's half, with the rules of the real one.
`tests/app/answering.test.ts` compares all that the asker, the server and both logs hold after a pass,
with and without a draft, and after an answer, with and without a second look.
`tests/app/agent-tools.test.ts` holds the list of what an agent can do.

**What a team may have of a note** (0.34.2). Two places decide, and nothing else does:

- `Items.keep` (`packages/memory/src/items.ts`) is the one function that keeps a note or shares it.
  It holds for the note's line: what it replaced and what replaces it. A person's act is journaled as
  `private`, `here` or `share`; what follows from another computer as `sync`. `Items.said` reads the
  last one. No undo, record, move or merge writes those columns.
- `guard.ts` (`packages/team/src`) answers what a project's team has of a note (`teamHas`: only one
  that stands on its server now, in the server's words) and passes the words that leave: notes, votes,
  comments, suggestions, runs, cards, hand-offs. `TeamSync.put` and a card take only `Passed` words,
  which no other file makes. `tests/team/exits.test.ts` lists every call to a server: a new one fails
  there until it is written down.

`apply.ts` and `me.ts` read what comes back. A note has one place on the server. A removal by its
person says `kept: true`, a share by an act says `conflict: null`; anything else is an older change,
and the note stays kept. What a restored server does not know is told again.
`tests/team/kept-walk.test.ts` walks at random through all of it, with an oracle.

## Platforms

MyPi runs on Linux x64 and on Macs with Apple silicon. It is developed on Linux, where the macOS
code paths are unit-tested with the platform passed in; the `macos-release` CI job runs them on a
real Mac. Each difference is one small function that takes the platform (default
`process.platform`), so nothing else in the code asks which system it runs on:

| Difference         | Where                                                                            | Linux                               | macOS                                              |
| ------------------ | -------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| Open a link        | `browserCommand`, `apps/mypi/src/output.ts`                                      | `$BROWSER`, else `xdg-open`         | `$BROWSER`, else `open`                            |
| Desktop alert      | `desktopCommand`, `apps/mypi/src/daemon/notify.ts`                               | `notify-send` when a display exists | `osascript`, text passed to `on run argv`          |
| Sign-in token      | `keyringFor`, `packages/team/src/credentials.ts`                                 | libsecret (`secret-tool`)           | Keychain (`/usr/bin/security -i`)                  |
| Process start time | `processStartTime`, `packages/research/src/process.ts`                           | `/proc/<pid>/stat`                  | `ps -o lstart=` (used wherever `/proc` is missing) |
| Experiment sandbox | `sandboxSupported`, `packages/research/src/sandbox.ts`; `sandboxLine` for doctor | bubblewrap when available           | none, git worktrees only                           |
| Copying into a run | `copyTreeArgs`, `packages/research/src/git.ts`                                   | `cp -a --reflink=auto`              | `cp -a`                                            |
| Archive name       | `scripts/release-platform.mjs`, `scripts/install.sh`                             | `linux-x64`                         | `darwin-arm64` (Rosetta shells too)                |
| Start at login     | `installAutostart`, `packages/remote/src/autostart.ts`                           | systemd user unit                   | login item (`launchctl bootstrap`), every 2 min    |

A token is never a program argument on either system: `secret-tool` and `security -i` read it from
standard input, and the macOS path reads it back before trusting the Keychain. A private file
(mode 0600) is the fallback everywhere. Archives carry native modules, so each is built on its own
system; nothing is cross-built. Remote research hosts stay Linux (`packages/research/src/hosts.ts`
uses `setsid`, `nproc` and `bash -lc` there).

## Key decisions

- **One Pi setup.** MyPi runs Pi with `PI_CODING_AGENT_DIR` pointing at the folder plain `pi` uses
  (`~/.pi/agent`), so logins, models, settings and packages are shared. `mypi install|remove|list|
update|config|mcp` and `mypi pi …` spawn the bundled Pi's own command line. Sessions load
  `@mypi/extension` first, then your packages.
- **One command table, one settings table.** `apps/mypi/src/commands/registry.ts` drives help,
  suggestions for typos and `docs/user/commands.md`; `packages/shared/src/settings.ts` drives
  `mypi settings`, validation in the daemon and the settings reference.

- **Own database.** `<memory folder>/mypi.sqlite` holds everything MyPi writes.
- **Sessions from every agent, through adapters.** `packages/memory/src/sources` reads Pi's
  `<ctx>/sessions`, Claude Code's `~/.claude/projects` and Codex's `~/.codex/sessions` incrementally
  (byte offsets, 16 MB per pass). Each adapter turns lines into user, assistant, tool, error or
  summary entries and drops what the agent injected and what MyPi added (`<mypi-recall>`, its own
  tool calls). Learning reads windows of about 80k characters from `extracted_offset`. Other agents
  are read only while learning from them is on; the 30 days before connecting are learned under
  their own daily cap.
- **Inside Claude Code and Codex.** `mypi connect` adds MyPi's MCP server and prompt hooks with the
  agent's own commands and merges into its files, with backups. `apps/mypi/src/main.ts` answers
  `hook` and `mcp-server` before loading the CLI (a hook takes about 86 ms). The hook asks
  `/agent/prompt` for notes not yet shown in that session. The MCP server reaches only the routes in
  `packages/mcp/src/tools.ts`.
- **Tool calls count under the session the hooks named.** The MCP server cannot know its session:
  Codex gives it no id, and Claude Code's goes stale after `/clear`. It sends its agent and the id
  it has as a hint. The daemon (`apps/mypi/src/daemon/agents.ts`) keeps the id while a hook has
  spoken for it and it has not ended; otherwise it takes that agent's session that spoke last in the
  project. A search is logged as a `recalls` row marked `via: 'search'`, so a citation has a row to
  credit. That row never changes `items.injected`, a brief, or what counts as shown unasked.
- **Text from others goes to an agent through one helper.** `agentLine` (`packages/shared/src/agents.ts`)
  writes a note's words, a person's or project's name and a file's path on one line, without
  escapes, hidden characters or tags that end MyPi's block. What is stored stays as it is.
- **Where notes apply is one question with limited work.** `notesNaming`
  (`packages/memory/src/places.ts`) holds the patterns of up to 500 rules against the files of an
  edit, a prompt, a run or a card. It counts the matcher's steps and gives each note an even share.
- **Recall through the `context` event.**
  - `before_agent_start` asks the daemon for a block. The first `context` call binds it to the
    newest user message (by timestamp) and stores a display-only `mypi.recall` custom entry.
  - Every `context` call re-inserts all known blocks right after their messages. Nothing is
    persisted as a model message, the request prefix stays stable for prompt caching, and forgotten
    notes disappear on the next turn.
- **A hit in the archive comes with its turn (0.37.1).** An answer seldom repeats the words of its question. So `searchArchive`
  adds the person's message before the hit, and the agent's last one before the person's next.
  - The message right after a question is mostly a remark ("let me look"), so a fixed number of neighbours misses the answer.
  - The archive has no slash commands and no schedules, so the two can belong to other work. The list says when they are ten minutes apart or more.
  - The part of a message that is shown comes from FTS5 (`snippet`). A search of our own for the words showed 5432 where 5433 was found.
  - Search by meaning was tried and left out: with the turns shown, it found 4 more of 100. It needs a vector for each message.
- **Learning applies ops, not candidates.** The extractor sees the session delta plus related existing
  notes and returns `add/update/supersede/retire`. Ops apply in one journal batch only if each quote
  is found in the transcript.
- **The harness owns the metric.** The research agent edits; MyPi checks scope and checksums, runs the
  metric, and commits or resets. Agents never run the official evaluation.
- **Research runs are teams.** A detached coordinator per run, the database as the bus,
  compare-and-swap integration, a lead with short wakes, autonomy as a policy table, commands on
  SSH hosts.
- **A run knows which notes it relied on (0.33).**
  - Every search of a run, a lane's or the lead's, goes to `/memory/search` under one session id,
    `research:<run id>` (`apps/mypi/src/research-memory.ts`). Each note comes back with its
    `[m:ID]`. The rows are search rows of an agent named `research`: never shown unasked, never
    acted on, and no part of a person's own numbers.
  - What the run's agents write into its record passes through `TaskStore.onText`: an attempt as
    it ends, the lead's notebook and focus. The worker sends the ids that text cites to
    `/memory/used`, and the report's when the run ends.
  - `recordCitations` credits a run by stricter rules than a session: each note once for the
    whole run, and only a note one of its own searches found.
  - **A run whose result a team gets reads only what that team has (0.35).** `tasks.reads` is set when
    the run is made (`packages/research/src/reads.ts`): `team:ID`, or `all` for a private run and in
    any project no team has. `run-reads.ts` in the background service holds it where notes are given
    out: `/memory/search` and `/rules/lane` answer such a run from `runNotes` alone, and its record of
    earlier tries is filtered by `triedFilter`. A chat with its lead, or one that sets such a run up,
    gets the tools of `team-only.ts`. `chats.reads` keeps which team a chat reads for, and one that
    read more before does not go on.
  - A team gets nothing of a run with any other `reads`: no card, no result (`mayGo` in `runs.ts`, and
    again in `buildOp`), and its lessons are kept (`fromFullRun`). `tests/app/run-reads.test.ts` puts a
    word in each kind of note, has every agent repeat all it is told, and looks at what the server holds.
  - `runEvidence` reads those rows with `readRelied`, the reader a plain session uses. A shared
    note is named by its first line and its author; a private note is only counted.
- **The evidence card (0.33).**
  - `packages/protocol/src/evidence-card.ts` renders a record as markdown and judges it:
    `cardStatus` against what is known of the code now (`CardNow`), `renderCard`, `readCard`. It is
    pure, so a server vendors it and renders the same text.
  - Text from a record is escaped so GitHub shows it as plain text: commands and paths in code
    spans, the rest with markdown and HTML escaped. A zero-width space stops mentions,
    references and links.
  - `/evidence/get` (`apps/mypi/src/daemon/evidence-route.ts`, class `read`) picks the evidence:
    a run or session named, a run whose result is on this branch, else the session that checked
    this branch. It indexes first, and compares files from the base the record names.
- **Sessions from anywhere (ADR 0003).** The extension keeps a channel to the service
  (`packages/extension/src/live.ts`, `apps/mypi/src/daemon/live.ts`): state always, live detail
  while watched. History is read from the session file (`daemon/session-files.ts`); the feed
  topic `session` (`daemon/watch.ts`) sends the rest. Typed text reaches Pi through
  `sendUserMessage` in the extension. Sessions started from a browser run under a session host
  (`apps/mypi/src/session-host.ts`, Pi in RPC mode) that the leading service starts and watches.
- **A first run with no model call (0.32, [ADR 0011](../adr/0011-first-run.md)).**
  - `findGoals` (`packages/research/src/goals.ts`) reads a repository's own tooling: Node, Python,
    Rust, Go or a Makefile. Each goal is a ready spec plus helper scripts from `goal-scripts.ts`.
  - It measures them in one fresh copy of HEAD, in the sandbox a run gets, and keeps at most three.
    A goal that fails, prints no number, is too slow or too noisy is dropped with the reason.
  - The route `research/goals` (class `run`) answers when done, like `research/check`.
    `research/sample` makes `~/mypi-sample` from `sample.ts`. Both are in `EXPOSED_ROUTES` and
    `OPS`. A goal starts with an ordinary `research/launch`.
  - `mypi try` and the page `#/start` (`apps/web/src/start/`) pick the agent by the same rule. They
    word a goal and find its free name with `packages/shared/src/research-types.ts`.
  - Get started's three steps (`packages/shared/src/quickstart.ts`) keep the protocol's progress
    ids `install`, `connect` and `research`.
  - The helper scripts run with `node`. So `sandboxEnv` puts MyPi's own Node folder last on a
    run's PATH (`withOwnNode`), and the person's own tools still win.
- **Subscription-friendly model calls.** One `contextLlm()` uses the context's Pi login via
  `ModelRuntime.completeSimple`, omitting `maxTokens` for subscription routes. Budgets are calls per
  day, experiments and time, not provider-side caps.

- **Teams sync rows, not documents.** Notes keep local ids; a uid, an author and a sharing state
  cross the boundary. Every change to a note in a team project goes through `Items.onChange` into
  `team_outbox`; the guard (`packages/team/src/guard.ts`) runs before each send. A server orders
  records by a sequence number, checks permissions, merges field by field and nudges clients over
  server-sent events. Teammates' notes are applied with `Items.applyRemote` (journaled as `sync`).
  Automatic changes to a teammate's note become suggestion comments (one check in `Items.update`).
- **One contract with servers.** `packages/protocol` has no dependencies and holds everything both
  sides must agree on:
  - the wire types (`api.ts`) and the record kinds, limits and field table (`records.ts`);
  - the secret scanner (`secrets.ts`), which the client's guard and a server both run;
  - the merge rules as one pure function, `mergeOp` (`merge.ts`);
  - the version constants (`version.ts`): the client sends `x-mypi-api` on every call and reads
    `/v1/info` at sign-in, and a server answers 426 when the client is too old;
  - the scenario table (`scenarios.ts`): the rules as examples that every server must pass.

**A team's board** (0.36, STEP4). What a goal holds, the column of its card, its line and who may do what are pure
functions of `packages/protocol/src/goals.ts`, `goal-words.ts` and `goal-today.ts`. The server, this service and both pages
use them.

- `Goals` (`packages/team/src/goals.ts`) has the server's copy in the table `goals`, by a cursor as threads do. What a
  person does goes to the server at once and is never kept for later. What this computer says of a check waits in
  `goal_work.want`: the newest result counts, and it goes with its age instead of a time.
- `GoalWork` (`apps/mypi/src/daemon/goal-work.ts`) starts a run for a goal, follows it, and hears a goal's command in
  sessions. **The command that runs is the one its person saw:** `goals/start` wants it as `saw`, and the goal is given
  back when it changed before it was taken. A teammate's command on a computer without a sandbox needs `unsandboxed`.
- **What a line's exit code says of one command** is `resultOf` (`packages/shared/src/checks.ts`): word for word, in the
  repository's own folder, and nothing when another command on the line could have made the result. `knowCommands` makes
  a goal's command a check of the session index, that command alone.
- **An agent hears which goals its person has here** (`goalsFor` in `agents.ts`), once a session, with how a check has to run
  to be seen: agents like to pipe one into `tail`. `goals/check` runs it once in a fresh copy, when its person asks.
- **A check often passes before the commit.** `settle` names the commit once one holds exactly the files that the check
  saw, and only when all of them are known.
- A run in a team's project gets a card by itself (`cardFor`), under the rule by which its result goes there
  (`sync.sharesRun`). The card's id follows from the run's, so a lost answer makes no second card. `goal_runs` keeps which
  goal a run was for. `caughtUp` looks for runs that ended while the service was off.
- What an agent proposes is a row of `goal_proposals` until its person puts it on the board. One that says what a private
  note says is marked, and needs a yes to that (`saysPrivate` in `guard.ts`).

**The heads-up** (`packages/team/src/files.ts`) answers in `rules/at`, from this computer alone, so an agent never waits.
Names go later and together (`file_names`). Just before that `leaving` drops what must not go: ignored files, asked of the
work tree they came from, what sounds like a secret (`unnamed`), what most changes touch, and all of a session that was
paused since.

The pages are in `apps/web/src/board`, drawn from props as those of people are, so a server's dashboard has the same.
`tests/helpers/fake-goals.ts` is the stand-in server's half. `tests/team/goals.test.ts` and `files.test.ts` run against
the real one too, in its repository.

## Data

`mypi.sqlite` tables:

| Table                    | Holds                                    |
| ------------------------ | ---------------------------------------- |
| `items`                  | Notes, with an FTS5 index (`items_fts`)  |
| `episodes`               | Session summaries, with FTS5             |
| `archive`                | Archived messages, with FTS5             |
| `vectors`                | Embeddings                               |
| `journal`                | Every change to a note, for undo         |
| `sessions`               | Agent, index and learning offsets        |
| `recalls`                | What was recalled, searched for and used |
| `budget`                 | Model calls per day                      |
| `meta`                   | Settings and import state                |
| `topics`, `curation`     | Topics per project and their summaries   |
| `chats`, `actions`       | Browser chats and their undoable changes |
| `tasks`, `experiments`   | Research runs and their experiments      |
| `events`                 | The research bus (replayable by `seq`)   |
| `agents`, `notes`        | Live agents and owner/lead directions    |
| `questions`, `nodes`     | The inbox and the idea tree              |
| `findings`               | Cited findings from investigations       |
| `watches`                | Results measured again on a schedule     |
| `team_projects`          | Team projects this memory belongs to     |
| `team_records`           | Mirror of the server's records           |
| `team_outbox`            | Changes waiting to go to the server      |
| `team_users`             | Teammates' names                         |
| `goals`, `goal_work`     | A team's board, and what is said of it   |
| `goal_runs`              | Which goal a run was for                 |
| `goal_proposals`         | Goals an agent proposed, only here       |
| `file_names`             | Names of files on their way to a team    |
| `teammate_files`         | Names of files from teammates            |
| `heads_ups`              | Which file an agent heard of on a day    |
| `experts`, `expert_uses` | Experts and the sessions they came in    |
| `expert_records`         | Experts from your other computers        |

Schema changes go in `MIGRATIONS` in `packages/memory/src/db.ts`.

## Testing

- `tests/memory`, `tests/research`, `tests/extension`: unit tests. `tests/memory/sources.test.ts`
  reads synthetic Claude Code and Codex transcripts (`tests/helpers/sessions.ts`).
- `tests/mcp` drives the MCP server with Pi's own MCP client (`@earendil-works/pi-mcp`);
  `tests/e2e/{mcp,hook,connect}.test.ts` run the real CLI: the stdio server, the hook against a test
  daemon, and `mypi connect` with stand-in `claude` and `codex` commands.
- `tests/e2e/pi-journey.test.ts`: starts real Pi in RPC mode with the extension against a local fake
  OpenAI-compatible server (`tests/helpers/fake-openai.ts`). It checks that recall is visible and
  not persisted, the prefix is stable, citations count, forgetting works, and the session-end
  learning runs.
- `tests/research/coordinator.test.ts` and `tests/e2e/research-cli.test.ts` run the real Pi SDK agent
  on a toy repo. `tests/research/{lanes,plan,lead,kinds,rigor,supervisor,hosts}.test.ts` drive the
  coordinator with a scripted agent (`tests/helpers/research.ts`) for parallel integration, steering,
  questions per mode, the lead, explore/build runs, noise and confirmation, and SSH hosts
  (`tests/helpers/fake-ssh.sh`). `tests/assistant` covers the chats.
  `tests/e2e/research-resume.test.ts` kills a coordinator and checks the watchdog resumes it.
  `tests/research/{measurements,recheck,confirm,history,ideas,items}.test.ts` cover recorded runs,
  pooled noise, retries and exit 75, failed-run resume, rechecks, Check again, `past_experiments`,
  idea settling, withdraw, and per-item results.
- Watches (ADR 0010): `tests/research/watch.test.ts` covers the decision rules, schedules and the
  store; `tests/app/watch-daemon.test.ts` who starts a worker; `tests/e2e/research-watch.test.ts`
  quiet commits, a trip, its alert, Investigate it and It's fine on a toy repo.
- The first run (ADR 0011): `tests/research/goals.test.ts` covers the detectors, the helper
  scripts, measuring in a copy and the sample. `tests/e2e/research-cli.test.ts` runs `mypi try`, and
  `tests/app/first-run.test.ts` the page's choices and What next. `evals/first-run` times a
  newcomer's first run from a fresh home ([its README](../../evals/first-run/README.md)).
- `tests/memory/recall-full.test.ts` runs prompts through `recall()` in one folder holding ten
  unrelated tasks and dated sessions (`tests/fixtures/memory-recall.ts`): precision, wrong notes, stale
  "Next:" lines, the brief setting and recall reasons. `tests/memory/review.test.ts` covers the
  Needs review flags.
- `tests/e2e/web.test.ts` covers the web server's security, sessions surviving a restart, launching
  from the browser, SSE replay and the ntfy test. `tests/e2e/pi-packages.test.ts` installs a local
  Pi package with `mypi install` and checks it loads next to MyPi.
- `tests/protocol/scenarios.test.ts` runs the scenario table and the protocol helpers (refused
  patches, repeated deletes, version messages). `tests/team` runs in-process clients against a sync
  server: `guard.test.ts` (what may go), `sync.test.ts` (held notes, suggestions, removal,
  conflicts, a second computer, votes, a convergence test over five seeds), `runs.test.ts` (team
  research) and `outgoing.test.ts` (exactly which fields leave the computer).
- The sync server in these tests is a stand-in: `tests/helpers/fake-team-server.ts`, started through
  `tests/helpers/backend.ts`. It keeps everything in memory, has no sign-up pages and no storage,
  and decides with the same `mergeOp` as real servers.
- `tests/app` covers model defaults, routes, settings, the memory commands, Help links and the
  socket folder; `tests/docs` checks the
  generated command page and every `mypi …` command in the docs; `tests/repository` covers the git
  hooks and `scripts/install.sh`.
- The macOS paths are tested on Linux: `tests/app/platform.test.ts` (browser, alerts, doctor, the
  daemon's Pi environment), `tests/team/credentials.test.ts` (stand-in `security` and `secret-tool`
  on a temporary PATH), `tests/research/process.test.ts` (the `ps` route, forced),
  `tests/remote/autostart.test.ts` (a stand-in `launchctl`) and `tests/repository/install.test.mjs`
  (stand-ins for `uname`, `sysctl`, `sw_vers`, Node and nodejs.org).

### Running the team tests against a real server

A server's own test suite can run this repository's team tests against itself. Set
`MYPI_TEST_BACKEND` to a module that exports `startBackend(dir, name)`:

```sh
MYPI_TEST_BACKEND=/path/to/server/tests/backend.ts pnpm vitest run tests/protocol tests/team
```

`startBackend` starts the server with its data in `dir` and returns a `Backend`
(`tests/helpers/backend.ts`): its address (`base`), `person()` to create an account and optionally
join a project, `records()` to read what is stored, and `close()`. Servers with private workspaces
also provide `personal()`. `tests/team/outgoing.test.ts` always uses the stand-in, because it
inspects the requests the client sent.
