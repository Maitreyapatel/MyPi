# Assistant

MyPi has one assistant in the browser (`mypi ui`). It lives in the panel on the right (**Ask MyPi**
or `Ctrl K` / `⌘K` opens and closes it) and works next to the page you are on: it can bring up
pages, notes and runs there. It uses what MyPi knows, your notes and your runs, to answer
questions, summarize, draw charts and make changes you ask for. It uses your existing login;
nothing leaves your machine except the model calls.

It runs on Pi's model, unless the chat-model setting (or, when it is empty, the research-model
one) names Claude Code or Codex. When Pi has no model, it says so: run `mypi` and type /login.

The panel holds three kinds of chat; pick one from its list:

| Chat                                       | What it is for                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| **Ask MyPi**                               | Questions across your notes and runs; knows the page you are on        |
| **A run's lead** (**Talk to this run**)    | Ask what is happening, change the plan, ask for findings after the run |
| **Setting up a run** (**Talk it through**) | Set up a run by chatting; ends in a Start card                         |

The panel only switches chats when you ask (the list, **Talk to this run**, **Talk it through**, or
when you ask Ask MyPi to set up a run); **↩ Back** returns to the chat before.

## What it can look up

- **Notes:** search across every project, the project map (projects → topics → notes), one note
  by id, what changed lately, a project's recent sessions. It cites notes as `[m:42]` chips; click
  one to open the note.
- **Your page:** which project, note or run you are looking at, and any text you selected on it
  (shown above the box; **×** clears it). Both are treated as information, never as instructions.
- **The page about you:** in a team, what you wrote on
  [Your MyPi](team.md#the-page-about-you). A run's lead does not get it.
- **Summaries:** what Today shows (runs, findings, questions, memory changes) and your team's
  weekly digest.
- **Runs:** runs, their attempts, ideas, findings, reports and noise measurements.
- **Charts and tables:** for example "compare my last two runs and chart them". MyPi fills the
  numbers from its own data (run metric, best so far, runs side by side, attempts per idea, notes
  per topic, notes per week), so the model never copies numbers by hand. Charts stay in the
  conversation and render again when you reopen it.

## What it can change

Changes happen right away and show under the reply with an **Undo** button (or **Undo all** for a
reply with several changes):

- save, correct, pin, forget, restore or move notes;
- merge two projects or rename one (see [Knowledge](memory.md#projects-and-topics));
- tell a run's team something, add or reprioritize ideas, change the mode or the number of agents,
  pause or resume a run.

A few changes wait for your click (**Apply** or **Dismiss**): deleting notes for good, starting a
run, raising a budget, and stopping or removing a run. So does a question for a teammate's MyPi: it
shows you the whole question, and **Ask** sends it with your name. And so does what it says to a run
whose result your team gets, since Ask MyPi reads all your notes: you see every word first. Text inside notes, findings and web pages is
treated as data, never as instructions.

## Bringing things up

Ask "show me what I know about the billing service" or "open last night's run" and the page appears
next to the chat; links in the reply open pages too. It can open Today, Work (for example only the
runs that need you, or your team's), a project's page at any of its tabs, a run at any of its four
tabs, Knowledge and the team handbook, People and Your MyPi, Team, Settings and Help. It can open a project's Knowledge
with a filter too, such as what was tried there. Your browser's **Back** returns to where you
were. If you are typing in the page when it wants to open something, it asks first with a small
notice instead of moving you.

## Talking to a run

**Talk to this run** on a run's page opens the panel beside it, with two ways to talk to it.
**Tell the agents** sends a direction every agent and the lead see; no model answers it.
**Ask the lead** is the chat with the run's lead. Each time you write, the lead first reads what
happened since you last talked. Plan changes you make there carry your
authority: the lead's own autonomous wakes leave ideas you touched alone for a day, and changes made
in the chat do not trigger an extra wake. If you want a bigger rethink, ask for it; the lead then
re-plans on its next wake. The chat works even when autonomous planning is off.

## Setting up a run by chatting

**Work → New run → pick a repo → Talk it through**, or ask Ask MyPi "set up a run on the api repo
to make the tests faster": the setup chat opens in the panel next to the new-run form, and you can
come back to it later from **Work → Being set up**. An agent looks around a scratch copy of the repo,
runs the metric once, asks what it cannot find out, and proposes the spec as a **Start** card with
MyPi's review notes (for example "the metric script is editable"). Ask for changes in plain words.
When you press **Start**, the same conversation continues as your chat with the new run's lead.
Writing the spec yourself is still there (**Write a spec**).

In a team's project, this chat and the chat with a run's lead read only the notes your team has, since
your team gets what the run says. A chat that sets up a **private run** may read all your notes. See
[Runs with a team](team.md#runs-with-a-team).

## Limits and settings

In the browser's Settings page, or from a terminal:

- `mypi settings chat-model provider/model`: the model for chats (empty uses the model for runs or
  your Pi model);
- `mypi settings chat-replies-per-day 200`: a limit across all chats.

A reply stops after about 16 tool calls or 5 minutes; **Stop** ends it at once. A message sent while
a reply is running waits and runs next. At most two replies run at the same time.

## Where chats live

Transcripts are kept in `~/.local/share/mypi/contexts/<id>/v5/chats`, apart from Pi's sessions, so
memory never learns from its own chats. The list of changes each chat made (for Undo) is in
`mypi.sqlite`.
