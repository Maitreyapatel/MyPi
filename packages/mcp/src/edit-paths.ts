/**
 * The files an editing tool is about to change (0.34), read from what the agent's hook gets before
 * the tool runs. Only paths are taken. A Codex patch holds code: its text is read here for its
 * header lines and kept nowhere, logged nowhere and sent nowhere.
 *
 * - Claude Code: `tool_input.file_path` (Edit, Write, MultiEdit), or `notebook_path`.
 * - Codex: `tool_input.command`, the patch of `apply_patch`, with lines like `*** Update File: x`.
 */
export const MAX_EDIT_PATHS = 20;
export const MAX_EDIT_PATH = 4096;
const HEADER = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;

/** The paths in a patch's header lines, in order. */
export function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const line of patch.split('\n')) {
    if (!line.startsWith('*** ')) continue;
    const path = HEADER.exec(line.replace(/\r$/, ''))?.[1]?.trim();
    if (path) paths.push(path);
  }
  return paths;
}
const text = (value: unknown) => (typeof value === 'string' ? value : '');
/** The paths of one edit: at most 20, each named once, none longer than 4,096 characters. */
export function editPaths(input: Record<string, unknown>): string[] {
  const tool = input.tool_input;
  const args =
    typeof tool === 'object' && tool !== null && !Array.isArray(tool)
      ? (tool as Record<string, unknown>)
      : {};
  const patch = typeof tool === 'string' ? tool : text(args.command);
  const found = [
    text(args.file_path),
    text(args.notebook_path),
    ...(patch.includes('*** ') ? patchPaths(patch) : []),
  ];
  return [...new Set(found.filter((path) => path.trim() && path.length <= MAX_EDIT_PATH))].slice(
    0,
    MAX_EDIT_PATHS,
  );
}
