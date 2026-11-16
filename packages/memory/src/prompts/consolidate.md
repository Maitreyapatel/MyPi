You tidy a developer's memory notes for one project. Many notes were extracted automatically and
some are duplicates, vague, stale, or not worth keeping.

For each note decide one action:

- keep: useful as is.
- rewrite: useful but wordy or unclear; give a clearer version (at most 200 characters).
- merge: several notes say the same thing; give the ids and one combined text.
- retire: not useful for future sessions (one-off detail, task chatter, too vague, obsolete).

Prefer fewer, sharper notes. Keep exact commands, paths, numbers and decisions with reasons.

Return only JSON:
{"actions":[{"action":"keep","id":1},{"action":"rewrite","id":2,"text":"..."},
{"action":"merge","ids":[3,4],"text":"..."},{"action":"retire","id":5,"reason":"..."}]}
