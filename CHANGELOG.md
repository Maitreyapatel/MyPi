# Changelog

## 0.40.0 (2026-12-31)

- **Import past conversations into a draft first: Claude Code, Codex, Pi and OpenCode, any folder searched to the bottom, and ChatGPT and Claude.ai exports.** You see the notes, projects and topics it found, and keep what you want, in **Knowledge → Import** or with `mypi import`.
- **An import learns every conversation in one go, with no daily limit, after your daily learning.** When your model says its limit is reached, it waits and goes on by itself.
- **`mypi import forget` takes one import back: its notes, its sessions and their lines for search.** What you changed since stays, and `mypi memory undo` takes the Forget back.
- **MyPi reads older Codex sessions too, as Codex wrote them until late 2025.** Before, such a session looked as if nobody had said anything in it.

## 0.39.0 (2026-12-31)

- **Your experts come along on all your computers, from 16 January 2027 on MyPi Cloud.** They go to your own private space on the server, never to a team, and MyPi Cloud shows them in **Agents**.
- **An expert that rests on a note kept to one computer stays there.** Two computers no longer propose the same topic twice.
- **A topic named from a note kept to one computer keeps that name there, also after the note left the topic.** Since 0.34.2 such a name could reach your own space on MyPi Cloud; the next sync takes it away.
- **A note taken back by undo, after it was moved to a topic, is seen again as it was.** Before, a team's sync could stop on it.

## 0.38.2 (2026-12-31)

- **Sync goes on after the topic maker placed a note that changed later.** Since 0.35.8 such a note stopped every change of that computer from reaching MyPi Cloud.

## 0.38.1 (2026-12-31)

- **Search by meaning keeps working while the background service runs.** Before, it stopped 15 minutes after the service started; its model now runs in a process of its own.

## 0.38.0 (2026-12-31)

- **Experts: a project's topics that come along when an agent works there.** MyPi proposes them from your notes, and nothing comes along before you say yes, in **Agents** or with `mypi experts`.
- **At a session's start each expert in use comes in one line, and `@name` brings all one knows.** The same in Claude Code, Codex and Pi; agents can also ask with the tool `memory_expert`.
- **A note can no longer end MyPi's part of a prompt early with letters that only look like its closing tag.** Common look-alikes are now broken, as the tag itself always was.

## 0.37.1 (2026-12-29)

- **A search in past sessions shows what came out, not only what was asked.** Beside each message it finds stands, in short, the agent's last one before your next message.
- **The local search model runs on one thread, as it was meant to.** Before, it used every core of the computer for a moment, and more processor time in all.

## 0.37.0 (2026-12-29)

- **Results, on your server's dashboard:** what your team finished and whether it was checked, what got better, and what is checked and waits. Your board links to it.
- **The weekly digest names nobody any more.** It says how many goals are done and how many notes are new, and no longer who shared how many.

## 0.36.0 (2026-12-28)

Your team has a board: what you want to get done, who has it, and whether it is there yet.

- **A goal is one sentence with "Done when":** a command passes, a number is reached, or someone looks at it. Write one on the board, or with `mypi board add`.
- **Nobody moves a card.** It moves when its check passes, in a run or in your agent's session, or when its pull request is merged.
- **Take a goal and let your MyPi try it.** Up to 10 ideas in 30 minutes, each in a copy on your computer; `mypi board take N --run` shows the command and asks first.
- **Goals that MyPi finds by measuring** go on the board with one press, with the number and its noise.
- **Your agents read the board and propose goals.** A proposal waits on your Today; only you take a goal, move one or start its run.
- **Your team hears whether that one check passed,** on which branch and commit, and the number if it is one. Never another command, and nothing that a command printed.
- **Your agent hears which goals you have there,** once a session, and how to run the check so that it counts. `mypi board check N` runs it once in a fresh copy.
- **A heads-up when two people's agents change the same file.** It is off until you say yes for a project; then names of files go to teammates who did so too, never their content.
- **The board takes the place of Work's Team side.** The page of a goal shows its run while it works, with comments and directions.

## 0.35.9 (2026-12-28)

- **Fixed: a change to a note could be lost when the connection broke.** The server had an earlier change, its answer never arrived, and it took the next one for the same again.

## 0.35.8 (2026-12-28)

`mypi cloud off` holds, on all of your computers. Upgrade each of them.

- **`mypi cloud off` holds.** Off on one computer is off on all of them, until you run `mypi cloud on`. Before, the next session on another computer brought the project back, and so did a `git init` or a new remote.
- **It deletes all of the project on the server:** also its session summaries, and the notes that you kept to yourself. First your computer reads what it does not have yet, so all of that stays with you.
- **`mypi cloud on` brings all of it back,** with what each computer wrote meanwhile. Where two of them changed the same note, your last change counts.
- **Did you switch a project off that came back?** It goes off again with this upgrade, and MyPi says so. `mypi cloud on` syncs it again.
- **Fixed: a project that does not sync could hold up session summaries.** After a hundred sessions in it, no summary of any project reached your other computers.

## 0.35.7 (2026-12-28)

Your team gets what you shared, and nothing else. Repairs for people in a team: upgrade each of your computers.

- **Privacy: `mypi team share` sends only what its list shows,** and shows every note in full. Words you had corrected, and notes you had marked wrong, went along unseen.
- **What went along that way is taken back from the team** once your server is updated. It stays on your computers.
- **Privacy: a note from before your team had the project stays with you until you share it.** It could go when you corrected it, took something back, or worked on a second computer.
- **Privacy: what MyPi learns later from a session before that waits for you too.** It went to your team after ten minutes.
- **When other notes would go by now than those you read, nothing goes.** You see the new list first.
- **Merging a project of yours into one of your team shows which notes the team gets,** and asks.
- **A note that waits for you says "not shared yet"** in the browser, with **Share with team** beside it. `mypi team status` says how many wait.
- **Correct a new note before it goes, and only the new words go.**
- **Privacy: take back a share, and the words you corrected since leave the team too.** Until now they stayed.
- **Privacy: a note you keep could stay with the team, or its words in a teammate's history,** when MyPi had merged it into another note.
- **Fixed: what you wrote, shared, corrected or forgot while signed out never reached your team.** It goes once you are signed in again.
- **Fixed: with thousands of notes MyPi stood still for a moment at each sync,** longer with every note. Ten thousand took 20 seconds.

## 0.35.6 (2026-12-27)

Repairs, above all for people with two computers. Upgrade both.

- **Fixed: a fact that both of your computers had learned could disappear.** Both tidy up at the same moment each day, and each could drop the note that the other one kept. They hear of each other first now.
- **Privacy: words of a note you keep from your team could stay with the team,** as the other version of a note that two computers had changed at once. They go now, also those that are there already.
- **Fixed: a tick on Your MyPi could jump back for a moment** when you changed it twice in a row.
- **Fixed: `mypi memory search` did not say how to search your notes.** It names `mypi recall "WORDS"` now, and so does `mypi search`.
- **Fixed: a project whose folder moved to another disk and back** was shown as "folder not found".
- **Known: `mypi cloud off` holds on one computer only.** Run it on each computer that has the project, or the next session on another one brings it back to your private workspace. The repair comes next.

## 0.35.5 (2026-12-27)

The server's code is public, and a guide for MyPi at work. (0.35.2, 0.35.3 and 0.35.4 were releases of MyPi Cloud only.)

