// Empty every package's dist before a build, so files deleted from src never ship in a release.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

for (const top of ['apps', 'packages'])
  for (const pkg of readdirSync(top))
    rmSync(join(top, pkg, 'dist'), { recursive: true, force: true });
