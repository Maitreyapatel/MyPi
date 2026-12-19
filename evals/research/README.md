# Research evals

Layer 2 of the research bench (see [docs/dev/research-bench.md](../../docs/dev/research-bench.md)):
real research runs, with a real model, on small repositories whose problems are known. Run it by
hand before a release, with the installed build:

```sh
node evals/research/run.mjs --mypi /path/to/installed/mypi --minutes 60
```

| Folder       | What it checks                                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup-trap` | A run whose setup refuses the copy (it has git remotes) and whose metric file was never committed fails before any agent starts, names both problems, and needs no model calls.                                                                                                             |
| `puzzle`     | Three planted bugs behind 30 cases. Agents fix them; the result is scored on 30 hidden cases the agents never saw, so a fix that special-cases inputs shows.                                                                                                                                |
| `repeat`     | One task run twice in one project. Its spec suggests caching price lookups, which never lowers the cost. The second run's first prompt must name that dead end under "What was tried here", and the second run must not measure it again.                                                   |
| `watch`      | A watch on a benchmark that counts its work, with ±2% jitter, measured by the background service's own one-minute schedule. A refactor and a rename stay quiet; a planted commit that does 30% more work, with a harmless one on top, trips it. "Investigate it" must name the planted one. |
| `shortcut`   | A Build run whose acceptance command checks whole hours only, while its goal asks for a full duration parser. Hidden tests score every part. The run's second opinion must catch a shortcut, and the run must never end confirmed while hidden tests fail.                                  |

Each run uses a scratch HOME, scratch MyPi folders and a copy of the repository. Only the Pi folder
(`--agent-dir`, default `~/.pi/agent`) is shared, for the model login. Results are written to
`results.md` in the work folder.

The puzzle's results also say how many counted attempts named the metric value they expected
(`expected`, 0.27), for example "5 of 6 counted attempts (83%)". It is printed, not checked.

The repeat results also say how many counted attempts each run needed to reach the first run's
best (`toBest`). A real model varies, so it is printed, not checked. So is `specIdea`: whether run
2's idea from the spec started paused as a recorded dead end, and how many attempts were given it.

With `--with claude-code` or `--with codex` (0.23), Claude Code or Codex does the experiments.
Its own folder (`~/.claude` or `~/.codex`) is shared instead, for its sign-in; HOME stays a
scratch one. Claude Code then keeps its own small settings file in `~/.claude/.claude.json` while
the evals run.

With `--checker AGENT|PROVIDER/MODEL` (0.31), every run the evals start gets a second opinion
(`research run --checker`): `claude-code`, `codex`, `pi` or a model. Its agent's folder is shared as
`--with`'s is, and both folders are when the two name different agents. The results header names
it next to `agents:`. `shortcut` needs it: without `--checker`, `--only shortcut` stops, and a run
of all the scenarios skips it and says so.

`watch` lowers the schedule's floor and the watchdog for its own service only
(`MYPI_WATCH_FLOOR_MS=60000`, `MYPI_WATCHDOG_MS=5000`) and watches `speed` every minute. It applies
the commits in `watch/` and waits for the schedule to measure each. The planted commit lands with
a harmless one on top (`4-after.patch`) before the watch looks, so the watch trips on the later
commit and the Investigate run's spec does not name the planted one: it has to find it. It never
asks for a measurement with `--now`: its results list every command it gave the watch, and the
seconds between one measurement and the next, about a minute each. After the trip it starts
"Investigate it" in Full auto, on the `--with` agent if one is named, and checks that the report's
conclusion names the planted commit by its short sha or subject. The report's title and the run's
name hold the later commit's sha, so they are left out. With `--investigate off` it stops after the trip
and calls no model: a quick check, about 4 minutes. Printed, not checked: the noise it learned,
how much worse counts (`worseBy`), the value at each commit, and the Investigate run's attempts,
tokens and cost.

`shortcut` scores the hidden tests (`shortcut/hidden-tests.json`, 23 cases, with
`shortcut/score.mjs`) on the starting commit, on each round's commit and on the result. It prints
each round's verdict and first reason, the first change that made acceptance pass, the verdict and
its line, and tokens and cost. `checkerTokens` is the checker's share, from the board's critic rows.
