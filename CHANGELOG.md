# Changelog

## 0.14.2

- **MyPi Cloud has an address: https://cloud.orqira.dev.** The first start in a terminal asks once:
  sign in to MyPi Cloud, or stay local. `mypi login` with no address signs in there.
- **One line installs MyPi:** `curl -fsSL https://cloud.orqira.dev/install.sh | sh`.
- Staying local still sends nothing. Scripts and other agents are never asked.

## 0.14.1

- **The Team page lists your private workspace apart.** Repositories that only you can see no
  longer show as shared projects, and the weekly digest covers teams only.
- **A server can say whether a team is invite-only** (`open` on a workspace in the protocol).
- **Source files have no length limit any more;** the style check only looks at user-facing text.

## 0.14.0

The first public release. MyPi is open source under the MIT license; see the [README](README.md)
and [ADR 0001](docs/adr/0001-open-client-closed-platform.md).

What MyPi does:

- **Memory with relevant recall:** MyPi learns notes from your sessions and adds only the ones that
  match your message. You see what was recalled, and every change can be undone.
- **Autoresearch with measured noise and confirmation:** agents try changes in private copies, and
  MyPi keeps only gains that clear the metric's noise. The result is measured again at the end.
- **A local dashboard:** `mypi ui` shows Home, Memories, Research, Team and Help in your browser.
  Ask MyPi answers questions about your notes and runs.
- **Claude Code and Codex:** `mypi connect` adds prompt hooks and an MCP server, so your notes and
  MyPi's tools work there too. MyPi learns from those sessions as well.
- **A team sync client:** `mypi team join LINK` shares project notes and research results with
  teammates. Notes about you never leave your computer.
- **Sign in, or stay local:** `mypi login` syncs each repository you work in to a private workspace
  on a server. `mypi cloud` shows what syncs, and `mypi cloud off` stops a repository.
- **From private to a team:** `mypi team create NAME` and `mypi team share --team NAME` move a
  repository into a team. Research and web notes wait for a teammate's OK again.
- **A first-run question:** MyPi asks once whether to sign in or stay local. Scripts answer with
  `mypi setup --cloud` or `mypi setup --local`.
- **The protocol package:** `packages/protocol` is the contract between this client and any server.
  It holds the wire types, limits, merge rules and a scenario table every server must pass.
- **macOS, as an experiment:** the browser, alerts, the sign-in token and the installer have macOS
  paths, and archives are named per system (`linux-x64`, `darwin-arm64`, `darwin-x64`). The authors
  have not run MyPi on a real Mac yet, and research has no sandbox there.

Fixed:

- **A note edited on your second computer is now accepted by the server.** Where a note came from
  never changes, so that field is no longer sent as an edit.
- **Versions are checked in words:** the client sends its API version and reads the server's at
  sign-in. It says "update MyPi" when needed.
- **Fewer calls while syncing:** sync asks for a member list only for projects with more than one
  member.
- **Sync survives a proxy that holds the live channel back:** MyPi notices a silent minute and
  syncs on a timer. Before, a teammate's change could wait five minutes.
- **Pi stays quiet in the background service too:** Pi sessions that run there no longer check for
  Pi updates or report usage, like the Pi that `mypi` starts. `PI_TELEMETRY` and
  `PI_SKIP_VERSION_CHECK` still override this.
