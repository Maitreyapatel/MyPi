# MyPi Cloud

MyPi works with no account: everything stays on your computer. Signing in adds three things:

- **Your notes on all your computers.** Project notes, notes about you and session summaries. What
  your agent learned on the desktop is there on the laptop.
- **A web dashboard** for your notes and research results.
- **Teams.** Share a project's notes with the people you work with.

MyPi Cloud is free during the beta, for one person or a team of up to 10. For a larger team,
[reach out to us](https://cloud.orqira.dev/contact). You can also run the server yourself with
[MyPi Team](https://github.com/Maitreyapatel/MyPi-team). It works the same, except that it has no private workspace: see
[your organisation's server](#on-your-organisations-server). On a work computer, read
[MyPi at work](at-work.md) first.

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

Once you are signed in, one screen says what syncs and what stays:

```text
Your notes sync to your private workspace on MyPi Cloud. No teammate sees it. The people who run the server can read it.
  ✓ project notes      4 projects · 212 notes
  ✓ notes about you    9 notes
  ✓ session summaries  31 summaries
  ✓ research results   2 runs
  · stays here         conversations, code, notes with a secret
Change any of these: mypi cloud, or Settings in the dashboard.
```

That is all you do. From then on every project joins your private workspace the first time you
work in it. Any agent's work counts: Pi, Claude Code, Codex, a research run or `mypi remember`.
`mypi status` and `mypi doctor` show a cloud line.

The dashboard is at [cloud.orqira.dev/app](https://cloud.orqira.dev/app), and these guides are at
[cloud.orqira.dev/docs](https://cloud.orqira.dev/docs).

Sign out with `mypi logout` (`--all` for every computer). Your notes stay on this computer.

## What syncs, and what never leaves

Your things live in three places:

| This computer only                   | Your private workspace (all your computers) | A team (projects you share)      |
| ------------------------------------ | ------------------------------------------- | -------------------------------- |
| Your conversations and their archive | Notes of every project you work in          | Notes of the projects you share  |
| Your source code                     | Notes about you                             | The team handbook                |
| Notes that contain a key or token    | Your session summaries                      | Research summaries and live runs |
| Your model keys and logins           | Notes you keep from a team                  | Your votes and comments          |
| Notes you mark "this computer only"  | Research results of your projects           |                                  |
|                                      | Your experts, from the day the server names |                                  |

The server also stores your name, your email address, a label for each signed-in computer and which one is your default. It
knows each project that syncs by its name and its git address, or an id.

Research results carry their run's evidence. Where you said yes for a project, the server also
keeps the evidence cards it posts on its pull requests: see
[Evidence](evidence.md#what-leaves-this-computer).

When a team connects GitHub, the server keeps the connection, the repositories the connecting
person can write to, and pull request facts. Pull request facts are numbers, branches, commits and
times: never code, titles, or who opened or merged one. From 0.34 it also keeps the `/mypi` lines
of a review, as rules in the reviewer's name, and when a rule was said again. It never keeps the
rest of a review, or who said a rule again. A line from someone who has not linked GitHub waits up
to 7 days, with their GitHub number. The people who run the server can read these too, and every
evidence card it keeps. The cloud's privacy page lists each one, and says when it goes.

If you link your GitHub account under Account → Security, the server keeps its number and login
until you unlink it or delete your account. On MyPi Cloud, linking asks for your MyPi password first,
when you have one. MyPi's answer to a rule line shows the rule and your
name in MyPi, and stays on GitHub as posted.

For the notes a team shares, each computer also sends how often they reached and helped its
agents, as numbers. The server shows only the totals. In a small team, a total can still tell one person's
part. `mypi settings team-share-use off` stops it.
What was already sent stays until this computer signs out, signs in again or is removed.

Only you see your private workspace. It is plain sync, without end-to-end encryption: the people
who run the server can read what is stored there, notes about you and summaries included. They
cannot read your password or your sign-in tokens.

Notes about you and session summaries never go to a team. Your MyPi can use one to answer a teammate
only when you send that answer, or where you allowed it. The server refuses them anywhere but your
private workspace, and MyPi from before 0.20 never receives them.

A research report can quote small pieces of code. The progress of a running run is shown while it
works and removed when it ends. To keep research results and progress local, run
`mypi settings team-share-runs off`.

**Remote use** (off unless you turn it on): the dashboard can also open this computer's MyPi,
from browsers you pair. What it shows then is read from the computer and passes through the
server, never stored. The server's operators and Cloudflare can read it in transit. See
[remote use](remote.md).

## Your private workspace

Every account on MyPi Cloud has a private workspace. Only you can see it.

- **Every project joins it on its own.** A git repository with a remote joins the first time you
  work in it. Any other folder joins once it has a note. MyPi says so in one line.
- **Notes about you and your session summaries are there too,** so each computer starts with
  them. Summaries of projects that do not sync stay on this computer.
- **A note that looks personal syncs too.** Only you see this workspace. The looks-personal check
  matters only when a project goes to a team.
- **Keep a note on this computer only** with `mypi memory private N --here`.
- **Nothing waits for an OK here.** In a team, notes learned from research or the web wait for a
  teammate's OK. In a workspace of one they do not.

```sh
mypi cloud            # what syncs, what can't and why, and the project you are in
mypi cloud off        # stop syncing this project, on all your computers, and delete its copy on the server
mypi cloud on         # sync it again, on all of them
mypi cloud me off     # keep notes about you and summaries on this computer
mypi cloud me on      # sync them to your other computers again
```

**Off once is off on all your computers,** until you run `mypi cloud on` on one of them. Your notes stay
on each. On the server the project goes with its notes, results and session summaries, and the notes
of it that you kept to yourself. The server remembers only a fingerprint of the project: not its
address, and not its name.

- **From another folder,** name the project: `mypi cloud off website`.
- **Without a network** it counts on this computer at once. The server hears of it when you are online, and
  deletes its copy then.
- **Your computer reads before the server deletes.** A note from the browser, or from a computer that is
  gone, stays with you.
- **It stays off when the folder becomes a git repository,** or the repository gets its first remote.
- **A repository with another address is a new project to MyPi,** and so is a plain folder that you
  rename. Switch that one off too.
- **`mypi cloud on` sends what each computer wrote meanwhile.** Of a note that two of them changed, your
  last change counts.
- **When a team has the repository, it is the team's project.** What you wrote before stays with you,
  until you run `mypi team share`.
- **Upgrade each of your computers.** One with a MyPi older than 0.35.8 can still bring the project back
  under a new address.

`mypi cloud me off` is the same as `mypi settings cloud-sync-me off`. What is already on the server
stays there until you forget those notes.

To choose projects one by one, turn the automatic part off: `mypi settings cloud-sync off`. Then
only `mypi cloud on` adds a project.

**Signed in before 0.20?** After the upgrade, notes about you, your summaries and every project
with notes start syncing at once. A one-time notice says so: in the terminal, in Pi, in the
dashboard and in one desktop alert. Notes you kept on this computer before 0.20 stay there.

## Your memory on the dashboard

**Memory** in the dashboard shows what every computer of yours synced, from any browser or phone:

- **Where you left off** in each project: the goal, next step and open threads of your latest
  session there, and on which computer.
- **Learned recently,** across projects, and what **needs you** (notes waiting for an OK, conflicts).
- **Sessions:** your session summaries by day, with search. **Forget** removes one from all your
  computers.
- **Projects and topics:** each project's notes, grouped the way one of your computers groups them
  (pick which). About you, and notes you kept to your own computers, have pages of their own.

Topic names and computer names are shown only to you, never to teammates. The people who run the
server can read them, as they can read your notes. Topics show once a computer runs MyPi 0.22.

## Agents and your default computer

**Agents** in the dashboard lists your experts from all your computers, also with every one of them off. **Use it**,
**Not now**, a new name and your own words work there. Your computers take the change when they next sync. An expert
that rests on a note kept to one computer is listed only while that computer is on, and says so.

Work starts on your **default computer**: a session with an expert, a session from **Work**, a run from the board, and
the goal of **Get started**. The menu beside each start offers your other computers that are on. The first start asks
which one is your default; **Computers** changes it.

- Starting needs [remote use](remote.md) with sessions on that computer, and a browser you paired.
- MyPi Cloud names on its privacy page the day it starts keeping your experts. Until then, Agents lists those of your
  computers that are on.

## How a project is matched on your other computers

| The project                         | Matched on another computer by                                       |
| ----------------------------------- | -------------------------------------------------------------------- |
| A git repository with a remote      | Its remote                                                           |
| A git repository without a remote   | Its first commit. A shallow clone or an empty repository can't match |
| Your home folder                    | Your home folder there                                               |
| Any other folder                    | Its own id. MyPi asks once on the other computer (below)             |
| Notes from MyPi 0.4 with no project | They sync as one project                                             |

A plain folder with the same name as one from your other computer gets one question:

```text
Is /home/ann/site the same as site from your other computer? In that folder: mypi cloud link (yes) or mypi cloud link --not.
```

Answer in that folder with `mypi cloud link` (yes) or `mypi cloud link --not` (keep it apart). To
link a folder by hand, run `mypi cloud link NAME` in it, with the project's name from your other
computer.

Adding a git remote later keeps the project's notes, on every computer. Folders in temporary
directories without a git remote never join on their own.

## From private to a team

```sh
mypi team create "Acme Robotics"       # or create the team in the dashboard
mypi team share --team acme-robotics   # in the project
mypi team invite --team acme-robotics  # a link for one person
```

`team share` shows each note that goes, then moves the project from your private workspace into the
team. **What it shows is all that goes.** Words you had corrected, notes you had marked wrong, notes
you keep and notes that look personal stay on your own computers. So do lines of your runs' results
that have words of a note you keep; a run that another computer did goes with its numbers only. If
something can't leave, nothing goes.

When there are other notes to share by the time you say yes, from another computer or a session that
just ended, nothing goes either. You see the new list first. Everyone in the team gets the project.
Research and web notes wait for a teammate's OK again.

A project syncs to one place. If your team already has it and you join that team, the team's
project is used. The notes of your private copy that the team does not have stay on your own
computers, and say "stays private". `mypi memory share N` sends one.

Other notes from before the team had the project wait for you. In the browser they say "not shared
yet", and `mypi team share` shows them. New words of such a note wait too. So does a correction that
another computer of yours had not sent by then, and what MyPi learns later from a session before
that. A note that waits is only on the computer where it was written.

Notes about the team rather than one project ("We squash-merge") go in the
[team handbook](team.md#team-handbook). You can also invite people from the team's Invites tab in the dashboard.
More in [Teams](team.md).

## On your organisation's server

The team edition has no private workspace. Notes about you, session summaries and experts stay on this
computer there. Projects you share with a team still go to the team.

## If something is wrong

- **"This server needs a newer MyPi":** run `mypi upgrade`. Your changes wait on this computer
  and go out after it.
- **Nothing syncs:** `mypi cloud` shows the state. "Signed out" means `mypi login` again; "offline"
  fixes itself when the network is back.
- **Changes from teammates take a minute:** normally they arrive at once. Some proxies hold the
  live channel back; MyPi notices the silence and syncs about once a minute instead.
- **A project does not sync:** `mypi cloud` lists each project that can't, and why. It may be
  switched off (`mypi cloud on`), or have no notes yet or a shallow git history. Or MyPi waits for
  your answer (`mypi cloud link`).
