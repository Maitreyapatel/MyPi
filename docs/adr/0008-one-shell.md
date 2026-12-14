# ADR 0008: One shell for the local page and MyPi Cloud

Status: accepted (0.28.0).

## Context

MyPi shows itself in two places: the local page (`mypi ui`) and MyPi Cloud's dashboard. Up to
0.27 each had a frame of its own.

- The local page had a bar across the top: its pages, what is running, Settings and Ask MyPi.
- The cloud had a sidebar: its places, the person's computers and their pages, the guides and the
  account.
- A computer's page in the cloud showed both. The local page ran inside the cloud's sidebar with a
  flag, `WebHost.embedded`, that hid the top bar's pages and sent Team and Help elsewhere. Two
  React roots shared that page and talked through `hashchange` and a `cloud:presence` event.
- Each app had its own Home, its own Get started, its own toasts and its own phone layout (760 px
  in one, 820 px and 44rem in the other).

A person moving between them had to learn two maps of one product. [ADR 0007](0007-one-loop.md)
left the arrangement of the pages open. This record decides the frame around them, and Today. It
moves no other page.

## Decisions

1. **One shell, drawn by the client.** `apps/web/src/shell/Shell.tsx` draws what a `ShellModel`
   says and calls nothing: no host, no routes, no store. Each app builds its own model. The cloud
   compiles the client's page source, so one component serves both, and the cloud's own pages
   have no `host()` to call.
2. **Two documents, one React root each.** The dashboard (`/app`) and a computer's page
   (`/app/computer/ID`) stay separate documents. On a computer's page the client draws the shell
   itself, and the cloud passes its own places in a `frame` option to `mountMyPi`. The cloud's
   second root for its sidebar (`computer/side.tsx`) goes.
3. **The page id `home` stays, and shows Today.** The assistant's tools and older links name it.
4. **Today's list is built on each side and merged in the browser.** A computer answers a `today`
   route, and the cloud answers `GET today`. The cloud's page merges its own items with each
   online computer's, through the relay, and drops duplicates by id. Nothing new is stored on the
   server.
5. **An action on Today uses a route that exists, or opens the page.** An approval opens its
   session. A browser that may only watch gets Open and nothing else.
6. **One Get started,** in the client, shown until a first run finishes.
7. **One kind of short message:** the client's toasts.
8. **Two widths change the layout: 1100 px and 760 px.** Below 1100 px Ask MyPi covers the page
   instead of sitting beside it. From 760 px down there is no rail on the left. A bar at the
   bottom has Today, Work, Knowledge and More.
9. **Ask MyPi shows only where a computer can answer:** the local page, and a computer's page in
   the cloud. The cloud's other pages have no Ask MyPi for now, because the assistant runs on a
   computer.

## What each app gives the shell

The shell has the same parts in both apps: the three places, the projects, the foot of the rail,
a few status chips and, where a computer can answer, Ask MyPi.

| Part     | Local page (`shell/local.ts`)                                        | MyPi Cloud's dashboard                               |
| -------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| Places   | Today with the count of what waits, Work (Runs, Sessions), Knowledge | The same three, from the server and online computers |
| Projects | The memory map, with a dot where a run is going on or waiting        | The projects that sync with the server               |
| Foot     | Team, Settings, Help                                                 | Computers with an online dot, teams, docs, account   |
| Status   | Runs going on, reconnecting, no model for learning                   | Reconnecting                                         |
| Ask MyPi | Yes                                                                  | No (yes on a computer's page)                        |

On a computer's page the client builds its model as it does at home. The `frame` adds the cloud's
places, its computers and the account, and says where the cloud keeps teams and guides. The
client then links there instead of showing pages of its own.

## With no computer online

The cloud shows what it keeps itself: notes held for an OK, conflicts, comments, recent activity,
run results that synced, and hand-offs. Research questions, approvals and notes flagged for review
live on the computers, so the cloud cannot list them then. Today says so in one line, such as
"2 computers offline", and there is no Ask MyPi.

## `embedded` goes

`WebHost.embedded` is replaced by a `frame` option to `mountMyPi` in this release:
`mountMyPi(root, host, { frame })`. Each read of `embedded` follows the frame now, or went with the
top bar. The frame can change after mounting (a computer goes offline), and the third argument is
optional, so the two-argument call of 0.27 still compiles.

## Consequences

- The rail already calls the first place Today, and it opens Home until Today replaces it.
  Research, Sessions, Memories, Team and Help keep their pages, and the rail points at them.
- Old addresses keep working: `#/` opens Home, later Today, and every other address its page.
- The cloud changes in one pass after the client: its sidebar, its second root and its toasts go,
  and its dashboard draws the client's shell with a model of its own.
- Not decided here: project pages, one list of work, the run page's tabs, and an assistant that
  runs on the server.
