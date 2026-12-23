# Evidence

When an agent says "done", a reviewer wants to know what was checked, on which code, and what was
not. MyPi writes that down as an **evidence card**: a short piece of markdown about the work on a
branch.

```sh
mypi evidence            # the card of the work on this branch (in a terminal, it may post it)
mypi evidence --print    # the same card, as a pull request would show it; posts nothing
mypi evidence --json     # its word, the reasons, and the record behind it; posts nothing
```

`--run NAME` shows a run's card, and `--session ID` a session's. In Claude Code, Codex and Pi the
agent can ask for it too, with the `evidence_show` tool.

## Which work

MyPi looks for, in this order:

1. a run or a session you named;
2. a run whose result is on this branch and not yet in the main branch;
3. the session with the newest check that passed on this branch, else the newest with any check.

A check is a test, a benchmark, lint, a type check, a build or coverage, run by you or an agent. It
counts the moment it ends: MyPi reads the session and keeps what the code looked like then.

## The three words

- **complete**: a check passed, or a run's result was confirmed, on exactly the code committed now.
- **partial**: something was checked, but not all of this. A file changed after the check, a check
  failed, a file was edited after the last check that passed, or a run's result was not confirmed.
  The card says which, and names the files.
- **none**: no check passed, and nothing was measured. A result MyPi cannot see, such as a test
  piped through `tail`, is unknown, and unknown is not a pass.

A card is judged on the commit checked out, as a pull request holds it, not on files only in your
folder. A check of work you have not committed reads partial. It reads complete once that same
content is committed.

A check that may not have run is unknown too. That is a check after `||`, or inside an `if` or a
loop. So is a check after `exit`, `trap`, a shell function or an `alias` on its line. A check run
in another folder is unknown: after a `cd` or `pushd` out of the repository, or with `-C`,
`--dir` or `--prefix`. So is a check after `git stash`, `checkout`, `switch`, `restore` or
`worktree`. The card shows each check's whole line, so a reviewer sees how it ran.

## What the card shows

The word and its reasons come first. A run's card then shows its goal, the numbers before and
after, how often they were measured, and the noise. It also shows what else was tried, and what a
second agent said about the change. A session's card lists its checks, each with its result. Both
name the notes from MyPi's memory the work relied on.

**Not checked** lists what nobody did, one line each: a check the repository has that did not run,
a result that is unknown, no second opinion, not repeated on another computer, or no test added
or changed. It is not a failure. It tells a reviewer where to look.

In a team project, two parts follow. **Team rules for these files** numbers the team's rules whose
paths match a changed file, up to 5, the newest first. Each line ends with whether the rule reached
the agent that did the work:

```text
1. Reset the database for each test file (Chen) — the agent had it.
```

**Knows this area** names up to 2 teammates who wrote rules for these files, or shared notes about
them, with why: `Chen (wrote 2 rules for tests/)`. It is never you, and names go in alphabetical
order, not by rank. A card that counts notes, such as the one `mypi research pr` writes, gives one
line instead: `3 team rules apply to these files.` It names nobody.

The card ends with a hidden copy of its record, so tools can read it back.

## Posting the card on the pull request

Where a project syncs to a MyPi server that posts cards, MyPi can put the card on the branch's
pull request. It does only what you answered for that project.

The first time you run `mypi evidence` there in a terminal, it asks once:

```text
Post this card on the pull request?
Everyone who can see the pull request can read the card.
It holds check commands, numbers, short lines on what was tried, first lines of shared notes, and the paths of changed files.
On a private repository, it may also name team rules for these files, and teammates.
Your code, its changes, your sessions and the checks' output never leave this computer.
  1) Always: MyPi posts and updates the cards of this project by itself
  2) Ask each time: MyPi posts only when you run `mypi evidence`
  3) Never, for this project
```

- **Always**: MyPi posts the card now, and keeps it up to date. After a check, the end of an
  agent's turn or a finished run, it waits until the work is quiet for a minute. Then it sends the
  card, if it changed. A card that says none goes only when you run `mypi evidence`. On a private
  repository, a card may name team rules, with their authors, and teammates who know the area. On
  any other, it says only how many rules apply. An "always" from before 0.34 covers this too:
  change it with `mypi evidence choose ask`.
- **Ask each time**: nothing goes by itself. `mypi evidence` in a terminal posts the card as it is
  then.
- **Never**: nothing goes, for this project.

No answer posts nothing. Nor does anything but a terminal: an agent, or a script, gets the card
and one sentence. Agents never answer for you. `evidence_show` tells them you can post the card,
and that is all.

Change the answer in the project with `mypi evidence choose always`, `ask` or `never`. For
projects you never answered, the setting `evidence-post` is the answer, `ask` unless you change
it. Only you change either, at this computer: in a terminal, or in the app there. A paired browser
cannot.

**What this stops, and what it cannot.** The question, the answer and the setting stop agents'
own tools and hooks: MyPi refuses any request that names an agent. They do not stop a shell you
let an agent use as you. Such a shell runs as you, so it can do what you can: answer the question,
change the setting, post or repeat. Keep that in mind before you let an agent run commands
unwatched.

`mypi evidence` then says what happened:

- `Posted on pull request 482: complete.`, with its address;
- `No pull request for this branch yet. MyPi's server posts the card when one opens.`;
- or the server's own sentence, when it refused. One that passes by itself, such as a commit not
  pushed yet, is tried again at the next refresh. Any other waits until the card changes.

When someone pushes to the pull request after the card's commit, the server marks the card
partial. After "always", MyPi then sends it once more: the files that changed, or complete again
when the files it covers did not change. MyPi also asks the server about recent cards when it
starts, and when you work in the project again.