- **Your team can run its own server:** [MyPi Team](https://github.com/Maitreyapatel/MyPi-team) is free for up to 10 people of a company, however large it is.
- **New guide: [MyPi at work](docs/user/at-work.md).** How to use MyPi on a work computer without an account, what leaves the computer, and what to tell whoever decides about tools.
- **Security: a note like "my API key is …" with 40 or 64 hex digits is held back now.** It looked like a commit or a checksum, and went to the team.
- **On your team's own server a shared project is for the whole team,** and `mypi team share` says who gets it.
- **`mypi team agent on` says what your MyPi may do now,** and `mypi remember` says when a note is about you because the folder is no
  git repository.
- **Fixed: a new repository stayed a plain folder** until MyPi was restarted, and notes about it were filed as notes about you.
- **Fixed: `mypi team ask` kept silent for a minute while the server was down.** It says so at once, and your question goes later.
- **Fixed: a page that the browser had put to sleep could stop MyPi's background service.**
- **Fixed: an odd request could end `mypi login`** while it waited for your browser.

## 0.35.1 (2026-12-24)

One harness for the whole team: the guides and the README say what MyPi is now.

- **Start on MyPi Cloud:** the guides begin with your account there, alone or with a team of up to 10. MyPi goes on working without one.
- **The install line is `curl -fsSL https://mypi.orqira.dev/install.sh | sh`.** The old one works too.
- **`mypi team invite --team NAME` invites into the whole team.** Without `--team` the link is for one repository, and says so.
- **Fixed: `mypi team share` without a team's name said "shared"** and left the repository in your private workspace. It goes to your team now, or asks which one.
- **A new note says when your team gets it,** and `mypi memory share N` sends it at once. `mypi memory list` says when each one goes, and
  to which team.
- **Get started has a step for a team: "Let teammates ask you".** Write a note, share the project, turn on your MyPi. `mypi team agent` and
  `mypi doctor` say what is still missing before yours can answer.
- **An answer you keep becomes a note you can read first.** It begins with the question, and you may change it.
- **Today shows what needs you first,** and tells an answer of a teammate from one of their MyPi.
- **The first `mypi` after `mypi login` asks nothing.** It says which two small programs Pi gets, from where, before it does.
- **`mypi team share` lists the notes that would go,** not only how many, before it asks. What it listed goes at once: some notes waited 10
  more minutes, and it said that all were shared.
- **Security: a note could steer the terminal that lists it.** Escape sequences in a teammate's note or name were printed as they came. They are taken out now, wherever MyPi prints for a person.
- **Fixed: the first command after a pause sometimes said "Not signed in"** to someone who is. MyPi answered before it had read the sign-in.
- **Fixed: "Staging runs on port 4310" was filed as a rule.** A note that only says where something is, with a port or an address, is a fact.
- **Fixed: the terminal named the wrong day** for something of the evening, west of Greenwich.
- **Fixed: a very long word could stop MyPi for a second or more** while it was checked for secrets, or secrets in it were masked.

## 0.35.0 (2026-12-23)

Ask a teammate's MyPi: for an answer, or to get something done. Always under that person's control.

It is off until you turn it on for a team: open **People**, then **You: Your MyPi**, or run `mypi team agent`.

**Ask**

- **Ask a teammate's MyPi a question** from their page under People, with `mypi team ask NAME "…"`, or from your agent. It answers from
  what its person's rules let you have, and says from what.
- **What it cannot answer goes to its person,** with a draft that only they see. They send it, change it, drop it or write their own words.
- **Your MyPi looks again after each answer it sent, for you alone.** When a private note changes that answer, Today says that you may
  want to add something. Your teammate never learns of it.
- **When their computer is off, your question waits,** and you see the notes they shared that fit it.

**Get something done**

- **Ask for work** with **Request work** or `mypi team request NAME "…"`. Their MyPi writes a plan that only they see: what works when it
  is done, a command that proves it, and the files it may change.
- **Nothing starts before its person presses Start.** The work runs on their computer, in a copy of the project, in small limits. No agent
  and no paired browser can start it.
- **When the check passes, they open the pull request with a button.** It is a draft with the evidence and a report about the work, and
  names nobody who asked. The button is on any finished Build run too.
- **A condition and your standards go to the agent alone.** MyPi keeps them out of commits, reports, cards, threads and pull requests.

**You decide**

- **The page about you** says what you own, how you like to answer and what to bring to you. MyPi writes a first draft; nothing uses it
  until you save it.
- **You choose who gets an answer from each project:** its people, anyone in the team, nobody before you, or never. You can let one
  person get more, after MyPi lists what that opens.
- **Notes about you never go to a team.** Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it.
- **Your page and rules sync to your own computers only.** Today says when a rule that opens more was set on another computer of yours.
- **Only you and that teammate read a thread.** It is kept until one of you deletes it.
- **Your MyPi's page shows what it did,** and `mypi doctor` says whether it can answer from this computer.

**Also changed**

- **A run in a team's project reads only the notes the team has,** so its result cannot repeat your private ones. **Private run** lets one
  read all, and shares nothing.
- **When a project moves from your private workspace to a team, the results of its runs stay with you.** Those runs read all your notes. The
  notes they learned stay too, until you share them.
- **Runs in the browser's menu is now called Research runs.** Addresses and commands stay the same.
- **What Ask MyPi says to a run your team gets waits for your click,** with every word of it shown.
- **A project note with "always" or "never" is a convention now, so your team gets it.** When a note you save stays with you because it
  looks personal, the answer says so.
- **`mypi doctor` and Settings say when a model was refused at its last use,** and the one thing to do.
- **"Who knows about…" names people by name, each with why.**
- **What Claude Code and Codex are given in MyPi's own runs holds less of your setup:** no files behind an `@` path, no list of your skills.
- **Fixed: a team's handbook sometimes did not come after a sign-in** until MyPi started again.

Your memory gets new tables at the first start (schema 25), after a backup. MyPi 0.34.2 can still open it.

- **For servers:** what the contract gained.
  - **`agent-page`:** records of kind `agent` in a person's own `me:` project, at most 8,000
    characters. They are whole, and `mergeOp` keeps the one with the newest `at`, deleted ones too.
  - **A deleted `agent` record keeps `what` and `at`.** One the server never had is stored as deleted.
  - **`rulesPrint` stands for all of a person's `agent` records.** A server refuses to let a computer
    answer (`ClaimBody`) unless its print is that of the records it holds.
  - **`threads`:** `threads.ts` has the types, sizes and allowed moves of threads between two people.
    A server lists the feature only once it answers those routes.
  - **`THREAD_MOVES` has `working` to `declined`,** by the computer of the person asked: they stopped the work.
  - **On a `work` thread a message `via: 'mypi'` is the pull request's address,** from the computer of the person
    asked. It has no sources and moves the thread from `checked` to `proposed`.
  - **`Thread.seq` and the cursor of `GET threads` are each person's own numbers.** A number of the whole server would
    tell everyone that two others wrote to each other.
  - **Only a message makes `answered` or `proposed`:** a `state` call to either is refused.
  - **`moved-on` also refuses an answer when what the asker reads changed** since the thread was claimed.
  - **`clock-ahead` (`CLOCK_AHEAD`):** the refusal of an `agent` record or a stamp more than a day past the server's clock
    (`AGENT_AHEAD`). The newest one wins, so one dated years ahead could never be taken back.
  - **`LIMITS.agentRecords`:** at most 1,000 `agent` records a person, those taken back too. One that is there may change.
  - **`seen`:** `Thread.seen` and `POST threads/:thread/seen` say up to which change the caller has looked.
    It never goes back, is no change of the thread, and reaches the caller's own computers only.
  - **Scenarios may run in a person's own project** (`own`), and a deleted record may keep the fields
    its step names.
  - **`agentAnswersPerDay` joins `STANDING_POLICIES`.**

## 0.34.2 (2026-12-23)

A note you keep stays with you, whatever happens to it, until you share it. And a research run stays inside its copy.

- **Upgrade all your computers:** an older MyPi on another one can still share a note you keep.

That happens when it changed the note before it heard that you keep it. One on 0.34.2 takes the note back, but not a correction that the
older one made of it. What you kept on an older one in your private workspace, a newer one cannot tell: upgrade it before you move that
project to a team.

**Notes you keep**

- **Fixed: a note you keep could still reach your team** in some cases: when you undid something else, left a project and came back,
  moved or merged a project, or changed the note on another computer.
- **Only you share a kept note:** with `mypi memory share N`, its button, or by undoing the keep. The notes it replaced, and its new
  words, stay kept with it, on all your computers.
- **See which kept notes went out before:** `mypi team status` and `mypi doctor` name them, and `mypi memory private N` takes one back.
  Your team's computers forget its words with their next sync, from their history too.
- **An evidence card, a run's result and a comment say of a note only what your team has.** Any other note is counted, and no more.
- **A note that Ask MyPi or an agent writes with words of one you keep stays yours too,** and the answer says so. So does one that says
  a note about you again.
- **A hand-off sends the summary you were shown,** or nothing.
- **A project that goes from your private workspace to a team leaves behind what you keep.** Results of runs that another computer did
  go with their numbers only. If something cannot leave first, nothing goes, and MyPi says so.
- **A kept note is in your own project on the server only,** also when nobody but you sees the project it is about.

**What a research run can open and start**

- **Fixed: a link in a project could open too much of your computer to a run.** Now a run follows only a link you made yourself at the
  top of your folder, and never one to the whole disk or your home.
- **Fixed: a command in a run could have git on your computer start a program.** The copy's `.git` cannot be changed from the sandbox
  now, and git looks into no repository inside a copy.
- **What a run opens no more:** the folder behind a link that is committed, or that your setup command makes. Name that folder under
  `data:` in the spec; MyPi tells you of a committed one when a run starts.
- **Fixed: a run could reach a running program by its socket,** such as Nix's service. So `nix develop` does not work in a run: enter
  that shell, run `mypi daemon stop`, then start MyPi there.
- **MyPi writes, copies and deletes through no link,** in a run's copy or in your folder. When `.mypi` in your project is a link, MyPi
  says so: put a plain folder in its place.

**Undo and sync**

- **Undo takes back one act of a note, and no more.** Undoing an older one leaves the words the note got since, and what replaced it.
- **When the last change cannot be undone,** `mypi memory undo` says why, and names the change before it with the command that undoes it.
- **A note that left the project on one computer stays out** when you only pinned it or called it wrong on another. New words still
  bring it back.
- **A note shared while its project did not sync goes to the team when the project does.** It never did before.
- **`mypi memory forget N --purge` removes the note from the server too.** It stayed there before, and on your other computers.
- **Fixed: after `mypi cloud me off`, changing a note about you took it from your other computers.** What is on the server stays there
  now, and your changes go when you turn it on again.
- **Fixed: after a server was restored from a copy, a note could go from all your computers.**
- **Fixed: sync stopped for good when a repository whose project was merged got a new one.**
- **The notes that Pi's agent searches for are logged for its session,** as they are for Claude Code and Codex.

Your memory gets two indexes at the first start (schema 24), after a backup. MyPi 0.34.1 can still open it.

For servers: nothing changes on the wire. A note shared again after it was kept carries `conflict: null`, which servers and older
clients read as "no conflict".

## 0.34.1 (2026-12-22)

A note you keep from your team stays with you.

- **Fixed: a note you kept from the team was shared once its words changed.** A correction saved a new note, and
  that one went to the team. It also happened when MyPi learned something newer from a session.
- **What MyPi learns from a session carries no words of a private note into a shared one.** A new note that only
  says a private one again is not saved.
- `mypi memory tidy` no longer reads your private notes beside shared ones, and never makes one note of the two.
- **If you corrected a private note before,** look at that project's notes under Knowledge. `mypi memory private N`
  takes one back: your team's computers remove it with their next sync.

## 0.34.0 (2026-12-21)

Say it once: a rule your team states in a review reaches every teammate's agent where it applies.

- **A team rule reaches the agent when it edits a file the rule names,** in Claude Code, Codex and
  Pi. A new hook before each edit adds it once a session and never blocks the edit.
- **Reviewers can write a rule in a GitHub review:** `/mypi rule in tests/: Reset the database for
each test file.` It needs MyPi's GitHub App and a server on 0.34: see [Team](docs/user/team.md).
- **A note can say where it applies.** `mypi remember --paths "tests/**"` saves it with up to 8
  patterns, and the browser shows **Applies to** under it.
- **A team rule also comes with a prompt about where it applies:** a file the prompt names, the
  session's folder or a file it edited. Research runs give it to agents for the files they may change.
- **The first message's 3 team rules go first to rules for where you work,** then to the most used,
  and one line says how many more the team has.
- **Each team rule shows three numbers: reached, cited and said again.** They are the team's totals.
  `mypi settings team-share-use off` stops this computer sending its counts.
- **The evidence card names the team rules for the changed files,** with whether each reached the
  agent, and up to 2 teammates who know the area. If you chose "always" before, your cards on
  private repositories now show these too: see [Evidence](docs/user/evidence.md).
- **In a public repository the card only counts the rules.** It names no rule and no teammate who
  knows the area, also in its hidden record.
- **`mypi team review-repeats` finds the review remarks your team made more than once,** read with
  your own `gh`. In a terminal each can become a rule in the repository's project; nothing else it
  reads leaves the computer.
- **In a team, a convention is called a team rule.** The note's type keeps its name in commands
  and for agents.
- **A teammate's words reach your agent as one plain line that cannot end MyPi's block.** The agent
  is told that a rule permits nothing beyond its files.
- **One teammate's slow patterns or future dates no longer hold up everyone's rules.** A pattern has
  at most 8 wildcards. A paused session counts nothing.
- **Signing in again ends the sign-in this computer held for that server,** so it is not left
  valid and unused. A token in `MYPI_TEAM_TOKEN` is never ended this way.
- **`mypi connect` works with Claude Code 2.1.352 and newer when MyPi passes a setting on,** such as
  a second memory's name. It failed with "Invalid environment variable format".
- **MyPi builds on a Mac again.** Two files of 0.33.0 differed only in case, which a Mac cannot tell
  apart, so 0.33.0 has no Mac version.
- **`mypi settings recall-tokens` takes 100 to 4000, as it says.** It took any number, and the list
  of commands did not show its default, 800.
- **The memory's schema is step 23 and only adds,** so 0.33.0 still runs on the new data.

For servers:

- **`note-paths`:** a note may carry `paths`, 1 to 8 patterns that `pathsProblem` accepts, or null
  to clear them; only the author changes it. `paths.ts` is the one matcher and has no imports.
- **`note-use`:** `POST /v1/notes/use` takes a computer's own totals by uid (`NoteUseBody`), and
  `GET /v1/projects/:id/notes/use` reads a project's sums. Both answer sums only.
- **`evidence-2`:** `EvidenceV2` adds `rules` (at most 5, numbered from 1) and `knows` (at most 2).
  A computer sends it, in a card and in a run's evidence, only where the server lists it.
- **`pathsProblem` refuses a pattern with more than 8 wildcards (`PATTERN_WILDCARDS`).** `hasHidden`
  knows more characters, except in version 1 of evidence; never date a note by a `learned` later
  than its `created`.
- **`teamShareUse` joins `STANDING_POLICIES`,** and `escapeText` is exported from the card.

## 0.33.0 (2026-12-21)

Evidence on every change: a card that says what was checked, posted on the pull request where
you said yes.

- **`mypi evidence` shows the evidence card of the work on a branch.** It says complete, partial or
  none, why, and what nobody checked: see [Evidence](docs/user/evidence.md).
- **Agents can ask for it with `evidence_show`.** The tool reads only, in Claude Code, Codex and Pi,
  and Claude Code may call it without asking.
- **A run's pull request starts with its evidence card.** `mypi research pr` folds the report away
  below it, without the chart, and counts the notes the run relied on without quoting them.
- **`mypi evidence` posts the card on the pull request, where you said yes.** The first time in a
  project it asks, in a terminal only: always, ask each time, or never (`mypi evidence choose`).
- **After "always", MyPi keeps the card up to date.** It sends a changed card once the work is
  quiet for a minute, and never posts one that says none by itself.
- **An agent never posts a card, nor answers for you.** It gets the card and one sentence saying
  you can post it; the setting `evidence-post` is the answer for projects you never answered.
- **The app shows evidence.** A run's Overview and a session that ran a check have an Evidence
  section, with the card and Post. Today lists the question and cards that need you.
- **Settings has the answer on evidence for each project.** It changes only at the computer; a
  paired browser shows it, and the question, and says where they are answered.
- **What next offers a pull request with evidence** beside the merge line: `mypi research pr`.
- **A run's result carries its evidence, where the server takes it.** Teammates see its card on
  the run; an older server receives the result without it.
- **`mypi evidence repeat PR` repeats a teammate's check on your computer.** It measures the
  card's own command on the pull request's base and head, in the sandbox, and adds the result.
- **A repeat runs only where it is safe.** You start it in a terminal, it shows the command and
  both commits first, and it refuses without a sandbox; your clone stays as it is, also after Ctrl-C.
- **A check that may not have run, or ran elsewhere, is no pass.** That covers `true || pnpm test`,
  `exit 0;` or `cd /tmp &&` before it, `-C` or `--prefix` with another folder, and `git stash`.
- **A card shows each check's whole line, and is judged on the committed code.** A check of work
  you have not committed reads partial until that same content is committed.
- **The sandbox hides more.** Secret files are hidden at any depth; the agents' and MyPi's folders
  never show; a pull request's copy sees only the exact folders on your PATH.
- **A pull request's checkout runs none of your git filters, such as Git LFS.** A repeat sends its
  numbers to 3 figures, as the card shows them.
- **A run's card counts from where its branch meets the main line.** A test the branch added
  before the run counts, on the card and on the run teammates see.
- **`--session` takes the id that Claude Code or Codex shows,** and names an id it cannot find.
  A session of another project is judged on its own record, and sends nothing about this folder.
- **A newer check in a session refreshes a card that a run's result started.**
- **Uncommitted work is never read as committed,** even when it changed in the same second.
- **The terminal shows a server's words as plain text.** The app links only to the project's own
  pull request; an agent's request cannot change `evidence-post`.
- **One migration, additive (22): `session_checks` and `evidence_choices`.** A session's checks
  are kept on this computer only; 0.32.1 still runs on the new data.
- **For servers: `packages/protocol` adds the card (`evidence-card.ts`); the sync API is unchanged.**
  A server that posts cards vendors this file as it is, renders with `notes: 'count'`, and reads a
  card's record back with `readCard`.
- **For servers: a run record may carry `evidence`, where the server lists the feature `run-evidence`.**
  The field holds one record that `evidenceProblem` accepts, at most `LIMITS.evidence` characters.
- **For servers: the feature `evidence-post` posts a person's card on a pull request.** It needs
  `POST` and `GET /v1/projects/:id/evidence` and the live event `evidence` (types in `api.ts`).
- **For servers: `GET /v1/projects/:id/evidence?pr=N` may answer `evidence` and `mine`.** A repeat
  reads the card's record there, and `POST …/evidence/repeat` takes `EvidenceRepeatBody` (`api.ts`).
- **For servers: `evidenceProblem` refuses text that hides characters, in every field.** That is
  C0 and C1 controls, DEL, bidi and zero-width characters. Run it again on what you receive.
- **For servers: `findSecret` and `secretInPath` catch more.** They catch secret flag values,
  `Authorization` headers, `user:password` pairs, more key formats and lone hex keys.
- **For servers: a card's pull request link must be `https://KEY/pull/N`, where `KEY` is the project.**
  `pullLink` tests it, and `serverText` cleans what a server says; give only such links.
- **For servers: a repeat's `base`, `head` and `noise` arrive rounded to 3 significant figures.**
  Store them as they come; a card already shows them that way.
- **For servers: vendor `packages/protocol` again for the card's changes.** `renderCard` names a
  check's kind when one line holds several, and keeps a table cell whole after a backslash.

## 0.32.1

- **A run's result is no longer refused as "a long random string" for its branch name.** A branch
  or a path is judged one folder name at a time, as paths starting with a slash already were.
  An Investigate run's result was refused nine times in ten; now it reaches the server and your
  team. Keys with slashes in them are still caught.
- **An old `node` is named when tests do not start.** Where Node 17 or older comes first on your
  PATH, as Ubuntu's own does, `mypi try` says which one, and to put Node 18 or newer first.
  Before, `mypi try --sample` said only "bad option: --test".
- **`mypi try` ticks Get started.** Its agent and goal steps reach MyPi Cloud when a run starts,
  not only when a page is opened or `mypi status` runs.

## 0.32.0

- **`mypi try` finds goals and starts a first run.** It reads the repository's own tooling: tests,
  benchmarks, coverage and lint, in Node, Python, Rust, Go or a Makefile.
  - It measures each goal three times in a copy, and shows its value, its noise and how long one
    measure takes. A goal too noisy or too slow to measure is left out, with the reason.
  - When something is missing, such as packages not installed or Rust crates not downloaded, it
    says what to run first.
  - It offers "Make the tests pass" only when tests ran and failed. A test runner that crashes
    first is a problem, with its last error line.
  - When pnpm, yarn or bun is missing, it says how to get it, such as `corepack enable`.
  - Python goals test the copy's own code, also when `uv sync` or `pip install -e .` installed
    the project.
  - Pick a goal and it starts a small run in Auto mode, then follows it to its first kept change.
    It never writes over a spec of yours. Ctrl-C leaves the run going.
- **A sample to try it on.** `mypi try --sample` makes a small Node project in ~/mypi-sample with a
  slow function and its tests. A run makes it much faster in a few minutes.
- **Get started has three steps:** install, an agent to do the work, then a repository and a
  goal, whose link reads "Find a goal". Claude Code or Codex, signed in, counts as the agent.
  Sessions, notes and the cloud are under "Later". The installer and the first-run question end
  with `mypi try`.
- **A page to pick a repository and a measured goal.** "Find a goal for me" on Today opens it. It
  shows each goal's value, noise and time per measure, then starts a small run with the agent
  you chose. With no goal, describe one or try the sample.
- **Finished runs say what to do next.** A run that kept a change shows its branch and the line to
  merge it, and "Watch this". A run that kept nothing says so, and offers another goal or a longer
  run.
- **A run whose agent cannot run stops at once and says why,** such as an expired sign-in or a model
  not on your account, with the fix and "Run again". A run that measured nothing says so.
- **A benchmark that runs for a set time is measured by its speed.** For benchmark.js, tinybench,
  mitata or `vitest bench`, the goal is its operations per second, not its total time.
- **Tests under a second are a goal only when nothing else is found,** since there is little time
  to win. "Found 1 goal in under a second" replaces "in 0 s".
- **A run that kept nothing says what its agents said** when they gave up on attempts, in
  `mypi try`, its report and its page.
- **A failed run's page has one way forward.** When its agent could not run, it offers only "Run
  again", and its status card has the failure colour.
- **`mypi try --model REF`** picks the model, and so the agent: `codex/gpt-6-luna`,
  `claude-code/sonnet` or a Pi model.
- **A run can use MyPi's own Node.** A run's commands find it last on their PATH, so a tool written
  in Node works even when the computer has no Node of its own.
- **Starting a run never writes over a file of yours unasked.** A spec or helper file with other
  content is replaced only when you confirm, and nothing is written before that.
- **Runs see more toolchains.** A run's commands now find Pythons from uv, and toolchains from mise,
  Volta, fnm, Bun, Deno, asdf, rbenv, SDKMAN, Nix and Homebrew on Linux, read-only as before.
- **Runs no longer see credentials kept in toolchain folders,** such as cargo's.
- **"Write it now" on Today writes the summary at once,** also before the summary hour.
- The guides lead with a first run; a new guide to Today.
- **An old `node` first on the PATH is named.** MyPi measures speed, lint and coverage with small
  scripts that need Node 14.8 or newer. With an older `node`, such as Ubuntu 20.04's 10.19, each
  goal says so instead of "exited 1".
- **A native package npm skipped names the Node it needs.** When the tests cannot load one, such as
  rolldown's, `mypi try` says which Node its package wants instead of `npm install` again.
- **A result branch merges as the page says.** Runs no longer commit the spec's helper files, so
  `git merge` works beside your own copy of them and brings no `.mypi/` file.
- **`mypi doctor` checks for an agent to do the work:** Pi with its model, Claude Code and Codex,
  each ready or with its fix. One is enough, so Pi without a model is only a note.
- **The run link `mypi try` prints opens the run.** It now carries its one-time ticket, good for 15
  minutes; it had none, so the page said the link had expired.
- **`mypi research setup` without a Pi model says so first:** drafting a spec runs on Pi. It names
  both ways forward: sign in to a model, or write the spec with `mypi research init NAME`.
- **`mypi try` shows each goal as it measures it.** For a commit it measured in the last hour, with
  no change since, it shows that report at once; `mypi try --fresh` measures again.
- `mypi --help` opens with the README's pitch: "Give agents a goal. MyPi checks their work and keeps
  what was learned."
- **A run's questions offer only what it can do.** An answer cannot open a read-only file or widen
  the scope, so agents and the lead never offer that, and a question that does is refused.
- **When the agents say the number cannot move,** a run's What next offers "Try another goal" and
  "Write your own goal", not "Run longer". They say so by withdrawing most of the attempts.
- The Attempts table wraps a long idea or reason, so nothing is cut off at its right edge.
- **When Pi has no model, New run uses Claude Code or Codex,** whichever is signed in. Drafting and
  Ask MyPi say plainly that they run on Pi and how to give it a model, not "Not logged in to openai."
- **A provider limit reads plainly:** "The provider asked MyPi to slow down: 1 agent at a time for
  now.", not "provider limit: 1 agents allowed".
- **`mypi try`, `mypi research status`, the timeline and the report say kept, no real gain, worse or
  broke.** An attempt its agent gave up on says "The agent gave up" and why.
- **Numbers people read have 3 significant digits:** `±0.207` and `1,436`. The report says which way
  the number moved, as in "10,237 lower (better, 16.3%)", not "improved by +10237.1".
- **A run's page and a watch's page read numbers the same way,** in the chart's tips, table and
  value axis too, where large values read `18M`. How sure says its check's start and best that way.
  A start and its best take more digits only when they would otherwise read the same.
- **Today, Work, a project's page, What was tried and `mypi research status` read numbers that way
  too.** So do `mypi status`, `mypi research watches`, `mypi try` while it waits and once a change
  is kept, and the alert when a run ends.
- **A kept change keeps clean lint clean.** When `mypi try` measures the linter at no problems,
  every goal's check runs it after the tests, so a change that adds a lint problem is not kept.
- **Every goal `mypi try` measured is offered or left out with why,** "Make the tests pass" too.
  nyc or c8 in the packages gives a coverage goal; coverage at 100% is left out.
- **A run waiting for its provider reads running,** with "Waiting for the provider until 8:51 AM;
  it goes on by itself." Its page shows no Resume. A run you paused still reads stopped.
- **The reviewer's notes on a run's page are plain notes,** under a line that says they did not
  stop it. A note that stopped the run keeps the warning colour.
- **What to do with `.mypi/`:** a finished run and `mypi try` say to commit it to run the goal
  again later, or add it to .gitignore.
- **Learning without a model is optional.** `mypi status` says so, and the "no model for learning"
  chip shows only while sessions wait to be learned from.
- **Small words:** `mypi try`'s run link "signs this browser in once"; a goal's noise says "over 3
  runs"; status lines read "1 of 10 attempts done, 1 kept".

## 0.31.0

- **Watch a result.** `mypi research watch NAME` measures a run spec's result again every day, or
  on the schedule you choose, and tells you when a commit makes it worse.
  - The first measurement learns the noise. A commit that looks worse is measured in pairs with
    the good one, so noise alone does not trip it.
  - It calls no model and stays on this computer. `mypi research watches` lists them.
- **A watch that got worse shows on Today, with Investigate it and It's fine.** Investigate it
  starts a run that bisects the commits between the good one and the worse one. It's fine makes
  the new value the good one.
- **Each watch has a page, and Work lists the watches.** The page charts what it measured and
  lists the commits since the good one. **Watch this** on a spec in New run, or on a finished run,
  starts one.
- **An alert opens its own item.** Tapping a phone push about a run opens the run's page, and one
  about a watch opens the watch.
- **A second opinion for runs.** Choose another agent in New run or Settings → Runs, and it reads
  each change that makes a Build pass against the goal. It is off unless you choose one.
  - When it disagrees, a fix goes first in line, or in Ask the run asks you first. After three
    disagreements the run stops, not confirmed. "How sure" and the report say what it said.
  - The reviewer's model calls now count in a run's cost.
- Charts label their axis with round values, like 500, 550, 600. A Build's chart no longer says
  "lower is better": a Build passes or fails.
- For developers: memory schema 21 adds the table `watches`, and the columns `tasks.checker` and
  `tasks.opinion` for the second opinion. The step is additive; `SCHEMA_COMPAT` stays 14. See
  [ADR 0010](docs/adr/0010-watch.md).
  - New routes: `research/watches {repo?, project?, id?}` (read); `research/watch`,
    `research/watch/now` and `research/watch/investigate` (run); `research/watch/remove` and
    `research/watch/accept` (change). Paired browsers may use them by those classes. With `id`,
    `research/watches` answers that watch alone with its `history` (up to 300 measurements) and
    its `commits` since the good one.
  - `WorkKind` adds `watches`, `PageTarget` adds `{page: 'watch', watch}`, and the assistant's
    `open` opens a watch. `research/specs` gives each spec its optional `kind`.
  - `TodayKind` adds `watch` (items `watch:<id>`, opening `#/watch/<id>`); a page labels a kind it
    does not know "To do". `MeasureKind` adds `watch`, the runs a watch records.
  - The research watchdog starts `mypi research watch-worker --watch ID` for a due watch, on the
    leading service only. It emits `research.watch`, which the notifier sends.
  - `Message.url` is set for a run's question, end and failure, and for a watch.
    `MYPI_WATCH_FLOOR_MS` lowers the one-hour floor for tests.
  - The second opinion: the setting `researchCheckerModel` (`checker-model`), and the optional
    field `checker` on `research/start`, `research/launch` and `research/ask` (`mypi research
run|start|ask --checker`). The resolved value is stored in `tasks.checker` when a run is made.
  - `TaskView` gains optional `checker` and `opinion` (its rounds, `OpinionRound[]`, from
    `tasks.opinion`). The event `research.opinion` says each round; a Build run in Ask asks a
    question of kind `opinion`.
  - Each critic and second-opinion call adds its usage to the run and a board row of role
    `critic`. `research/list` leaves those rows out of a run's agent.
  - `evals/research/run.mjs` adds the scenarios `watch` and `shortcut`, and `--checker`, which
    gives every run it starts a second opinion. `--investigate off` runs `watch` with no model.

## 0.30.0

- **A run starts from what was tried in its project.** Its agents and lead read "What was tried
  here": the dead ends of earlier runs first, then the changes they kept, each with what was
  expected and measured.
- **A run does not repeat a dead end its spec suggests.** It shows that idea in Up next as paused,
  with why, and Queue it still runs it. Its agents read which ideas are paused, and why.
- **Removing a run keeps what it tried.** `mypi research remove` deletes the run, and its measured
  attempts stay with the project.
- **A run's notes say what was measured.** An Improve or Build run saves its kept changes and dead
  ends, each with its numbers, built from what it measured instead of written by a model.
- **Your other computers and teammates start from what your runs tried.** Your runs on other
  computers now seed a new run's playbook. Where the server offers it, a shared result also carries
  the run's measured attempts, and the next runs read them in "What was tried here".
- **Every note shows its track record.** A line under it says how often it was recalled, cited,
  acted on and confirmed, and when it was last used; a note built from a run's numbers says
  "measured".
  - `mypi memory show N` gives each count apart, and `mypi memory list --usage` adds them as a column.
  - A measured note ranks as if it had been used once.
- **"Needs a look: recalled often, never used."** A project note recalled 10 times or more, never
  used and unchanged for two months gets this flag and ranks lower until you choose Still true or
  Retire.
  - Nothing is deleted. Preferences, conventions and notes about you are never flagged this way.
- **Knowledge has a page of its own.** The rail's Knowledge opens on the notes about you in a few
  lines, a search, "Learned this week" and every project with its notes. Every old `#/memories`
  link still opens its page; `#/memories` alone leads to the new one.
- **A project's Knowledge tab has filters:** How we work, What was tried, Commands and Needs a
  look, from anyone, you or teammates. They are in the address, as Work's are.
- **What was tried, on the page.** A project's Knowledge lists every attempt its runs measured,
  dead ends first, with what was expected and measured, the run and who ran it. Its Overview shows
  the latest dead end and the latest change that was kept.
- **An idea measured as no real gain is not handed out again in the same run.** Before, the next
  attempt could get it, up to three times, and a win by that attempt marked the idea as worked.
- **A shared result too large for the server now goes, cut to fit.** Its oldest attempts that were
  not kept go first, then the end of its report; before, the server refused it.
- For developers: memory schema 20 adds the table `tried`, one row per measured attempt with the
  idea it was assigned, and the counters `items.cited` and `items.applied`, filled from the recall
  log. The step is additive; `SCHEMA_COMPAT` stays 14. See [ADR 0009](docs/adr/0009-findings.md).
  - A new read route `research/tried {project?, task?}` returns a project's findings, for the page
    and paired browsers. `research/remove` adds `tried`, how many of the run's attempts stay.
  - "What was tried here" takes 1,200 of an agent's 3,000 characters and 800 of the lead's 2,000;
    the playbook keeps the rest. The first tick no longer searches memory for "<goal> lessons".
  - `pnpm bench:research` adds the scenario `repeat`: a second run of a task in the same project.
  - Schema 20 also adds `items.measured`, a mark kept on this computer only, and
    `MemoryItem.measured`. `memory/save` takes an optional `measured: true` for a source
    `research:<id>`. The model call at a run's end is unchanged; its lessons go to the report only.
  - Every run record is fitted under 60,000 characters of JSON before it is sent (servers take
    64,000). Rows pulled from other computers land in `tried` with `origin` set to the record's uid.
  - One push sends at most about 900,000 bytes, since servers read at most 1 MiB a call; the rest
    goes with the next tick. Before, a large backlog was refused whole and retried forever.
  - A citation raises `items.cited` and an acted-on use `items.applied`, beside `use_count`.
    `MemoryItem` gains the optional `cited` and `applied`, in `memory/list` and every route that
    returns notes. Undoing a forget keeps them and `votes`.
  - `ReviewFlag.reason` may be `unused`. Releases 0.20 to 0.29 show an unknown reason as "unused for
    two months", which holds for these notes. `flagForReview` also returns `unused`.
  - `evals/memory/run.mjs --review` runs the daily review as of `--end` before replaying, so a
    change to the review reasons shows in the numbers.
  - `PageTarget` gains `knowledge` (`#/knowledge`); `memories` leaves the union, and `href` leads
    that name to the new page. A project's Knowledge tab takes `?show=how|tried|commands|review`
    and `&from=you|team`. The assistant's `open` names both; `memories` still opens Knowledge.
  - `research/tried` rows from another computer carry an optional `by`: `mine` for your other
    computers, and the teammate's `name` where this computer knows it.
- Protocol (additive): feature `run-tried`; run records may carry `tried`, at most 40 flat rows (n,
  cause, change, expected, measured, base, result, gain, agent, model, at, and `idea` when the
  attempt was assigned one), sent only to servers that offer it. No new API number; `findings` stays a list of strings for clients 0.20 to 0.29.

## 0.29.0

- **A page for each project.** Open a project from the rail to see what needs you there, what is
  running, where you left off, its runs, its findings and its last sessions.
  - Its tabs are Overview, Work, Knowledge and Settings. Knowledge has the project's notes, which
    were under Memories before.
  - Settings has its name, its folder and how it syncs, and merges it into another project. A
    project that syncs links to its page on your server.
  - "All projects" lists every project with its notes, its runs and a dot for its state. An old
    link to a project's notes opens its Knowledge tab.
- **One Work list.** Runs and coding sessions are one list, newest activity first. Each row says
  its kind, project, agent and state, and how far it got.
  - Filter by kind, agent, state and project. The filters are in the address, so a filtered list
    can be kept as a bookmark.
  - In a team, switch from Mine to Team for the team's runs at work and the results it shared.
    Comment on a teammate's run there, or let teammates suggest directions to your own.
  - It replaces the Research list, the Sessions list and the Inbox. Today lists the open
    questions. Old links to those pages open Work or Today.
- **The Team page moved into the places it belongs to.** Each part sits where the same kind of
  thing is for your own work.
  - Today lists what needs you from the team: notes to OK, changes made at once, comments, work
    handed to you and notes to move to the handbook. Each item opens where its thing is.
  - The team's runs are in Work, under Team. The handbook and "Who knows about…" are in
    Knowledge, under Team handbook.
  - Team keeps your server, your private workspace and the shared projects, with their members,
    invites, Start here and activity. A shared project's name opens its page.
- **A run's page has four tabs.** Overview, Attempts, Agents and Report. Four figures sit above
  them: where the run started, the best it kept, its attempts and its budget.
  - Overview has the chart, how sure the result is, the latest attempts, what the run learned and
    the playbook.
  - Attempts is one table: what was measured, then the ideas that are up next. Add an idea there,
    or move one from its row. Results item by item follow when the metric reports them.
  - Board, Items and Playbook are no longer tabs. An old link to one opens where its content is
    now.
- **Talk to a run beside it.** On a wide window Ask MyPi opens next to a run. Choose "Ask the
  lead" for an answer, or "Tell the agents" to give every agent a direction.
  - "Tell the agents" asks no model, and can tell running agents at once. It replaces the box on
    the run's page.
  - Close the panel and it stays closed. "Talk to this run" on the page opens it again.
- **A setup check before a run starts.** The new-run form runs the spec's setup and metric once in
  a copy of the repository, and shows each problem with its fix.
  - "Start the run" waits for the check to pass, or for "Start anyway". The check can take
    minutes, so you can leave the page: MyPi says when it is done.
  - The form starts with the three kinds of run. Talk it through, pick a spec the repository has,
    or write one.
- **Runs, not research.** The pages, alerts and Ask MyPi say "run" where they said "research".
  The form is "New run", and the Runs guide is where the Research guide was.
  - Commands, tool names and routes keep `research`, such as `mypi research run`.
- **Ask MyPi opens the new places.** It can bring up Work with its filters, a project's page at
  any tab, the team handbook and each of a run's four tabs.
  - Page and tab names from older chats still work, and open where their content is now.
- A project's Overview no longer repeats the project's name on each row.
- For developers: a run's addresses are `#/research/<run>` (Overview), `/overview/playbook`,
  `/attempts[/<n>|/next|/items]`, `/agents[/<agent>]` and `/report`. `href` still takes the tab
  names `board`, `plan`, `experiments`, `items` and `playbook` from older chats.
  - `research/check` is open to the page and to a paired browser in full mode (class `run`). It
    takes an optional `text`, the spec as typed, and saves nothing. Its reply adds `details`.
  - `research/snapshot` adds `maxCost` when the spec sets a cost limit.
- For developers: new pages `#/p`, `#/p/<project>[/work|/knowledge|/settings]` and `#/work`
  (`PageTarget` kinds `projects`, `project-page` and `work`). The kinds `research`, `inbox` and
  `sessions` are gone; `href` still takes their names from older chats.
  - `sessions/list` takes an optional `project` and returns only that project's sessions, with
    those of projects merged into it. `research/list` adds `projectName` and `agent` to each run.
  - `memory/project` adds `sync` for a project that syncs: its id on the server, and whether the
    workspace is your private one.
- For developers: the Team page's parts have new homes. `PageTarget` adds `handbook`
  (`#/memories/handbook`), and `team-run` belongs to Work in the shell.
  - `team/view` takes an optional `handbooks: true` and answers with the handbooks only. With
    `needs: true`, `needs.teamWide` lists notes to move to the handbook, each with `at`. Its
    private projects add `project`, their id on this computer.
  - Today's team items open new addresses: a note at `#/memories/note/<id>`, a run comment at
    `#/team/run/<uid>` (or the run), a hand-off at `#/p/<project>`. A note to move to the
    handbook is kind `review`, so `TodayKind` is unchanged.
  - The assistant's `open` tool takes pages `work`, `project-page` and `handbook`, and the run
    tabs `overview`, `attempts`, `agents` and `report`. A new setup chat is titled "New run".
- Protocol (additive): `SessionView.scope`, the id of the session's project with merges followed;
  no new API number. Older readers ignore it, and a list without `project` is as before.
- Protocol (additive): feature `run-kind`; run records may carry `kind` (`optimize`, `build` or
  `explore`), sent only to servers that offer it, and live cards always do. No new API number,
  and `cloud/status` projects add `scope`, their id on this computer.

## 0.28.0

- **One layout everywhere.** A rail on the left leads to Today, Work and Knowledge, your projects,
  Team, Settings and Help. On a phone, a bar along the bottom does.
- **Today replaces Home.** It shows what needs you, what is running and what happened since you
  left. Answer a question or OK a teammate's note right there.
- **A box to start something.** Improve a number, build to a check, investigate a question or open
  a session. Or describe it, and Ask MyPi drafts it.
- **Alerts open Today.** Tap a phone alert and Today opens, on your computer's page in MyPi Cloud
  when remote use is on.
- For developers: one shell (`apps/web/src/shell/`, ADR 0008) takes a model as props, and the
  cloud passes a frame to `mountMyPi`. `WebHost.embedded` is gone.
  - New background-service route `today` (read). `team/view {needs:true}` answers from local data.
  - Page layouts follow the room they have (`@container page`); breakpoints are 1100 and 760 px.
- Fixed: a run with no set budget says "9 experiments", not "9/?".

## 0.27.0

- **A calmer look, light and dark.** The page follows your system, or choose Light or Dark in
  Settings. The chalk dust, handwriting and paper are gone.
- **On a phone, long code wraps.** A block of code scrolls in its own box, so the page no longer
  scrolls sideways.
- **Runs and attempts read in plain words.** A run is running, needs you, done or stopped. An
  attempt is kept, no real gain, worse or broke.
  - The page, `mypi research status` and alerts say them the same way. Some alert titles changed,
    such as "needs you" for a question.
  - `--json`, `results.tsv` and the report keep the stored words, such as `discarded`.
- **Each attempt says what it expected before MyPi measured it.** The Experiments tab shows that
  value beside the measured one, and a kept attempt shows its gain and the gain it needed.
  - The agent also says what it thinks holds the metric back. MyPi stores both with its keep
    decision, and `mypi research status NAME --json` has them.
  - Nothing reads them back to agents yet, and what gets kept is decided as before.
- **Searches by Claude Code and Codex now count.** A note an agent found with `memory_search` and
  then cited is credited to that search. History shows it as "found by a search the agent ran".
  - Tool calls from Codex are counted under its real session, and so are Claude Code's after
    `/clear`. Before, they went to a made-up session that no transcript matched.
  - `mypi memory eval --replay` counts searches apart from the notes MyPi showed unasked, and
    names the agent of a session it never read. `--until` fixes the end of the period.
  - Which notes recall brings, and their order, did not change.
- For developers: `pnpm check` now runs a colour check, and a browser check opens every page
  (`tests/e2e/pages.test.ts`).
- For developers: the memory eval tools are in `evals/memory/`. They replay real messages, judge
  the notes and audit use from a copy of a memory ([how to run them](evals/memory/README.md)).
  Each result names its commit, end time and model.
- Migration 19 (additive): `experiments.cause`, `experiments.expected` and `experiments.decision`.
- Fixed: a paired browser that may only watch can no longer have a search logged under a session.
  - Tests that write Codex transcripts use today's folder; a fixed date would have failed from
    2026-12-17.

## 0.26.0

- **Recall brings fewer, better notes.** On real messages, 48% of the notes it shows now help, up
  from 38%, and nearly every helpful note still comes.
  - The brief waits for your first message, in Claude Code and Codex too. Notes about you come
    unasked only when pinned; the others come when they match what you asked.
  - Notes about files that are gone are flagged. They are recalled lower, never come unasked, and
    show in Needs review with the missing files.
  - Learning keeps fewer, more lasting notes. No progress, versions or branch names; at most 3 new
    notes per part of a session and 8 per session.
  - MyPi sees which notes helped in every agent: running a note's command or editing a file it
    names counts, not only citing it. History shows it.
- **A folder that moves keeps its notes,** for example after a disk is mounted somewhere else.
- **Two projects that both sync can be merged.** The server merges them and your other computers
  follow, on servers that offer it (MyPi Cloud from 0.26). Memories asks first.
- **Hand work to a teammate.** `mypi team handoff [--to NAME]` sends a previewed copy of your
  latest session (goal, what was done, next step). It comes with their first message in that
  project and shows on the Team page. Summaries themselves stay private
  ([ADR 0006](docs/adr/0006-handoffs.md)).
- **Teammates can steer your research run when you let them.** Their suggestions marked as a
  direction reach the run's agents, and they are told when one was used. Off by default.
- **`mypi memory eval --replay` replays your recent messages through recall.** `--judge` asks
  your model which notes helped, and `--learning` shows what learning would add.
- **A run missing a build output says how to build it.** A file under `dist/`, `build/` or
  `target/` now gets the repository's own build command to add under # Setup, not "commit it".
- Fixed: Merge on Memories no longer fails for two projects that both sync; on an older server
  it says why it's off.
  - A `path:` folder reached through a link, such as `.tooling/node/bin`, is found inside the
    sandbox. Before, commands quietly ran an older program from elsewhere on PATH.
  - A teammate no longer gets the same "MyPi suggests a change" comment every day.
- Protocol: features `merge` and `handoff`, and kind `handoff`; no new API number.
  - `merge`: `POST /v1/projects/:id/merge`, `me?merged=1`, `mergedInto`. A push to a merged
    project is refused as `moved`.
- Migration 18 (additive): `recalls.applied` and an index on recalls by session.
- MyPi's own Node is 24.24.0.
- This release holds the work planned as 0.24, 0.25 and 0.26. Those two earlier numbers were
  never released.

## 0.23.0

- **Claude Code and Codex run MyPi's work too,** wherever you pick them; Pi stays the default.
  MyPi runs your own `claude` or `codex`, on your own sign-in, and never reads it.
- **Their sessions are on Sessions,** with a badge and tabs per agent. One in a terminal shows live
  from its hooks; watch it, or continue a copy in the browser, which leaves the original as it was.
- **Start a Claude Code or Codex session from a browser:** pick the agent and its model. Type,
  stop, end and continue it as with Pi, and allow or block what it asks before it acts.
- **Research with Claude Code or Codex:** `mypi research start --with claude-code`, or
  `research-model codex/default`. Their own tools are off; every read, edit and command goes
  through MyPi's tools and sandbox, and MyPi measures and keeps, as for Pi.
- **Ask MyPi, the setup chat and learning** can use them too (`chat-model`, `learning-model`, or
  Settings → Agents).
- **`mypi connect`, `status` and `doctor` say what each agent can do here:** its version, its
  sign-in, and the one fix if MyPi cannot run it. They also say when Codex still needs you to trust
  MyPi's hooks.
- **A shared run says which agent did it** (on servers from 0.23).
- **Fixes:** Claude Code's MCP config is found inside `CLAUDE_CONFIG_DIR`. The background service
  a hook or MCP server starts no longer inherits a Claude Code session's variables.
- Needs Claude Code 2.1.327 or Codex 0.163.0 or newer to run them. Memory works with any version.
- Deleted: the separate per-agent tables (one registry now), and the Pi-only filter on the
  Sessions list.

## 0.22.0

- **Your topics reach MyPi Cloud.** Each computer sends the names it groups notes under, so the
  dashboard shows them the same way; only you see them, and they change no note.
- **Sending topics costs no note changes.** A reorganization sends only the topics that changed,
  and a teammate never receives your topic names.
- **MyPi reads what the server offers again after reconnecting,** so a computer that stayed running
  through a server upgrade picks up new features.
- Older servers and team editions without topics get nothing new; notes sync as before.

## 0.21.0

- **Research runs check their setup before they spend anything.** Files the commands need but the
  run's copies won't have are named, and setup and the check run in a real copy first.
- **A run that fails before it starts says why.** It stops at once with the cause, what to change
  and what the command printed; the setup chat and Pi's `research_run` check the same way first.
- **Specs survive Markdown formatters.** `src/\*\*` reads as `src/**`, and a scope that matches no
  committed file stops the run before it spends anything.
- **A program in the sandbox that is older than your shell's is named,** with the fix: list the
  right one's folder under `path:`.
- **A run that failed before its first experiment starts again on resume** once you changed its
  spec or committed a fix. A folder left behind by a failed setup no longer blocks it.
- **Fewer false wins.** A change that does nothing is kept about 1 time in 20 instead of up to 1 in
  6, because a noise level measured from few runs now counts as uncertain.
- **Cheaper decisions on slow metrics.** A change gets at most a minute of runs up front, and one
  that looks promising gets more, up to `max runs` (new, default 3).
- **In the same measuring time, more real gain is kept.** On the research bench: 0.33 → 0.66 tasks
  on a 12-task benchmark, and 39.7 → 55.0 on a timing benchmark.
- **The best is measured again after each keep.** Later changes are compared with those fresh runs,
  so one lucky measurement can no longer block every later change.
- **Per-task results count.** With `items:` the noise is also estimated task by task, and each
  experiment says what changed task by task ("+2 on task #10 (no earlier version reached it)").
- **Reports lead with the confirmed result,** for example "score improved by +2.1 (95% interval
  +1.2 to +3.0, 5 paired runs): confirmed". They also say what size of gain the run can find.
