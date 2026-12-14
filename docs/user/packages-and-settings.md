# Pi packages and settings

## Your Pi setup is shared

MyPi starts the real Pi with its own extension added. Everything else is your normal Pi setup, in
Pi's folder `~/.pi/agent` (or wherever `PI_CODING_AGENT_DIR` points):

- logins (`/login`), model choice (`/model`), Pi settings (`/settings`), themes and key bindings;
- Pi packages, skills, prompt templates and MCP servers.

So `pi` and `mypi` see the same logins and packages. What MyPi adds stays in its own places: your
notes in `~/MyPi/Personal`, research runs and session transcripts in `~/.local/share/mypi`.

## Pi packages

Pi packages add extensions (new tools and `/` commands), skills, prompt templates and themes. Find
them in the [Pi package gallery](https://pi.dev/packages).

| Do this                              | Command                      |
| ------------------------------------ | ---------------------------- |
| Install from npm                     | `mypi install npm:name`      |
| Install from git or a folder         | `mypi install git:host/repo` |
| Install for this project only        | `mypi install npm:name -l`   |
| See what is installed                | `mypi list`                  |
| Remove one                           | `mypi remove npm:name`       |
| Update all packages                  | `mypi update`                |
| Update packages and model lists      | `mypi update --all`          |
| Choose which parts of a package load | `mypi config`                |

These are Pi's own commands, so `pi install npm:name` does exactly the same. Start a new `mypi`
session to load a change. Packages load in your `mypi` sessions; research agents and the browser
assistant use only MyPi's own tools.

Packages run code on your machine with your permissions. Install the ones you trust.

`mypi update` never updates Pi itself: MyPi ships with the Pi version it is tested with. Install a
newer MyPi release to get a newer Pi.

## MCP servers and Pi's other commands

`mypi mcp …` is Pi's MCP command (for example `mypi mcp list`). Any other Pi command works through
`mypi pi`, for example `mypi pi --help`. `mypi pi` alone starts plain Pi, without memory.

## MyPi settings

```sh
mypi settings                       # everything, grouped
mypi settings learning off          # change one
mypi settings research-model openai/gpt-6.1-sol
mypi settings summary-hour default  # back to the default
```

The browser's **Settings** page has the same switches. Every setting, with what it does and its
default, is listed under [every setting](commands.md#every-setting).

That page also has the theme: **Auto** follows your system, or choose **Light** or **Dark**. Each
browser keeps its own choice.

## More than one memory

Most people need one memory. To keep a separate one (say, for a client):

```sh
mypi setup --name Client --path ~/MyPi/Client
mypi context list
mypi context use Personal
```

Add `--context NAME` to any command, or set `MYPI_CONTEXT=NAME`, to use another memory once. All
memories share the same Pi folder and logins.

## Network use

Pi refreshes the list of available models in the background and checks your packages for updates.
No notes or code are sent. Set `PI_OFFLINE=1` before starting `mypi` to turn that off. Your notes
leave the machine only in the model calls MyPi makes with your login, and when you sign in. Then
they sync to your private workspace on [MyPi Cloud](cloud.md#what-syncs-and-what-never-leaves),
and the notes of [team projects](team.md) go to your team's server.
