# Security

## Supported versions

Security fixes go into the latest release. Please update before you report a problem, and include
the output of `mypi --version`.

## Report a problem

Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and
choose **Report a vulnerability**. Only the maintainers see the report.

- Do not open a public issue for a security problem.
- Include a small, harmless way to reproduce it, and what you expected instead.
- Never send real tokens, transcripts or database files. Use made-up data.
- If a credential was exposed, revoke it first. Deleting it later does not remove it from Git
  history.

## In scope

Everything in this repository:

- the `mypi` command and its background service, including the local socket;
- the dashboard that `mypi ui` serves on `127.0.0.1`;
- remote use: pairing, signed calls, the live session channel and the session host;
- the hooks and the MCP server for Claude Code and Codex;
- the research sandbox and the limits on experiments;
- the team client and the sync contract in `packages/protocol`;
- `scripts/install.sh` and the release archive.

Examples: a note about you that reaches a server, a secret that gets past the scanner, a web page
or note that makes an agent act on its text, an experiment that reads files outside its copy.

Not in this repository: Pi itself, Pi packages you install, your model provider, and the servers
(MyPi Cloud and the team edition). A flaw in how this client talks to a server is in scope.

## Data rules

MyPi keeps these rules, and a break in any of them is a security bug:

- **Notes about you and transcripts never leave the computer.** Team sync never sends them. Model
  calls made with your own login are the one way your text reaches a provider.
- **Project notes leave only for projects you joined or shared.** They go after a short wait, so
  you can keep one private first.
- **Secrets are blocked on the client and on the server.** A note with a key, token or password is
  not sent, and a server that follows the contract refuses it again.
- **Recalled notes are data, not instructions.** Agents are told so, you see what was recalled, and
  you can correct it. This also holds for teammates' notes.

- **Typing into your sessions from a browser needs a second yes at the computer**
  (`mypi remote sessions on`). Without it, paired browsers can only watch.

Whoever runs your team's server can read the project notes shared with it. With remote use on,
it can also read what passes through while it passes, live sessions included. Phone alerts are off
until you set them up; they pass through the ntfy server you choose and carry no question text
unless you allow it.

## What to expect from the agents

- Interactive Pi has your normal access to the computer. So does a session started from a
  browser: it runs in the project folder, as you, with no sandbox. Its approvals guard against the
  agent, not against whoever runs the server.
- Research experiments run in a git worktree with hard limits on time, cost and count. When
  bubblewrap is available they also run in a sandbox that hides the secrets in your home folder.
  bubblewrap exists only on Linux: on macOS (experimental) experiments have no sandbox.
- Pi packages you install (`mypi install`) are code that runs in your sessions with your
  permissions. Install only packages you trust.

See also the [architecture](docs/dev/architecture.md) and the [rules for changes](AGENTS.md).