- **The research bench** (`pnpm bench:research`, [docs](docs/dev/research-bench.md)) measures the
  engine against simulated metrics with known truth. `evals/research/` holds live checks.
- Deleted: the z-based noise floor, folding the noise into `min improvement`, and the single fixed
  recheck. Also the early stop after three identical baseline runs, and setup code in the
  coordinator (now `lanes.ts`).

## 0.20.3

- **Sign in once, and your notes are on every computer you use.** This release includes 0.20.0 to
  0.20.2 below.
- Fixed: notes that join a synced project later now go too. That covers a folder you link and a
  second copy of a repository.
- Fixed: finished research runs reach your private workspace even when research was still
  starting as the project joined. MyPi tries again with each sync.

## 0.20.2

- **Sign in once, and your notes are on every computer you use.** This release includes 0.20.0 and
  0.20.1 below.
- Fixed: two copies of one repository without a remote are one project. The second copy's earlier
  notes now join it, so its folder recalls them again.

## 0.20.1

- **Sign in once, and your notes are on every computer you use.** This is the first published
  release with the 0.20.0 changes below: every project syncs, notes about you and session summaries
  reach your other computers, and teams get a handbook.
- Fixed: someone invited to one project of a team reads its handbook too. `mypi team handbook` and
  `mypi remember --team` work for them.

