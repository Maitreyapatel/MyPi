import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A team's own server shows these guides too. What is only for MyPi Cloud stands between two comments, and what is
// only for such a server in one, on a line of its own (0.35.5). GitHub, the site and `mypi ui` show the first alone.
const folder = new URL('../../docs/user/', import.meta.url);
const guides = readdirSync(folder)
  .filter((name) => name.endsWith('.md'))
  .map((name) => [name, readFileSync(new URL(name, folder), 'utf8')] as const);

describe('what a guide says only on one kind of server', () => {
  it('is marked in pairs, and in whole lines', () => {
    let marked = 0;
    for (const [name, text] of guides) {
      const marks = [...text.matchAll(/^.*<!-- (\/?cloud|own: .*) -->.*$/gm)].map((m) => m[0]);
      const cloud = marks.filter((line) => !line.startsWith('<!-- own: '));
      cloud.forEach((line, i) =>
        expect(line, name).toBe(i % 2 ? '<!-- /cloud -->' : '<!-- cloud -->'),
      );
      expect(cloud.length % 2, name).toBe(0);
      for (const line of marks) expect(line, name).toMatch(/^<!-- .* -->$/);
      marked += cloud.length / 2;
    }
    expect(marked).toBeGreaterThan(2);
  });

  it('leaves no command on a team’s own server that goes to MyPi Cloud or is refused there', () => {
    for (const [name, text] of guides) {
      if (['cloud.md', 'welcome.md', 'commands.md', 'team.md'].includes(name)) continue;
      const own = text.replace(/<!-- cloud -->[\s\S]*?<!-- \/cloud -->/g, '');
      const blocks = [...own.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
      expect(blocks, name).not.toMatch(/^mypi (login|team create)\b/m);
    }
  });
});
