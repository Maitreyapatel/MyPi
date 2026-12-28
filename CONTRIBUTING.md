# Contributing

Thanks for helping with MyPi. Read [AGENTS.md](AGENTS.md) first: its rules apply to every change,
whether a person or an agent writes it.

## Set up

You need Node 24.22 or newer (`.node-version` names the tested one), pnpm 10 and git. On Linux,
install `bubblewrap` too, so the sandbox tests run. MyPi runs on Linux x64 and on Macs with Apple
silicon ([what differs](docs/user/install.md#macos)); it is developed on Linux.

```sh
pnpm install
pnpm repo:setup          # once per clone: installs the git hooks
pnpm check:quick         # while you work: types, and lint, format and tests of what you changed
pnpm check               # build, types, lint, format, tests, docs links, style, colours
bin/mypi-dev doctor      # run the CLI from the sources, no build needed
```

`pnpm check` takes 2 to 10 minutes, depending on the computer. Run it once, when your change is complete
and committed, and paste its summary into the pull request. What tests have to keep to is in
[AGENTS.md](AGENTS.md#tests).

## Branches and pull requests

- Work on a topic branch. The hooks block commits on `main`, secrets, files over 2 MiB and
  whitespace errors. The pre-push hook runs `pnpm check`, unless this exact code passed it today.
- `main` only moves by merge commits: open a pull request, get a review, merge with `--no-ff`.
- Say what changed, what you deleted and what you ran. A change in behaviour needs a run with a
  real model once; say that you did it.
- Update the docs with the code: `README.md`, `docs/user`, and a `CHANGELOG.md` entry of at most
  two sentences.

## Plain language

Every sentence a user reads is short and plain: at most 25 words, saying what happened and what to
do next. `pnpm check:style` checks the strings in the code for length and for a list of stiff
words, and the user docs for the same words.
Write docs the same way.

## Where things live

| Folder               | What it holds                                                                |
| -------------------- | ---------------------------------------------------------------------------- |
| `apps/mypi`          | The CLI, the launcher and the background service                             |
| `apps/web`           | The dashboard (React), with the user docs bundled as Help                    |
| `packages/shared`    | Paths, the socket client, types, the settings table                          |
| `packages/memory`    | The database, notes, session readers, search, learning                       |
| `packages/research`  | Specs, the sandbox, agents, the metric, the coordinator, the lead            |
| `packages/assistant` | The chats in the dashboard and their tools                                   |
| `packages/extension` | The extension Pi loads; it talks only to the background service              |
| `packages/mcp`       | The prompt hook and the MCP server for Claude Code and Codex                 |
| `packages/team`      | The team client: sign-in, the sharing guard, sync                            |
| `packages/protocol`  | The contract with servers: wire types, limits, merge rules, scenario table   |
| `tests`              | Unit and end-to-end tests; `tests/helpers` has the stand-in server and fakes |
| `docs/user`          | The user guides; `commands.md` is generated                                  |

The [architecture](docs/dev/architecture.md) page explains how the parts fit together.

## Add a command

1. Add one line to the table in `apps/mypi/src/commands/registry.ts`. Help, typo suggestions and
   the docs come from it.
2. Write the handler: `apps/mypi/src/index.ts` for a top-level command,
   `apps/mypi/src/commands/memory.ts` or `research.ts` for those groups, `packages/team/src/cli.ts`
   for `mypi team`.
3. Run `pnpm docs:commands` to regenerate `docs/user/commands.md`. A test fails until you do. It
   also checks that every `mypi …` command in the docs exists.

## Add a setting

Add one line to the table in `packages/shared/src/settings.ts`. `mypi settings`, the checks in the
background service and the settings reference all read that table. Then run `pnpm docs:commands`.

## Change the sync contract

`packages/protocol` is the contract between this client and every server. Servers are separate
products and cannot change in the same commit as the client.

- A change there needs a version note in `CHANGELOG.md` that says what servers must do.
- Raise `TEAM_API` in `packages/protocol/src/version.ts` when an older server or client could not
  follow the change.
- Add or update a row in the scenario table (`packages/protocol/src/scenarios.ts`) for every rule.
- Keep the package free of dependencies.

See [ADR 0001](docs/adr/0001-open-client-closed-platform.md).

## Memory changes

A change to search or learning needs a before and after: the synthetic eval in
`tests/memory/recall.test.ts`, and `mypi memory eval` on your own notes.

For a before and after on real messages, use the tools in [`evals/memory`](evals/memory/README.md).
They work on a copy of a memory with a fixed end time, so two runs can be compared.

## A new Pi version

Pi may change the format of its session files, and MyPi reads them by byte position. Before a
release that moves to a new `@earendil-works/pi-coding-agent`:

1. Read Pi's changelog for session format changes.
2. If the format changed, the memory migration that ships with it backs up the session folders and
   resets `indexed_offset` and `extracted_offset`, so sessions are read again from the start.
3. Run the Pi journey tests (`tests/e2e/pi-journey.test.ts`) and a real session with `bin/mypi-dev`.
4. Say in the changelog which Pi version the release uses.

## Releases

The tag `vX.Y.Z` is set on the commit that was checked and packed. `pnpm release:pack` on it names the
archive `mypi-X.Y.Z-<os>-<arch>.tar.gz` and puts `install.sh` next to it. `pnpm release:verify --archive FILE`
checks it, and `pnpm release:next` installs a local build in a home of its own (run it as
`.local/mypi-next`).

The `<os>-<arch>` part is the machine that packs: `linux-x64` or `darwin-arm64`
(`scripts/release-platform.mjs`). An archive holds native modules for that machine only, so nothing
is cross-built. A release has both archives:

- `linux-x64`: packed on Linux from the tag (`pnpm release:pack`, then `release:verify
--strict-node`, which needs the Node version `scripts/install.sh` pins).
- `darwin-arm64`: packed and tested by the hand-started CI job, on the branch that becomes the
  release: `gh workflow run ci.yaml --ref BRANCH -f job=macos-release -f candidate=true`, then
  `gh run download`. From the tag it works too, without `candidate`. When Actions cannot run,
  `sh scripts/macos-release.sh vX.Y.Z` on a Mac does the same steps from the tag.

`release:verify` refuses an archive that names its owner, carries extended attributes or `._`
files, mentions the machine that built it, or whose native modules do not load.

MyPi's own Node is pinned in `scripts/install.sh` (`node_version` and a sha256 per platform, from
`https://nodejs.org/dist/vX.Y.Z/SHASUMS256.txt`). Move it to the newest Node 24 security release
before a release; CI and `release:verify --strict-node` read it from there.

## Security

Do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).

## License

MyPi is [MIT licensed](LICENSE). By contributing you agree that your work is released under it.
