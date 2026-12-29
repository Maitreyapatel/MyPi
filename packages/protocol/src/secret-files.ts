/**
 * Names of files that hold secrets. Pure and with no imports, as paths.ts is: a run's sandbox hides these files, and a
 * name like this never goes to a server (0.36, goals.ts).
 */

/**
 * Files that hold secrets, hidden at any depth in a home folder a run or a repeat sees (0.33):
 * `.env*`, npm's and pip's settings, `.netrc`, `credentials*`, keys (`id_*`, `*.key`, `*.pem`).
 */
const SECRET_FILE = new RegExp(
  `^(?:${[
    '\\.env.*',
    '\\.?npmrc',
    '[._]netrc',
    '\\.pypirc',
    '\\.git-credentials',
    '\\.pgpass',
    '\\.my\\.cnf',
    '\\.yarnrc\\.yml',
    'bunfig\\.toml',
    'pip\\.conf',
    'auth\\.json',
    '\\.?credentials.*',
    'id_.+',
    '.+\\.(?:key|p12|pfx|jks|keystore)',
  ].join('|')})$`,
  'i',
);
/** Folders of keys and sign-ins, hidden whole at any depth. */
export const SECRET_DIRS: ReadonlySet<string> = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'docker-config',
  '.azure',
]);
/** Code is no secret: `credentials.py` in an SDK, `id_map.js`. Never for `.env*`. */
const CODE =
  /\.(?:c|cc|cpp|cs|go|h|hpp|java|jsx?|cjs|mjs|kt|lua|php|pl|pm|pyc?|pyi|rb|rs|scala|swift|tsx?|cts|mts)$/i;
/** A certificate is public: `cacert.pem`, `ca-bundle.pem`, `fullchain.pem`. A key never is. */
const CERTIFICATE = /cert|bundle|chain|root|(?:^|[-_.])ca(?:[-_.]|$)/i;
export function secretName(name: string): boolean {
  if (/\.pem$/i.test(name)) return /key|priv|secret/i.test(name) || !CERTIFICATE.test(name);
  if (!SECRET_FILE.test(name)) return false;
  return /^\.env/i.test(name) || !CODE.test(name);
}
/**
 * More names that hold secrets in a repository (0.36). A run's sandbox does not hide these, since a run may need them; but
 * no server has to know of them: `production.env`, `secrets.yml`, `prod.tfvars`, `service-account.json`, `passwords.txt`.
 */
const TOLD_TO_NOBODY = new RegExp(
  `^(?:${[
    '.+\\.env(?:\\..+)?',
    '.*(?:secret|password|passwd|passphrase)s?(?:[-_.].*)?',
    '.*(?:service[-_]?account|api[-_]?key|private[-_]?key|access[-_]?key).*',
    '.*[-_.]keys?\\.(?:json|ya?ml|txt|toml|ini)',
    '(?:.*[-_.])?tokens?(?:\\.(?:json|ya?ml|txt|toml|ini))?',
    '\\.vault.*',
    '\\.htpasswd',
    '\\.terraformrc',
    '.+\\.tf(?:vars|state)(?:\\..+)?',
    'kubeconfig.*',
    '.+\\.(?:kubeconfig|gpg|pgp|asc|kdbx?|ppk|ovpn|age)',
  ].join('|')})$`,
  'i',
);
/** Whether a path in a repository looks like a secret: by the file's name, or a folder it is in. */
export function secretPath(path: string): boolean {
  const folders = path.split('/');
  const name = folders.pop()!;
  return secretName(name) || SECRET_DIRS.has(name) || folders.some((dir) => SECRET_DIRS.has(dir));
}
/** Whether a file's very name stays on this computer: a secret, or something that sounds like one. */
export function unnamed(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return secretPath(path.toLowerCase()) || (TOLD_TO_NOBODY.test(name) && !CODE.test(name));
}
