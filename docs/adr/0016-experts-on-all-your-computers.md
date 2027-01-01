# ADR 0016: Your experts on all your computers

Status: accepted (0.39.0). Replaces decision 5 of ADR 0015. Builds on ADR 0004 (your own notes on all your computers).

## Context

In 0.38 an expert lived on the computer that proposed it. MyPi Cloud showed Agents only inside one computer's page, and
only while that computer was on. Its person asked for Agents in the middle of MyPi Cloud, as Work and Knowledge are,
also with every computer off. A second computer of theirs proposed the same topic again.

## Decisions

1. **Your experts go to your own `me:` project,** as your session summaries do (ADR 0004). Never to a team: a teammate
   never sees one. `mypi cloud me off` keeps them on each computer.
2. **One record for each expert, in two parts, each with its own time.**
   - What the computer that made it wrote: the project's key, the topic's name, the summary, the uids of its notes, and
     how many notes and sessions it rests on.
   - What its person chose: in use, proposed or set aside, its name, its `@name` and their own words.
   - Of each part the newer one counts, on the server as on each computer. At the same time, the one whose words sort
     later counts, everywhere.
   - A choice counts from when it was made, not from when it was sent.
3. **Only the computer that made it writes the first part.** Only it has the topic. Any of your computers may change
   the second, and MyPi Cloud too.
4. **An expert that rests on a note kept to one computer stays there.** Its summary may repeat that note's words. One
   that went before leaves the server and your other computers.
5. **Another computer reads it only with its notes.** It finds them by uid. Agents there get the summary only while each
   note it came from is there and may be read. Otherwise they get the person's own words, or nothing.
6. **One expert for one topic.** A computer proposes no topic when half its notes are in one that another computer of
   yours proposed already.
7. **Only where the server offers `experts`.** An app before 0.39 gets no expert record from pull. MyPi Cloud keeps them
   from the day its privacy page names. Before that day nothing is sent, and they stay on each computer as in 0.38.

## Consequences

- Database step 28 adds only: `experts.uid`, the two parts last sent with their times, and a table `expert_records` for
  those from your other computers. An older MyPi uses the memory as before, and sees those made here.
- One from another computer has no topic here. The page and `mypi experts` find it by its `@name`; inside, its number is
  below zero. **Take out** works only on the computer that made it.
- Two computers that proposed the same topic before 0.39 keep both. Set one aside.
- When two of them have the same `@name` in a project, one in use keeps it, then one on all your computers before one
  on this computer only. The other gets `-2`. Every computer gives the same `@name` to the same expert.
- Its name and `@name` stay here like its topic's name: when they have words of a note kept here, the expert stays.
- The first part also says which notes its summary was read from, with a hash of their words. Another computer gives
  agents the summary only while those words are the same there.
- A record that is taken back keeps no words on your other computers.
- The server keeps the newer part as the app does. A part from more than a day ahead of its clock is refused.
