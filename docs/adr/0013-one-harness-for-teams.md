# ADR 0013: One harness for the whole team

Status: accepted (2026-12-23).

## Context

[ADR 0007](0007-one-loop.md) described MyPi as one loop for one person: give agents a goal, and keep what is checked.
Since then MyPi gained what a team needs: evidence on pull requests (0.33), rules said once (0.34), and a MyPi for each
person that teammates can ask (0.35). The README and the site still told the story of one person and their experiments.

The owner decided how MyPi is presented before it is announced.

## Decisions

1. **MyPi is for teams, not for agents.** It is one harness for the whole team, with two powers: memory and
   autoresearch. Each serves the person and the team. The words are the same in the README, in `mypi --help`, in the guides
   and on MyPi Cloud: "One harness for the whole team: memory and autoresearch for you, and for everyone you work with."
2. **MyPi Cloud is where people start,** alone or in a team of up to 10. A larger team, or a server of one's own, begins
   with a conversation.
3. **What is not built is shown as such.** "Coming next" and "later" stand beside it, in every text.
4. **Short, and without invented people.** Features and use cases, one line each. The README describes; it does not sell.

## What stays

- The loop of ADR 0007 is how autoresearch works, and its two rules hold: nothing counts until it is checked, and nothing
  checked is forgotten. Only its place in the story changes: runs no longer come first.
- MyPi works without an account and without a server ([ADR 0001](0001-open-client-closed-platform.md)).
- Any agent, sync for one person and for teams, and the names of commands, tools and routes.