## 0.20.0

- **Sign in once, and every project syncs.** A project joins your private workspace the first time
  any agent works in it: Pi, Claude Code, Codex, a research run or `mypi remember`. Before, only a
  Pi session made a repository join, so people who used Claude Code or Codex synced nothing.
- **Notes about you and session summaries reach your other computers.** They sync to your private
  workspace, which only you see; the people who run the server can read it. `mypi cloud me off`
  keeps them on this computer.
- **Projects without a git remote sync too.** A repository without a remote is matched by its first
  commit, and a plain folder asks once on your other computer (`mypi cloud link`). Adding a remote
  later keeps the project's notes, on every computer.
- **A team handbook for notes about the team, not one repository.** They are recalled in every
  project the team shares, below the project's own notes. Add one with `mypi remember --team "…"`
  or `mypi memory team-wide N`; `mypi team handbook` lists them.
- **Keep a note to your computers, or to this one.** `mypi memory private N` now keeps a note to
  your own computers, never the team, and `--here` keeps it on this computer only. In your own
  projects a note that looks personal now syncs, since only you see that workspace.
- **Notes about you and summaries never reach a team.** The server refuses them there, and MyPi
  from before 0.20 never receives them. Moving a project to a team first keeps notes that look
  personal to your own computers, and is refused if another computer changed it.
