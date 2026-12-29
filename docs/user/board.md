# The board

One page for what your team wants to get done: goals, who has each, and whether it is there yet. Nobody moves a card. A card
moves when its check passes, or when its pull request is merged.

Open **Work → Board** in `mypi ui` or on your server's dashboard, or run `mypi board`:

```text
At work (2)
  #14  Retry failed uploads
      attempt 4 of 10 · Ben
  #12  A smaller first page
      412 KB, now 366 KB, under 300 KB wanted · Dara

To take (1)
  #15  Say why an import failed
      done when `pnpm test imports` passes · written by Chen
```

The projects your team shares have a board. A project in your private workspace has none: there, **Work** is that list.

## A goal

A goal is one sentence, with **Done when**:

| Done when           | For example                | How MyPi knows                                                                        |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------- |
| A command passes    | `pnpm test imports`        | A run passes it 3 times in a fresh copy, or MyPi sees it pass in your agent's session |
| A number is reached | Tests under 30 s, 41 s now | A run measures it, against the noise                                                  |
| Someone looks at it | "Dara looks at it"         | They press **Looks good**                                                             |

Write one with **New goal**, or in the project's folder:

```sh
mypi board add "Say why an import failed" --check "pnpm test imports"
mypi board add "A calmer sign-in page" --look Dara
mypi board add "Retry failed uploads" --for Ben     # Ben finds it on his Today
```

**MyPi finds goals too.** `mypi try`, or **Find a goal for me**, measures what a repository could do better. **Put it on the
board** beside one offers it to the team, with the number and its noise.

**Your agent can propose one.** It waits on your **Today** until you put it on the board. The agent may have read notes
that only you have, so you read it first. When it says what a private note says, MyPi tells you.

**A run in a team's project** gets its card by itself. A [private run](team.md#runs-with-a-team) never does, nor an
investigation. Such a card leaves the board after two weeks without news, and nobody is asked about it.

## The columns

- **To take:** nobody has it.
- **At work:** somebody does. The card says how far: the attempt a run is at, the number so far, or that the check fails.
- **Checked:** the check passed. The card says how: in a fresh copy, in a session, or who looked at it.
- **Done:** its pull request was merged, or its owner said so. Then the card says whether it was checked.

A card can go back. When a commit comes to the pull request after the check, it is **At work** again: _changed since it was
checked_. A done goal leaves the board after two weeks. `mypi board --all` still has it.

## Take one

**Do it with your agent.** Press **Take it**, or `mypi board take 15`. MyPi notices when the goal's command passes in one of
your sessions, and the card moves. It also finds the commit that holds exactly what passed.

It counts when exactly this command ran in the repository's folder, and the result was its own. After `; npm test` or
`| tail`, nobody can say. Your agent hears that at the start of a session, with the goals you have there. While the goal has
an open pull request, only checks on that branch count.

**Or check it yourself:** `mypi board check 15`, or **Check it** on the goal's page. It runs the command once, in a fresh copy
of your last commit. What it prints stays with you.

**Let your MyPi try it.** `mypi board take 15 --run`, or the button beside it. Up to 10 ideas in 30 minutes, each tried in a
copy of the project on your computer. It shows you the command first, since a teammate may have written it, and asks. Without
a sandbox, as on a Mac, a teammate's command runs as you: MyPi says so, and asks for that too. A run like any other, so you
can watch it, and it opens no pull request by itself.

A goal that MyPi found by measuring is measured again on your computer first. Your own MyPi finds how; nothing of that
comes from the computer that found it.

**What your team hears by that:** whether this one check passed, when, on which branch and commit, and the number if it is
one. No other command, and nothing that a command printed. With `mypi settings team-share-runs off` it hears nothing of a
run, and you press **Done** yourself.

## Other things to do with a goal

|                             |                                                                  |
| --------------------------- | ---------------------------------------------------------------- |
| **Hand it over**            | `mypi board hand 15 Ben`. It is yours until Ben takes it         |
| **Give it back**            | `mypi board free 15`                                             |
| **Set it aside**            | `mypi board aside 15`, and `back 15` to bring it back            |
| **Done**                    | `mypi board done 15`, when there is no pull request that says so |
| **Tell me when it is done** | On the goal's page. Today tells you                              |

Who may do what: everyone in the project writes goals and takes free ones. Whoever has a goal hands it over, gives it back
or says it is done. Whoever wrote it changes the words while nobody has it. An owner of the project can set any goal aside
or delete it.

After two weeks without a sign of life, Today asks the goal's owner what became of it. Nothing moves by itself for that.

## Pull requests

When your team [connected GitHub](evidence.md), a goal finds its pull request by the branch: opened, changed, merged. Without
that, or on another code host, you press **Done**.

## The heads-up

When a teammate's agent changed a file lately and yours is about to change the same one, your agent hears it first:

```text
Heads-up: Ben's agent changed src/orders.ts 20 minutes ago, for "Retry failed uploads".
To ask: mypi team ask Ben "Are you done with src/orders.ts?"
```

It hears it once a day for each file, and nothing stops: your agent goes on, or asks you. Claude Code and Codex hear it
before the edit, Pi right after. The board shows the same line to you.

**It is off until you say yes, for each project.** Today asks once. The foot of the board has the switches, or:

```sh
mypi board heads-up on      # in the project's folder; `off` takes it back, `status` shows it
```

- **What goes to the server:** the name of a file your agent is about to change, and when. Never what is in it.
- **Who gets it:** only people in the project who said yes too. A name goes after 3 days.
- **When you take your yes back,** the names your computers sent are deleted on the server at once. A teammate's computer
  drops them when it next connects.
- **What never goes:** files that git ignores, names that look like a secret (`.env`, keys), files outside the project, and
  files that most changes touch, such as a lock file. Nothing goes from a paused session or a research run.
- **What it cannot see:** a file that a shell command changes, and anything you edit yourself.

On MyPi Cloud this starts on 13 January 2027.

## Your agents

Claude Code, Codex and Pi can read the board (`team_board`) and propose a goal (`team_propose_goal`). They cannot take one,
move one or start a run of one. Only you can, in the browser or in a terminal of your own.

## When it does not fit

- **There is no board:** `mypi team status` says whether the project is your team's. An older server has none either.
- **"… is not on this computer":** open the project once with your agent, or see [other folders](cloud.md).
- **MyPi did not notice that the check passed:** it sees commands in sessions of agents it [learns from](other-agents.md). A
  result that is piped away (`| tail`) says nothing.
- **A computer with an older MyPi** goes on as before. Its runs stand on the board while they work.
