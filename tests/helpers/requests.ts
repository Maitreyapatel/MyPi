// Ann asks Ben for work (tests/app/requests*.test.ts): each test gets its own two people, computers and project.
import { afterEach, beforeEach } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { annAndBen, runsOf } from './request-work.js';
import type { Computer } from './two-projects.js';

export let world: Awaited<ReturnType<typeof annAndBen>>;
export let ann: Computer;
export let ben: Computer;
export let repo: string;
export let origin: string;
beforeEach(async () => {
  world = await annAndBen('mypi-requests-');
  ({ ann, ben, repo, origin } = world);
});
afterEach(() => world.close());
export const runs = () => runsOf(ben);
/** All that is in these folders, as one text. */
export const inFolder = (path: string): string =>
  existsSync(path)
    ? readdirSync(path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
        .join('\n')
    : '';
export const everything = ({ memory: { db } }: Computer) =>
  JSON.stringify(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '*_fts*'")
        .all() as { name: string }[]
    ).map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  );
