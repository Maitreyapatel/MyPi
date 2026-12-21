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

- **complete**: a check passed, or a run's result was confirmed, on exactly the code there is now.
- **partial**: something was checked, but not all of this. A file changed after the check, a check
  failed, a file was edited after the last check that passed, or a run's result was not confirmed.
  The card says which, and names the files.
- **none**: no check passed, and nothing was measured. A result MyPi cannot see, such as a test
  piped through `tail`, is unknown, and unknown is not a pass.

## What the card shows

The word and its reasons come first. A run's card then shows its goal, the numbers before and
after, how often they were measured, and the noise. It also shows what else was tried, and what a
second agent said about the change. A session's card lists its checks, each with its result. Both
name the notes from MyPi's memory the work relied on.

**Not checked** lists what nobody did, one line each: a check the repository has that did not run,
a result that is unknown, no second opinion, not repeated on another computer, or no test added
or changed. It is not a failure. It tells a reviewer where to look.

The card ends with a hidden copy of its record, so tools can read it back.

## Posting the card on the pull request

Where a project syncs to a MyPi server that posts cards, MyPi can put the card on the branch's
pull request. It does only what you answered for that project.

The first time you run `mypi evidence` there in a terminal, it asks once:

```text
Post this card on the pull request?
Everyone who can see the pull request can read the card.
It holds check commands, numbers, short lines on what was tried, first lines of shared notes, and the paths of changed files.
Your code, its changes, your sessions and the checks' output never leave this computer.
  1) Always: MyPi posts and updates the cards of this project by itself
  2) Ask each time: MyPi posts only when you run `mypi evidence`
  3) Never, for this project
```

- **Always**: MyPi posts the card now, and keeps it up to date. After a check, the end of an
  agent's turn or a finished run, it waits until the work is quiet for a minute. Then it sends the
  card, if it changed. A card that says none goes only when you run `mypi evidence`.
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

## In the app

- A run's **Overview** has an **Evidence** section. It shows the word, why when it is not
  complete, the code it covers, the checks and what nobody checked.
- It says where the card stands: not sent, waiting for a pull request, posted (with a link),
  marked partial after a push, or refused, in the server's own words.
- After "ask each time", **Post evidence** posts it. After "always" there is nothing to press.
  After "never" it says posting is off.
- **Show the card** opens the card as the pull request shows it.
- **What next** offers `mypi research pr NAME` beside the merge line. It opens a pull request with
  the run's card first, and needs `gh`.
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
| Check commands and their results                    | Your code and its changes                   |
| Numbers measured, and short lines on what was tried | Session transcripts, and what you typed     |
| The first lines of the shared notes it relied on    | The checks' output                          |
| The paths of changed files, with their content ids  | Private notes, notes about you              |
| The branch, the commit, your name and your agent    | Keys and tokens: a card with one never goes |

MyPi's server keeps, for each card: the project, the branch, the pull request's number, the commit,
the word and the card's record. Everyone who can see the pull request can read the card.

**A run's evidence** goes with its result to the project's server, as run results do
(`team-share-runs`). It reaches your team or your private workspace, not a pull request, and
teammates see the card on the run. A server from before 0.33 receives the result without it.

`mypi research pr` puts the run's card at the top of the pull request it opens, with its report
folded away below. That card counts the notes it relied on, and quotes none of them. Like
before, it is your own `git` and `gh` that push the branch and open the pull request.
