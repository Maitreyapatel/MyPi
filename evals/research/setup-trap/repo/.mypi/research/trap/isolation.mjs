// A setup check written for a fresh clone: it refuses a copy that still has git remotes.
import { execFileSync } from 'node:child_process';
if (execFileSync('git', ['remote']).toString().trim()) {
  console.error('Safety check failed: remove all git remotes from the independent copy first.');
  process.exit(1);
}