- **Signed in already: syncing starts with the upgrade.** Notes about you, summaries and every
  project with notes start syncing at once, and a one-time notice says so. Notes you kept on this
  computer before 0.20 stay there.
- **MyPi says what syncs, and why a project can't.** Signing in shows one screen of what syncs and
  what stays; `mypi status` and `mypi doctor` show a cloud line, and `mypi cloud` lists the reasons.
- On a team edition, which has no private workspace, notes about you and summaries stay on this
  computer.
- The sync API is now 3: project keys other than git addresses, your own `me:` project, session
  summaries and handbooks ([ADR 0004](docs/adr/0004-me-circle.md)).
- Deleted: the Pi-only join (`seen()` wrapping `/session/start`) and the old wording of
  `WHAT_SYNCS` (now `syncScreen`). Also the "this folder has no git remote" refusals and the
  looks-personal hold in private projects.

## 0.19.1

- **Macs with Apple silicon, and no Node needed first.** This is the first published release with
  the 0.19.0 changes below, including the fix for research over ssh.
- Fixed: the notes `mypi upgrade` shows could have a stray line when a change's text wrapped
  without an indent.

## 0.19.0

- **Macs with Apple silicon.** The install line works on a Mac (M1 or newer, macOS 13.5 or newer),
  and every release now has a `darwin-arm64` archive next to the Linux one. A shell under Rosetta
  still gets the Apple silicon archive. Intel Macs get a clear "not supported yet".
