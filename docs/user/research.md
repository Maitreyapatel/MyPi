# Research runs

A run is a small team working on one goal while you do something else:

- **Agents** each take one idea, make one change in a private copy of your repo, and stop.
- **MyPi** (not the agents) measures every change and keeps only the ones that help. Kept changes
  pile up on one result branch.
- **The lead** (optional) plans the ideas, reads the results, tells agents what to focus on, and
  keeps a short "now focusing on" note for you.
- **You** watch it in `mypi ui` or Pi, send directions, answer questions, and choose how
  independently it works.

The agents are Pi by default. Claude Code or Codex can do the experiments instead (`--with
claude-code`), with the same tools, sandbox and measuring: [runs with other
agents](other-agents.md#runs-with-claude-code-or-codex). `mypi try` and the first-run page take the
agent your research-model setting names. Without one, they take Claude Code or Codex when one is
signed in, else Pi. `mypi try --model codex/gpt-6-luna` picks a model, and so its agent.

## Your first run

The quickest start is `mypi try` in a repository. In the browser, **Find a goal for me** on Today
opens the first-run page (`#/start`), which does the same. MyPi says which agent will do the work,
and finds goals it can measure in the repository, each with its value and noise. Pick one, and a
small run starts in Auto mode: up to 10 attempts or 30 minutes, with 2 agents. From the page, the
run opens with a short note on what happens. See
[Get started](get-started.md#3-pick-a-repository-and-a-goal).

A benchmark that runs each case for a set time, such as benchmark.js, tinybench, mitata or
`vitest bench`, takes as long whatever the code does. For one of those, the goal is its operations
per second, higher is better. Tests that already take under a second are a goal only when nothing
else is found: there is little time to win.

Every goal MyPi measured is offered or listed under "Left out", with the reason. Coverage is a goal
when the repository has a coverage script, or nyc or c8 installed. When its lint is already clean,
every goal's check runs the linter after the tests: a change that adds a lint problem is not kept.
MyPi keeps the run's spec in `.mypi/research/`. Commit `.mypi/` to run it again later, or add
`.mypi/` to .gitignore.

When the agent cannot run at all, the run stops at once and says why. This happens when its sign-in
expired, or its model is not on your account. The error names the fix, such as `codex login`. Fix
it, then **Run again** on the run's page, or `mypi try` again. A run whose attempts all broke for
other reasons says that no attempt got as far as a measurement. A run that kept nothing, and whose
agents gave up on attempts, says what they said, such as "Agents said: the metric cannot respond to
faster code".

To set up a run yourself, in the browser: `mypi ui` → **Work → New run**. The form is one page, top
to bottom:

1. Pick the kind of run: **Improve a number**, **Build to a check** or **Investigate a question**
   (see [Three kinds of run](#three-kinds-of-run)).
2. Pick a repository: one MyPi knows, or type the path of any git repository that belongs to you.
3. **Talk it through:** write your goal. An agent looks at a scratch copy of the repo, finds or
   writes a command that prints the number to improve, runs it once, and asks what it cannot find
   out. Before showing the spec, MyPi checks it in a fresh copy (see
   [Before a run starts](#before-a-run-starts)); the agent fixes what fails. The spec appears as a
   **Start** card with the check's result and MyPi's review notes. Press **Start**; the chat
   continues as your chat with the run's lead (see [assistant](assistant.md)).
4. Or pick an existing spec, or **Write a spec** from the template. Under **How it runs**, choose
   the mode, the number of agents and which agent does the work. A Build can also get a
   [second opinion](#a-second-opinion). Then **Check setup** and **Start the run**.

Talking it through runs where Ask MyPi runs: on Pi, unless the chat-model or research-model
setting names Claude Code or Codex. When Pi has no model, the form says so and opens on **Write a
spec**. The agent that does the work is then Claude Code or Codex, whichever is signed in.

From a terminal, in the repo:

```sh
mypi research setup "make the data loader faster"   # agree on a spec with an agent; it starts the run
mypi research status loader --follow                # watch (or use mypi ui)
mypi research report loader                         # the report when it is done
```

With a spec you already have, `mypi research run NAME` starts it (`--agents 3 --lead --mode auto`).

**When an Improve or Build run ends,** its Overview starts with **What next**:

- **A kept change:** its branch, the line to merge it, **Watch this** (see
  [Watch a result](#watch-a-result)) and **Find another goal**.
- **Nothing kept, or nothing confirmed:** the run's own line on why, from its check again or its
  report. Then **Try another goal**, and **Run longer** while the spec is still in the repository.
  Run longer starts the same spec again; a stopped run goes on where it stopped.
- **The agents withdrew most attempts:** they said the number cannot move within the files they
  may edit, and What next says what they said. Running longer would not help, so it offers **Try
  another goal** and **Write your own goal**, which opens the New run form.
- **A Build its second opinion did not confirm:** **Find another goal**. "How sure", below it,
  lists what the second opinion said.

## Before a run starts

Most runs that fail, fail before their first experiment: a setup step that expects a fresh clone,
a metric script that was never committed, a metric that prints its number only sometimes. MyPi
checks for these before anything is spent:

- **Files the commands need.** A file named in the setup, metric or check command that is not
  committed, is ignored by git, or sits in your home folder (which the sandbox hides) is named
  with what to do. Run copies hold your committed files, `node_modules` folders, top-level links
  and `.mypi/research/<name>/`, nothing else. A missing build output (in `dist/`, `build/` or
  `target/`) comes with the build command to add under `# Setup`, such as `pnpm build`.
- **A real copy.** The run makes a copy the way agents get one, runs setup there, the check once on
  the unchanged code, and then the baseline. If one fails, the run stops at once and says why in
  plain words, with what to change and the last lines the command printed. For example: "The setup
  command refused to run in the run's copy. Run copies are git worktrees of your repository: they
  share its remotes and git config."
- **On the new-run form,** **Check setup** runs the same check, and **Start the run** waits until
  it passes. The result names each problem with what to change. **Start anyway** is there when
  you know better. In a paired browser, a check past ten minutes stops answering; at the
  computer, the form and `mypi research run` have no such limit.
- **In the setup chat and Pi,** the same check runs before the Start card (or before Pi's
  `research_run` starts the run), so the agent can fix it first. A metric slower than a few minutes
  is checked when the run starts instead.

Run copies are git worktrees of your repository: they share its remotes, branches and git config.
They hold only committed files and installed packages, with the few extras listed above. If your
build writes source files that git ignores (`_version.py` from hatch-vcs or setuptools-scm), add
the command that makes them to the spec's Setup. The metric must print its number on every
run; when the service it calls is busy, it should exit with code 75 (MyPi waits and tries again).

After fixing the cause, `mypi research resume NAME` (or **Resume**). A run that stopped before its
first experiment starts again from your current commit and spec.

## Three kinds of run

The spec's sections decide the kind.

| Kind        | Spec has       | Agents try to                            | A change is kept when                   |
| ----------- | -------------- | ---------------------------------------- | --------------------------------------- |
| Improve     | `# Metric`     | improve a number (speed, loss, accuracy) | it beats the best by `min improvement`  |
| Build       | `# Acceptance` | make a command pass (tests, a checker)   | its score rises; the run ends on a pass |
| Investigate | neither        | answer a question with cited findings    | it records new findings                 |

`mypi research ask "question"` is a one-agent investigation.

## How changes get kept

1. MyPi makes a private worktree for each agent from the current best result. It starts from your
   checkout: every `node_modules` folder, and every link at the top that git ignores (one you made to a
   toolchain or a dataset), is copied in once, so tests run without installing again. Folders behind
   those links are readable, [but for a few](#safety-and-cost); credential folders inside them
   (`docker-config`, `.docker`, `.ssh`, `.aws`, `.npmrc`, …) stay hidden.
2. The agent edits and calls `submit_experiment`. With it, the agent says what it thinks holds the
   metric back and the metric value it expects, before MyPi measures anything. MyPi checks that
   only editable files changed and read-only files are untouched.
3. MyPi runs the metric. A change gets a few runs up front (at most a minute's worth), then:
   - if it clearly does not beat the best, it is dropped after that one measurement;
   - if it looks promising (at least half of the gain it needs), it is measured again, up to
     `max runs` (3 by default);
   - it is kept only when it beats the best by your minimum improvement and by more than the noise
     allows, on at least two runs. A metric with no noise at all decides on one run.

   A lucky first run is dropped with a note such as "looked better (16) but measured 13 on a
   second run". Every dropped change says what the decision was based on, for example "15 vs 13.5
   (2 runs): +1.5, needed +2.4 (±1, 4 df)". `recheck: off` under `# Budget` decides on one
   measurement. A kept change is committed onto the result branch with a compare-and-swap, so two
   agents can never overwrite each other.

4. **The new best is measured again** (twice, or as many times as a change gets up front). Picking
   the best of several noisy measurements favours a lucky one, so later changes are compared with
   these fresh runs, and "best" is their mean.
5. If another agent's change landed meanwhile, the change is re-applied on top of it and measured
   again. If it only helped on its own, it is dropped. If it conflicts, its idea goes back to the
   front of the queue to be redone on the new code.
6. With a `# Check` command, a kept change must also pass it. An optional reviewer reads each winning
   diff and flags changes that look like gaming the metric. With a
   [second opinion](#a-second-opinion) chosen, that agent is the reviewer.

Agents can read earlier attempts: `past_experiments` lists the finished experiments and shows any one
with its diff. An agent given an idea also sees the earlier attempts at it. When an experiment
cannot go anywhere useful, the agent may withdraw it with a reason. Withdrawn experiments don't count
toward the budget, up to a few per run; the idea is paused and the lead is told.

## How sure is the result

Timings and training runs are noisy, and a single lucky run is not an improvement. MyPi checks:

- **Before agents start,** it runs the unchanged code 3–5 times and measures the noise. It then
  picks how many runs a change gets up front and says what size of gain the run can find ("finds a
  true gain of about 2.3 4 times in 5"). A warning appears when that is larger than the gains you
  hope for: fix random seeds, measure more per run (for example run each case more often), or
  accept that smaller gains are missed.
- **The keep rule** uses that noise: a change is kept only if it beats the best by more than your
  minimum and more than the noise allows. A noise level measured from a few runs counts as
  uncertain (a one-sided 95% t bar), so the bar is higher early in a run and drops as repeated runs
  pile up. Equal baseline runs count as "no noise" only after five of them.
- **Per-task results** (`items:` in the spec), when the score adds them up: the noise is also
  estimated task by task, which says more than a few totals. MyPi uses the larger of the two
  estimates, because a slow machine that slows every task at once shows only in the totals. Each
  experiment's note says what changed task by task, for example "+2 on task #10 (no earlier version
  reached it)", so a tie that solves something new is not lost.
- **During the run,** every metric run is recorded. Each version measured more than once adds to the
  noise estimate, which never drops below the calibration's. When the noise turns out higher, the
  "How sure" card and the report say so, and later changes must clear the higher bar.
- **Before the run starts,** a quick check and a separate reviewer look at the spec for loopholes:
  an editable metric script, no correctness check, network on, benchmarks that can be cached.
- **At the end,** MyPi runs the baseline and the best version alternately (3–8 pairs) and tests the
  difference. The report leads with it, for example "score improved by +2.1 (95% interval +1.2 to
  +3.0, 5 paired runs): confirmed", or "no confirmed gain", or "worse". The best during the run
  follows; a best picked from noisy runs tends to overstate the gain. Builds run the acceptance command three more times to catch flaky passes.
  If a measurement fails part-way (after one retry), the pairs so far are kept and the verdict is
  "incomplete", with the error.
- **Later,** **Check again** on a finished run (or `mypi research confirm NAME --pairs 3`) measures
  more pairs, adds them to the earlier ones and rewrites the report.

**When the metric fails:** MyPi retries a failed run of code it already trusts (the baseline, the
best version, the end check) once. A metric command can exit with code 75 to say "temporary, try
later", for example when the service it calls is busy. MyPi then waits 30 seconds, then 1, 2, 4 and 8
minutes, and the wait doesn't count against the experiment. If a run still fails, it stops as failed.
It keeps its baseline runs, experiments and branch, and writes a short report. After fixing the
cause, `mypi research resume NAME` (or Resume on its page) continues where it stopped.

All of it shows on the run's Overview (the "How sure" card and a noise band on the chart) and in
the report.

## A second opinion

A Build run's acceptance command can pass with a change that misses the goal, for example a test
that checks one case and a change that handles only that case. A second opinion is another agent
that reads the change against the goal. It is off unless you choose one.

- **Choose it** in New run, under "How it runs" ("Second opinion"), or for every run in Settings →
  Runs. On the command line: `mypi settings checker-model codex`, or for one run
  `mypi research run NAME --checker claude-code` (`--checker off` turns the setting off for that
  run). It takes Claude Code, Codex, Pi or a model such as `openai/gpt-6.1-sol`. An agent that
  cannot run here is refused, as for the agents doing the work.
- **A different agent catches more.** The form says so when you choose the agent that does the
  work.
- **When a kept change makes acceptance pass,** the second opinion reads the goal, the acceptance
  command, the end of its output and the diff from the start. It agrees, and the run ends as
  before, or it says what is missing.
- **When it disagrees,** the change stays kept. In Ask, the run asks you: **Keep working** (the
  default) or **Keep it**, which ends the run with that change. In Auto and Full auto, or after
  Keep working, a fix for what it found goes first in Up next and the run goes on.
- **After three disagreements** the run stops, "not confirmed", with the second opinion's first
  reason.
- **If it cannot run** (no model answers, or the call fails), that never counts as agreement. The
  run ends on the pass as before, and the end check asks it once more. The result is "not
  confirmed" unless a later round agrees.
- **The result** is confirmed only when acceptance passes three more times and the last round
  agrees, or you kept the change. The report's check line says what it said, and "How sure" lists
  each round.

Its calls count in the run's cost, on a "Reviewer" row in the run's Agents tab. So do the calls of
the reviewer that reads each kept change. Improve and Investigate runs have no rounds. The setting
does not change a run already started; a run keeps its second opinion when it resumes.

## Playbook, supervisor and progress

- **Playbook:** a short shared list every agent reads: what worked, what did not, what not to try,
  environment notes. Results add to it, the lead edits it, and you can add or retire entries
  (under Playbook on the run's Overview). What teammates' runs in the project learned seeds it,
  and so do your own runs on your other computers.
- **What was tried here:** every attempt MyPi measured stays with its project, even after
  `mypi research remove`. A new run's agents and lead read the project's dead ends first, then the
  changes earlier runs kept, each with what was expected and measured. In a project that syncs,
  this includes teammates' runs and your runs on other computers, where the server offers it. The
  project's page lists it under **Knowledge → What was tried**. An idea in the spec that an earlier
  run measured as a dead end starts paused under **Up next**, with why. Move it to the queue to run
  it anyway.
- **Supervisor:** when failures pile up, MyPi runs the metric once on the best version. If that fails
  too, the environment is broken: the run pauses and asks you (answer **Resume** after fixing it).
  Otherwise the agents are struggling: the lead is woken with a diagnosis.
- **Variety:** with several agents, about one in three goes to an idea nobody has tried yet.
- **Progress updates** every few experiments (or two hours) in the run's feed and as notifications.
- **Finishing early:** with `target:` in the spec, the run finishes once the best result reaches it.
  The lead can also finish a run whose goal is met. Either way the running experiments end, the
  end-of-run check runs and the report is written, as when the budget is spent.

## Watching and steering

Each run has a page: **Work → Research runs**, then the run. Its top says where it runs and how it is set
up. Its controls set the mode, the number of agents and the lead, and pause, resume or stop the
run. A question the run asks shows there too, with its answers. Below are four tabs:

- **Overview:** where the run is and what it focuses on (from the lead), with one live line per
  agent ("Agent 2 · #14 · running tests"). Then the chart, the "How sure" card, the latest
  attempts, what the run learned, its playbook and a timeline.
- **Attempts:** every attempt in one table, newest first. Each row has the agent that made it, its
  result, the metric value MyPi measured beside the value the agent expected, the change, and its
  hypothesis. Open a row for its diff. Pick a result to see only those. **Up next** lists the
  ideas still to try: move one to queue it, do it first, lower its priority, pause or drop it, or
  add your own. When the metric reports per-item results (see the spec), each item's baseline,
  best and range follow, with the items that never changed folded away, plus the metric's notes.
- **Agents:** live cards; open one to read its transcript, tell it something, or stop it.
- **Report:** the run's report, once it has one.

An address from before 0.29 still opens: the Board, Plan, Experiments and Items tabs open
Attempts, and Playbook opens the Overview at its playbook.

### Talking to a run

**Talk to this run** opens the Ask MyPi panel beside the run, with two ways to talk to it:

- **Ask the lead:** the chat with the run's lead. Ask what is happening, ask for a chart, or
  change the plan (see [assistant](assistant.md)). A run without a lead has only the other way.
- **Tell the agents:** a direction every agent and the lead see, now and in every later prompt
  (for example "Focus on memory use, not speed"). No model answers it. You can retire a direction
  later.

The same from a terminal: `mypi research steer NAME "note"` (add `--agent 2` for one agent),
`mypi research agents NAME 4`, `mypi research mode NAME full`, `mypi research pause NAME`,
`mypi research resume NAME`, `mypi research stop NAME`, `mypi research log NAME`. In Pi:
`/research steer NAME note`, `/research mode NAME auto`, `/research agents NAME 4`.

### What the words mean

A run is **running**, **needs you** (a question waits for you), **done** or **stopped**. A run that
failed reads stopped too, with its error. A run that waits for its provider's limit reads running,
and says until when: it goes on by itself. Each attempt ends with one result:

| Result       | What happened                                                                   |
| ------------ | ------------------------------------------------------------------------------- |
| kept         | It beat the best by enough. It is on the result branch.                         |
| no real gain | It was not better by enough to keep, or it changed nothing.                     |
| worse        | It measured worse than the best.                                                |
| broke        | It crashed, ran out of time, changed files it may not, or failed the `# Check`. |

An attempt that was cancelled or withdrawn reads stopped. A win held for your review needs you.
The page, `mypi try`, `mypi research status`, alerts and the report use these words. An attempt
its agent gave up on says "The agent gave up" and why. Numbers there have 3 significant digits, and
from 1,000 up are whole: `±0.207`, `1,436`. Two numbers side by side, such as a start and its best,
take more digits only when they would read the same: `1.1968 → 1.1966`. The report says which way
the number moved: `10,237 lower (better, 16.3%)`. `--json`, `results.tsv` and what agents read keep
the stored words and every digit, such as `discarded` and `crashed`.

## Questions and autonomy

Agents and the lead can ask you questions; each comes with a default. A question never offers to
open a read-only file or to widen the scope: an answer cannot change the spec. To widen it, edit
the spec and start a new run.

| Mode      | Questions                                                                       |
| --------- | ------------------------------------------------------------------------------- |
| Ask       | Agents wait for you before risky steps; flagged wins are held for you           |
| Auto      | Agents keep working; an unanswered question is decided after 30 minutes         |
| Full auto | Nobody waits for you; questions are settled at once and you get progress alerts |

Answer in the browser (on **Today**, or at the top of the run's page), in Pi (`/research inbox`) or in a terminal
(`mypi research inbox`, `mypi research answer 12 "yes"`). The first answer wins. When failures pile
up, the supervisor decides whether to pause and ask you (see above).

## Notifications

Settings → Notifications (or `mypi settings ntfy-topic NAME`): desktop pop-ups (notify-send on
Linux, `osascript` on macOS) and phone pushes through [ntfy](https://ntfy.sh). Phone pushes say only "a question is waiting" unless you allow the text,
because it passes through the ntfy server. **Send a test** (or `mypi notify test`) checks the setup.
Tapping a phone push about a run opens the run's page; one about a watch opens the watch. Any other
opens Today. With remote use on, that is this computer's page in MyPi Cloud; otherwise the local
page, which opens only on this computer.

You are notified of questions, finished or failed runs, progress updates, runs paused by the
supervisor, and a watch that got worse or could not measure. Once a day (8:00 by default; `mypi settings summary-hour`) MyPi writes a **morning summary** from
its data, without a model call: experiments run, runs finished with their verdicts, questions
waiting, new findings and memory changes. It is also on **Today**, under Since yesterday, with the
runs that ended and what changed since your last visit. Questions wait under Needs you.

## Watch a result

A run's result can slip back as later commits land. A watch measures it again on a schedule and
tells you when it gets worse. It uses the run's spec as it is: its metric, its `# Check` and its
setup.

```bash
mypi research watch speed                # every 24 hours, on the current branch
mypi research watch speed --every 6h     # or --at 02:00 for once a day at that time
mypi research watches                    # every watch: state, good and last values, next time
```

In the app, **Watch this** is on an Improve or Build spec in **New run**, and on a finished run
whose spec is still in the repository. Choose how often (every day at 02:00 unless you change it),
then **Watch**.

Each watch has its own page, and Work lists the watches with the runs (the kind **Watches**). The
page shows the good and last values, a chart of each measurement with the band it stays quiet
in, and the commits since the good one. A Build's watch lists the commits it measured, and whether
each passed. From there you can measure now, pause, change how often, or stop watching.

The first measurement runs at once. It measures a few times to learn the noise, and that commit
becomes the good one. Later, if the branch has new commits, it measures the newest in a clean
copy. A commit that is not clearly worse than the noise stays quiet. One that looks worse is
measured again in pairs with the good commit, and only a confirmed slip **trips** the watch. A
Build spec's watch trips when its acceptance fails twice.

A trip shows on **Today** as "speed got worse: 512 → 640 ms at abc1234", and alerts you once:

- **Investigate it** starts an Investigate run named `speed-why-abc1234`. Its ideas are the
  commits between the good one and the worse one, to bisect with the metric. It uses your
  research model.
- **It's fine** makes the worse commit the good one, when the change was worth it.

A watch that cannot measure (a setup or metric that fails) shows "Could not measure" with
**Measure now**. The same from a terminal: `mypi research watch speed --investigate`, `--fine`,
`--now`, `--pause`, `--resume` and `--off`.

A watch calls no model and stays on this computer; it is not shared with your team. It runs at
most once an hour, one watch at a time, and waits while a run works in the same repository. A
computer keeps up to 10 watches.

## Other machines

Run commands on your own GPU box or server over ssh:

```sh
mypi research hosts add gpu1 me@gpu1 --gpus 0,1   # also in Settings → Machines
mypi research run train --host gpu1
```

The agents and their edits stay on this machine. Setup, the metric, checks and the agents' shell
commands run on the host: MyPi copies the agent's files there (skipping `.gitignore`d files) and
copies changes back. Each agent gets its own GPU. Read-only checks still happen here. Remote commands
run in a clean environment but not in a sandbox, so use machines you trust. `ssh HOST` must work
without a password prompt; `mypi research hosts test gpu1` checks it.

## Safety and cost

- Locally, with bubblewrap available (`mypi doctor` checks), every command an agent or the metric
  runs is sandboxed: your home directory is hidden, system folders are read-only, only the agent's
  copy is writable. Without bubblewrap, commands run in the copy with secrets removed from the
  environment, and MyPi says so. bubblewrap is a Linux tool: on macOS there is no sandbox, so runs
  there always work this way.
- **Toolchains in the sandbox,** all read-only: the system folders, Nix and Linuxbrew. In your
  home: conda, pyenv, uv, nvm, fnm, Volta, mise, asdf, pnpm, rustup and cargo, Go, Bun, Deno,
  rbenv, SDKMAN and `~/.local/bin`. Folders of your home on the PATH MyPi runs with are readable
  too, with the home folder each is in. A folder that holds credentials, such as `.ssh`, is never
  one of them. Nor are the folders of Claude Code, Codex, Pi and MyPi.
- **Secret files stay hidden** at any depth in a home folder the sandbox shows. They read as empty
  files, and secret folders as empty folders. The files: `.env*`, `.npmrc`, `.netrc`, `.pypirc`,
  `.git-credentials`, `.pgpass`, `.my.cnf`, `.yarnrc.yml`, `bunfig.toml`, `pip.conf`,
  `auth.json`, `credentials*`, `id_*`, and `*.key`, `*.p12`, `*.pfx`, `*.jks` and `*.pem`. The
  folders: `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker` and `.azure`. Code such as
  `credentials.py` stays, and so do certificates such as `cacert.pem`. MyPi does not look inside
  `node_modules`, `site-packages` or `.git`.
- **A link you made opens a dataset or a toolchain. A committed one opens nothing.** Anyone who commits to
  the project can write such a link. A run follows the links at the top of your own folder that git does not
  track. It follows none that is committed, or that a command or your setup made in the copy. Name the folder
  under `data:` instead: MyPi says so when the project has such a link.
- **Some places never open,** by a link or by `data:`: the whole disk, your home or what holds it, `/tmp` as a
  whole, `/run`, `/proc`, `/sys` and `/dev`. Drives in `/run/media` do open.
- **No run reaches the service of a running program** by its socket, in any folder it sees. So a command that
  needs Nix's own service, such as `nix develop`, does not work in a run. Enter that shell yourself, run
  `mypi daemon stop`, then start MyPi there: its tools are on a run's PATH then.
- **MyPi writes through no link** in a copy or in your folder. When `.mypi` in your project is a link,
  MyPi says so and writes nothing there.
- **MyPi's own Node comes last on a run's PATH,** so `node` works in a run even on a computer with
  no Node of its own. Your own tools come first and win.
- All agents share your model login. When the provider limits you, MyPi lowers the number of agents,
  waits for the reset time, and continues. The run says "The provider asked MyPi to slow down: 1
  agent at a time for now." Waiting does not count against the `hours` budget. A long wait reads
  "Waiting for the provider until 8:51 AM; it goes on by itself.", and there is nothing to resume.
  Claude Code and Codex use their own sign-ins, so each has a pace of its own.
- With Claude Code or Codex, their own tools are off: every read, edit and command goes through
  MyPi's tools and sandbox, as for Pi. Their programs hold their sign-in and run outside the
  sandbox, but run no command of the experiment. The sandbox also hides their own folders.
- The lead wakes only when something happens (at most 4 times an hour by default). Its token use is
  shown with the run's.
- Each run lives in `~/.local/share/mypi/contexts/<id>/v5/research/<run>/`: `report.md`, `chart.svg`,
  `results.tsv`, agent transcripts, patches and logs. The result branch stays in your repo.
- Signed in to [MyPi Cloud](cloud.md), a run in a repository that syncs shows there too: its
  progress while it works, then a summary and the report. Transcripts, patches and logs stay here.
  `mypi settings team-share-runs off` keeps both on this computer.

## The spec (reference)

`.mypi/research/<name>.md` in your repo:

```markdown
# Goal

Reduce validation loss of the tiny GPT within the 5-minute training budget.

# Metric

command: python train.py --eval-only
parse: json:val_loss # json:<path>, regex:<pattern with one group>, last-number
direction: minimize # or maximize
repeat: 2 # run more than once if the number is noisy
min improvement: 0.5% # or an absolute number
target: 0.35 # optional: finish once the best result reaches this
items: json:per_task # optional: per-item results (an object of numbers) on the same JSON line
notes: json:notes # optional: a short text for you and the agents
show items: owner # owner (default) or agents: who sees item names

# Check

command: python -m pytest -q tests/ # optional: a kept change must also pass this

# Scope

editable: train.py, model/**
read-only: eval.py, data/** # checksummed; changes are rejected
data: /home/me/datasets/tiny # optional extra read-only folders
path: .venv/bin, node_modules/.bin # optional: first on PATH for every command and agent
network: on

# Setup

command: pip install -e . # optional, runs once per agent copy

# Budget

experiments: 40 hours: 8 experiment timeout: 20m metric timeout: 10m plateau: 12
agents: 3 max agents: 6 metric slots: 1 recheck: on max runs: 3

# Ideas

- Try a cosine learning-rate schedule
- Smaller batch with gradient accumulation
```

- Each bullet under `# Ideas` becomes a first idea in the plan. Indented bullets and lines under it
  belong to that idea. Prose there is general guidance. An idea whose change was measured and did
  not help is closed; the lead can reopen it with a new brief.
- `items:` and `notes:` read extra values from the metric's JSON line. Agents see the notes as data;
  they see item names only with `show items: agents`, so a benchmark can keep its task list private.
- For a build, use `# Acceptance` with `command:` (and optionally `parse:` for a score such as
  `regex:(\d+) passed`) instead of `# Metric`.
- Files in `.mypi/research/<name>/` (for example a metric script) are added to the run's branch
  automatically, read-only for agents.
- `metric slots` limits how many measurements run at once (keep 1 for timing benchmarks).
- `max runs` is the most runs one promising change may get (default 3, or one more than `repeat`).
- Each command is one line (join steps with `&&`); ` #` starts a comment.
- Commands run in a sandbox that hides your home folder. Tools come from the system, your
  toolchains (see [Safety and cost](#safety-and-cost)), the copy, or the folders listed under
  `path:`. Agents are told the check command and those folders.
