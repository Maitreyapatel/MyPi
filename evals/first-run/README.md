# First-run eval

How long a newcomer waits, from nothing, for MyPi's first kept change (0.32). Run it by hand before
a release; it needs the network, so it is not part of `pnpm check`.

## The goal finder alone

```sh
node evals/first-run/run.mjs goals --repos repos.json --install --out goals.json
```

`repos.json` lists public repositories, each at a fixed commit:

```json
[{ "url": "https://github.com/OWNER/REPO", "commit": "SHA" }]
```

Each is cloned into a scratch folder outside this repository (`--work DIR`, default a new folder
under the system's temporary folder) and checked out at its commit. With `--install`, its packages
are installed its usual way first: from its lockfile for Node, into `.venv` for Python, with
`cargo fetch` for Rust and `go mod download` for Go. A run can read the downloaded packages but
cannot download them itself.

A background service in a scratch home then measures the goals (`research/goals`), one
repository at a time, each for up to six minutes. It uses this checkout's `bin/mypi-dev` unless
`--mypi` names another. The table says, for each repository, the goals found with their values,
what was left out and why, the problems with their fixes, and the seconds it took. `--out` writes
it all as JSON.

A run's sandbox hides the home folder, except the toolchains inside it. In a scratch home, Rust
from rustup, Node from nvm or Python from conda installed in your own home cannot be seen, and a
Rust repository reports that `cargo` cannot run. `--direct` calls the goal finder in the eval's own
process instead, with your home: no background service starts and nothing is written there. It
needs `pnpm build` first.

## A whole first run

```sh
node evals/first-run/run.mjs first --home /tmp/fresh-home --download ./dist \
  --repo https://github.com/OWNER/REPO --install --agent claude-code --out first.json
node evals/first-run/run.mjs first --home /tmp/fresh-home-2 --download ./dist \
  --sample --agent claude-code --out sample.json
```

`--download` holds what a release offers: `install.sh` and this computer's
`mypi-VERSION-PLATFORM.tar.gz` with its `.sha256` (`pnpm release:pack` makes them). The home must
be new or empty. The eval installs MyPi into it with the release's installer, clones the
repository inside it, and runs `mypi try --pick 1 --agent AGENT` there. It follows the run to its
end, for up to `--minutes` (default 90).

`--model REF` picks the model instead, as `mypi try --model` takes it: `codex/gpt-6-luna`,
`claude-code/sonnet` or a Pi model. It names the agent, so `--agent` can be left out; if given, it
must agree. The eval passes it to `mypi try`, and the JSON and the line name it.

With `--install`, the repository's packages are installed after the clone, its usual way (as in
the goals mode), in the fresh home and outside any sandbox, as a person would. Without it, nothing
is installed. `--sample` replaces `--repo`: the eval runs `mypi try --sample --pick 1` from the
home, and MyPi makes its sample in `HOME/mypi-sample`, which needs no packages.

When `mypi try` finds no goal yet and its problem's fix names one command, such as "Install its
packages first: `npm install`.", the eval follows it once, as a newcomer would: it runs that
command in the repository, outside any sandbox, then runs `mypi try` again. The JSON records
`fixFollowed` (the command, and whether it worked), both runs of `mypi try` (`try` and `retry`,
each with its minutes), and the minute the fix ended (`fix`) and the goals were shown again
(`goalsAgain`). A fix that would change the computer rather than the repository, such as a global
install, `corepack` or `rustup`, is not followed.

It prints one line and writes JSON: the minutes, from the start, at which MyPi was installed, the
packages were installed (with `--install`), the goals were shown, the first change was kept and
the run ended, with the run's headline. The packages' time is part of every later minute. The JSON
also has the install steps (`packages`) and the goal lines `mypi try` showed (`goalsShown`). Only
the agent's sign-in is shared with the scratch home: `--agent-dir` for Pi (default `~/.pi/agent`),
Claude Code's or Codex's own folder otherwise.

The fresh home hides toolchains installed in your own home, as it would for a newcomer who has
none; system-wide ones (in /usr or /opt) stay visible.

The helpers in `lib.mjs` are tested by `tests/repository/first-run.test.mjs`.
