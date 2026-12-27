# ADR 0014: The server's source is public

Status: accepted (2026-12-26). It amends [ADR 0001](0001-open-client-closed-platform.md), which calls the servers
closed-source.

## Context

Teams put their project knowledge on a MyPi server. Until now nobody outside could read its code, and only companies that
asked could run one. People should be able to check what handles their notes, and a small team should be able to run its own
server without asking.

## Decisions

1. **The server's code is public,** in [`MyPi-team`](https://github.com/Maitreyapatel/MyPi-team), written there for each
   release. It is the same server that runs MyPi Cloud. How MyPi Cloud itself is run stays private.
2. **Its license is the Business Source License 1.1.** A server is free for up to 10 people who use it, however large their
   organization is. Larger teams ask. Nobody runs or sells it for others. Each version becomes Apache 2.0 after four years.
3. **We call it "public" or "source-available", never "open source".** The license's own FAQ says that it is not.
4. **This client stays MIT and open source.** So do the contract (`packages/protocol`) and everything else here. The server
   carries copies of some of it, with the MIT text beside them.
5. **No enforcement and no reports.** Past 10 people the server tells its owners where to ask. It locks nobody out and calls
   nobody.

## What stays

- The client works without an account and without a server, and it speaks to any server that follows the contract.
- MyPi Cloud is where people start ([ADR 0013](0013-one-harness-for-teams.md)). A server of one's own is the second way.
