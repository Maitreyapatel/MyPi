import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const git = (args, cwd) => {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // The source-size policy below permits 2 MiB. Read that whole file before
      // inspection; Node's default 1 MiB buffer otherwise rejects valid schemas.
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    // Child-process errors include captured stdout, which may contain a secret.
    throw new Error('Git inspection failed (command or buffer limit); file contents withheld.');
  }
};
const forbiddenPaths =
  /(^|\/)(?:\.local|\.tooling|node_modules|dist|coverage|\.artifacts)(\/|$)|(^|\/)(?:initial-passwords\.json|backup\.key)$|\.(?:mypibak|p12|pfx|jks|pem|key|tar\.gz|tgz)$/i;
const secretPatterns = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['provider key', /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['credential in database URL', /postgres(?:ql)?:\/\/[^\s/:'"`]+:([^\s@'"`]+)@/g],
];
// These are deliberately public test/example credentials already used by the isolated fixtures.
const fixturePasswords = new Set(['isolated-ci-fixture', 'password', 'REPLACE', 'REPLACE_ME']);

export function inspectFile(path, content) {
  const problems = [];
  if (
    forbiddenPaths.test(path) ||
    (/(^|\/)\.env(?:\..*)?$/.test(path) && !path.endsWith('.env.example'))
  )
    problems.push(`${path}: operator data, credentials, or build output must stay outside Git.`);
  if (Buffer.byteLength(content) > 2 * 1024 * 1024)
    problems.push(`${path}: source files must be under 2 MiB; distribute releases separately.`);
  if (content.includes('\0')) return problems;
  for (const [label, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    if (label === 'credential in database URL') {
      for (const match of content.matchAll(pattern)) {
        if (!fixturePasswords.has(match[1]) && !match[1].includes('${')) {
          problems.push(`${path}: possible ${label}; inspect locally. Values are not printed.`);
          break;
        }
      }
    } else if (pattern.test(content)) {
      problems.push(`${path}: possible ${label}; inspect locally. Values are not printed.`);
    }
  }
  return problems;
}

export function checkStaged(cwd = process.cwd()) {
  const paths = git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], cwd)
    .split('\0')
    .filter(Boolean);
  const problems = paths.flatMap((path) => inspectFile(path, git(['show', `:${path}`], cwd)));
  try {
    git(['diff', '--cached', '--check'], cwd);
  } catch {
    problems.push('Staged changes contain whitespace errors. Run git diff --cached --check.');
  }
  return problems;
}

export function checkHistory(revisions, cwd = process.cwd()) {
  const commits = git(['rev-list', ...revisions], cwd)
    .trim()
    .split('\n')
    .filter(Boolean);
  const checked = new Set();
  const problems = [];
  for (const commit of commits) {
    const entries = git(['ls-tree', '-r', '-z', commit], cwd).split('\0').filter(Boolean);
    for (const entry of entries) {
      const [metadata, path] = entry.split('\t');
      const [, type, oid] = metadata.split(' ');
      if (type !== 'blob' || checked.has(`${oid}:${path}`)) continue;
      checked.add(`${oid}:${path}`);
      problems.push(...inspectFile(path, git(['cat-file', 'blob', oid], cwd)));
    }
  }
  return [...new Set(problems)];
}

export function checkMainUpdate(localOid, remoteOid, cwd = process.cwd()) {
  if (/^0+$/.test(localOid)) return ['Deleting main is blocked by the local push hook.'];
  if (/^0+$/.test(remoteOid)) return [];
  try {
    git(['merge-base', '--is-ancestor', remoteOid, localOid], cwd);
  } catch {
    return ['Main must advance without rewriting history. Fetch and merge first.'];
  }
  const commits = git(['rev-list', '--first-parent', `${remoteOid}..${localOid}`], cwd)
    .trim()
    .split('\n')
    .filter(Boolean);
  return commits.some(
    (commit) => git(['rev-list', '--parents', '-n', '1', commit], cwd).trim().split(' ').length < 3,
  )
    ? ['Main accepts merge commits. Develop on a branch, review, and merge with --no-ff.']
    : [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  const problems =
    mode === 'staged'
      ? checkStaged()
      : mode === 'history'
        ? checkHistory(
            process.argv.slice(3).length ? process.argv.slice(3) : ['HEAD', '--not', '--remotes'],
          )
        : ['Use git-guard.mjs staged or history [git revisions].'];
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  } else console.log('Git content guard passed.');
}
