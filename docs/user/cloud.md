# MyPi Cloud

MyPi works with no account: everything stays on your computer. Signing in adds three things:

- **Your project notes on all your computers.** What your agent learned on the desktop is there on
  the laptop.
- **A web dashboard** for your notes and research results.
- **Teams.** Share a repository's notes with the people you work with.

MyPi Cloud is a separate, closed-source service. Your organisation may run its own server instead
(the team edition); everything on this page works with either.

## Sign in

```sh
mypi login                           # MyPi Cloud
mypi login https://mypi.example.com  # the server you name
```

Your browser opens. Sign in or create an account there, then approve this computer. On a machine
without a browser, add `--no-browser` and approve the code the terminal shows on another device.

The first time you start MyPi in a terminal it asks once whether you want to sign in or stay
local. Scripts answer up front: `mypi setup --cloud` or `mypi setup --local`. `mypi login` signs in
to MyPi Cloud ([cloud.orqira.dev](https://cloud.orqira.dev)); `mypi login URL` names another server, for example your
organisation's.

The dashboard is at [cloud.orqira.dev/app](https://cloud.orqira.dev/app), and these guides are at
[cloud.orqira.dev/docs](https://cloud.orqira.dev/docs).

Sign out with `mypi logout` (`--all` for every computer). Your notes stay on this computer.

## What is sent, and what never is

| Sent to the server                                                      | Never leaves your computer                |
| ----------------------------------------------------------------------- | ----------------------------------------- |
| The name and git address of each repository that syncs                  | Notes about you (your preferences)        |
| Project notes: facts, conventions, decisions, lessons, commands         | Your conversations with coding agents     |
| Research results you share: a summary and a report                      | Your source files                         |
| A running research run's progress: goal, the number, recent ideas tried | Notes you keep private                    |
| Your votes and comments                                                 | Your model keys and logins                |
| Your name, your email address, and a label for each signed-in computer  | Notes that seem to contain a key or token |

A research report can quote small pieces of code. The progress of a running run is shown while it
works and removed when it ends. To keep research results and progress local, run
`mypi settings team-share-runs off`.

The people who run the server can read what is stored there. They cannot read your password or
your sign-in tokens.

**Remote use** (off unless you turn it on): the dashboard can also open this computer's MyPi,
from browsers you pair. What it shows then is read from the computer and passes through the
server, never stored. The server's operators and Cloudflare can read it in transit. See
[remote use](remote.md).

## Your private workspace

Every account has a private workspace. Only you can see it.

- **A repository joins it the first time you work there** after signing in, with the project notes
  you already had. MyPi says so in one line. The repository needs a git remote: that is how the
  same repository is recognised on another computer.
- **A note that looks personal stays local** (first person, a preference, your name). Share one
  anyway with `mypi memory share N`; keep one back with `mypi memory private N`.
- **Nothing waits for an OK here.** In a team, notes learned from research or the web wait for a
  teammate's OK. In a workspace of one they do not.

```sh
mypi cloud            # your account, what syncs, and the repository you are in
mypi cloud off        # stop syncing this repository and delete its copy on the server
mypi cloud on         # sync it again
mypi cloud on --all   # every repository MyPi has notes for
```

To choose repositories one by one, turn the automatic part off:
`mypi settings cloud-sync off`. Then only `mypi cloud on` adds a repository.

## From private to a team

```sh
mypi team create "Acme Robotics"       # or create the team in the dashboard
mypi team share --team acme-robotics   # in the repository
```

`team share` shows which notes go, then moves the repository from your private workspace into the
team. Everyone in the team gets it. Research and web notes wait for a teammate's OK again.

A repository syncs to one place. If your team already has it and you join that team, the team's
project is used; your earlier notes go to the team only when you run `mypi team share`.

Invite people from the team's Invites tab in the dashboard. More in [Teams](team.md).

## If something is wrong

- **"This server needs a newer MyPi":** run `mypi upgrade`. Your changes wait on this computer
  and go out after it.
- **Nothing syncs:** `mypi cloud` shows the state. "Signed out" means `mypi login` again; "offline"
  fixes itself when the network is back.
- **Changes from teammates take a minute:** normally they arrive at once. Some proxies hold the
  live channel back; MyPi notices the silence and syncs about once a minute instead.
- **A repository does not appear:** it needs a git remote (`git remote add origin URL`), and it
  must not be switched off (`mypi cloud on`).
