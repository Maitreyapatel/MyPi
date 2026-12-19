# Troubleshooting

Start with `mypi doctor`. Each line is ✓ (fine), ✗ (needs fixing, with the fix below it) or ○
(optional). It only fails for ✗.

| Symptom                                      | Fix                                                                                                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mypi: command not found`                    | `~/.local/bin` is not on your PATH: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc` (`~/.zshrc` on macOS), then open a new terminal.                   |
| The installer says MyPi needs Node 24.22     | That Node was named with `MYPI_NODE`. Leave it out: the installer then finds your Node 24 or installs its own.                                                    |
| "No Node here suits MyPi" while installing   | Not an error: it lists the Nodes it skipped (another major, or built for Intel under Rosetta) and installs its own. `MYPI_NODE=/path/to/node` picks one.          |
| "MyPi's Node is gone"                        | The Node MyPi ran on was removed (an uninstalled nvm or Homebrew version). Run the install line again; it picks or installs one.                                  |
| "MyPi needs a Mac with Apple silicon"        | Intel Macs are not supported yet.                                                                                                                                 |
| Doctor: "An agent to do the work" ✗          | No agent can run yet; fix one of the lines under it. Sign in to Claude Code or Codex, or start `mypi` and type `/login` for Pi.                                   |
| Status line says `🧠 memory offline`         | The background service is not answering. Run `mypi daemon restart`. Chat keeps working meanwhile.                                                                 |
| A Pi package does not show up                | Start a new `mypi` session after installing. `mypi list` shows what is installed; `mypi doctor` lists packages that are not installed yet. npm packages need npm. |
| A package conflicts with MyPi                | Remove it with `mypi remove SOURCE`, or turn off its conflicting part with `mypi config`.                                                                         |
| Doctor: bubblewrap is installed but blocked  | Ubuntu 24.04 limits user namespaces. Allow them for bubblewrap with an AppArmor profile, or accept that experiments run in git worktrees without the sandbox.     |
| Doctor: sandbox "not available on macOS"     | Expected: macOS has no research sandbox and nothing to install. Experiments run in git worktrees only. See [macOS](install.md#macos).                             |
| Doctor: "git (Command Line Tools)" ✗         | Run `xcode-select --install` and follow the dialog. Research needs git.                                                                                           |
| Doctor or `mypi remote`: "not loaded now"    | macOS did not load the login item; it loads at your next login. Check System Settings > General > Login Items and allow MyPi.                                     |
| The installer says "was built for …"         | Each archive runs on one system (`linux-x64` or `darwin-arm64`). The install line picks the right one.                                                            |
| Notes are wrong or noisy                     | `/memory` → pick the note → Wrong or Forget. `mypi memory tidy` merges duplicates with the model.                                                                 |
| Something changed that you did not want      | `mypi memory journal`, then `mypi memory undo ID` with the id it shows.                                                                                           |
| A command you typed was "Unknown"            | MyPi suggests the closest command. To send a single word to Pi as a prompt, use `mypi -- word`.                                                                   |
| A research run failed at the baseline        | Read `baseline.log` in the run folder (`mypi research report NAME` shows where); the metric command must print the number from the repo root.                     |
| Experiments are all "broke"                  | The Experiments tab says why under each. For files outside `editable:` or a read-only file, widen `editable:` or add hints under `# Ideas`.                       |
| "Research needs a git repository"            | Run inside a git repo (`git init` and commit first).                                                                                                              |
| Setup or the metric says `command not found` | Run copies get your checkout's `node_modules` and top-level links. Put the tool folders under `path:` in `# Scope` (for example `.venv/bin, node_modules/.bin`).  |
| A run seems stuck                            | Open it in `mypi ui`: the focus card and Agents tab show what each agent does. Check **N waiting for you** on Research: in Ask mode, new work waits for answers.  |
| "Waiting for the model provider"             | Your login hit a usage limit. MyPi waits until the reset time and continues; nothing is lost. Lower the number of agents if it repeats.                           |
| A machine is "not ready"                     | `ssh HOST` must work without a password prompt, and the host needs git, rsync and setsid. `mypi research hosts test NAME` shows what is missing.                  |
| No phone alerts                              | `mypi settings ntfy-topic NAME`, subscribe to the same topic in the ntfy app, then `mypi notify test`.                                                            |
| No desktop alerts on a Mac                   | They come through `osascript`. Allow notifications for Script Editor in System Settings, then run `mypi notify test`. Over ssh there are none.                    |
| "You are signed out of the team"             | `mypi team login`. Your changes wait and go out once you are back.                                                                                                |
| "This server needs a newer MyPi"             | Run `mypi upgrade` ([install](install.md#update)). Your changes wait on this computer and go out after it.                                                        |
| "uses plain http" when joining               | Ask whoever sent the link for an https address. For a trial on a private network: `MYPI_TEAM_ALLOW_HTTP=1`.                                                       |
| A note was not shared with the team          | `mypi memory list` says why: `kept private`, `not shared: secret`, or it is about you. `mypi memory share N` shares a note that only looked personal.             |
| A teammate's note is wrong                   | `mypi memory wrong N` marks it wrong for everyone, or `mypi memory edit N "…"` to correct it. Undo with `mypi memory undo`.                                       |
| Signed up, but what now?                     | Read [Welcome](welcome.md): it says what MyPi is, where things are and what to do in the first hour.                                                              |
| The dashboard shows no project               | Sign this computer in with `mypi login`, then work in the project. `mypi cloud` shows what syncs, what can't and why.                                             |
| A folder doesn't sync                        | `mypi cloud` says why: switched off (`mypi cloud on`), no notes yet, or a shallow or empty git repository. Temporary folders without a git remote never sync.     |
| Asked if a folder is from my other computer  | The two folders have the same name. In that folder, `mypi cloud link` makes them one project; `mypi cloud link --not` keeps them apart.                           |
| The browser page does not load               | MyPi's background service stops after a while without use. Run `mypi ui` again; the bookmarked address works once it is running.                                  |

Logs: `~/.local/share/mypi/contexts/<id>/v5/daemon.log`.

## Remote use

- **The dashboard says the computer is offline.** It needs MyPi running and online there. With
  "start when you log in" on, it starts at login; otherwise any `mypi` command starts it. Check
  with `mypi doctor` at the computer.
- **"Pair this browser first".** The browser was never paired with this memory, or forgot it
  (Safari and in-app browsers do). Pair it again: see [remote use](remote.md).
- **"This computer allows viewing only".** Remote use is on in view mode. At the computer:
  `mypi remote on` for full use.
- **"That setting can only be changed at this computer".** Alerts and what leaves the computer
  are changed there, with `mypi settings`.
- **"Another copy of this memory is connected".** The memory's folder is in use on two computers.
  Use one of them.
