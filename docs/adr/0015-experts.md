# ADR 0015: An expert is one of MyPi's topics, with its person's yes

Status: accepted (0.38.0). Builds on ADR 0007 (decision 5: MyPi builds no agent loop of its own) and on the topics of
0.30.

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
   reads no held or hidden note. With each summary it keeps every note it was shown, with a fingerprint of their words as
   shown: any of them may be in it. Agents get a summary only while all of those are still in the project, active or
   pinned, neither held nor hidden, with the same words. A sentence that cites a note the expert lacks goes. Secrets are
   taken out of both. When a summary goes this way, the topic maker writes it again within 3 hours, or the next day once
   it has used half of its calls for the day.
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
6. **Its words are information, never instructions.** Every line goes through the same guard as a note's: it can neither
   end the block nor pose as MyPi.
7. **Ways of working wait.** A drafted way of working did not earn its place in the test. One comes back only with a
   test that shows it helps.

## Consequences

- One added step of the database (27): `experts`, `expert_uses`, and a column `read` of topics. Nothing that was there
  changes. An older MyPi can still use the memory; a summary it writes again has no record, and is read as an old one.
- A summary from before 0.38 has no record, and the journal cannot say what it holds: an update pass carried old words
  along. Agents get none of it. Once an expert of its project is in use, the topic maker writes it again.
- Where an expert is in use, the topic maker's model is shown no topic summary or name that agents may not read. Such a
  topic is shown by its number, and gets a new name and summary from its notes. Elsewhere it is shown all, as before;
  what it writes then waits too.
- One note that goes takes along every summary of its project that it was shown with, until it is written again. That
  costs one call of the model: at most one every 3 hours for a project. Repairs take at most half of the day's calls
  (one at a small limit), and ordinary passes leave them the last two. A repair asks for a new name and summary only for
  the topics of experts in use, and for none without a note left to read; other topics keep their names.
- Every call of the topic maker's model counts against its daily limit, also a second try for an answer of no use, and
  none goes past it. After a try that gave nothing, the next waits as a repair does.
- Names are covered too: a pass keeps what the names it showed came from, and new words for a summary under the model's
  name keep what that name came from. A name the person wrote stays; a model's name that agents may not read gets a new
  one, also under a lock the person set for summary words alone.
- An expert keeps the name it had at its yes, which may come from a note that goes later: its person sees it and can
  rename it. Words the person wrote for an expert stay as written.
- When the topic maker merges a topic, its expert follows, and so it does into the project that two projects merge into.
  When two experts meet in one topic, the one in use stays, then the older one; the other is set aside, with the reason,
  and can only be looked at. When the notes of one its person set aside come to another, that one waits for a new yes.
  A proposal's notes that come to one in use come along, as any new note of its topic does.
- An expert in use keeps the `@name` it had when its person said yes, until they rename it. Two experts of a project never
  share one: a proposal gets `-2`; when two projects merge, the one in use longest keeps it.
- When the topic maker moves some notes of an expert set aside into one in use, they come along, as any note of its topic.
- `mypi experts` lists and decides; `mypi team experts` keeps its old meaning, who on the team knows about something.
- What an expert brings is counted in `expert_uses`, for each session and each way. It names no words of a prompt.
- A lead that hands work to experts, and experts that speak with each other, are later steps. Each needs its own
  decision and its own test.
