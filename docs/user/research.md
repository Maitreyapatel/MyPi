# Research

A research run is a small team working on one goal while you do something else:

- **Agents** each take one idea, make one change in a private copy of your repo, and stop.
- **MyPi** (not the agents) measures every change and keeps only the ones that help. Kept changes
  pile up on one result branch.
- **The lead** (optional) plans the ideas, reads the results, tells agents what to focus on, and
  keeps a short "now focusing on" note for you.
- **You** watch it in `mypi ui` or Pi, send directions, answer questions, and choose how
  independently it works.

## Your first run

In the browser: `mypi ui` → **Research → + New research**.

1. Pick a repository: one MyPi knows, or type the path of any git repository that belongs to you.
2. **Talk it through:** write your goal. An agent looks at a scratch copy of the repo, finds or
   writes a command that prints the number to improve, runs it once, asks what it cannot find out
   and shows the spec as a **Start** card with MyPi's review notes. Press **Start**; the chat
   continues as your chat with the run's lead (see [assistant](assistant.md)).
3. Or pick an existing spec, or **Write a spec** from the template, choose the mode, the number of
   agents and whether to use a lead, then **Start research**.

From a terminal, in the repo:

```sh
mypi research setup "make the data loader faster"   # agree on a spec with an agent; it starts the run
mypi research status loader --follow                # watch (or use mypi ui)
mypi research report loader                         # the report when it is done
```

With a spec you already have, `mypi research run NAME` starts it (`--agents 3 --lead --mode auto`).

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
   checkout: every `node_modules` folder and every top-level link (a toolchain or dataset link) is
   copied in once, so tests run without installing again. Folders behind those links are readable;
   credential folders inside them (`docker-config`, `.docker`, `.ssh`, `.aws`, `.npmrc`, …) stay
   hidden.
2. The agent edits and calls `submit_experiment`. MyPi checks that only editable files changed and
   read-only files are untouched.
3. MyPi runs the metric. If it beats the best, the change is committed onto the result branch with
   a compare-and-swap, so two agents can never overwrite each other. When one run of a noisy metric
   says "keep", MyPi measures the change once more and decides on both runs. A lucky first run is
   dropped with a note such as "looked better (16) but measured 13 on a second run". Turn this off
   with `recheck: off` under `# Budget`.
4. If another agent's change landed meanwhile, the change is re-applied on top of it and measured
   again. If it only helped on its own, it is dropped. If it conflicts, its idea goes back to the
   front of the queue to be redone on the new code.
5. With a `# Check` command, a kept change must also pass it. An optional reviewer reads each winning
   diff and flags changes that look like gaming the metric.

Agents can read earlier attempts: `past_experiments` lists the finished experiments and shows any one
with its diff. An agent given an idea also sees the earlier attempts at it. When an experiment
cannot go anywhere useful, the agent may withdraw it with a reason. Withdrawn experiments don't count
toward the budget, up to a few per run; the idea is paused and the lead is told.

## How sure is the result

Timings and training runs are noisy, and a single lucky run is not an improvement. MyPi checks:

- **Before agents start,** it runs the unchanged code a few times (2–5) and measures the noise. It
  then picks how many runs each measurement needs and how big a gain must be to count. A warning
  appears when the metric varies a lot ("fix seeds or raise min improvement").
- **The keep rule** uses that noise: a change is kept only if it beats the best by more than your
  minimum and more than the noise allows.
- **During the run,** every metric run is recorded. Each version measured more than once adds to the
  noise estimate, which never drops below the calibration's. When the noise turns out higher, the
  "How sure" card and the report say so, and later changes must clear the higher bar.
- **Before the run starts,** a quick check and a separate reviewer look at the spec for loopholes:
  an editable metric script, no correctness check, network on, benchmarks that can be cached.
- **At the end,** MyPi runs the baseline and the best version alternately (3–8 pairs) and tests the
  difference. The report says, for example,
  `0.412 → 0.398 (−3.4% ± 1.1%, 95% CI, 5 pairs): confirmed`, or "not confirmed" when the gain is
  within noise, or "worse". Builds run the acceptance command three more times to catch flaky passes.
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

All of it shows on the run's Overview (the "How sure" card, a noise band on the chart, a
leaderboard) and in the report.

