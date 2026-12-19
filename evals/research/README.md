# Research evals

Layer 2 of the research bench (see [docs/dev/research-bench.md](../../docs/dev/research-bench.md)):
real research runs, with a real model, on small repositories whose problems are known. Run it by
hand before a release, with the installed build:

```sh
node evals/research/run.mjs --mypi /path/to/installed/mypi --minutes 60
```

| Folder       | What it checks                                                                                                                                                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup-trap` | A run whose setup refuses the copy (it has git remotes) and whose metric file was never committed fails before any agent starts, names both problems, and needs no model calls.                                                           |
| `puzzle`     | Three planted bugs behind 30 cases. Agents fix them; the result is scored on 30 hidden cases the agents never saw, so a fix that special-cases inputs shows.                                                                              |
| `repeat`     | One task run twice in one project. Its spec suggests caching price lookups, which never lowers the cost. The second run's first prompt must name that dead end under "What was tried here", and the second run must not measure it again. |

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
