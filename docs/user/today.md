# Today

Today is the first page of the browser view (`mypi ui`). It shows what needs you, what is running,
and what happened since your last visit. At the top are a box to start something and, for a new
user, Get started.

Its heading gives the date and how many things need you.

## What do you want done?

The box at the top starts something:

- **Find a goal for me** opens the first-run page (`#/start`). Pick an agent and a repository. MyPi
  measures the goals it finds there and starts a small run of the one you pick. See
  [Get started](get-started.md#3-pick-a-repository-and-a-goal).
- **Improve a number**, **Build to a check** and **Investigate a question** open New run with that
  kind of run. See [Research runs](research.md#three-kinds-of-run).
- **Open a session** starts a coding session from the browser. See [sessions](sessions.md).
- Or type what you want, such as "make the test suite faster", and press **Ask MyPi to draft it**.
  Ask MyPi opens beside the page and helps you write it up. See [assistant](assistant.md).

A browser that may only look gets none of these.

## Get started

Until its three steps are done, Today shows [Get started](get-started.md): install, an agent to do
the work, and a repository and a goal. MyPi ticks each one off when it sees it done. A step still
to do shows its commands, each with a Copy button, and **More** opens its guide. **Pick a
repository and a goal** also has **Open**, which opens the first-run page.

Under the steps, **Later** lists what else is worth doing, until it is done. It names a session,
remembering something, MyPi Cloud and teams, search by meaning, phone alerts and remote use.

The card leaves for good once a run of yours finishes with at least one attempt. **Hide** removes
it sooner; `mypi settings get-started on` brings it back.

## Needs you

Everything that waits for you, with a count beside the heading. Agents that wait come first: a
run's question, or a session waiting for an answer. The rest follow, newest first.

| Item            | What it is                                                 | What you can do                                      |
| --------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| Question        | A run asks you something, with its options and its default | Answer it here, or open the run                      |
| Session waits   | A session waits for you, such as for an approval           | Open the session and answer it there                 |
| Run stopped     | A run failed since your last visit, with its error         | Open it to see why, then resume it                   |
| To review       | Notes MyPi flagged for a look, all in one item             | Open **Needs a look** in Knowledge                   |
| Watch           | A watched result got worse, or could not be measured       | **Investigate it**, **It's fine** or **Measure now** |
| Hand-off        | A teammate handed work on a project to you or to the team  | Open the project, or dismiss it                      |
| Teammate's note | A teammate's note that waits for an OK                     | **OK it** or **Wrong**                               |
| Conflict        | A note changed in two places at once                       | **Keep yours**, **Use theirs** or **Keep both**      |
| Comment         | A teammate's comment or suggestion on your note or run     | Apply it, use it as a direction, or dismiss it       |
| A teammate asks | A teammate's question or request that waits for you        | **Send** or **Drop** its draft, or open the thread   |
| Answer          | A teammate, or their MyPi, answered what you asked         | Open the thread, or dismiss it                       |
| After an answer | Your MyPi answered a teammate, and you may add something   | Open the thread to read it, or **Drop** it           |
| Goal            | A goal on your team's board that waits for you, or is done | Its buttons, or open the goal                        |
| Post evidence?  | The one question on evidence for a project                 | **Always**, **Ask each time** or **Never**           |
| Evidence        | A card turned partial, is ready to post, or was refused    | Run the command shown, **Post**, or open it          |

Hand-off, Teammate's note, Conflict, Comment, Goal and the three about teammates' questions come only in a
team. **Send** is there only when you can read the whole draft on Today and nothing in it is private.
**After an answer** comes from the computer that answered, and nothing alerts you to it: see
[After an answer that went by itself](team.md#after-an-answer-that-went-by-itself). The evidence items come where
a project syncs to a MyPi server that posts cards: see [Evidence](evidence.md#in-the-app).

In a team, a note found in two of its projects is also suggested for the team's handbook. Signed
in, a folder that may be the same project as one on another computer asks here before it links.

Each item has **Open**, which goes to where the thing is shown. Most actions ask you first, for
example: "Answer “yes”? The agents act on it." Once done, the item leaves the list. Where the change
can be undone, **Undo** shows for a moment.

## Running now

The runs at work and your live sessions. Each row shows its kind (Improve, Build, Investigate or
Session), its name, its project and its state: running, needs you, done or stopped.

- **A run** shows how far it got, for example "4 of 10 tries · best 1.2 (-20.0%)", with a bar for
  its budget. A Build shows its tries and what it kept; an Investigate run, its rounds.
- **A session** shows what it waits for, the tool it runs, or when it was last active.

Click a row to open it. With nothing running, the box above is where to start.

## Since yesterday

What happened since your last visit, or in the last day when you were here more recently. After a
longer gap the heading names the day, up to 30 days back.

- **The morning summary.** Once a day, after 8:00, MyPi writes a short summary from its own data,
  with no model call. It says how many experiments ran, which runs finished and their verdicts,
  what still runs, the questions waiting, new findings and memory changes. It also comes as an
  alert. Until it is written, the card says it appears here each day.
- **The numbers:** attempts kept, dead ends, new notes and new findings. A line under them counts
  notes changed or forgotten, and the projects whose topics were refreshed.
- **The runs that ended,** each with its state, its result and a small chart of its best value. An
  Improve run shows its number from start to best, the change in percent, and its verdict.
- **New findings** from runs, each with a link to its run.
- **In a team,** the team's weekly digest. Last, a line on what syncs, with **Choose what syncs**.

`mypi settings summary-hour 7` writes the summary after 7:00 instead, and -1 turns it off.
`mypi settings alert-summary off` keeps it on Today but stops the alert. After the summary hour,
**Write it now** writes it again with the latest numbers.

## In the dashboard

Signed in, the dashboard on the web has a Today too (on MyPi Cloud: [cloud.orqira.dev/app](https://cloud.orqira.dev/app)).
It shows the same parts for your account and every computer that is online. It has no box to start
something, because that needs one of your computers. With [remote use](remote.md) on, you can open
a computer's own page from there.