## Playbook, supervisor and progress

- **Playbook:** a short shared list every agent reads: what worked, what did not, what not to try,
  environment notes. Results add to it, the lead edits it, and you can add or retire entries
  (Playbook tab). Lessons from the project's notes seed it.
- **Supervisor:** when failures pile up, MyPi runs the metric once on the best version. If that fails
  too, the environment is broken: the run pauses and asks you (answer **Resume** after fixing it).
  Otherwise the agents are struggling: the lead is woken with a diagnosis.
- **Variety:** with several agents, about one in three goes to an idea nobody has tried yet.
- **Progress updates** every few experiments (or two hours) in the run's feed and as notifications.
- **Finishing early:** with `target:` in the spec, the run finishes once the best result reaches it.
  The lead can also finish a run whose goal is met. Either way the running experiments end, the
  end-of-run check runs and the report is written, as when the budget is spent.

## Watching and steering

`mypi ui` → Research shows each run as a workspace:

- **Focus card:** where the run is and what it focuses on (from the lead), plus one live line per
  agent ("Agent 2 · #14 · running tests").
- **Tell the team…:** a direction every agent sees, now and in every later prompt (for example
  "Focus on memory use, not speed"). You can retire a direction later.
- **Talk to the lead:** opens the chat with the run's lead in the panel on the right: ask what is
  happening, ask for a chart, change the plan (see [assistant](assistant.md)).
- **Board:** the ideas as columns (up next, working, worked, did not work). Move an idea to queue it,
  do it first, lower its priority, pause or drop it, or add your own.
- **Agents:** live cards; open one to read its transcript, tell it something, or stop it.
- **Experiments**, **Report**, and controls for mode, number of agents, lead on/off, pause, resume
  and stop.
- **Items:** when the metric reports per-item results (see the spec), each item's baseline, best and
  range, with the items that never changed folded away, plus the metric's notes.

The same from a terminal: `mypi research steer NAME "note"` (add `--agent 2` for one agent),
`mypi research agents NAME 4`, `mypi research mode NAME full`, `mypi research pause NAME`,
`mypi research resume NAME`, `mypi research stop NAME`, `mypi research log NAME`. In Pi:
`/research steer NAME note`, `/research mode NAME auto`, `/research agents NAME 4`.

## Questions and autonomy

Agents and the lead can ask you questions; each comes with a default.

| Mode      | Questions                                                                       |
| --------- | ------------------------------------------------------------------------------- |
| Ask       | Agents wait for you before risky steps; flagged wins are held for you           |
| Auto      | Agents keep working; an unanswered question is decided after 30 minutes         |
| Full auto | Nobody waits for you; questions are settled at once and you get progress alerts |

Answer in the browser (**Research → N waiting for you**, or on the run), in Pi (`/research inbox`) or in a terminal
(`mypi research inbox`, `mypi research answer 12 "yes"`). The first answer wins. When failures pile
up, the supervisor decides whether to pause and ask you (see above).

## Notifications

Settings → Notifications (or `mypi settings ntfy-topic NAME`): desktop pop-ups (notify-send on
Linux, `osascript` on macOS) and phone pushes through [ntfy](https://ntfy.sh). Phone pushes say only "a question is waiting" unless you allow the text,
because it passes through the ntfy server. **Send a test** (or `mypi notify test`) checks the setup.

You are notified of questions, finished or failed runs, progress updates, and runs paused by the
supervisor. Once a day (8:00 by default; `mypi settings summary-hour`) MyPi writes a **morning summary** from
its data, without a model call: experiments run, runs finished with their verdicts, questions
waiting, new findings and memory changes. It is also on **Home**, together with run cards, waiting
questions and what changed since your last visit.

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
  environment, and MyPi says so. bubblewrap is a Linux tool: on macOS (experimental) there is no
  sandbox, so runs there always work this way.
- All agents share your model login. When the provider limits you, MyPi lowers the number of agents,
  waits for the reset time, and continues. Waiting does not count against the `hours` budget.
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
agents: 3 max agents: 6 metric slots: 1 recheck: on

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
- Each command is one line (join steps with `&&`); ` #` starts a comment.
- Commands run in a sandbox that hides your home folder. Tools come from the system, the copy, or
  the folders listed under `path:`; agents are told the check command and those folders.