- **No Node needed first.** The installer uses your Node 24 (24.22 or newer, built for this
  computer) when it finds one: on your PATH, Homebrew's `node@24`, nvm or fnm. Otherwise it
  installs MyPi's own, the official Node 24.22.3 from nodejs.org, checked against a checksum in the
  installer. It lives in `~/.local/opt/mypi/runtime` and changes nothing else; `mypi upgrade` keeps
  it current. `MYPI_NODE=own` asks for it. A Node someone put there by hand is never replaced.
- **MyPi runs its Node by its full path,** and that folder goes last on PATH: in sessions and
  research, your own `node` comes first. Homebrew's Node is used through its stable `opt` folder,
  so `brew upgrade` no longer breaks MyPi; if MyPi's Node is ever gone, the launcher says so.
- **Starting at login on a Mac works properly.** The login item is loaded with
  `launchctl bootstrap`, checks on the background service every two minutes and starts it again
  if it stopped, and gives it your login shell's PATH and variables. `mypi remote` and
  `mypi doctor` say whether it is loaded. `mypi daemon stop` keeps the service stopped until your
  next login.
- **`mypi doctor`** says where Node comes from and what it is built for, and on a Mac checks for
  the Command Line Tools without opening their install dialog. `mypi notify test` reports a
  desktop alert that failed, and on a Mac says where to allow them.
