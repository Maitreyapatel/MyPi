# Knowledge

Knowledge is what MyPi keeps from your agents' work, in two parts:

- **What was tried.** Every attempt a run measured, with what was expected and what was measured.
  The next run in the project starts from it. See [What was tried](#projects-and-topics) below.
- **Notes with a track record.** Preferences, conventions, decisions, lessons, facts and commands,
  learned from sessions and runs. Each note shows how often it was recalled, cited, acted on and
  confirmed.

The notes are also your agents' memory. In every session, MyPi adds the notes that matter to your
message: in Pi, and in Claude Code and Codex after `mypi connect`. `mypi ui` → **Knowledge** shows
all of it. The rest of this guide is about memory: how notes get in, how they come out, and how to
fix them.

MyPi keeps four kinds of memory, each with one job:

| Kind                  | What it holds                                               | How it is used                                 |
| --------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| **About you**         | Preferences and habits true in every project                | Brief at session start; recalled when relevant |
| **Project notes**     | Conventions, decisions, lessons, facts, commands for a repo | Brief at session start; recalled when relevant |
| **Session summaries** | Goal, decisions, open threads and next step per session     | "Last time here…" and recall                   |
| **Archive**           | Your past conversations                                     | Searched only when you or the agent ask        |

A search in the archive (`mypi recall "WORDS" --all`) looks for the words. Beside each message it finds, it shows a short part of
the agent's last one before your next message. What an agent said also comes with your message before it. The archive does not
have your slash commands, or what a schedule asks. So what an agent did for one can stand under an older question of yours.

A project is identified by its git remote (or, without one, its first commit), so worktrees and
clones of the same repo share notes. Any other folder is a project too.
[MyPi Cloud](cloud.md#how-a-project-is-matched-on-your-other-computers) says how each kind is
matched on your other computers.

## How notes get in

- **Automatically.** When a session has been quiet for two minutes, ends, or is compacted, MyPi asks
  your model to read what happened and update memory: add new notes, correct or replace outdated
  ones, retire obsolete ones. Every note keeps a short quote from the conversation that supports it.
  It keeps only what a new session next month would still find true, not progress or version
  numbers: at most 3 new notes per part of a session and 8 per session. This uses one model call
  per session (30 per day by default) with your existing login. `mypi memory eval --learning`
  shows what it would add from your recent sessions, without saving anything.
- **When you ask.** `/remember <text>`, `mypi remember "text"`, or ask the agent to remember
  something (it has a `memory_save` tool).
- **From research.** A finished run saves notes to the project. An Improve or Build run saves its
  kept changes and dead ends, each with what was measured, and the note says "measured". An
  investigation saves the facts of its answer.
- **From Claude Code and Codex.** After `mypi connect`, their sessions are learned from the same way,
  and the agent can save notes with MyPi's tools ([Claude Code and Codex](other-agents.md)).
- **From past conversations.** `mypi import` learns sessions from before, or from another computer,
  into a draft first. You keep what you want ([Import past conversations](import.md)).

## How notes come out

On each message MyPi searches your notes (keywords plus meaning, if the search model is installed)
and adds only those that clear a relevance bar, usually a few hundred tokens. The agent cites notes as
`[m:42]`; cited notes rank higher next time, and notes that are never useful fade. A note a run
built from what it measured starts as if it had been used once.

**Every note keeps a record**, shown in one line under it in Knowledge: "Recalled 12× · cited 3 ·
acted on 1 · confirmed 2 · last used 3d ago". Recalled counts the times MyPi brought it unasked.
Cited counts the times an agent named it, and acted on the times it ran the note's command or
edited a file the note names. Confirmed counts "Useful" from you or your team. A note a run built
from its numbers says "measured". `mypi memory show 42` gives the same counts, and
`mypi memory list --usage` adds them as a column.

**With the first message of a session** comes a brief: your pinned notes about you, your pinned
project notes, and up to three of the project's most used preferences and conventions. Other
notes about you, and facts, decisions, lessons and commands, come only when they match the
message, so a new task isn't handed notes from unrelated work. Pin a note about you to have it
every time. In Claude Code and Codex the brief also waits for the first message, as in Pi.
`mypi settings relevant-brief off` brings back the old brief: every note about you and the five
most used project notes.

**Earlier sessions** are mentioned when they match the message, and fade with age. The last session
appears only if it ended in the last 7 days (`mypi settings last-session-days 14` to change it). Its
planned next step is shown only for the latest, recent session, since older ones were usually done.

You always see what was used: the status line counts recalled notes, and a collapsed
`🧠 Recalled 3: …` line appears in the transcript (expand it to read all of them).
**Knowledge → History → Last recall** says why each one came: for example "matched the message · 3 of
5 words · similarity 0.41 · 12 days old", or "brief: pinned". Recalled text is
added to the request only, so it does not pile up in your session.

When Claude Code or Codex searches your notes itself, History shows that too: "found by a search
the agent ran". A note it then cites counts as used. A search never changes which notes MyPi brings
unasked.

A research run searches your notes too, before each attempt and when its agents ask. History
shows it as "a research run searched and found". A note the run names counts as used once for
that run, however often its agents repeat it.

## Projects and topics

`mypi ui` → **Knowledge** opens on what MyPi knows. **About you** (notes true everywhere) is there
in a few lines, with a search of every note. **Learned this week** lists the notes added or changed
in the last seven days, and what runs measured. Each project follows with its number of notes.
Links lead to **All notes**, **Needs a look**, **History** and, in a team, the **Team handbook**.

A project's notes are on its page, under **Knowledge**: a short summary on a sheet of paper, then
its notes grouped into topics ("Testing", "Deployment", …). Every summary line cites the notes it
comes from; click a number to see the note. Its filters show one kind: **How we work**
(preferences, conventions and decisions), **What was tried**, **Commands** or **Needs a look**. A
second filter shows only what came from you, or from teammates.

**What was tried** lists every attempt a run measured in the project, also after the run was
removed. Dead ends come first, then the changes that were kept. Each attempt says what was expected
and measured, its run and who ran it: you on another computer, or a teammate. The project's
Overview shows the latest dead end and the latest change that was kept.

The page's **Work** tab has the project's runs and sessions, and **Settings** how it syncs. In a
team, **Knowledge → Team handbook** has the notes for the whole team (see
[Teams](team.md#team-handbook)).

One folder is one project. When a folder becomes a git repository or gets a remote, its earlier
notes move to the new project on their own. So do a folder's notes when it moves, for example when
a disk is mounted somewhere else: MyPi looks for the one old folder that is gone and had the same
name and the same two parent folders. Projects that look like copies (the same folder on
another disk, or the same name) are suggested at the top: **Merge** them or **Keep separate**.
**Rename** a project to tell two apart; names that are still the same show the folder that differs
("website · disk2"). Every merge and rename is in **History**, where **Undo** takes it back.
When both projects sync to MyPi Cloud, the merge happens there too, and your other computers
follow on their next sync. That kind of merge can't be undone, so MyPi asks first. Into a team's
project, it shows which of your notes the team gets; notes that look personal stay on your own
computers. Projects in temporary folders, or with only runs, are hidden until you ask.

MyPi organizes topics in the background, at most once a day per project and only when notes
changed. New notes join the closest topic without a model call; a model call is made only when
many notes do not fit or a topic changed a lot. Large projects are grouped by meaning first, so the
call stays small. Topics keep their names and ids across reorganizations.

Signed in to [MyPi Cloud](cloud.md), each computer also sends its topic names, so the dashboard
groups your notes the same way. Only you see them, and they never change a note or reach a
teammate.

You stay in charge: rename a topic (MyPi will not rename it again), move a note (it stays there),
**Organize now**, or **Undo** to put back the last reorganization. From a terminal:
`mypi memory map` lists the map and `mypi memory organize` organizes it now. (`mypi memory tidy` is
different: it uses the model to merge duplicate notes and drop weak ones.)

## Experts

An expert is one of a project's topics that comes along when an agent works there. MyPi proposes one when a topic
has 3 notes from 2 sessions. Nothing comes along before you say yes.

`mypi ui` → **Agents** shows **Your MyPi** on top, then **Proposed** and **Your experts**. Open one to see **What agents
see first** and **What it knows**, with each note and where it came from. **Use it** lets it come along. **Change** the
words agents see first; MyPi no longer rewrites them then. **Take out** moves a note out of the expert; the note stays
in your memory. **Rename** gives it another `@name`.

When an expert is in use, Claude Code, Codex and Pi get it the same way:

- At the first prompt of a session in its project, each expert in use comes in one line: its `@name` and what agents see
  first. After a compaction or `/clear` the line comes again.
- `@name` in a prompt brings all it knows, once a session. A short prompt works too. One prompt brings two at most.
- Agents can ask for one with the tool `memory_expert`.

Only experts in use come along, also by name. The summary of an expert in use is written from its topic's own notes,
and MyPi keeps which notes those were. Agents get the summary only while all of them are still there and unchanged, and
none is hidden or waits for your OK. Otherwise it is written again within 3 hours, or the next day when half of the
day's calls for organizing are used. New notes come into it once a day; it is written from the topic's pinned notes and its newest, 40 at most. Summaries from before 0.38 wait for that too. When MyPi cannot vouch for
a topic's name, its expert waits: MyPi names it again from its notes first. Choose **Keep this name**, or rename it, to
bring it at once. A proposal under such a name says so. Words you write for an expert
stay as you wrote them, also when a note goes. When the topic maker merges two
topics, the expert in use keeps them; the other is set aside and says where its notes went. If those are notes you set
aside, the expert waits for a new **Use it**.

It all comes inside the block of notes that MyPi adds, and MyPi writes none of the agents' own files. From a terminal: `mypi experts`, then `mypi experts show NAME`, `use`, `set-aside` and `rename`.
(`mypi team experts` is different: it says who on your team knows about something.)

### On all your computers

Since 0.39 your experts go to your own private space on the server, as your session summaries do. Never to a team:
teammates do not see them. Your other computers bring each one in the same project, and say **From another of your
computers**. Agents there get its summary only while each note it came from is there too, with the same words. **Use it**, **Set aside**, a
new name or your own words work on any of your computers, and in **Agents** on MyPi Cloud, also with every computer off.

- An expert stays on its computer when it rests on a note kept there, or one held back for a secret. Its page says
  so. So does one whose name has words of such a note.
- Only the computer that made an expert writes its summary again. **Take out** works there.
- A computer proposes nothing that another of yours proposed already, when half of the topic's notes are the same.
- With `mypi cloud me off` your experts stay on each computer, as notes about you do.
- MyPi Cloud names on its privacy page the day it starts keeping experts; until then they stay on each computer. A
  team's own server keeps none: there they stay on each computer too.

## Fixing memory

| Do this                         | Inside Pi                         | Terminal                  |
| ------------------------------- | --------------------------------- | ------------------------- |
| See what was just recalled      | `/memory`                         |                           |
| Search your notes               | `/memory search words`            | `mypi recall "words"`     |
| Correct a note                  | `/memory wrong 2 the right fact`  | `mypi memory edit 42 "…"` |
| Forget a note                   | `/memory forget 2` or `/forget 2` | `mypi memory forget 42`   |
| Always recall a note            | `/memory pin 2`                   | `mypi memory pin 42`      |
| Undo the last change            | `/memory undo`                    | `mypi memory undo`        |
| Stop learning from this session | `/memory pause`                   |                           |
| Stop learning everywhere        |                                   | `mypi memory pause`       |
| Browse and edit everything      |                                   | `mypi ui` → Knowledge     |

**Needs review** (in **All notes**): once a day MyPi flags notes that may need a look. A note is
flagged when a newer, similar note may contradict it, when it is a fact or decision nobody used
for two months, or when it names files the repository no longer has. A project note recalled 10
times or more, never used and not changed for two months is flagged as "recalled often, never
used". Preferences, conventions and notes about you are not: they guide answers without being
cited. Choose **Still true** (not
flagged again for 90 days), **Replace with #N** (the newer note takes over), or **Retire**. Until
you do, a flagged note is recalled lower and never comes unasked at a session start. A note about
missing files loses its flag once the files are back. Pinned notes are never flagged.

Numbers like `2` refer to the last recall; `42` or `m:42` is a note id. Every change, automatic or
not, is listed by `mypi memory journal` with a short id; `mypi memory undo ID` takes that one back.

## Settings

`mypi settings` shows them; change one with, for example, `mypi settings learning off`,
`mypi settings learning-calls-per-day 50` or `mypi settings learning-model openai/gpt-6.1-sol`. The
browser's Settings page has the same switches.

## Measuring it

`mypi memory eval --build` writes about 75 private test prompts from your own notes (a few model
calls) and reports how often the right note is in the top five.
Re-run `mypi memory eval` after changing settings. `--full` also sends each prompt through the whole
recall as a first message (brief, notes and sessions). It reports how often the right note came, how
many notes and tokens were added, and how many off-topic messages still got notes. It changes
nothing in your memory.

`mypi memory eval --replay` runs the messages you typed in the last 14 days (`--days N`) through
recall again, as of when you typed them. Notes learned later are left out. It reports, per agent,
how many notes and tokens each message got. It also shows how many notes the agents cited or acted
on, such as running a note's command or editing a file it names. Searches the agents ran themselves
are counted apart, with how many of the notes they found were cited. `--until 2026-12-13T23:00:00Z`
fixes the end of the period, so two runs cover the same messages. With `--judge`, your model says
which notes would have helped up to 100 of those messages (`--max N`). You get the share of notes
shown that helped, and the share of helpful notes that were shown. Verdicts are saved in
`eval/judged.jsonl`, so running it again after a change costs only the notes not judged yet.

## Where it lives

Everything is in your memory folder (`~/MyPi/Personal` by default): `mypi.sqlite`, plus a daily
copy under `~/.local/share/mypi/contexts/<id>/v5/backups` (seven kept), taken before the daily
tidy. An upgrade that changes how the memory is stored copies it there first (five kept).
`mypi memory backups` lists them. Nothing leaves your machine except the model calls made with
your own login, and what you sync. Signed in to [MyPi Cloud](cloud.md), project notes, notes about
you and session summaries go to your private workspace, which only you see. A
[team project](team.md) gets that project's notes, never notes about you or your summaries. Your
conversations and the archive never leave this computer. With [remote use](remote.md) on, what you
look at passes through to browsers you paired.
