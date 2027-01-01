# Import past conversations

MyPi can learn from sessions you had before it, or on another computer. It learns them in a draft first. You see the
notes, projects and topics it found, and keep what you want. Nothing joins your memory before you keep it.

## What it reads

- **Claude Code, Codex and Pi**, in the folders where they keep their sessions, of any age. Pi here is Pi on its own,
  outside MyPi: `~/.pi/agent/sessions`, or `$PI_CODING_AGENT_DIR`.
- **OpenCode**: its database in `~/.local/share/opencode` (or `$XDG_DATA_HOME/opencode`). MyPi reads a copy of it and
  leaves its folder as it was.
- **Any folder, searched to the bottom**: a copy of an old laptop's home, a backup, a shared drive. MyPi tells each
  file's kind by what is in it, not by its name. An OpenCode database over 16 MB is found under its own name,
  `opencode.db`. A session it finds twice, under two names, comes once. Links in the folder are not followed.
- **A ChatGPT or Claude.ai export**: unpack it and name its folder. Its conversations have no project, so what MyPi
  learns from them is about you, or general.

Sessions your memory has already, sub-agents' runs and sessions where nobody said anything are counted and left out.

## How it goes

```sh
mypi import                  # look where each agent keeps its sessions on this computer
mypi import ~/old-laptop     # or look in a folder
mypi import start            # learn from all of it
mypi import status           # how far it is
mypi import show             # what keeping would bring
mypi import keep             # keep all of it
mypi import keep --project acme/api --about
mypi import drop             # throw the draft away
mypi import forget ID        # take an earlier import back
```

The same is in **Knowledge → Import**, on this computer's own page (`mypi ui --local`).

1. **Look.** MyPi counts the sessions, their projects and the learning calls they would take. That costs nothing.
2. **Start.** MyPi learns every conversation in one go, newest first, one call at a time, with no daily limit. Your
   daily learning goes first. When your model says its limit is reached, the import waits and goes on by itself.
   Pause it any time. A long session is learned in pieces of about 80,000 characters, one call each.
3. **Look at the draft.** Its notes stand by project, with the notes about you apart. Once all is learned, MyPi also
   groups each project's notes into topics and says which are big enough for an expert.
4. **Keep** a whole project, the notes about you, or the notes you ticked. You can keep while it is still learning.
   The sessions they came from join search in past sessions. A note your memory has already is not added twice.
   `mypi memory undo` takes the kept notes back, and the draft shows them again. Their sessions stay until Forget.
5. **Drop** the draft when you are done. What you kept stays.
6. **Forget** takes one import back: its notes, its sessions, their lines for search and their summaries on this
   computer. `mypi import status` lists the imports that brought something in. What you changed after Keep stays: a
   note you edited or marked helpful, one MyPi learned again from your own sessions, and a session you went on with.
   A note your later sessions used without MyPi learning it again goes with the import. Forget is one step that
   `mypi memory undo` takes back. Summaries your private space on MyPi Cloud has already stay there.

## What stays where

- **Transcripts stay where they are, and never leave this computer.** MyPi keeps what you and the agent said, for search
  in past sessions, and none of the tools' output. A conversation read from OpenCode or an export is kept as a copy
  beside your memory.
- **Learning sends a condensed transcript to your learning model**, as daily learning does. See
  [Learning from earlier sessions](other-agents.md#learning-from-earlier-sessions).
- **The draft only reads your memory**, to leave out notes it has already. It lies in the folder `imports` beside your
  memory until you drop it.
- **Notes you keep from a project your team works in stay on this computer** until you share them, as **Kept here**.
  Notes about you go to your private space, as always.
- MyPi Cloud cannot start an import or see a draft: importing works only on the computer itself.