- **Fixed: research on other machines over ssh failed** on every system, before connecting
  ("ControlPath too long"). ssh's shared connections now live in a short private folder.
- **Release archives no longer name the machine that built them:** no owner names or ids, no
  pnpm notes with its package store, no link back to the build folder. `release:verify` checks
  this and loads the native modules.
- The research setup prompt says commands run in a sandbox only where they do.
- `mypi upgrade` says "out, but not yet for this computer" before it says "available".
- Deleted: the `darwin-x64` archive name, `launchctl load -w` and `unload -w`, `env -0` for the
  login shell's environment, the `macos-smoke` CI job (now `macos-release`), and the installer's
  acceptance of any Node 24.22 or newer it finds.

## 0.18.2

- **New session fits a phone.** A long project folder in the Project choice made the form wider
  than the screen, cutting off the fields and the note under them. The form now stays as wide as
  the screen.
- Includes 0.18.1, which was not published on its own.

## 0.18.1

Fixes found by the live check of 0.18.0 on MyPi Cloud.

- **Project folders stay readable in the browser.** The stronger mask for sessions took a long
  path such as `/Users/ann/Documents/GitHub/app-v2` for a random token and hid it, so New session
  in the cloud could not start there and the command to continue in a terminal broke. A path is
  now judged one folder name at a time: only a random-looking folder name is masked.
- **Stop is not an error.** A session stopped while a command ran showed "stopped with an error";
  it now shows idle, and its history says "Stopped.".
- **A session you left in the terminal can be continued at once** from a browser, not ten minutes
  later. It still cannot while its Pi process runs.

## 0.18.0

- **Sessions, live from anywhere.** A Sessions page in `mypi ui` and in each computer's page in
  MyPi Cloud: your Pi sessions, the running ones first (those waiting for you at the top). Open
  one to watch it work: the reply as it is written, each tool as one line with its arguments and
  output, earlier messages a page at a time.
- **Type into a session, and stop it.** Send when it is idle; while it works, Send now or Queue.
  The terminal shows `From the dashboard (BROWSER): …` for each message, and the transcript says
  who sent it. Text that looks like a terminal command is refused unless you choose Send as text.
- **Start sessions from a browser.** Pick a project and a model and write a first message. The
  session runs on the computer, in the project folder, and keeps running when the page closes and
  through MyPi updates. End it, or continue any ended session, from the page; a session started
  there shows the command to continue it in a terminal.
- **Ask before commands and file changes,** per session and off by default: Allow or Block in the
  browser (or at the terminal). No answer in 10 minutes blocks the call.
- **Notify me** sends an alert when a session finishes, fails or waits for you, never with its
  text. MyPi Cloud has a Sessions page across your computers, and Home lists running sessions.
  Ask MyPi can list your sessions and say what one is doing.
- **Typing needs its own yes at the computer.** `mypi remote on` asks it (no by default);
  `mypi remote sessions on|off` changes it. Without it, paired browsers can only watch. See
  [ADR 0003](docs/adr/0003-sessions-from-anywhere.md) for what this does and does not protect.
- Remote use is tighter: folders in calls are checked after following links; each feed is checked
  and logged like a call; feeds count bytes, never drop an event silently, and number each one.