Nothing goes while this computer is signed out, or where the server does not post cards. MyPi
says so: "Posting cards on pull requests is not set up on this project's MyPi server."

## Repeat it on your computer

A card says "not repeated on another computer" until a teammate measures its check again. To do
that, run this in your own clone of the repository:

```sh
mypi evidence repeat 482             # pull request 482
mypi evidence repeat 482 --pairs 5   # a number, measured in 5 pairs
```

MyPi fetches the pull request and measures the card's check on its base and its head. A number,
such as test seconds, is measured in pairs, base and head taking turns. It is judged as a run's
end check judges it: confirmed, not confirmed or worse, with the noise between identical runs. A
check that passes or fails, such as a session's tests, runs once on the head.

The result goes to the card, under **Repeated on**, with your name. It needs a "yes" to posting
for this project, as above: "ask each time" will do. After "never", nothing goes, and MyPi says how
to change it.

It runs code from someone else's pull request, so:

- **You start it, in a terminal.** No agent's tool, MCP tool or paired browser can, and there is
  no setting that does it for you. A shell you let an agent use as you is you, as above.
- **It runs only in the sandbox.** The code gets no network and none of your keys. Your home
  folder is hidden. Only toolchains such as nvm and the folders on your PATH show, read-only. A
  folder on PATH shows alone, or with its parent for a `bin` folder. Secret files in them stay
  hidden, as for a [research run](research.md#safety-and-cost). A link the pull request brings
  leads nowhere outside its copy. Without a sandbox (macOS, or Linux without bubblewrap), it
  refuses, and nothing overrides that.
- **The check is the card's own.** The command and the base commit come from the record on MyPi's
  server, never from the pull request: a spec, script or package file in it changes nothing.
- **You see it first.** MyPi shows the command and both commits and asks `Run it?` before anything
  runs. `--yes` skips the question; it still shows them.
- **Your clone stays as it is.** It measures in two copies that MyPi removes afterwards, with the
  pull request under a ref of its own. Your branch, index and files are not touched, also after
  Ctrl-C.

It refuses, before anything runs, when:

- the pull request has no MyPi card;
- the card has no check MyPi can repeat, such as a session whose results are all unknown;
- the card's number is read in a way MyPi cannot tell from the card (it repeats test and bench
  seconds, bench ops/sec and ms, and lint problems);
- the card covers an older commit: "The card covers an older commit. Ask its author to refresh it.";
- this computer sent the card's evidence: a repeat counts only from another one.

`--pairs N` sets the number of pairs, from 2 to 8. By default it is what a run's end check
measures: 3 to 8, by how long one pair takes. All pairs take at most 2 hours, and one command at
most 10 minutes. A repeat that measured nothing sends nothing. `--json` prints the result as data.

## In the app

- A run's **Overview** has an **Evidence** section. It shows the word, why when it is not
  complete, the code it covers, the checks and what nobody checked.
- It says where the card stands: not sent, waiting for a pull request, posted (with a link),
  marked partial after a push, or refused, in the server's own words.
- After "ask each time", **Post evidence** posts it. After "always" there is nothing to press.
  After "never" it says posting is off.
- **Show the card** opens the card as the pull request shows it.
- **What next** has **Open the pull request** on a finished Build run, and offers `mypi research pr NAME`
  on an Improve run. Both open a draft with the run's card first, and need `gh`.
- A session's page has the same section, folded under its heading, when the session ran a check.
- **Today** lists the question for a project, and a card that turned partial with the command
  that checks again. It also lists a card ready to post, and one the server refused.
- **Settings** has the answer for projects you never answered, and each project's own answer.

Through a paired browser, the question and the answers show, and the page says where they are
answered: at the computer.

## What leaves this computer

`mypi evidence --print`, `--json` and `evidence_show` read your repository and MyPi's memory, and
change neither. Nothing leaves except what you answered for above, and a run's evidence in a team
project.

| Goes with a card                                    | Never goes                                  |
| --------------------------------------------------- | ------------------------------------------- |
| Check command lines and their results               | Your code and its changes                   |
| Numbers measured, and short lines on what was tried | Session transcripts, and what you typed     |
| The first lines of the shared notes it relied on    | The checks' output                          |
| The paths of changed files, with their content ids  | Private notes, notes about you              |
| The branch, the commit, your name and your agent    | Keys and tokens: a card with one never goes |

In a team project, a card also holds the first lines of the team rules for the changed files, with
their authors, and up to 2 teammates' names. A server from before 0.34 receives the card without
them.

MyPi's server keeps, for each card: the project, the branch, the pull request's number, the commit,
the word and the card's record. Everyone who can see the pull request can read the card.

A card is refused when a command line, a path or a note holds what looks like a key or a password.
That covers known key formats and long random strings. It also covers values of flags such as
`--token`, `Authorization` headers, and `user:password` pairs. Text that hides characters, such as
control codes or right-to-left marks, is refused too.

**A repeat** sends the pull request's number, its head commit, the two numbers (or passed or
failed), the noise and the verdict. The numbers go to 3 figures, as the card shows them. The
check's output stays on your computer.

**A run's evidence** goes with its result to the project's server, as run results do
(`team-share-runs`). It reaches your team or your private workspace, not a pull request, and
teammates see the card on the run. A server from before 0.33 receives the result without it.

`mypi research pr` puts the run's card at the top of the pull request it opens, with its report
folded away below. That card counts the notes it relied on, and quotes none of them. Like
before, it is your own `git` and `gh` that push the branch and open the pull request. The button on a
Build run's page does the same. MyPi never forces a push, never pushes to the main branch and never merges.
