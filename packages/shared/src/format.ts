/** "3d ago", "just now" — for recall lines and CLI output. */
export function ago(at: number | null | undefined, now = Date.now()): string {
  if (!at) return 'never';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  if (days < 60) return `${Math.round(days / 7)}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}
/** Approximate token count for budgeting injected text. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3.6);
export function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}
/**
 * A team rule's three numbers, as its row and `mypi memory show` say them (0.34, STEP2 R9):
 * "Reached 14 · Cited 3 · Said again 1" from the team's sums, or "Reached 2 · Cited 1 on this
 * computer" from this computer's own counts. Nothing about people. Null: nothing to show.
 */
export function ruleUseLine(
  use: { reached: number; cited: number; again: number | null; here: boolean } | null | undefined,
): string | null {
  if (!use) return null;
  const counts = `Reached ${use.reached} · Cited ${use.cited}`;
  return use.here ? `${counts} on this computer` : `${counts} · Said again ${use.again ?? 0}`;
}
