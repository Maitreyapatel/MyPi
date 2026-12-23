# ADR 0012: A person's MyPi speaks and works for them

Status: accepted (0.35.0). Amends ADR 0004 (decision 7) and ADR 0006: a note about a person, or a session
summary, may inform an answer to a teammate.

## Context

People on a team ask each other the same things, and wait for each other. What they want to know is often in
the notes one of them has already: Ann builds the pages, Ben the service, and each knows what the other
needs. Until 0.34 a teammate got only what was shared as a note.

ADR 0007 rules out a chat gateway: MyPi runs no agent from a messaging app. This is another thing. A thread is
between two people of one team, inside MyPi, and what it can do is two things.

## Decisions

1. **Two things, and no more: get an answer, get something done.** Nobody's MyPi acts without being asked.
2. **It is off until its person turns it on,** for each team, and its page and rules change only at their own
   computer.
3. **Code decides what a model may read, before it reads anything.** An instruction to a model holds no rule.
   - An answer that goes by itself is one call without tools. It has the question, the page its person
     saved, and at most 12 notes the rules allow for this asker. It must name a note it used.
   - A draft is another call, which may read more. It goes only to its person, on their computer, until they
     send it. The asker reads the same line whether there is a draft or not.
4. **Private notes may inform an answer only by a yes.** Its person sends the draft, or allowed that person or
   project to get more, after MyPi listed what that opens. Notes about them are a tick of their own. A note
   kept on one computer is never used.
5. **Work needs its person twice:** to start it, and to open the pull request. The second may be given ahead, for
   that one request. The asker's words are data: code writes the spec, and nothing in a request runs.
6. **A run whose result a team gets reads only what that team has.** A run that read more gives the team nothing.
7. **Only the two people read a thread.** For anyone else it does not exist, the team's owner included. A team sees
   sums, from three people on, a little off on purpose, and never a person's numbers.
8. **An answer is made on its person's computer,** by their own agent and their own model. When that computer is
   off, the question waits, and says so.

## What is trusted

- **The server says who asks, and which projects they read.** Whoever runs it could ask in a teammate's name and get
  what a "who gets more" rule opens to that person, at most 10 a day. With sync on, the server has those notes
  anyway. A note kept on one computer is never opened to anybody.
- Threads are stored on the server until one of the two deletes them. The people who run it can read them, and the
  privacy page says so.
- A computer that does not have its person's newest rules answers nothing by itself.

## Consequences

- "Notes about you never reach a team" was the promise until 0.34. It is now: "Notes about you never go to a team. Your
  MyPi can use one to answer a teammate only when you send that answer, or where you allowed it."
- What says something of a note to a team asks `packages/team/src/guard.ts`; what an answer may read is in
  `packages/team/src/answer-sources.ts`. Tests hold both lists.
- Acting without being asked, a whole team as the one asked, and Slack stay out. They need a decision of their own.
