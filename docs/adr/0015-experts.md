# ADR 0015: An expert is one of MyPi's topics, with its person's yes

Status: accepted (0.38.0). Builds on ADR 0007 (decision 5: MyPi builds no agent loop of its own) and on the topics of
0.30. Decision 5 is replaced by ADR 0016 (0.39.0): your experts go to all your computers.

## Context

A team's agents start each session knowing little of a project. Recall brings up to 6 notes for each prompt, found by
its words. A rule that the words do not name stays out, and an agent breaks it.

We tested this before building. Six made-up projects, 18 areas, three repeats, 150 steps of team rules to keep. With
recall alone agents kept 84% of the steps. With the summaries of MyPi's own topics at the start of a session they kept
95%. A file of rules drafted by a model for each area kept 97%, which was not enough better to be worth it. Nothing
helped less on tasks beside an area. The test and its numbers are kept with the project's plans.

## Decisions

1. **An expert is a view on one of MyPi's topics of a project.** No note is copied. Its notes are the topic's that recall
   may show, read when asked. What agents see first is the person's own words, or the topic's summary. The topic maker
   reads no held or hidden note. The summary of an expert in use is written apart, from its topic's own notes alone. With
   each summary MyPi keeps every note the model was shown, with a fingerprint of their words as shown: any of them may be
   in it. Agents get a summary only while all of those are still in the project, active or pinned, neither held nor
   hidden, with the same words. A sentence that cites a note the expert lacks goes. Secrets are taken out of both. When a
   summary goes this way, it is written again within 3 hours, or the next day once half of the day's calls are used.
2. **MyPi proposes, and only its person says yes.** A topic with 3 notes from 2 sessions is proposed, at most three at a
   time. Nothing comes along before "Use it", also not by `@name` or the tool.
3. **It comes along in Claude Code, Codex and Pi alike,** inside the one block of notes that MyPi adds:
   - at a session's first prompt in its project, each expert in use in one line, about 400 tokens for all;
   - `@name` in a prompt brings all one knows, about 1,200 tokens, once a session, also in a short prompt; two at most a
     prompt, and the line and `@name` come again after a compaction;
   - the tool `memory_expert` gives the same to an agent that asks.
4. **MyPi writes no file of Claude Code, Codex or Pi.** Not their skills, nor their rules files. What an agent reads
   comes from MyPi, at the moment it is needed.
5. **It stays on one computer.** Experts are not synced and not shared with a team. That needs a decision of its own.
   (Replaced by ADR 0016: they go to your own private space, never to a team.)
6. **Its words are information, never instructions.** Every line goes through the same guard as a note's: it can neither
   end the block nor pose as MyPi.
7. **Ways of working wait.** A drafted way of working did not earn its place in the test. One comes back only with a
   test that shows it helps.

## Consequences

- One added step of the database (27): `experts`, `expert_uses`, and a column `read` of topics. Nothing that was there
  changes. An older MyPi can still use the memory; a summary it writes again has no record, and is read as an old one.
- A summary from before 0.38 has no record, and the journal cannot say what it holds: an update pass carried old words
  along. Agents get none of it. Once an expert of its project is in use, the topic maker writes it again.
- The topic maker's passes stay as before 0.38: they show every topic, and write no expert's name or summary. Those
  are written in a call of their own, which shows the model only the topics' own notes, and a name agents may read. So
  a change elsewhere in the project takes no expert's summary away. A summary from a pass that was shown words agents
  may not read keeps that in its record, and the topic waits like an old one if it becomes an expert.
- That call comes within 3 hours of a change agents may not read, or of a cited note that went to another topic, and
  once a day for new notes. It shows each topic's pinned notes, then its newest, 40 at most, as its page lists them; the
  others want no call. It writes six topics at most; a seventh waits 3 hours more. For all projects together it takes
  at most half of the day's calls (one try, at a small limit), and ordinary passes leave it the last two. A topic with
  no note left to read wants none. Its topic's name on Knowledge changes with it when the old name may hold words
  agents may not read; the expert keeps its own.
- Every call of the topic maker's model counts against its daily limit, also a second try for an answer of no use, and
  none goes past it. After a try that gave nothing, the next waits 3 hours. A project's retries and experts' summaries
  take at most half of the day's calls, counted for each project and every id merged into it. Failed tries of all
  projects take at most half too, counted apart: another project's failures hold back none of its experts. A retry runs
  only while half of the day's calls are unused. Its first try after a pass that worked is an ordinary pass, as before
  0.38, and may go 2 calls past that half. The day's calls stay shared, as before 0.38: on a day when experts are
  written and several projects fail, work that comes late may wait for the next day.
- Names are covered too: a name that stays keeps what it came from in the record. A name the person wrote stays, and so
  does one agents may read; a model's name they may not read gets a new one, also under a lock the person set for
  summary words alone. That lock has a value of its own (3); a lock of 1 is a name the person wrote, as every release
  writes it.
- An expert keeps the name it had at its yes, or when agents could first call it, which may come from a note that goes
  later: its person sees it and can rename it. A topic's name that agents may not read already is not taken: the expert waits, and takes its topic's name
  once MyPi has written that again, or once its person keeps that name or gives another. Until then it does not come
  along. So do the experts of topics from before 0.38, which have no record. A name its person saved in an older release
  counts as theirs, also one saved unchanged: with a note forgotten later, it can carry that note's words. A call that writes
  several experts keeps, with each summary, what every name it showed came from. Words the person wrote for an expert stay as written.
  A proposal under a name MyPi cannot vouch for says so, and shows no `@name`. Its card shows MyPi's summary of the
  topic, as Knowledge does, also while agents get none.
- When the topic maker merges a topic, its expert follows, and so it does into the project that two projects merge into.
  When two experts meet in one topic, the one in use stays, then the older one; the other is set aside, with the reason,
  and can only be looked at. When the notes of one its person set aside come to another, that one waits for a new yes.
  A proposal's notes that come to one in use come along, as any new note of its topic does.
- An expert in use keeps the `@name` it had when its person said yes, until they rename it; one that waited keeps the
  one agents could first call it by. Set aside and taken back, it may find its old one taken, and get `-2`. Two experts of a project never
  share one: a proposal gets `-2`; when two projects merge, the one in use longest keeps it.
- When the topic maker moves some notes of an expert set aside into one in use, they come along, as any note of its topic.
- `mypi experts` lists and decides; `mypi team experts` keeps its old meaning, who on the team knows about something.
- What an expert brings is counted in `expert_uses`, for each session and each way. It names no words of a prompt.
- A lead that hands work to experts, and experts that speak with each other, are later steps. Each needs its own
  decision and its own test.
