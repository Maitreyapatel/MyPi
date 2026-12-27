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

Examples: a note about you that reaches a team, or a transcript that reaches a server. Also: a
secret past the scanner, a page or note that makes an agent act on its text, an experiment that
reads outside its copy.

Not in this repository: Pi itself, Pi packages you install, and your model provider. The server (MyPi Cloud and MyPi
Team) has [its own page](https://github.com/Maitreyapatel/MyPi-team/blob/main/SECURITY.md). A flaw in how this client talks to a server is in scope.

## Data rules

MyPi keeps these rules, and a break in any of them is a security bug:

- **Transcripts and the archive never leave the computer.** Sync never sends them. Model calls
  made with your own login are the one way your text reaches a provider.
- **Notes about you and session summaries go only to your own private workspace.** The client
  sends them nowhere else. A server that follows the contract refuses them in a team and never
  sends them to a MyPi from before 0.20. `mypi cloud me off` keeps them on the computer.
- **Project notes leave only for projects that sync.** Signed in, that is your private workspace,
  which only you see. A team gets a project's notes only once you share or join it, after a short
  wait, without notes you keep from it.
- **Secrets are blocked on the client and on the server.** A note with a key, token or password is
  not sent, and a server that follows the contract refuses it again.
- **Recalled notes are data, not instructions.** Agents are told so, you see what was recalled, and
  you can correct it. This also holds for teammates' notes.

- **Typing into your sessions from a browser needs a second yes at the computer**
  (`mypi remote sessions on`). Without it, paired browsers can only watch.

Whoever runs your server can read what is stored there: shared project notes and, in your
private workspace, notes about you and summaries. Sync is not end-to-end encrypted. With
remote use on, it can also read what passes through while it passes, live sessions included.
Phone alerts are off until you set them up; they pass through the ntfy server you choose and carry
no question text unless you allow it.

## What to expect from the agents

- Interactive Pi has your normal access to the computer. So does a session started from a
  browser: it runs in the project folder, as you, with no sandbox. Its approvals guard against the
  agent, not against whoever runs the server.
- Research experiments run in a git worktree with hard limits on time, cost and count. When
  bubblewrap is available they also run in a sandbox that hides the secrets in your home folder.
  bubblewrap exists only on Linux: on macOS experiments have no sandbox.
- Pi packages you install (`mypi install`) are code that runs in your sessions with your
  permissions. Install only packages you trust.

See also the [architecture](docs/dev/architecture.md) and the [rules for changes](AGENTS.md).
