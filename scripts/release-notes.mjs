// The short notes a release carries (release.json, then latest.json): the first sentence of each
// top-level bullet in that version's CHANGELOG section, without Markdown, cut at 120 characters.

/** One note per top-level bullet of `## <version>`; sub-bullets and other paragraphs are left out. */
export function changelogNotes(changelog, version) {
  const section = changelog.split(/^## /m).find((part) => part.startsWith(`${version}\n`)) ?? '';
  const bullets = [];
  // 'top' while reading a top-level bullet's own text, 'sub' in its sub-bullets, null outside.
  let state = null;
  for (const line of section.split('\n')) {
    if (line.startsWith('- ')) {
      bullets.push(line.slice(2));
      state = 'top';
    } else if (!line.trim() || line.startsWith('#')) state = null;
    else if (/^ {2}- /.test(line)) state = state && 'sub';
    // A wrapped line, indented or not (Markdown allows both).
    else if (state === 'top' && /^( {2})?\S/.test(line))
      bullets[bullets.length - 1] += ` ${line.trim()}`;
  }
  return bullets
    .map((line) => line.replace(/[`*]/g, '').trim())
    .map((line) => /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line)
    .map((line) => (line.length > 120 ? `${line.slice(0, 117)}...` : line));
}
