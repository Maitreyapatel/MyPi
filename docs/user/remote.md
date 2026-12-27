# Use your computer from anywhere

With remote use on, the dashboard opens your computer's MyPi from any browser you paired. It is
the same page as `mypi ui`: notes about you, research you can start, steer and stop, Ask MyPi,
and settings. It works while the computer is on and online.

Remote use is off until you turn it on, at the computer. Each memory has it on or off.

## Turn it on

```sh
mypi remote on          # see, change and start things from paired browsers
mypi remote on --view   # viewing only: nothing can be changed or started remotely
```

`mypi login` asks the same question once, at a terminal. If you say yes, the browser you sign in
with is paired at once.

`mypi remote on` also asks whether MyPi should start when you log in, so the computer stays
reachable. Say yes on a computer you want to use from elsewhere.

It asks one more question: whether paired browsers may also type into your Pi sessions and start
new ones. That is no unless you say yes, because an agent then runs commands as you. Paired
browsers can always watch sessions. Change it later with `mypi remote sessions on` or `off`. See
[sessions](sessions.md).

## Pair a browser

Each browser is paired once, at the computer. Two ways:

- **This computer's browser:** `mypi remote pair` opens it, paired in one click. `mypi ui` does the
  same once remote use is on.
- **Any other device, such as a phone:** open the dashboard there and choose "Pair this browser".
  It shows a code like `7KQM-2XD4-PB9T`. At the computer, type `mypi remote pair 7KQM-2XD4-PB9T`.

The code and the one-click address work once, for 10 minutes. Never type a code anywhere else.

## What passes through

The dashboard stores what syncs: project notes, research results and, in your private workspace,
notes about you and session summaries. Remote use adds what stays on your computer: research
details, Ask MyPi, settings, and anything you keep on this computer only. That is read from the
computer while you look, passed through MyPi Cloud, and never stored there.

That includes the Pi sessions you watch: what you and the agent wrote, the commands it ran, and
their output. Output can include any file the agent read. Secrets are masked before they leave
the computer, as well as it can: a password written as plain words passes.

- Every request is signed by a paired browser and checked at the computer.
- Secrets are masked in what the computer sends.
- Settings that decide what leaves the computer, or where alerts go, change only at the computer.
- So do connecting other agents and adding research machines.

**What this cannot protect against.** The people who run the server, and whoever carries its traffic
(Cloudflare, for MyPi Cloud), can read what passes while it passes. Whoever controls the server's pages could also
act through a paired browser. A team server's operators could do the same. In full mode a paired
browser can start research runs, and research runs run code on your computer. With sessions on,
it can also type into Pi sessions: that is a shell on your computer, for them too. Use `--view`,
or answer no to sessions, if that is too much, or keep remote use off.

## See what happened

`mypi remote` shows the mode, the paired browsers and recent activity. The computer keeps a log
of who did what (`remote.log` in the memory's folder), without the content. Starting a run or
pairing a browser also sends a notification to this computer.

## Turn it off

- `mypi remote off` turns it off for this memory. Paired browsers stay paired for next time. MyPi no
  longer starts at login, unless [your MyPi](team.md#which-computer-answers) answers teammates from here.
- `mypi remote forget NAME` (or `all`) forgets a browser: it can no longer use this computer.
- In the dashboard, Account → Computers → "Forget this browser" removes this browser's key.
- Signing the computer out (Account → Computers → "Sign out", or `mypi logout`) ends remote use.

A browser unused for 90 days is forgotten. Safari and in-app browsers may forget a pairing sooner.

## When the computer is off

The dashboard says the computer is offline and when it was last seen. Stored project notes and
research results are still there. With "start when you log in" on Linux, MyPi starts when you log
in. Until you log in, the desktop keyring stays locked, so the computer comes online then.

To keep MyPi running after you log out: `loginctl enable-linger`. Without it, logging out stops
MyPi and the research it runs.

## If it does not connect

- `mypi doctor` shows a line for remote use.
- "This server does not offer remote use": MyPi Cloud does. A team server needs it turned on by
  the people who run it.
- "Another copy of this memory is connected": the same memory's folder is in use on two computers.
  Use one of them.
- The page needs the server's `https` address. Browsers only allow pairing there.
