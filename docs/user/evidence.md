# Evidence

When an agent says "done", a reviewer wants to know what was checked, on which code, and what was
not. MyPi writes that down as an **evidence card**: a short piece of markdown about the work on a
branch.

```sh
mypi evidence            # the card of the work on this branch
mypi evidence --print    # the same card, as a pull request would show it
mypi evidence --json     # its word, the reasons, and the record behind it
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

## What leaves this computer

Nothing. `mypi evidence` and `evidence_show` read your repository and MyPi's memory, and change
neither.

`mypi research pr` puts the run's card at the top of the pull request it opens, with its report
folded away below. That card counts the notes it relied on, and quotes none of them. Like
before, it is your own `git` and `gh` that push the branch and open the pull request.