- Protocol (additive, `TEAM_API` unchanged): `sessions.ts` (session views, items, limits, the
  live channel's frames), `REMOTE_LIMITS.feedEvent`, `isRandomToken`. The remote ops `sessions/*`
  and the feed topic `session`; a server relays them like any feed and stores nothing. Older
  computers offer none of them, so pages hide Sessions.

## 0.17.4

- **Get started in six steps,** each with commands to copy as they are: install, start a session,
  learn something, set up the cloud and invite a teammate, connect Claude Code or Codex, and try a
  research run. The same steps show on Home (with Copy buttons), in `mypi status` (the next one),
  at the end of the installer, and in the Get started guide, which is rewritten around them.
  Search by meaning, phone alerts and remote use move to a short "Later" line.
- **The same ticks everywhere:** signed in, each computer tells the server which steps it saw
  and ticks what you did on any computer or the server saw (a teammate, for instance), so Home
  here and in the dashboard agree. Hiding Get started in one place hides it in all.
- Every command block in the guides has a Copy button, here and in the cloud's docs.
- `mypi login` suggests how to invite a teammate. `mypi status --json` includes `start`.
- Protocol (additive, `TEAM_API` unchanged): `GET/POST /v1/progress` with `ProgressReport` and
  `ProgressResponse`, and `PROGRESS_STEPS`. Older servers answer 404; the computer then shows
  only its own ticks.

## 0.17.3

- Fixed: `mypi remote` could say "Not signed in" right after the background service started,
  before sync had read the sign-in. Remote use now keeps the sign-in it read itself.
- Includes 0.17.2, which was not published on its own.

## 0.17.2

- **In MyPi Cloud,** a computer's page now sits inside the cloud's sidebar. Its own top bar keeps
  only Ask MyPi and what is live; its Team and Help pages point to the cloud's Teams and Docs. The
  Ask panel starts closed there.
- **Home** shows research questions waiting for you first, then the summary, research and memory.
  The time "since you were away" is shorter to read.

## 0.17.1

- Fixed: starting research from the dashboard was refused for a repository whose folder path
  looked like a key to the secret check. Only the text written (the spec and its files) is
  checked now.

## 0.17.0

Use your computer's MyPi from the dashboard, from any browser you pair.

- **`mypi remote on`** turns it on for a memory, at the computer (`--view` for viewing only).
  The dashboard then opens this computer's own page: notes about you, research you can start,
  steer and stop, Ask MyPi and settings. `mypi login` asks once, at a terminal, and pairs the
  browser you sign in with.
- **Each browser is paired once, at the computer:** one click on this computer
  (`mypi remote pair`, or `mypi ui`), or a code a phone shows, typed here
  (`mypi remote pair CODE`). The browser's key cannot be read out of it.
- **Every call is signed and checked here.** What only the computer may do stays here:
  connecting other agents, research machines, and the settings that decide what leaves the
  computer or where alerts go. Folders must be projects MyPi knows. Secrets are masked.
- **Live, never stored:** what the page shows is read from the computer while you look and passes
  through the server, which keeps none of it. `mypi remote` shows recent activity; starting a
  run or pairing a browser notifies this computer.
- **Start at login** (asked by `mypi remote on`): a systemd user unit per memory on Linux, a
  LaunchAgent on macOS (experimental). Stopping it never stops research runs. The service gets
  your login shell's environment.
- **`mypi ui`** opens the dashboard when remote use is on; `mypi ui --local` opens it here.
- `mypi remote off`, `mypi remote forget NAME|all`, and "Forget this browser" in the dashboard
  end it. See [remote use](docs/user/remote.md) and [ADR 0002](docs/adr/0002-remote-use.md).
- The browser sign-in now says "Signed in" only after it worked.
- A request from the local page is waited for when a newer release takes over.
- Ask MyPi names only folders MyPi knows.
- MyPi looks again for a sign-in it could not read at start (a keyring locked at boot).
- **For servers (the contract):** `packages/protocol/src/remote.ts` is new: signed calls,
  pairing proofs, and the texts a memory signs. `TEAM_API` stays 2. A server offering remote use
  lists `remote` in `/v1/info` `features`. It must check each memory's key and never store or
  log what it relays.
- Pi stays at 1.3.0.

## 0.16.0

Updates that never lose data and barely pause, on your computer too.

- **`mypi upgrade`** installs the newest MyPi. It checks the release list's signature against the
  MyPi release key built into MyPi, copies each memory, downloads the release, checks both files,
  installs it and hands each background service over. `--check` only says what is out.
- **You hear about new releases** from the server you already use: `mypi doctor`, `mypi cloud`
  and the first Pi session of the day say so, and say when this MyPi is older than the oldest the
  server keeps supporting.
- **One background service per memory, handed over without a gap.** A new one gets ready beside
  the old one and takes its place in one step; the old one finishes its requests first. Tested:
  restarts under steady requests, every request answered. Background services also move to a
  newly installed release by themselves once idle.
- **Pi sessions follow along:** the event stream reconnects after a hand-over (sessions started
  with 0.16 or newer).
- **The installer never removes or changes a release a running program uses,** and installing
  the same archive again keeps its folder.
- **"This server needs a newer MyPi"** now says so in the Pi status line, `mypi cloud` and doctor,
  keeps your changes, and asks the server again once an hour.
- **After a server restore,** MyPi pulls everything again and sends what the server lost.
- **`mypi memory restore NAME`** puts a copy back; what was there is kept in a copy first.
- **`mypi daemon restart`** waits while the service is busy; `--force` restarts it anyway.
- Deleted: `install.sh --side-by-side` (it shared your memory and background service with
  `mypi`). Developers: `pnpm release:next` now installs into a home of its own.
- Fixed: `mypi daemon run --context ID` read later flags as the memory's name.
- Pi stays at 1.3.0.

## 0.15.2

- **Your memory never goes backwards silently.**
  - Before an upgrade changes how the memory is stored, MyPi copies it. If the copy fails, nothing
    changes.
  - A MyPi that cannot use a memory a newer release changed now refuses it, and says which release
    to install and where the copy is.
  - A background service or research run that is already running stops within a minute when that
    happens; the run continues on the newer release.
  - `mypi memory backups` lists the copies.
- **Safer copies:** each copy is written under its own name and then renamed, and needs enough free
  disk space. The daily copy is taken before the daily tidy.
- **Fixed: two processes opening a memory at the same moment** could fail with "database is locked"
  or collide while copying it.
- **Live research progress comes back** on the dashboard at once after MyPi Cloud restarts.
- **Protocol:** a server can send its data `epoch` (MyPi acts on it from 0.16).

## 0.15.1

- **Welcome guide:** it says that MyPi works fully privately: only on your computer, or in your
  private workspace in MyPi Cloud. Sharing with a team is optional. It names our domain only and no
  folders on your computer.

## 0.15.0

- **New guide: Welcome.** What MyPi is, where memories, research and the dashboard are, and the
  first hour. The other guides now start from the cloud path, and the dashboard serves them all at
  `/docs` (MyPi Cloud 0.15).
- **After `mypi login`, MyPi says what to do next** and where the dashboard and guides are.
  `mypi doctor` shows which server this memory syncs with.
- **Research and the cloud, fixed:**
  - `team-share-runs off` now also keeps a running run's progress on this computer;
  - a run's progress stays visible while it finishes;
  - a failed run shares its result;
  - "Check again" sends the new verdict and report.
- **The browser no longer receives the phone-alert token** (`ntfy-token`); it sees whether one is set.
- **Protocol:** a server can list what it offers (`features`, for example `docs`).
- The words about what is sent now include a running run's progress.

## 0.14.2

- **MyPi Cloud has an address: https://cloud.orqira.dev.** The first start in a terminal asks once:
  sign in to MyPi Cloud, or stay local. `mypi login` with no address signs in there.
- **One line installs MyPi:** `curl -fsSL https://cloud.orqira.dev/install.sh | sh`.
- Staying local still sends nothing. Scripts and other agents are never asked.

## 0.14.1

- **The Team page lists your private workspace apart.** Repositories that only you can see no
  longer show as shared projects, and the weekly digest covers teams only.
- **A server can say whether a team is invite-only** (`open` on a workspace in the protocol).
- **Source files have no length limit any more;** the style check only looks at user-facing text.

## 0.14.0

The first public release. MyPi is open source under the MIT license; see the [README](README.md)
and [ADR 0001](docs/adr/0001-open-client-closed-platform.md).

What MyPi does:

- **Memory with relevant recall:** MyPi learns notes from your sessions and adds only the ones that
  match your message. You see what was recalled, and every change can be undone.
- **Autoresearch with measured noise and confirmation:** agents try changes in private copies, and
  MyPi keeps only gains that clear the metric's noise. The result is measured again at the end.
- **A local dashboard:** `mypi ui` shows Home, Memories, Research, Team and Help in your browser.
  Ask MyPi answers questions about your notes and runs.
- **Claude Code and Codex:** `mypi connect` adds prompt hooks and an MCP server, so your notes and
  MyPi's tools work there too. MyPi learns from those sessions as well.
- **A team sync client:** `mypi team join LINK` shares project notes and research results with
  teammates. Notes about you never leave your computer.
- **Sign in, or stay local:** `mypi login` syncs each repository you work in to a private workspace
  on a server. `mypi cloud` shows what syncs, and `mypi cloud off` stops a repository.
- **From private to a team:** `mypi team create NAME` and `mypi team share --team NAME` move a
  repository into a team. Research and web notes wait for a teammate's OK again.
- **A first-run question:** MyPi asks once whether to sign in or stay local. Scripts answer with
  `mypi setup --cloud` or `mypi setup --local`.
- **The protocol package:** `packages/protocol` is the contract between this client and any server.
  It holds the wire types, limits, merge rules and a scenario table every server must pass.
- **macOS, as an experiment:** the browser, alerts, the sign-in token and the installer have macOS
  paths, and archives are named per system (`linux-x64`, `darwin-arm64`, `darwin-x64`). The authors
  have not run MyPi on a real Mac yet, and research has no sandbox there.

Fixed:

- **A note edited on your second computer is now accepted by the server.** Where a note came from
  never changes, so that field is no longer sent as an edit.
- **Versions are checked in words:** the client sends its API version and reads the server's at
  sign-in. It says "update MyPi" when needed.
- **Fewer calls while syncing:** sync asks for a member list only for projects with more than one
  member.
- **Sync survives a proxy that holds the live channel back:** MyPi notices a silent minute and
  syncs on a timer. Before, a teammate's change could wait five minutes.
- **Pi stays quiet in the background service too:** Pi sessions that run there no longer check for
  Pi updates or report usage, like the Pi that `mypi` starts. `PI_TELEMETRY` and
  `PI_SKIP_VERSION_CHECK` still override this.
