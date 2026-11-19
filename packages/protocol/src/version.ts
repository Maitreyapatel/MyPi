/**
 * The sync API version this code speaks. 3 (0.20): project keys other than git addresses, your
 * own `me:` project (notes about you, kept-private notes, session summaries) and team handbooks.
 */
export const TEAM_API = 3;
/** The oldest API a server built from this code still answers (0.13 clients speak 1). */
export const TEAM_API_OLDEST = 1;
/** Request headers a client sends with every call. */
export const API_HEADER = 'x-mypi-api';
export const CLIENT_HEADER = 'x-mypi-client';
/** The status a server answers when the client must be updated first. */
export const UPDATE_REQUIRED = 426;

/** What a client should tell the person when the two sides cannot talk, or null when they can. */
export function versionProblem(
  server: { api?: number; oldestApi?: number },
  client = TEAM_API,
): string | null {
  const newest = Number(server.api ?? 1);
  const oldest = Number(server.oldestApi ?? 1);
  if (client < oldest) return 'This server needs a newer MyPi. Update MyPi, then try again.';
  if (newest < TEAM_API_OLDEST)
    return 'This server is too old for this MyPi. Ask its admin to update it.';
  return null;
}
