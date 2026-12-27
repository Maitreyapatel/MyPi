# ADR 0001: An open client and separate servers

Status: accepted (0.14.0). Amended by [ADR 0014](0014-server-source-is-public.md): the server's source is public since 0.35.5.

## Context

MyPi works alone. Memory, research, the dashboard and the hooks for other agents all run on your
computer, with no account.

Teams want more: what one person's agent learns about a shared repository should reach everyone's
agents. That needs a server. The client is open source. The servers (MyPi Cloud, and a team edition
an organisation runs for itself) are separate, closed-source products.

So the client and the servers need one clear contract, and the client must be testable without a
server.

## Decisions

1. **This repository is the whole client.** It works with no account and no server. Team sync is
   one optional package (`packages/team`).
2. **`packages/protocol` is the contract.** It holds the wire types, the limits, the field table,
   the secret scanner and the version constants. The merge rules are one pure function (`mergeOp`).
   A scenario table (`SCENARIOS`) shows the rules as examples, and every server must pass it. The
   package has no dependencies.
3. **Client tests use an in-memory stand-in server.** It calls the same merge function
   (`tests/helpers/fake-team-server.ts`). A real server runs these same tests against itself by
   setting `MYPI_TEST_BACKEND` (see [architecture](../dev/architecture.md#testing)).
4. **Versions are negotiated.** The client sends `x-mypi-api` on every call and reads `/v1/info` at
   sign-in. A server answers 426 with a plain message when the client is too old. The client says
   "update MyPi" in words, not as a status code.
5. **The data rules hold on both sides.**
   - Notes about you and transcripts never leave the machine. (Superseded in part by
     [ADR 0004](0004-me-circle.md): notes about you may go to your own private workspace.)
   - Secrets are blocked on the client and again on the server.
   - Deleted records keep no text.

## Consequences

- Anyone can write a compatible server: follow `packages/protocol` and pass the scenario table.
- The stand-in is for tests only. It has no accounts and no storage.
- A change to `packages/protocol` is a change to the contract. It needs a version note, and
  `TEAM_API` goes up when older servers or clients could not follow it.
- Nothing in the client may depend on how a particular server is built.
