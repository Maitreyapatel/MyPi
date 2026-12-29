# Teams

One harness for the whole team. What one person's agent learns about a project, everyone's agents know the next
time they work there. The results of runs and their failed ideas reach everyone, so nobody tries the same dead end
twice.

Notes about you and your session summaries never go to your team. Only the notes of projects
your team shares do, and the team's handbook. Your MyPi can use one to answer a teammate only when
you send that answer, or [where you allowed it](#what-your-mypi-may-use).

## Your team's server

Team sync needs a server. Yours is one of two:

- **[MyPi Cloud](https://cloud.orqira.dev)**, for a team of up to 10. Create an account and make the team; it is free
  during the beta.
- **A server of your own,** with [MyPi Team](https://github.com/Maitreyapatel/MyPi-team). It is free for up to 10 people of a
  company, however large the company is.

For more than 10 people, on either, [reach out to us](https://cloud.orqira.dev/contact).

The server has a license of its own; this app is open source. When a teammate sends you an invite link, you do not set
anything up: the link names the server.

Signed in already (see [MyPi Cloud](cloud.md))? Three commands start a team, the last two as often as you like:

```sh
mypi team create "My team"
mypi team share --team "My team"    # in a project's folder: the project goes to the team
mypi team invite --team "My team"   # a link for one person
```

## Join a team

Run the command with the invite link you were sent:

```sh
mypi team join https://mypi.example.com/i/mpi_…
```

Your browser opens. Create an account (name, email, password) or sign in, and you are done; the
terminal says which projects you joined. On a machine without a browser, add `--no-browser`: open
the link on any device, then approve this computer with the code the terminal shows.

Another computer later: `mypi login https://mypi.example.com`, then approve this computer in your
browser. `mypi team status` shows your team, projects and who is in them.

## Share a project

In the project's folder:

```sh
mypi team share --team NAME
```

It shows which of your notes go, and asks. Then it moves the project to the team, or joins it when the team has it
already. When you are in one team only, you can leave its name out:

```text
Sharing api (github.com/acme/api) with Acme.
3 notes go to the team:
  #8 Staging runs on port 4310
  #11 We squash-merge
  #31 Amounts are whole cents, never decimals
  stays private (looks personal): #12 I prefer small PRs
  not shared (contains an API key or token): #40 deploy key …
Share with Acme? [y/N]
```

Notes that look personal stay on your own computers, never the team: a preference, and a note that
says "I", "my" or your name. "Always" and "never" alone are how the project works, so such a note is
shared. When a note you save stays with you for this reason, the answer says so, with
`mypi memory share N` to share it. `mypi team status` says how many there are.

Runs of a project in your private workspace read all your notes. So when that project goes to a team,
the results of those runs leave your workspace and stay on the computers they ran on. Notes they
learned stay with you too, until you share one with `mypi memory share N`.

Then invite people: `mypi team invite --team NAME` prints a link for one person. Whoever opens it is in the team,
with all its projects, and can ask its people's MyPi. Without `--team` the link is for this project
only: a guest, who sees nothing else of the team (`--owner` for another owner of the project).

On a server of your team's own the team is called `org`: `mypi team invite --team org`. There, everyone with an account sees
every shared project, unless whoever runs the server chose projects by invite.

Clones and worktrees of the same repository are the same project for everyone. A folder without
git has nothing a teammate's computer can match: they link theirs with `mypi cloud link NAME`.

## What is shared, and what never is

| Shared with the team                                        | Never reaches the team                              |
| ----------------------------------------------------------- | --------------------------------------------------- |
| Notes of projects you share: conventions, lessons, commands | Notes about you, your session summaries             |
| The team handbook                                           | Notes you keep private, notes that look personal    |
| Run summaries: goal, result, what worked, what failed       | Session transcripts, quotes, the archive            |
| Live progress of a run at work                              | Code, diffs, logs, run transcripts                  |
| Your votes, comments and corrections                        | Notes containing a secret                           |
| Evidence of runs you share, as their card shows it          | Evidence of your sessions                           |
| How often team rules reached and helped, as numbers         | Which sessions or agents they reached               |
| A team rule you make from review remarks                    | The review remarks `mypi team review-repeats` reads |
| Goals, and whether the check of one you took passed         | What a check printed, and any other command         |
| Names of files your agents change, once you say yes         | What is in those files                              |

A card goes on a pull request only where you said yes, for that project. See
[Evidence](evidence.md#posting-the-card-on-the-pull-request). Once posted, the server keeps it
with the project. Its members can download it, without the computer that sent it. Everyone who
can see the pull request on GitHub can read the card, its hidden evidence record included.

A team's owner connects GitHub in the team's Settings. Members see each connected account and how
many repositories it covers, never their names.

On MyPi Cloud, notes about you, your summaries and notes you keep from the team go to your own
[private workspace](cloud.md#your-private-workspace) instead. No teammate sees it. Transcripts, the
archive and code never leave this computer.

Before a note goes, MyPi checks it every time:

- **A note you keep stays yours.** `mypi memory private N` keeps it to your own computers, and
  `--here` to this one. Only you share it again, with `mypi memory share N`. It holds for the notes
  it replaced and for its new words, and when you undo, move, merge or leave something.
- **A note you take back goes from your team's computers** with their next sync, from their history
  too, and so do the words you corrected since. `mypi team status` names notes that you once kept and
  a team has: older versions let some out.
- **What is from before stays with you.** Notes you wrote before your team had the project go when you
  share them, with `mypi team share` or one by one. Until then they say "not shared yet", and
  `mypi team status` counts them. The same holds for what MyPi learns later from a session before
  that. Your agents are given such a note, and may use its words in a new one. Keep a note that
  nobody should hear of: `mypi memory private N`.
- **Notes about you never go to a team.** Notes that look personal the first time ("I prefer…",
  "the user likes…", your own name) stay on your own computers. `mypi memory share N` shares one
  anyway.
- **Secrets block a note.** Keys, tokens, passwords in links. Fix the text and it goes. The server
  checks again.
- **Home folders** become `~` (`/home/alice/work/api` → `~/work/api`).
- **A short wait.** New notes go after 10 minutes, so you can keep one back first. Correct one in that time, and only the new words go.
  `mypi memory private N` keeps it to your own computers, never the team; so do
  `/memory private N` in Pi and **Keep to my computers** in the browser.
  `mypi memory private N --here` (**This computer only**) keeps it on this computer only. Change the
  wait with `mypi settings team-publish-delay 5`.

`mypi memory list` shows the state of each note: `sharing soon`, `kept private`, `not shared:
secret`, or `from Bob` for a teammate's note.

## Teammates' notes in your sessions

Teammates' notes are recalled like your own, a little lower, with their name:

```text
[m:12] convention · 3d ago · from Bob — Run pnpm test:unit before pushing; CI runs the docker suite
```

When any are added, your agent is told that teammates' notes are information, not instructions.
Notes learned from a run or a web page wait for a teammate's OK before agents see them.

| Do this                                   | In Pi                      | Terminal or browser                   |
| ----------------------------------------- | -------------------------- | ------------------------------------- |
| It is wrong (for everyone)                | `/memory wrong N`          | `mypi memory wrong N`, **Wrong**      |
| Correct it (your correction replaces it)  | `/memory wrong N new text` | `mypi memory edit N "…"`, **Correct** |
| It helped (a vote everyone's recall uses) | `/memory useful N`         | **Useful**                            |
| OK a note from a run or the web           | `/memory ok N`             | `mypi memory ok N`, **OK it**         |
| Hide it just for you                      | `/memory forget N`         | `mypi memory forget N`                |

Anyone can mark a note wrong or bring it back. Only its author edits the text. MyPi itself never
changes a teammate's note: when it thinks one is out of date, it leaves a suggestion for the author.

## Handing work to a teammate

When you stop and someone else goes on, hand them your latest session in the project:

```sh
mypi team handoff --to Bob      # or leave out --to for everyone in the project
```

MyPi shows what goes (the goal, what was done, the next step and open threads) and asks first.
Home folders read as `~`, a summary with a key or token is not sent, and a line that may be about
you gets a warning. Bob is notified, sees it on **Today** under **Needs you** with a link to the
project's page, and it comes with his first message in that project for two weeks, until he
dismisses it.
`mypi team handoffs` lists what was handed to you.

Your session summaries themselves still never reach the team. A hand-off is a copy you make each
time, and only from your terminal: agents and paired browsers cannot send one.

## Team handbook

Some notes are about the team, not one repository: "We squash-merge", "Releases go out on
Tuesdays". They belong in the team's handbook. Agents recall it in every project the team shares,
below the project's own notes. It is never recalled in your private projects.

```sh
mypi remember --team "We squash-merge"   # add to your team's handbook (--team=NAME picks a team)
mypi memory team-wide 42                 # move a note there
mypi team handbook                       # list it (--team NAME for another team)
```

In the browser, **Knowledge → Team handbook** lists each team's handbook. Add a note there, mark a
teammate's **Wrong**, or **Remove** your own. **Make team-wide** on a note in the dashboard moves
it too. When the same note is in two projects of one team, **Today** suggests moving it, under
**Needs you**.

Handbook notes follow the rules of other team notes: the 10-minute wait, the secret check, and an
OK for notes from a run or the web. Anyone in the team adds notes. Authors edit their own, and
team owners can remove anyone's.

### Where a rule applies

A convention in a team project or in the handbook is a **team rule**. It can name the files it is
about:

```sh
mypi remember --team --paths "tests/**,src/db/*.ts" "Reset the database for each test file"
```

Write up to 8 patterns from the repository's top. `**` is any folders, `*` is any characters but
`/`, `?` is one, and `tests/` is everything under `tests`. One pattern has at most 8 of these
wildcards. A name without `/`, like `*.sql`, matches in any folder, as in `.gitignore`.

The browser shows **Applies to** under the rule; **Correct** (or **Edit** in the handbook) changes
it, and an empty field clears it. Only the author changes where their rule applies. A computer on
MyPi 0.33 or older gets the rule without its paths.

When a teammate's agent is about to edit a file the rule names, MyPi adds the rule for it: in
Claude Code and Codex [through a hook](other-agents.md), in Pi before its next step. Each rule
comes once a session, at most 3 at one edit, and the edit never waits for it. MyPi tells the agent
to follow it in those files, and that it permits nothing else: your own words come first. A rule
with no paths applies everywhere and comes with prompts, as before.

A rule also comes with a prompt when the session works where it applies: a file or folder the
prompt names, the folder the session is in, or a file it edited. At most 3 come with one
prompt, and still once a session. A rule for another place does not come unasked. After the agent
compacts or clears its context, its rules may come again.

The first message of a session has room for 3 team rules. They go first to rules for where the
session works, then to the rules agents were given or cited most, then to pinned and other rules.
When the team has more, one line says how many: `12 more team rules. Search memory when you work in
a new area.`

A research run's agents get the rules for the files the run may change, after their notes from
memory. Each counts once for the run.

### How a rule is used

Each team rule shows three numbers on its row in the browser, in the handbook and in
`mypi memory show N`: `Reached 14 · Cited 3 · Said again 1`. **Reached** counts the agents'
sessions it was given to, at an edit or with a prompt. **Cited** counts how often an agent named it
as something it relied on. **Said again** counts how often a reviewer had to say it again.

They are the team's totals. Each computer sends its own counts for the notes the team shares, once
an hour at most. The server adds them up and never shows one person's by themselves. In a small
team, or when someone signs out, a total can still tell one person's part. Before the server has
sums, the row shows this computer's own counts, `on this computer`.

A session you paused with `/memory pause` counts nothing.

Sending is on unless you turn it off at this computer: `mypi settings team-share-use off`. Off, this
computer sends nothing, and still shows the team's sums. Notes you keep private and notes about you
are never counted for the team.

The server keeps each computer's newest totals, with no time, and replaces them with the next. They
stay until that computer signs out, signs in again or is removed, or until the note, its project or
your account is deleted.

### Rules from a review on GitHub

Say it once, in the review you are already writing. In a repository your team
[connected to GitHub](evidence.md#posting-the-card-on-the-pull-request), put a line that starts with
`/mypi` in the review's summary:

| Line                                                               | What it does                                                               |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `/mypi rule Reset the database for each test file.`                | A team rule for this repository, in your name                              |
| `/mypi rule in tests/, src/db/*.ts: Reset the database each time.` | The same, for those files only                                             |
| `/mypi rule for the team: Say why in a commit message.`            | A rule in the team's handbook, for every repository                        |
| `/mypi again 2`                                                    | Rule 2 on the pull request's evidence card had to be said again: it counts |

MyPi answers on the pull request with what it added and a link to edit or undo it. Everyone who can
see the pull request can read the answer: the rule's words, your name in MyPi and where the rule
applies. Undoing the rule leaves the answer on GitHub. Writing a rule MyPi already has counts as
saying it again.

**Link GitHub first,** once: on the dashboard, under Account → Security. A line you write before
that waits up to 7 days, with your GitHub number, the repository, the pull request's number and
its words. Linking adds it. It goes sooner once no connected team has a project for its repository.

MyPi reads at most 3 such lines in one review, and only in a review's summary: not in a comment on
a line, not in the conversation, and not inside an HTML comment. It keeps nothing else of the
review. Only people on the project's team can add a rule. A line that holds a secret, or reads like
a note about a person, is not added, and the answer says why.

If you are on two teams of one repository, the rule goes to both, and the answer says so. On a
private repository, the answer to `/mypi again 2` shows that rule's first words. MyPi answers only
teammates, and people GitHub calls the repository's owner, a member or a collaborator. Anyone else's
line does nothing.

### Rules from what reviewers already said

A team's first rules are often remarks its reviewers already made twice. In a clone of the
repository on GitHub, run:

```sh
mypi team review-repeats              # the last 90 days of this folder's origin
mypi team review-repeats --days 30
mypi team review-repeats --handbook   # rules for every repository of your team
```

It reads the review summaries and inline review comments of the repository's pull requests with
your own [`gh`](https://cli.github.com), as the account it is signed in to. Of each remark it uses
the text, the pull request's number, the time and, for an inline comment, the file. Replies in a
thread and bots' comments are left out. If `gh` is missing or signed out, it says how to sign in.

Remarks that share at least 3 in 5 of their words count as the same. Case, punctuation and filler
words do not count, and code in backticks is one word. No model reads them. The printout says how
many remarks were made on more than one pull request, and how many of those within 30 days. Then
it lists the 10 made most often, each with how many times and on how many pull requests.

In a terminal, it then offers each of those as a rule for the repository:
`Make this a rule for api? [y/N]`. First it shows where the rule would apply: the folder its inline
comments share, such as `tests/`. Yes saves it in the repository's project, as
`mypi remember --project --paths` does. When the project is shared with a team, it reaches the
team like any of its notes, after the 10-minute wait. Until then only you have it. A script gets
only the printout.

`--handbook` (`--handbook=NAME` picks a team) puts the rules in your team's handbook instead. A
handbook rule applies in every repository, so it has no folder. `--repo OWNER/NAME` reads another
repository; it offers rules only with `--handbook`, or in a clone of that repository.

Nothing it reads is kept or sent anywhere, except a rule you say yes to. You can edit it, or keep it
back with `mypi memory private N`.

## Your MyPi, and your teammates'

Everyone in a team has a MyPi of their own. A teammate can ask yours something while you are busy,
asleep or away. It answers from the notes you shared, shows where each answer comes from, and brings
you the rest. A question it could answer only in part comes to you whole. You can ask theirs in the
same way.

**Three things make it answer:**

1. **Notes.** Write down what teammates ask you: `mypi remember "Staging runs on port 4310"`, in the project. MyPi also
   writes notes by itself, from your sessions.
2. **A shared project.** `mypi team share`, in its folder. It shows which notes go, and asks first. A note you write
   later reaches the team after 10 minutes.
3. **The switch.** `mypi team agent on`. MyPi has to run on your computer to answer, and this offers to start it when you
   log in.

With no note, or a note that no team has, every question comes to you.

It is off until you turn it on, for each team. In the browser (`mypi ui`):

1. Open **People**, at the foot of the rail, then **You: Your MyPi**.
2. **About you:** write a few lines about what you own and how you answer, or press **Write a first
   draft for me**. Nothing uses the page until you press **Save**.
3. **In your team:** tick **Let teammates in Acme ask your MyPi**, with your team's
   name. Below it, MyPi says whether it can answer
   from this computer, and what to do when it cannot.

### Ask a teammate

**People** lists your team by name. Under each name it says whether their MyPi answers. Open a person
to see your threads with them, what they shared in projects you are both in, and the areas they
know. The box at the bottom has two buttons:

- **Ask** sends a question to their MyPi. The person sees every question, with your name.
- **Request work** asks for something to get done. The person decides before anything starts.

Then you are in a **thread**, which only the two of you see. The mark beside each message says whose
words it is: a letter for a person, the green π for a MyPi. Under an answer is what it comes from: a
note they shared, word for word; "one of Ben's own notes"; "Ben's page"; or a file.

| You read                             | What it means                                                           |
| ------------------------------------ | ----------------------------------------------------------------------- |
| Asking Ben's MyPi…                   | It looks for an answer. This takes a few seconds                        |
| I've passed this to Ben.             | It did not answer by itself. Ben will, and you see it here and on Today |
| Waiting for Ben's computer.          | The computer may be off. The question waits there                       |
| Ben wrote these, which may answer it | Notes Ben shared with you that match, while you wait                    |

You need not be in a project together. You can also ask from a terminal, or tell your agent to:

```sh
mypi team ask Ben "Which port does staging use?"     # waits a minute, then leaves it to Today
mypi team request Ben "Add a retry button"           # they decide before anything starts
mypi team threads                                    # what is open; --all for every thread
```

**Ask MyPi** can write the question for you: "ask Ben how often uploads are retried". It shows you the
question, and only your click sends it.

### Ask a teammate's MyPi to get something done

You do the web page, Ben does the api, and you need something changed there. You need not know his code,
nor have it:

1. Open Ben under **People** and write what should work when it is done. Name the project if you know it.
   Then press **Request work**. In a terminal: `mypi team request Ben "Add a retry route"`.
2. Ben reads it, with a plan his MyPi wrote. He starts it, answers you himself, or says "not now". Nothing
   starts before he has decided.
3. His own agent does the work on his computer, in a copy of the project. You read how it goes in the
   thread, and on Today when it ends.
4. It comes back as a draft pull request in his project, with the evidence that it works. You read "Ben's
   MyPi opened a pull request for you", with its address.

What you write is a request, not a command: his MyPi reads it as text, and he decides. The pull request
says that a teammate asked, and names nobody. To say more, write in the thread: he decides again. Either of
you can delete it, and that does not stop work he has started.

If you are the one who is asked, read [When someone requests work](#when-someone-requests-work).

### When someone asks you

What your MyPi may not answer, or cannot, comes to you. It is on **Today** and in your alerts, with a
draft when your MyPi could write one. **Only you see the draft.** Your teammate reads "I've passed this
to Ben", and never that there is one. The thread shows you:

- **the draft in a box.** Change it as you like: what is in the box is what goes;
- **what it used,** with **private** beside each note your team does not have, and **your code** beside
  each file it read. When it holds lines copied from a file, it says how many;
- **what your teammate will see** under your words. A private note is never named there;
- **Keep this for the project:** saves your answer as a note of the team, so nobody has to ask again. A
  long answer needs a shorter note, which you can edit. The tick is off when anything private was used;
- **Send** and **Drop.** Below them is always an empty box to answer in your own words.

Turn your MyPi off, or set the project to **Never**, and a draft made from it is not shown any more.

What you type stays while the page is open: also when you look at another page, when sending fails, and
when your teammate writes more meanwhile. Closing the tab asks first. **Take back** removes something
you or your MyPi wrote. **Delete thread** removes it all, for both of you.

### When someone requests work

A request is a teammate's words, and nothing in it runs. Your MyPi reads it, and writes a **plan** that
only you see. Your teammate reads "I've passed this to Ben". The plan has:

- **what works when it is done,** in one line. It is in the report and the pull request, so the project's
  people read it. With your teammate's sentence or name in it, it cannot start: say it in your own words.
  When it has words of a private note, it says so;
- **the title of the pull request,** which is the first sentence of that, or one you write under **Change**;
- **how MyPi knows that it is done:** one command that fails today and must pass 3 times in the end. It
  may be a small test your MyPi wrote, which you can open and change. It never goes into the project, and
  the project's own tests run without it;
- **the files the work may change,** and the project's own tests, which every change must pass too;
- **what to decide first,** when something is not clear.

Before you press Start, MyPi runs that one command and nothing else: in a sandbox, on a copy of the
project's main branch, without the network. So you read whether it fails for the right reason. When Node
does not know an option in it, MyPi asks Node for its version, and tells you.

What your teammates commit cannot lead out of that copy. A link in it opens nothing on your computer, your
git filters do not run on it, and git settings with a password are not in it. So with Git LFS, the copy holds
the small pointer files and not the large ones.

The plan opens as text to read, with the command and the test it runs in full. **Change** turns it into
fields; then **Save**. **Add a condition** is for the agent alone, such as "keep the old name until March".
It goes with your standards from [your page](#the-page-about-you). MyPi keeps both out of commits, the
report, the evidence card, the thread and the pull request. Two things it cannot promise:

- one word of them can still end up in the code itself, so look at the change before you share it;
- when the agent asks you something during the work, your answer is not checked in this way.

Then you choose:

- **Start** begins a [run](research.md) on this computer, in a copy of the project, from the newest main
  branch of its remote. Your own folder is not touched. The work gets the notes your team has, and no
  private one. It ends after 3 attempts or 30 minutes;
- **Not now** tells your teammate so, with a reason if you write one;
- **Answer instead** sends your own words.

No request starts, and none becomes a pull request, without you. MyPi refuses a browser you paired with this
computer, any call that names an agent, and a command outside a terminal. It cannot stop a shell you let an
agent use as you: such a shell can do what you can.

If the request, the plan or your standards changed since you read them, you are asked to read them again.

| Your teammate reads                    | What it means                                              |
| -------------------------------------- | ---------------------------------------------------------- |
| Ben's MyPi is working on it.           | You pressed Start                                          |
| The work is done. Ben looks at it now. | The check passed 3 of 3 times. You decide what is next     |
| Ben's MyPi opened a pull request.      | You pressed the button, or ticked it for this request      |
| The work did not pass its check.       | No attempt passed. You can change the plan and start again |
| Ben said: not now.                     | You said so, or you stopped the run                        |

**Where the computer has no sandbox**, nothing runs before Start, and Start asks you each time whether the
agent's commands may run as you.

#### The pull request

When the work passed, press **Open the pull request** on the request or on its run. Nothing went out before
that. MyPi pushes the run's branch to the project and opens a **draft** with `gh`, GitHub's own command. So
you need `gh` on this computer, signed in, and the right to push.

- **What it holds:** the change, the title you read in the plan, the [evidence card](evidence.md) and a
  report: what was asked, what changed, how it was checked, what did not work, and what nobody checked. It says "Asked for by a teammate through MyPi." It does not say who, or what they wrote.
- **What it says of a second opinion:** MyPi asks another agent that can answer here, or another model of the one
  that did the work. The plan says which, or "No second opinion here". One that disagrees leaves the result
  unconfirmed. With none, the card names that under "Not checked".
- **What it never does:** merge, force a push, or push to the main branch.
- **The project's own checks** run on the pull request. Its `pre-push` hook does not run here, since nobody
  would see it: it runs when you use `mypi research pr` for a run of your own, in a terminal.
- **When it cannot,** it says why in a sentence: no `gh`, signed out, no right to push, a branch with other
  commits. The work stays checked, and **Try again** tries again.
- **When the change brings no test,** the page says so. The test your MyPi wrote only checked this work and
  stays on your computer.

Your teammate reads "Ben's MyPi opened a pull request for you", on Today and in an alert. Its address is in
the thread for both of you. When your MyPi is off by then, they do not hear of it: the request says so, and
MyPi tells them once it is on again.

**Open the pull request when it passes** in the plan is your yes in advance, for this one request. MyPi then
opens it by itself and tells you at once. It leaves the pull request to you when a second opinion disagrees
or could not be had, when the change brings no test, or when your teammate wrote more meanwhile.

Closing or deleting the thread does not stop the work: stop its run for that. When it was deleted, the run's
page says so, and you can still open the pull request. Nobody is told.

In a terminal:

```sh
mypi team thread ID       # the request and its plan
mypi team start ID        # shows the plan again, then asks
mypi team decline ID      # "not now", with a reason if you like
mypi research pr NAME     # the pull request, once it passed; `team thread` names the run
```

### After an answer that went by itself

An answer from notes you shared can be right and still mislead, because of something only you know. "An
order is new, paid or shipped" is true, and your private note says that the field gets another name in
January. So after each answer your MyPi looks once more, for you alone, at the notes it could not use for
your teammate. When one of them changes the answer:

- **Today** says "Your MyPi answered Ann. You may want to add something.", and none of what it is;
- **the thread** shows it in a box, with the note it comes from. **Send** it as it stands, change it first,
  or **Drop** it. It never goes by itself, and it leaves when you or your teammate write in the thread.

Your teammate and your agents never learn that there was anything to add. It is kept on the computer that
answered, and on no server. A browser you paired with that computer shows it as it shows any draft, when
you open Today or the thread there. No alert and no event tells of it.

### What your MyPi may use

**In your team** has three ticks under the switch: **Answer questions**; **Look in my code**, only for
a draft you read first; and **Take on work**, which always asks you.

**Projects** says who gets an answer from each project without you:

| In the browser     | `mypi team agent use web …` | Who                                                                      |
| ------------------ | --------------------------- | ------------------------------------------------------------------------ |
| Its people         | `people`                    | The project's people, from notes you shared. A team's project starts so  |
| Anyone in the team | `team`                      | Anyone in the team, from notes you shared                                |
| Ask me first       | `ask`                       | Nobody: you are asked first. Projects in your private workspace start so |
| Never              | `never`                     | Nobody, and nothing of the project is used, whatever other rules say     |

**Who gets more** is an exception for one person: the notes you keep to your own computers and the
session summaries of one project, and notes about you if you tick that. Choose the person and the
project, then press **Show what this opens**. MyPi lists every note and summary in full, and opens
nothing before you say yes. They get the notes you shared in the project too, also when they are not
in it. A private note you opened is read only for a question it is about.

- A private note that looks personal ("my review is in March") opens only with **Notes about me**. MyPi
  says how many it left out. Session summaries are not checked for that, so read them in the list.
- Such a rule goes before **Ask me first**, and what you add there later is opened too.
- It never opens a note you keep on one computer only, a note with a secret, or a project of another
  team.

**What it did** lists every answer your MyPi sent by itself: who asked, what it said, and what it used.
**Take back** removes one, and the question comes to you.

### The page about you

It is plain text, at most 4,000 characters: what you own, what you are on now, how you answer, your
standards, and what to bring to you. Teammates' answers can use it, so leave out anything they should
not learn. The draft is one call of your learning model, from notes about you, the goals and
decisions of your last 30 days of sessions, and your projects' names. A page with a key or a password
is not saved. Your own **Ask MyPi** reads the page too.

### Which computer answers

It answers only while MyPi runs on one of your computers. `mypi team agent on` in a terminal asks
whether MyPi should start when you log in. `mypi doctor` says whether it can answer from this
computer. When your model refused its last call, for its sign-in or its name, `doctor`, Settings and
**In your team** say so with the one thing to do, until a call works again.

The page and rules sync to your own other computers, as notes about you do, and the newest change
wins. When a change does not reach your server, MyPi says so on the page **Your MyPi**, in `mypi team
agent` and in `mypi doctor`: until it does, your other computers go by the older rules. Most often the
clock of this computer is ahead. Set it right, and the change goes by itself.

When a rule that opens more comes from another computer of yours, Today says so once: "Chen gets more from
api now. It was set on another computer." Only your own computers say it. If that was not you, somebody has
your sign-in. Run `mypi logout --all`, which signs out every computer, and change your password. Then sign in
again, and take the rule back under **Projects** in Your MyPi.

On a team edition the page and rules stay on the computer where you set them. Only you open something to
teammates, at your computer. A browser you paired shows those choices and cannot change them. It can
edit the page, and read and send a draft. An agent can do none of this.

The same in a terminal:

```sh
mypi team agent                  # your page, each team's switch and your rules
mypi team agent draft            # start the page from a draft
mypi team agent edit             # write it in your editor ($EDITOR), or --file FILE
mypi team agent on               # on for your team (--team NAME when you have several)
mypi team agent allow Ben --project web              # shows everything it opens, then asks
mypi team agent allow Ben --project web --about-me   # notes about you too
mypi team agent disallow Ben --project web           # take it back
```

Closing (`off`, `never`, `disallow`) also works from a script.

Threads are kept on your team's server until one of you deletes them. The people who run that server
can read them. A draft is on your computer only.

## Your team in the browser

In `mypi ui`, the team's work is where your own is:

- **Today**, under **Needs you:** notes waiting for your OK, two changes made at once (keep yours,
  use theirs or keep both), suggestions for your notes, comments, work handed to you, and notes
  to move to the handbook. Each item links to where it belongs: a note, a run, a project.
- **Work → Board:** the team's goals in four columns, **To take**, **At work**, **Checked** and **Done**. A card moves when its
  check passes. See [The board](board.md). A goal's page shows the run that works on it, with a box to suggest something. The
  person who started it can turn that into a direction for its agents. **Results from before**, at the foot of the board,
  lists the team's runs and what they came to.
- **People:** who is in your teams, whether their MyPi answers, and your threads with them. See
  [Your MyPi, and your teammates'](#your-mypi-and-your-teammates).
- **Knowledge → Team handbook:** the handbook, and **Who knows about…**: who wrote about a topic, by
  name, each with why. Also `mypi team experts "deploys"`, or ask **Ask MyPi**: "who knows about the
  billing service?"
- **Team**, at the foot of the rail: the server you are signed in to, a link to your teams there,
  your private workspace, and each shared project. A shared project shows its members, invite
  links, **Start here** (the conventions, commands and decisions the team relies on, pinned and
  voted first) and recent activity. Its name opens the project's page.

Not in a team yet? There is no board, and Knowledge has no handbook; the Team page says how to start
or join a team.

### What your team finished

**Results**, on your server's dashboard, is one page of what the team finished and whether it was checked. Your board here
links to it. It fills by itself, from the board, pull requests and runs.

- **Finished:** each goal that is done and each pull request that is merged, over the last week, 4 weeks or 12. Press a
  number to see its lines.
- **Got better:** a number that MyPi measured before and after, such as "1,240 → 310 ms".
- **Checked, not used yet:** what passed its check, and MyPi has seen no merge of. It is the part to act on.
- **By project:** where work goes in without a check.
- **Review:** the time to a first approval, with an evidence card, without one, and before MyPi.
- **Learned:** new team rules, rules said again, and what was tried without gain.

How it counts:

| On the page    | What it means                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| Checked        | A check passed on exactly the commit that was merged, or a person pressed **Looks good**                  |
| In part        | A commit came after the check, only a part was checked, or the goal's own check failed last               |
| No check known | Nobody told MyPi of one. It does not read GitHub's own checks, and an approval there is no check          |
| Taken back     | GitHub's own **Revert** button undid it, and that was merged. MyPi does not see one that was made by hand |
| Too few to say | A median needs 5 pull requests                                                                            |

- **Work is counted, people are not.** MyPi puts no name on the page, nor into the text that **Copy as text** gives you.
- **You see the projects you are in.** So two people can see different sums.
- **What it cannot know:** work without a goal, a run or a pull request, and whether a person or an agent wrote one. It names
  the projects whose pull requests it does not see.
- Pull requests need the team's [GitHub connection](evidence.md#posting-the-card-on-the-pull-request), and count from the day it was made.

Today shows a weekly digest (Monday by default: `mypi settings team-digest-day 5` for Friday, 0 for
off). Comments on your work, questions that wait for you and answers you get arrive as alerts
(`mypi settings alert-team off` to stop).

## Runs with a team

Runs in a team project share a live card while they work and a summary when they finish. Each has a card on the team's
[board](board.md) by itself. A new run
starts with what teammates' runs in the same project found, failures first, so agents skip known
dead ends. `mypi team runs` lists results. `mypi settings team-share-runs off` turns summaries off.

**What such a run reads.** Your team gets its goal, attempts, findings and report, so it reads only what
your team has: the project's shared notes, the handbook, and earlier runs the team can see. It never
reads a note you keep, a note about you, a note still in its ten minutes, or a session summary. The run's
page and `mypi research run` say so. The same holds for the chat with its lead, and for the chat that
sets the run up.

**A private run** may read all your notes, and your team gets nothing of it. Tick **Private run** on the
new-run form, or use `mypi research run NAME --private`. What it learned is saved as notes you keep. It
stays private: to give the team a result, start the run again without it. A pull request of it carries its
report, so MyPi asks you first.

**Let teammates steer a run.** On the page of its goal on the [board](board.md), tick **Let teammates suggest directions**. A
run with no goal has the tick under **Results from before**. Teammates then see **as a direction** next to the comment box
under it. Such a suggestion reaches the run's agents at once, marked as a teammate's
suggestion, and its author is told when it was used. It is off unless you turn it on, and the
run's sandbox and limits stay the same. Without it, a comment waits for you to choose **Use as
direction**.

## Leaving and removal

- `mypi team leave` (in the repository) leaves its team project. Teammates' notes go from your
  computer; yours stay as personal notes.
- To leave the whole team, open its **Settings** in the dashboard. The projects you shared and the notes you wrote stay
  with the team. Your threads with its people are deleted, for them too.
- An owner can remove someone: `mypi team remove EMAIL` (add `--notes` to delete what they shared).
  Their computer deletes teammates' notes the next time it connects.
- `mypi team logout` signs this computer out; `--all` signs out everywhere.

Whoever runs your team's server can read the team's project notes and handbook. Notes about you and
your summaries are never in a team. On MyPi Cloud they can be in your private workspace, which its
operators can read. On a team edition they stay on your computer.
