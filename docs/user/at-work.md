# MyPi at work

You can use MyPi on a work computer for yourself, without an account and without a server. This page says how, what leaves
the computer, and what to tell whoever decides about tools.

**Ask first.** Many employers have rules for tools that read code or talk to an AI model. Follow them.

## For yourself

[Install MyPi](get-started.md#1-install), then:

```sh
mypi setup --local                                  # it never asks for an account
mypi connect claude-code                            # or: codex
mypi settings learning-model claude-code/default    # or: codex/default
```

- **Your agent's model is the only one MyPi talks to,** with the sign-in you already use at work. To learn notes, MyPi has it
  read a shortened copy of your sessions.
- **You can turn that off:** `mypi settings learning off`. Notes you write yourself still work: `mypi remember "…"`.
- **Autoresearch works too.** Its agents use the same sign-in.
- **Your notes stay on that computer,** in the memory folder. When you leave the job, leave them there.
- **Do not run `mypi login` there** unless your employer allows it. It sends your notes to MyPi Cloud, outside your company.

If you use Pi, it looks for new models and packages by itself. `PI_OFFLINE=1` turns that off.

## With your colleagues

- **On a server inside your company:** [MyPi Team](https://github.com/Maitreyapatel/MyPi-team) is free for up to 10 people,
  however large the company is. For more, [write to us](https://cloud.orqira.dev/contact).
- **On MyPi Cloud:** a team of up to 10. Check first whether project knowledge may go there.

## For whoever decides

|                    | The app on your computer                                                | MyPi Team, the server                                                                     |
| ------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| License            | MIT, open source                                                        | Business Source License 1.1, free for up to 10 people                                     |
| What it sends      | Model calls with your agent's sign-in. Without an account, nothing else | Nothing, until you connect GitHub                                                         |
| What it changes    | `mypi connect` adds a hook, tools and rules to Claude Code or Codex     | Runs on one machine, with one database file                                               |
| Taking it off      | `mypi connect --remove`, then [remove MyPi](install.md#uninstall)       | Stop it and delete its folder                                                             |
| Where to read more | [Security](https://github.com/Maitreyapatel/MyPi/blob/main/SECURITY.md) | [Who can read what](https://github.com/Maitreyapatel/MyPi-team/blob/main/docs/privacy.md) |
