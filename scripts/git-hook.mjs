import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { checkHistory, checkMainUpdate, checkStaged } from './git-guard.mjs';
const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const mode = process.argv[2];
let problems = [];
if (mode === 'commit' || mode === 'merge') {
  if (mode === 'commit' && git(['branch', '--show-current']) === 'main')
    problems.push('Create a topic branch before committing. Main receives reviewed merges.');
  problems.push(...checkStaged());
} else if (mode === 'push') {
  const updates = readFileSync(0, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
  for (const [, localOid, remoteRef, remoteOid] of updates) {
    if (remoteRef === 'refs/heads/main') problems.push(...checkMainUpdate(localOid, remoteOid));
    if (!/^0+$/.test(localOid)) {
      const revisions = /^0+$/.test(remoteOid)
        ? [localOid, '--not', '--remotes']
        : [`${remoteOid}..${localOid}`];
      problems.push(...checkHistory(revisions));
    }
  }
  if (updates.some(([, oid]) => !/^0+$/.test(oid))) {
    if (git(['status', '--porcelain']))
      problems.push(
        'Commit or stash changes before pushing so checks test the committed checkout.',
      );
    if (
      updates.some(
        ([, oid]) =>
          !/^0+$/.test(oid) &&
          git(['rev-parse', `${oid}^{tree}`]) !== git(['rev-parse', 'HEAD^{tree}']),
      )
    )
      problems.push(
        'Push one checked-out tree at a time. Switch to the branch or tag being pushed.',
      );
    if (Number(process.versions.node.split('.')[0]) < 24)
      problems.push(
        `The checks need Node 24. This is ${process.version}: put a newer one first on PATH.`,
      );
    if (!problems.length) {
      // Git exports repository-local variables to hooks. Tests create disposable
      // repositories; inheriting GIT_DIR can redirect their writes into this one.
      // Keep every check, but let child Git commands resolve their own cwd.
      const env = { ...process.env };
      for (const key of git(['rev-parse', '--local-env-vars']).split('\n')) delete env[key];
      // The same code is checked once: a branch, its merge and its tag hold one tree.
      const { name } = existsSync('package.json')
        ? JSON.parse(readFileSync('package.json', 'utf8'))
        : {};
      // Read only here: a commit works with an older Node too.
      const { passed } = await import('./checks.mjs');
      const before = name && passed(name, git(['rev-parse', 'HEAD^{tree}']));
      if (before)
        console.log(
          `This exact code passed the full check at ${new Date(before.at).toTimeString().slice(0, 5)}.`,
        );
      else {
        const result = spawnSync('pnpm', ['check'], { stdio: 'inherit', env });
        if (result.error || result.status !== 0)
          problems.push('Local checks failed; push blocked.');
      }
    }
  }
} else problems.push('Unknown Git hook mode.');
if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exitCode = 1;
}
