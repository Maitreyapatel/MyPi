# Memory evals

Tools that measure what memory does on real work. Run them by hand, before and after a change to
recall or learning ([AGENTS.md](../../AGENTS.md), product rule 6). The synthetic eval in
`tests/memory/recall.test.ts` runs in `pnpm check`. These tools need a real memory, so they do not.

| Tool                 | What it measures                                                                                                                                                         | Model calls                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `run.mjs`            | Every message typed in a period goes through recall again, as of when it was typed. Per agent: how many messages got notes, and how many notes and tokens each got.      | none                        |
| `run.mjs --judge`    | A model says which notes help each message. You get the share of shown notes that help (precision) and the share of helpful notes that were shown (coverage).            | one per message, then saved |
| `run.mjs --learning` | Learning runs again on the last sessions and saves nothing. You get the notes it would add, and how many it left out as known, not in the transcript, or over the limit. | up to three per session     |
| `audit.mjs`          | Counts over the whole memory: active notes, notes ever used, and what the recall log says each agent was shown, cited and acted on.                                      | none                        |
| `synthetic.mjs`      | Nothing: it writes a small made-up memory, so you can try the tools with no private data.                                                                                | none                        |

## Run them

Give the tools a **copy** of a memory folder, never the memory MyPi is using. A backup listed by
`mypi memory backups` is such a copy. So is the file this makes:

```sh
mkdir -p ~/mypi-eval/vault
sqlite3 ~/MyPi/Personal/mypi.sqlite "VACUUM INTO '$HOME/mypi-eval/vault/mypi.sqlite'"
export MYPI_EVAL_VAULT=~/mypi-eval/vault      # or pass --vault to each tool
```

Build first: the tools run the built code, and each result names the commit it was built from.

```sh
pnpm build
node evals/memory/audit.mjs
node evals/memory/run.mjs --end 2026-12-13T23:00:00Z --out ~/mypi-eval/before.json
node evals/memory/run.mjs --end 2026-12-13T23:00:00Z --judge --max 80
node evals/memory/run.mjs --end 2026-12-13T23:00:00Z --learning --sessions 10
```

To try them with no memory of your own:

```sh
node evals/memory/synthetic.mjs /tmp/made-up-memory
node evals/memory/run.mjs --vault /tmp/made-up-memory --end 2026-01-31T00:00:00Z
node evals/memory/audit.mjs --vault /tmp/made-up-memory
```

`tests/memory/eval-tools.test.ts` runs all of them on that made-up memory, with a scripted model.

## Options of `run.mjs`

| Option                       | Meaning                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--vault DIR`                | The folder that holds `mypi.sqlite`, or that file. Default: `MYPI_EVAL_VAULT`.                                     |
| `--end ISO`                  | The end of the period. Default: now. Fix it, and two runs cover the same messages.                                 |
| `--days N`                   | How many days before the end. Default 14.                                                                          |
| `--hook-brief start\|prompt` | When Claude Code and Codex get the brief: at session start (before 0.24) or with the first message.                |
| `--review`                   | First flag notes for a look as the daily job does at the end, until no more are flagged. Counts in `meta.review`.  |
| `--judge`                    | Ask your model which notes help. `--max N` messages at most (default 100), spread over the period.                 |
| `--cache FILE`               | Where verdicts are saved and reused. Default: `eval/judged.jsonl` beside the memory file.                          |
| `--learning`                 | Learn again from the last `--sessions N` sessions before the end (default 10) instead of replaying messages.       |
| `--out FILE`                 | Also write the result with one row per message. That file holds the messages themselves, so it is private as well. |

## Read a result

Each tool prints one JSON result. `meta` says where it came from: `commit` and `dirty` (the
checkout had changes), `version`, `end`, and the model that judged or learned. `embedder` names the
local search model; `null` means notes were matched by their words only
(`mypi memory install-search` installs it).

- `agents`: what recall would bring now, per agent. `withNotes` is the share of messages that got
  at least one note; `flaggedShare` is the share of shown notes that carry a review flag.
- `logged`: what the recall log says happened in the same days. `recalls`, `shown`, `cited` and
  `applied` count what MyPi showed unasked. `searches`, `found` and `foundCited` count what agents
  searched for themselves (0.27). They are apart, so the cited share keeps its meaning.
- An agent `unknown` is a session id that names no agent and whose transcript was never read.
  In the audit, `unread` counts the rows whose transcript was never read.
- An agent `research` is the research runs (0.33). A run searches under its own id,
  `research:<run id>`, so it only has `searches`, `found` and `foundCited`. It adds nothing to
  what MyPi showed unasked, and a run has no transcript, so it is never `unread`.

To compare a change, use the same copy, the same `--end` and the same `--cache` before and after.
Only `meta.commit` should differ. A change to the review reasons only shows with `--review`: only
the daily job writes flags, so a copy has just the flags of the release that used it. The judge reuses saved verdicts whichever model gave them; lines
saved from 0.27 on name their model.

## What the tools change

Nothing in the folder you give them, except the verdict cache.

- `run.mjs` copies the memory to a temporary folder first and removes it at the end. Opening a
  memory migrates it, and the judge counts its model calls there.
- `audit.mjs` opens the file read-only, as it is. It works on a memory from an older release.
- `--learning` reads the session files the memory names, so run it on the computer that wrote
  them.

## Never in the repository

Results, verdict caches and memory copies hold private notes and messages. Keep them outside the
repository, or under `.local/`, which git ignores.
