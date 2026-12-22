import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_LIMITS,
  evidenceProblem,
  findSecret,
  fitEvidence,
  hasHidden,
  patchProblem,
  showHidden,
  withoutHidden,
  type EvidenceV1,
  type EvidenceV2,
} from '@mypi/protocol';
import { evidenceProblem as fromShared, fitEvidence as fitFromShared } from '@mypi/shared';

const COMMIT = '9c41e07a5b0d4f3e8a7c6b5d4e3f2a1b0c9d8e7f';
const BASE = '1f2e3d4c5b6a79880716253443526170a8b9c0d1';
const BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
/** A token no real service made, put together here so the file itself holds no secret. */
const TOKEN = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
const RANDOM = 'aB3xK9mQ2vL8pR5tY7wZ1cD4fG6hJ0nS';

/** A run's evidence as a card would show it: tests made faster, confirmed, one note relied on. */
const good = (): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'test-speed',
  goal: 'Make the test suite faster.',
  repo: 'github.com/acme/api',
  branch: 'mypi/research/test-speed-9c41e07',
  base: BASE,
  covers: {
    commit: COMMIT,
    files: [
      { path: 'src/test/setup.ts', id: BLOB },
      { path: 'vitest.config.ts', id: BLOB },
      { path: 'src/old cache.ts', id: '' },
    ],
    total: 3,
  },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: 1_766_000_000_000,
    },
  ],
  measure: {
    metric: 'test seconds',
    direction: 'minimize',
    baseline: 412,
    best: 338,
    pairs: 5,
    noise: 6,
    verdict: 'confirmed',
    line: 'test seconds 74 lower (better, 18%; 95% interval 66 to 82 lower; 5 paired runs): confirmed.',
  },
  tried: [
    {
      change: 'Run test files in 4 parallel workers',
      expected: 340,
      measured: 338,
      result: 'kept',
    },
    { change: 'Cache the compiled fixtures', expected: 380, measured: 409, result: 'discarded' },
  ],
  attempts: 4,
  kept: 1,
  opinion: { model: 'codex/default', verdict: 'pass', reasons: [], commit: COMMIT },
  relied: {
    shared: [
      {
        text: 'Tests share one database. Reset it for each file, not each test.',
        author: 'Chen',
        at: 1_762_000_000_000,
      },
    ],
    private: 1,
    shown: 7,
  },
  repeats: [
    { by: 'Chen', at: 1_766_000_500_000, base: 410, head: 339, noise: 6, verdict: 'confirmed' },
  ],
  gaps: [
    { kind: 'check-not-run', check: 'lint', command: 'pnpm lint' },
    { kind: 'result-hidden', command: 'pnpm typecheck | tail -5' },
    { kind: 'not-repeated' },
  ],
  who: { person: 'Ann', agent: 'claude-code', model: 'claude-code/opus' },
  made: 1_766_000_600_000,
  client: '0.33.0',
});
/** The good record with one change made to a copy of it. */
const changed = (change: (e: EvidenceV1) => void): EvidenceV1 => {
  const e = good();
  change(e);
  return e;
};
/** The good record with the field at `path` set, or taken away when no value is given. */
function withField(path: string, ...value: [unknown?]): unknown {
  const root = good() as unknown as Record<string, unknown>;
  const keys = path.split(/[.[\]]+/).filter(Boolean);
  let node = root;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  if (value.length) node[keys.at(-1)!] = value[0];
  else delete node[keys.at(-1)!];
  return root;
}

describe('evidenceProblem', () => {
  it('takes a well-formed record, from the protocol and through @mypi/shared', () => {
    expect(evidenceProblem(good())).toBeNull();
    expect(fromShared(good())).toBeNull();
    // What a session sends: no goal, no commit, a hidden result, and nothing measured or tried.
    const session = changed((e) => {
      e.source = 'session';
      e.ref = 'claude:0b9c2f3e-6d1a-4b7e-9f52-3c8d7a1e5b40';
      e.goal = null;
      e.covers.commit = null;
      e.measure = null;
      e.tried = [];
      e.opinion = null;
      e.checks.push({
        command: 'pnpm lint | tail -5',
        kind: 'lint',
        result: 'unknown',
        why: 'hidden',
        afterLastEdit: false,
        at: 1_766_000_000_500,
      });
    });
    expect(evidenceProblem(session)).toBeNull();
    // A project without a remote, a SHA-256 repository, and nothing at all.
    expect(
      evidenceProblem(changed((e) => (e.repo = `gitroot:${COMMIT}`))),
      'a first-commit key',
    ).toBeNull();
    expect(
      evidenceProblem(changed((e) => (e.base = `${COMMIT}${COMMIT.slice(0, 24)}`))),
    ).toBeNull();
    const empty = changed((e) => {
      Object.assign(e, { repo: null, branch: null, base: null, measure: null, opinion: null });
      Object.assign(e, { checks: [], tried: [], repeats: [], gaps: [], attempts: 0, kept: 0 });
      e.covers = { commit: null, files: [], total: 0 };
      e.relied = { shared: [], private: 0, shown: 0 };
      e.who = { person: null, agent: null, model: null };
    });
    expect(evidenceProblem(empty)).toBeNull();
  });

  it('refuses what is not a record at all', () => {
    for (const value of [null, undefined, 'evidence', 7, [], [good()]])
      expect(evidenceProblem(value)).toBe('The evidence is not an object.');
  });

  it('refuses a field it does not know, at any depth', () => {
    const cases: [string, unknown][] = [
      ['note', withField('note', 'It works.')],
      ['covers.diff', withField('covers.diff', '+1 -1')],
      ['covers.files[1].content', withField('covers.files[1].content', 'x')],
      ['checks[0].output', withField('checks[0].output', 'ok')],
      ['measure.summary', withField('measure.summary', 'Faster.')],
      ['tried[0].why', withField('tried[0].why', 'It felt right.')],
      ['opinion.text', withField('opinion.text', 'Looks good.')],
      ['relied.shared[0].id', withField('relied.shared[0].id', 'm:12')],
      ['relied.ids', withField('relied.ids', [])],
      ['repeats[0].host', withField('repeats[0].host', 'chen-laptop')],
      ['gaps[2].command', withField('gaps[2].command', 'pnpm test')],
      ['who.email', withField('who.email', 'ann@example.com')],
      ['__proto__', JSON.parse(JSON.stringify(good()).replace('"v":1', '"v":1,"__proto__":1'))],
    ];
    for (const [field, value] of cases)
      expect(evidenceProblem(value), field).toBe(`The evidence has no field "${field}".`);
    // The refusal says a name back, never a long one.
    expect(evidenceProblem(withField('x'.repeat(5000), 1))).toBe(
      `The evidence has no field "${'x'.repeat(60)}".`,
    );
  });

  it('refuses a record that lacks a field', () => {
    const fields = Object.keys(good());
    expect(fields).toHaveLength(20);
    for (const field of fields)
      expect(evidenceProblem(withField(field))).toBe(`The evidence lacks the field "${field}".`);
    const nested: [string, unknown][] = [
      ['covers.total', withField('covers.total')],
      ['covers.files[0].id', withField('covers.files[0].id')],
      ['checks[0].why', withField('checks[0].why')],
      ['measure.noise', withField('measure.noise')],
      ['tried[1].result', withField('tried[1].result')],
      ['opinion.commit', withField('opinion.commit')],
      ['relied.shown', withField('relied.shown')],
      ['repeats[0].by', withField('repeats[0].by')],
      ['gaps[0].check', withField('gaps[0].check')],
      ['who.agent', withField('who.agent')],
    ];
    for (const [field, value] of nested)
      expect(evidenceProblem(value), field).toBe(`The evidence lacks the field "${field}".`);
  });

  it('refuses a wrong type or value, and names the field', () => {
    const cases: [string, unknown][] = [
      // Version 2 (0.34) is a record of its own: a version 1 record with `v: 2` lacks its lists.
      ['v', withField('v', 3)],
      ['v', withField('v', '1')],
      ['source', withField('source', 'agent')],
      ['ref', withField('ref', null)],
      ['goal', withField('goal', 7)],
      ['repo', changed((e) => (e.repo = 'not a key'))],
      ['repo', changed((e) => (e.repo = 'https://github.com/acme/api'))],
      ['branch', changed((e) => (e.branch = 'two words'))],
      ['branch', changed((e) => (e.branch = ''))],
      ['branch', changed((e) => (e.branch = '/home/ann/work/api'))],
      ['base', changed((e) => (e.base = '9c41e07'))],
      ['base', changed((e) => (e.base = COMMIT.toUpperCase()))],
      ['covers', withField('covers', [])],
      ['covers.commit', changed((e) => (e.covers.commit = 'HEAD'))],
      ['covers.files', withField('covers.files', {})],
      ['covers.files[0]', withField('covers.files[0]', 'src/test/setup.ts')],
      ['covers.files[0].path', changed((e) => (e.covers.files[0]!.path = ''))],
      ['covers.files[0].path', changed((e) => (e.covers.files[0]!.path = '/srv/api/src/a.ts'))],
      ['covers.files[0].path', changed((e) => (e.covers.files[0]!.path = 'src/../../a.ts'))],
      ['covers.files[0].path', changed((e) => (e.covers.files[0]!.path = 'src/a\nb.ts'))],
      ['covers.files[1].id', changed((e) => (e.covers.files[1]!.id = 'e69de29'))],
      ['covers.total', changed((e) => (e.covers.total = 2))],
      ['covers.total', changed((e) => (e.covers.total = 3.5))],
      ['checks[0].command', changed((e) => (e.checks[0]!.command = ''))],
      ['checks[0].kind', withField('checks[0].kind', 'smoke')],
      ['checks[0].result', withField('checks[0].result', 'ok')],
      ['checks[0].why', changed((e) => (e.checks[0]!.why = 'hidden'))],
      ['checks[0].why', changed((e) => (e.checks[0]!.result = 'unknown'))],
      ['checks[0].afterLastEdit', withField('checks[0].afterLastEdit', 1)],
      ['checks[0].at', changed((e) => (e.checks[0]!.at = Number.NaN))],
      ['measure', withField('measure', 'faster')],
      ['measure.direction', withField('measure.direction', 'down')],
      ['measure.baseline', withField('measure.baseline', '412')],
      ['measure.best', changed((e) => (e.measure!.best = Number.POSITIVE_INFINITY))],
      ['measure.pairs', changed((e) => (e.measure!.pairs = -1))],
      ['measure.noise', changed((e) => (e.measure!.noise = -6))],
      ['measure.verdict', withField('measure.verdict', 'skipped')],
      ['tried', withField('tried', null)],
      ['tried[0].change', changed((e) => (e.tried[0]!.change = ''))],
      ['tried[1].result', withField('tried[1].result', 'crashed')],
      ['attempts', changed((e) => (e.attempts = -1))],
      ['kept', withField('kept', '1')],
      ['opinion.verdict', withField('opinion.verdict', 'agrees')],
      ['opinion.reasons', withField('opinion.reasons', 'none')],
      ['opinion.reasons[0]', withField('opinion.reasons', [7])],
      ['opinion.commit', changed((e) => (e.opinion!.commit = 'main'))],
      ['relied.shared[0].text', changed((e) => (e.relied.shared[0]!.text = ''))],
      ['relied.private', changed((e) => (e.relied.private = 0.5))],
      ['repeats[0].by', changed((e) => (e.repeats[0]!.by = ''))],
      ['repeats[0].verdict', withField('repeats[0].verdict', 'fine')],
      ['gaps[0]', withField('gaps[0].kind', 'not-reviewed')],
      ['gaps[1]', withField('gaps[1]', 'no-opinion')],
      ['gaps[0].check', withField('gaps[0].check', 'style')],
      ['who', withField('who', 'Ann')],
      ['who.person', withField('who.person', 7)],
      ['made', withField('made', '2026-12-19')],
      ['client', withField('client', 33)],
    ];
    for (const [field, value] of cases)
      expect(evidenceProblem(value), field).toBe(`The evidence field "${field}" is not valid.`);
  });

  it('refuses a list or a string over its limit', () => {
    const L = EVIDENCE_LIMITS;
    const file = (n: number) => ({ path: `src/f${n}.ts`, id: BLOB });
    const cases: [string, EvidenceV1][] = [
      [
        'covers.files',
        changed((e) => {
          e.covers.files = Array.from({ length: L.files + 1 }, (_, n) => file(n));
          e.covers.total = L.files + 1;
        }),
      ],
      ['covers.files[0].path', changed((e) => (e.covers.files[0]!.path = 'a/'.repeat(L.path)))],
      ['checks', changed((e) => (e.checks = Array(L.checks + 1).fill(e.checks[0])))],
      ['checks[0].command', changed((e) => (e.checks[0]!.command = 'x '.repeat(L.command)))],
      ['tried', changed((e) => (e.tried = Array(L.tried + 1).fill(e.tried[0])))],
      ['tried[0].change', changed((e) => (e.tried[0]!.change = 'y '.repeat(L.change)))],
      ['opinion.reasons', changed((e) => (e.opinion!.reasons = Array(L.reasons + 1).fill('No.')))],
      ['opinion.reasons[0]', changed((e) => (e.opinion!.reasons = ['z '.repeat(L.reason)]))],
      [
        'relied.shared',
        changed((e) => (e.relied.shared = Array(L.notes + 1).fill(e.relied.shared[0]))),
      ],
      ['relied.shared[0].text', changed((e) => (e.relied.shared[0]!.text = 'n '.repeat(L.note)))],
      ['repeats', changed((e) => (e.repeats = Array(L.repeats + 1).fill(e.repeats[0])))],
      ['gaps', changed((e) => (e.gaps = Array(L.gaps + 1).fill({ kind: 'not-repeated' })))],
      ['goal', changed((e) => (e.goal = 'g '.repeat(L.goal)))],
      ['measure.line', changed((e) => (e.measure!.line = 'l '.repeat(L.line)))],
      ['who.model', changed((e) => (e.who.model = 'm'.repeat(L.name + 1)))],
      ['ref', changed((e) => (e.ref = 'r'.repeat(L.ref + 1)))],
      ['branch', changed((e) => (e.branch = 'b'.repeat(L.branch + 1)))],
      ['client', changed((e) => (e.client = '0.'.repeat(L.client)))],
    ];
    for (const [field, value] of cases)
      expect(evidenceProblem(value), field).toBe(`The evidence field "${field}" is not valid.`);
    // Each part within its limit, and the whole still too long: paths at their longest.
    const long = changed((e) => {
      e.covers.files = Array.from({ length: L.files }, (_, n) => ({
        path: `${'folder/'.repeat(40)}f${n}.ts`,
        id: BLOB,
      }));
      e.covers.total = L.files;
    });
    expect(evidenceProblem(long)).toBe(
      `The evidence is too long: the limit is ${L.record} characters.`,
    );
  });

  it('refuses the goal of a session: a card never quotes what the person typed', () => {
    const session = changed((e) => (e.source = 'session'));
    expect(evidenceProblem(session)).toBe('The evidence of a session has no goal.');
    expect(evidenceProblem({ ...session, goal: null })).toBeNull();
  });

  it('refuses a secret in any string, and says where', () => {
    const where: [string, (e: EvidenceV1, secret: string) => void][] = [
      ['ref', (e, s) => (e.ref = `run-${s}`)],
      ['goal', (e, s) => (e.goal = `Deploy with ${s}`)],
      ['branch', (e, s) => (e.branch = `fix/${s}`)],
      ['covers.files[2].path', (e, s) => (e.covers.files[2]!.path = `keys/${s}.txt`)],
      ['checks[0].command', (e, s) => (e.checks[0]!.command = `GH_TOKEN=${s} pnpm test`)],
      ['measure.metric', (e, s) => (e.measure!.metric = s)],
      ['measure.line', (e, s) => (e.measure!.line = `confirmed with ${s}`)],
      ['tried[1].change', (e, s) => (e.tried[1]!.change = `Use ${s} for the cache`)],
      ['opinion.model', (e, s) => (e.opinion!.model = s)],
      ['opinion.reasons[0]', (e, s) => (e.opinion!.reasons = [`It prints ${s}.`])],
      ['relied.shared[0].text', (e, s) => (e.relied.shared[0]!.text = `The key is ${s}`)],
      ['relied.shared[0].author', (e, s) => (e.relied.shared[0]!.author = s)],
      ['repeats[0].by', (e, s) => (e.repeats[0]!.by = s)],
      ['gaps[0].command', (e, s) => Object.assign(e.gaps[0]!, { command: `curl -H ${s}` })],
      [
        'gaps[1].command',
        (e, s) => Object.assign(e.gaps[1]!, { command: `T=${s} pnpm lint | cat` }),
      ],
      ['who.person', (e, s) => (e.who.person = s)],
      ['who.agent', (e, s) => (e.who.agent = s)],
      ['who.model', (e, s) => (e.who.model = s)],
    ];
    for (const [field, put] of where)
      expect(evidenceProblem(changed((e) => put(e, TOKEN))), field).toBe(
        `The evidence field "${field}" seems to contain an API key or token.`,
      );
    // A version is short, and so is this made-up key.
    expect(evidenceProblem(changed((e) => (e.client = 'sk-ant-abcdefgh12345678')))).toBe(
      'The evidence field "client" seems to contain an API key or token.',
    );
    // Each kind of secret the sync contract knows, in a command.
    const kinds: [string, string][] = [
      [`-----BEGIN ${'PRIVATE'} KEY-----`, 'a private key'],
      ['sk-ant-abcdefgh12345678', 'an API key or token'],
      [`curl -H "Authorization: Bearer ${'abc123'.repeat(4)}"`, 'a bearer token'],
      ['git clone https://ann:hunter22@example.com/acme/api', 'a password in a link'],
      ['PASSWORD=correct-horse-battery pnpm test', 'a password or secret'],
      [`node check.js ${RANDOM}`, 'a long random string'],
    ];
    for (const [command, kind] of kinds)
      expect(evidenceProblem(changed((e) => (e.checks[0]!.command = command)))).toBe(
        `The evidence field "checks[0].command" seems to contain ${kind}.`,
      );
    // Outside a path a random name is judged whole, as every string a server stores is.
    expect(evidenceProblem(changed((e) => (e.who.model = RANDOM)))).toBe(
      'The evidence field "who.model" seems to contain a long random string.',
    );
  });

  it('takes a path or a branch that only looks random (0.32.1), judged one folder at a time', () => {
    const paths = [
      'apps/Web2/src/Components/ResearchOverviewPanel.tsx',
      'android/app/src/main/java/com/Acme/MobileApp2/MainActivityViewModelFactory.kt',
      'docs/ADR/0007-One-Loop/Figure12_final_Version3.png',
      'tests/fixtures/agents/claude-code-2.1.327/projects/-home-ann-work-api/0b9c2f3e-6d1a-4b7e-9f52-3c8d7a1e5b40.jsonl',
      `objects/${COMMIT}/${COMMIT}${COMMIT.slice(0, 24)}`,
      'fixtures/home/ann/notes with spaces/Ünïcode.md',
    ];
    for (const path of paths) {
      // The whole path reads as random to the plain check, or is plainly fine: never refused here.
      const e = changed((x) => (x.covers.files[0]!.path = path));
      expect(evidenceProblem(e), path).toBeNull();
      expect(fitEvidence(e).covers.files.map((f) => f.path)).toContain(path);
    }
    expect(findSecret(paths[0]!)).toBe('a long random string');
    for (const branch of [
      'mypi/research/speed-why-467b705-ad0811',
      'Ann/JIRA-1234/Fix-Invoice-Due-Dates/timezone-v2',
    ]) {
      const e = changed((x) => (x.branch = branch));
      expect(evidenceProblem(e), branch).toBeNull();
      expect(fitEvidence(e).branch).toBe(branch);
    }
    expect(findSecret('Ann/JIRA-1234/Fix-Invoice-Due-Dates/timezone-v2')).toBe(
      'a long random string',
    );
    // A folder or file name that is itself random is still caught.
    expect(evidenceProblem(changed((e) => (e.covers.files[0]!.path = `src/${RANDOM}/a.ts`)))).toBe(
      'The evidence field "covers.files[0].path" seems to contain a long random string.',
    );
    expect(evidenceProblem(changed((e) => (e.branch = `fix/${RANDOM}`)))).toBe(
      'The evidence field "branch" seems to contain a long random string.',
    );
  });
});

// 0.33, the third security review (F6): these secrets once reached a card. All are made up, and
// put together here so the file itself holds none.
describe('secrets the review found on a card', () => {
  const j = (...parts: string[]) => parts.join('');
  const GITLAB = j('glpat-', 'AbCdEfGhIjKlMnOpQrSt');
  const HEX32 = '0123456789abcdef0123456789abcdef';
  /** A made-up key with slashes in it, as a cloud's secret keys are written. */
  const SLASHED = j('q8ZrLk2mPx7', '/Tn4vB9wHy3cJ6', '/dF1sG5aK0eRu2Wq');
  const COMMANDS: [string, string][] = [
    ['pnpm test -- --token Zx81kq0PLm3nB7', 'a password or secret'],
    ['pytest --password hunter2hunter2', 'a password or secret'],
    ['pnpm test --password=hunter2hunter2', 'a password or secret'],
    ['node deploy.js --api-key Zx81kq0PLm3nB7', 'a password or secret'],
    ['node deploy.js --client-secret Zx81kq0PLm3nB7', 'a password or secret'],
    ['node deploy.js --secret Zx81kq0PLm3nB7', 'a password or secret'],
    ['node deploy.js --auth Zx81kq0PLm3nB7', 'a password or secret'],
    ['node deploy.js --auth-token Zx81kq0PLm3nB7', 'a password or secret'],
    ['aws-run --access-key Zx81kq0PLm3nB7 pnpm test', 'a password or secret'],
    ['pnpm test -H "Authorization: Basic YWRtaW46aHVudGVyMg=="', 'a password or token in a header'],
    [
      'curl -H "Authorization: token Zx81kq0PLm3n" https://ci.example',
      'a password or token in a header',
    ],
    [
      'curl -u admin:S3cretPassw0rd https://ci.example/run && pnpm test',
      'a user name and password',
    ],
    ['curl --user=admin:S3cretPassw0rd https://ci.example/run', 'a user name and password'],
    [
      j('DATABASE_URL=postgresql+psycopg2://app', ':hunter22@db/app pnpm test'),
      'a password in a link',
    ],
    [`GITLAB=${GITLAB} pnpm test`, 'an API key or token'],
    [`pnpm test --key ${GITLAB}`, 'an API key or token'],
    [j('STRIPE=sk_live_', '51HxAbCdEfGhIjKlMnOpQrSt pnpm test'), 'an API key or token'],
    [
      j('npm test --//registry.npmjs.org/:_authToken npm_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'),
      'an API key or token',
    ],
    [j('TWILIO=SK', HEX32, ' pnpm test'), 'an API key or token'],
    [j('HF=hf_', 'AbCdEfGhIjKlMnOpQrStUvWxYz01234 pnpm test'), 'an API key or token'],
    [j('AWS=ASIA', 'ABCDEFGHIJKLMNOP pnpm test'), 'an API key or token'],
    [`pnpm test --api ${HEX32}`, 'a long random string'],
    [`node check.js ${HEX32.toUpperCase()}aa`, 'a long random string'],
  ];
  it.each(COMMANDS)('%s: %s', (command, kind) => {
    expect(findSecret(command)).toBe(kind);
    const e = changed((x) => (x.checks[0]!.command = command));
    expect(evidenceProblem(e)).toBe(
      `The evidence field "checks[0].command" seems to contain ${kind}.`,
    );
    // fitEvidence leaves the check out: the card never shows it.
    expect(JSON.stringify(fitEvidence(e))).not.toContain(command);
  });

  it('a note that says the password in words, or holds a GitLab key', () => {
    for (const text of [
      'Staging password is hunter2hunter2, user admin',
      'The password for the staging db was P4ssw0rd!',
      `The deploy key: ${GITLAB}`,
    ]) {
      expect(findSecret(text), text).not.toBeNull();
      const e = changed((x) => (x.relied.shared[0]!.text = text));
      expect(evidenceProblem(e), text).toMatch(/^The evidence field "relied\.shared\[0\]\.text"/);
      expect(fitEvidence(e).relied.shared, text).toEqual([]);
    }
  });

  it('a path or a branch: the whole is checked before each folder name', () => {
    for (const branch of [`fix/${SLASHED}`, `feat/${GITLAB}`, `fix/Zx81/${HEX32}`]) {
      const e = changed((x) => (x.branch = branch));
      expect(evidenceProblem(e), branch).toMatch(/^The evidence field "branch" seems to contain/);
      expect(fitEvidence(e).branch, branch).toBeNull();
    }
    const path = `config/${SLASHED}.json`;
    const e = changed((x) => (x.covers.files[0]!.path = path));
    expect(evidenceProblem(e)).toBe(
      'The evidence field "covers.files[0].path" seems to contain a long random string.',
    );
    expect(fitEvidence(e).covers.files.map((f) => f.path)).not.toContain(path);
  });

  it('keeps flags, names, ids and words that only look like one', () => {
    for (const text of [
      'mkdir -p dir',
      'pytest -p no:cache',
      'pnpm test -- --reporter dot',
      'git log --author=Ann --format=%H',
      'docker run -u 1000:1000 node pnpm test',
      'git push -u origin ann/fix',
      'curl -u "$CI_USER:$CI_TOKEN" https://ci.example',
      'node deploy.js --token "$TOKEN" --password-file ./pw --token-file .token',
      'gh auth login --with-token < token.txt',
      'node send.js --auth-type basic --max-tokens 4096 --secret-name prod-db',
      'pnpm vitest --passWithNoTests --sort-key name',
      'curl -H "Authorization: Bearer $TOKEN" https://ci.example',
      `git checkout ${COMMIT}`,
      `docker pull node@sha256:${COMMIT}${COMMIT.slice(0, 24)}`,
      'The password is stored in the team vault.',
      'Rotate the token when it expires, every 90 days.',
      'Session 0b9c2f3e-6d1a-4b7e-9f52-3c8d7a1e5b40 ran the tests.',
    ])
      expect(findSecret(text), text).toBeNull();
    // Long paths with capitals and digits in them, read as a whole and one folder at a time.
    for (const path of [
      'apps/Web2/src/Components/ResearchOverviewPanel.tsx',
      'packages/UI/src/IO/DB/XMLParser2Test/HTTPClientV2.kt',
      'src/main/kotlin/com/Acme/OAuth2/JWTTokenValidatorV3.kt',
      'Assets/Textures/UI/HUD/PlayerHealthBar_v2.png',
      'Ann/JIRA-1234/Fix-Invoice-Due-Dates/timezone-v2',
    ]) {
      expect(evidenceProblem(changed((x) => (x.covers.files[0]!.path = path))), path).toBeNull();
      expect(evidenceProblem(changed((x) => (x.branch = path))), path).toBeNull();
    }
  });
});

// 0.33, the third security review (F5): a card's command once hid what ran behind `\r` and an
// escape code, and a right-to-left mark can turn a line around. No text field keeps one.
describe('characters that hide text', () => {
  const HIDDEN: [string, string][] = [
    ['a null', '\u0000'],
    ['a carriage return', '\r'],
    ['a new line', '\n'],
    ['a tab', '\t'],
    ['an escape code', '\u001b[2K'],
    ['DEL', '\u007f'],
    ['a C1 control', '\u009b2K'],
    ['a next line (C1)', '\u0085'],
    ['a line separator', '\u2028'],
    ['a right-to-left override', '\u202e'],
    ['a right-to-left isolate', '\u2067'],
    ['an Arabic letter mark', '\u061c'],
    ['a left-to-right mark', '\u200e'],
    ['a zero-width space', '\u200b'],
    ['a zero-width joiner', '\u200d'],
    ['a word joiner', '\u2060'],
    ['a byte-order mark', '\ufeff'],
    ['a soft hyphen', '\u00ad'],
    ['an invisible tag', '\u{e0041}'],
  ];
  const FIELDS: [string, (e: EvidenceV1, s: string) => void][] = [
    ['ref', (e, s) => (e.ref = `speed${s}`)],
    ['goal', (e, s) => (e.goal = `Faster tests${s}`)],
    ['branch', (e, s) => (e.branch = `fix${s}x`)],
    ['covers.files[0].path', (e, s) => (e.covers.files[0]!.path = `src/a${s}.ts`)],
    ['checks[0].command', (e, s) => (e.checks[0]!.command = `cat x | node y.js; pnpm test${s}`)],
    ['measure.metric', (e, s) => (e.measure!.metric = `seconds${s}`)],
    ['measure.line', (e, s) => (e.measure!.line = `confirmed${s}`)],
    ['tried[0].change', (e, s) => (e.tried[0]!.change = `Run in parallel${s}`)],
    ['opinion.model', (e, s) => (e.opinion!.model = `codex${s}`)],
    ['opinion.reasons[0]', (e, s) => (e.opinion!.reasons = [`It is fine${s}`])],
    ['relied.shared[0].text', (e, s) => (e.relied.shared[0]!.text = `Reset the database${s}`)],
    ['relied.shared[0].author', (e, s) => (e.relied.shared[0]!.author = `Chen${s}`)],
    ['repeats[0].by', (e, s) => (e.repeats[0]!.by = `Chen${s}`)],
    ['gaps[0].command', (e, s) => Object.assign(e.gaps[0]!, { command: `pnpm lint${s}` })],
    ['who.person', (e, s) => (e.who.person = `Ann${s}`)],
    ['who.agent', (e, s) => (e.who.agent = `pi${s}`)],
    ['client', (e, s) => (e.client = `0.33${s}`)],
  ];

  it.each(HIDDEN)('refuses %s in every text field, and says where', (_, hidden) => {
    for (const [field, put] of FIELDS) {
      const e = changed((x) => put(x, hidden));
      // A path or a branch is checked for its form first: one with such a character is none.
      expect(evidenceProblem(e), field).toBe(
        /^(?:branch|covers)/.test(field)
          ? `The evidence field "${field}" is not valid.`
          : `The evidence field "${field}" holds a control character or one that hides text.`,
      );
      expect(fromShared(e), field).toBe(evidenceProblem(e));
      // Fitted, none is left: a note's line keeps none either.
      const fit = fitEvidence(e);
      expect(evidenceProblem(fit), field).toBeNull();
      expect(hasHidden(JSON.stringify(fit)), field).toBe(false);
    }
  });

  it('keeps the text around them, and a path or a branch with one is left out', () => {
    const e = changed((x) => {
      x.checks[0]!.command = 'cat x | node y.js >/dev/null; pnpm test\r\u001b[2K  pnpm test';
      x.relied.shared[0]!.text = 'Reset the \u202edatabase\u202c for each file.';
      x.branch = 'fix\u200b/cache';
      x.covers.files[0]!.path = 'src/test/se\u2066tup.ts';
    });
    const fit = fitEvidence(e);
    expect(fit.checks[0]!.command).toBe('cat x | node y.js >/dev/null; pnpm test [2K pnpm test');
    expect(fit.relied.shared[0]!.text).toBe('Reset the database for each file.');
    expect(fit.branch).toBeNull();
    expect(fit.covers.files.map((f) => f.path)).not.toContain('src/test/se\u2066tup.ts');
    expect(fit.covers.total).toBe(3);
    // Plain text from any language stays as it is.
    for (const text of ['Ünïcode — text', 'テストを速く', 'اختبار', '😀 done'])
      expect(evidenceProblem(changed((x) => (x.goal = text))), text).toBeNull();
  });

  it('writes each out for a terminal, so what runs is what the person reads', () => {
    expect(showHidden('pnpm test\r\u001b[2K  pnpm lint')).toBe('pnpm test\\x0d\\x1b[2K  pnpm lint');
    expect(showHidden('a\u202eb\u200bc\u{e0041}')).toBe('a\\u{202e}b\\u{200b}c\\u{e0041}');
    expect(showHidden('pnpm test -- --reporter dot')).toBe('pnpm test -- --reporter dot');
    expect(withoutHidden('a\r\nb\u202ec')).toBe('a  bc');
  });
});

describe('characters that carry text no one sees (0.34)', () => {
  it('variation selectors and Hangul fillers hide text; one selector after a character does not', () => {
    const hidden = [
      ['a variation selector', 'a\ufe00b', 'ab'],
      ['the last of them before an emoji’s', 'a\ufe0db', 'ab'],
      ['selectors that spell a word', 'a\u{e0141}\u{e0142}\u{e01ef}b\u{e0100}', 'ab'],
      ['a Hangul filler', 'a\u3164b', 'ab'],
      ['a half-width one', 'a\uffa0b', 'ab'],
      ['the fillers of old Hangul', 'a\u115fb\u1160', 'ab'],
      ['an emoji selector at the start', '\ufe0fab', 'ab'],
      ['one after a space', 'a \ufe0fb', 'a b'],
      ['a second one after a character', 'a\ufe0f\ufe0eb', 'a\ufe0fb'],
      ['a row of them', '❤\ufe0f\ufe0f\ufe0f\ufe0e', '❤\ufe0f'],
      ['one after a hidden character', 'a\u200b\ufe0fb', 'ab'],
      ['one after a line break', 'a\n\ufe0fb', 'a b'],
    ] as const;
    for (const [what, text, clean] of hidden) {
      expect(hasHidden(text), what).toBe(true);
      expect(withoutHidden(text), what).toBe(clean);
      expect(hasHidden(withoutHidden(text)), what).toBe(false);
    }
    for (const text of [
      '❤️ done',
      '1️⃣ first',
      '☎︎',
      '⚠️✔️',
      '한국어 규칙',
      'テスト',
      '😀',
      'a\ufe0f',
    ])
      expect([hasHidden(text), withoutHidden(text)], text).toEqual([false, text]);
    expect(showHidden('a\ufe0f\ufe0f\u3164')).toBe('a\ufe0f\\u{fe0f}\\u{3164}');
  });

  it('a note keeps them: older computers’ notes must go on syncing', () => {
    // A joiner in Persian, a mark in Hebrew, a joined emoji, a name with its own form of a letter.
    for (const text of ['نمی\u200cخواهم', 'שלום\u200f!', '👩\u200d💻 pairs', '葛\u{e0100}城市'])
      expect(patchProblem('note', { text }), text).toBeNull();
  });

  it('a card of version 1 is judged as 0.33 judged it; a new one never holds them', () => {
    const e = changed((x) => {
      x.goal = 'Faster tests ⚠️\ufe0f';
      x.who.person = '葛\u{e0100}城';
      x.covers.files[0]!.path = 'src/test/葛\u{e0100}.ts';
    });
    expect(evidenceProblem(e)).toBeNull();
    const v2: EvidenceV2 = { ...e, v: 2, rules: [], knows: [] };
    expect(evidenceProblem(v2)).toMatch(/holds a control character or one that hides text/);
    const fit = fitEvidence(v2);
    expect(evidenceProblem(fit)).toBeNull();
    expect(fit).toMatchObject({ goal: 'Faster tests ⚠️', who: { person: '葛城' } });
    // A path is kept exact or left out.
    expect(fit.covers.files.map((f) => f.path)).not.toContain('src/test/葛\u{e0100}.ts');
    expect(hasHidden(JSON.stringify(fitEvidence(e)))).toBe(false);
  });
});

describe('fitEvidence', () => {
  const L = EVIDENCE_LIMITS;

  it('leaves a record within the limits as it is, and fitting twice changes nothing', () => {
    const e = good();
    // Files come back in path order; nothing else moves.
    const sorted = {
      ...e,
      covers: { ...e.covers, files: [e.covers.files[2], e.covers.files[0], e.covers.files[1]] },
    };
    expect(fitEvidence(e)).toEqual(sorted);
    expect(fitFromShared(e)).toEqual(sorted);
    expect(fitEvidence(fitEvidence(e))).toEqual(fitEvidence(e));
    expect(e).toEqual(good());
  });

  it('cuts every list to its limit, and keeps what matters most', () => {
    const e = good();
    e.covers.files = Array.from({ length: 450 }, (_, n) => ({
      path: `src/f${String(449 - n).padStart(3, '0')}.ts`,
      id: BLOB,
    }));
    e.covers.total = 450;
    e.checks = Array.from({ length: 20 }, (_, n) => ({
      ...good().checks[0]!,
      command: `pnpm test run-${n}`,
      at: 1000 + n,
    }));
    e.tried = Array.from({ length: 30 }, (_, n) => ({
      change: `Change number ${n}`,
      expected: n,
      measured: n + 1,
      result: n === 25 || n === 27 ? 'kept' : n % 2 ? 'discarded' : 'rejected',
    }));
    e.attempts = 30;
    e.kept = 2;
    e.opinion!.reasons = Array.from({ length: 9 }, (_, n) => `Reason ${n}`);
    e.relied.shared = Array.from({ length: 15 }, (_, n) => ({
      text: `Note ${n}`,
      author: n % 2 ? 'Chen' : null,
      at: n,
    }));
    e.repeats = Array.from({ length: 10 }, (_, n) => ({ ...good().repeats[0]!, at: n }));
    e.gaps = [
      ...Array.from({ length: 20 }, (_, n) => ({
        kind: 'check-not-run' as const,
        check: 'other' as const,
        command: `make check-${n}`,
      })),
      { kind: 'no-opinion' },
      { kind: 'not-repeated' },
      { kind: 'no-test-change' },
      { kind: 'not-repeated' },
    ];
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    // Files: the first 200 in path order, and the count of them all.
    expect(fit.covers.files).toHaveLength(L.files);
    expect(fit.covers.files[0]!.path).toBe('src/f000.ts');
    expect(fit.covers.files.at(-1)!.path).toBe('src/f199.ts');
    expect(fit.covers.total).toBe(450);
    // Checks and repeats: the newest.
    expect(fit.checks.map((c) => c.at)).toEqual([1019, 1018, 1017, 1016, 1015, 1014, 1013, 1012]);
    expect(fit.repeats.map((r) => r.at)).toEqual([9, 8, 7, 6, 5, 4]);
    // Attempts: the kept ones first, then the rest in the order given. The counts stay whole.
    expect(fit.tried).toHaveLength(L.tried);
    expect(fit.tried.slice(0, 4).map((t) => t.change)).toEqual([
      'Change number 25',
      'Change number 27',
      'Change number 0',
      'Change number 1',
    ]);
    expect([fit.attempts, fit.kept]).toEqual([30, 2]);
    expect(fit.opinion!.reasons).toEqual(['Reason 0', 'Reason 1', 'Reason 2']);
    expect(fit.relied.shared.map((n) => n.at)).toEqual([0, 1, 2, 3, 4, 5]);
    expect([fit.relied.private, fit.relied.shown]).toEqual([1, 7]);
    // Gaps: the three without a command always stay, once each.
    expect(fit.gaps).toHaveLength(L.gaps);
    expect(fit.gaps.slice(-3)).toEqual([
      { kind: 'no-opinion' },
      { kind: 'not-repeated' },
      { kind: 'no-test-change' },
    ]);
    expect(fit.gaps[0]).toEqual({ kind: 'check-not-run', check: 'other', command: 'make check-0' });
  });

  it('cuts every string to its limit, with an ellipsis', () => {
    const e = good();
    e.checks[0]!.command = `pnpm test ${'--flag '.repeat(60)}`;
    e.tried[0]!.change = `Run the files in workers. ${'More words. '.repeat(30)}`;
    e.opinion!.reasons = [`It misses the cold cache. ${'And more. '.repeat(50)}`];
    e.relied.shared[0]!.text = `Reset the database. ${'Then again. '.repeat(30)}`;
    e.relied.shared[0]!.author = 'Chen '.repeat(40);
    e.repeats[0]!.by = 'Chen '.repeat(40);
    Object.assign(e.gaps[0]!, { command: `pnpm lint ${'--rule '.repeat(60)}` });
    e.goal = 'Make it faster. '.repeat(100);
    e.measure!.line = 'confirmed '.repeat(100);
    e.measure!.metric = 'seconds '.repeat(40);
    e.who = { person: 'Ann '.repeat(60), agent: 'agent '.repeat(40), model: 'm'.repeat(500) };
    e.ref = 'run '.repeat(100);
    e.client = '0.33.0-'.repeat(20);
    // One character of two code units, right where the cut falls: never half of it.
    e.tried[1]!.change = `${'x'.repeat(L.change - 2)}😀 and more`;
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    const cut: [string, number, string][] = [
      [fit.checks[0]!.command, L.command, 'pnpm test --flag'],
      [fit.tried[0]!.change, L.change, 'Run the files in workers.'],
      [fit.opinion!.reasons[0]!, L.reason, 'It misses the cold cache.'],
      [fit.relied.shared[0]!.text, L.note, 'Reset the database.'],
      [fit.relied.shared[0]!.author!, L.name, 'Chen Chen'],
      [fit.repeats[0]!.by, L.name, 'Chen Chen'],
      [(fit.gaps[0] as { command: string }).command, L.command, 'pnpm lint --rule'],
      [fit.goal!, L.goal, 'Make it faster.'],
      [fit.measure!.line!, L.line, 'confirmed confirmed'],
      [fit.measure!.metric!, L.name, 'seconds seconds'],
      [fit.who.person!, L.name, 'Ann Ann'],
      [fit.who.agent!, L.name, 'agent agent'],
      [fit.who.model!, L.name, 'mmm'],
      [fit.ref, L.ref, 'run run'],
      [fit.client, L.client, '0.33.0-0.33.0'],
    ];
    for (const [text, max, start] of cut) {
      expect(text.length, start).toBeLessThanOrEqual(max);
      expect(text.length, start).toBeGreaterThan(max - 12);
      expect(text.startsWith(start), start).toBe(true);
      expect(text.endsWith('…'), start).toBe(true);
    }
    expect(fit.tried[1]!.change).toBe(`${'x'.repeat(L.change - 2)}…`);
  });

  it('keeps the whole record under its limit: files go from the end, and still count', () => {
    const e = good();
    e.covers.files = Array.from({ length: L.files }, (_, n) => ({
      path: `${'folder/'.repeat(40)}f${String(n).padStart(3, '0')}.ts`,
      id: BLOB,
    }));
    e.covers.total = L.files;
    expect(evidenceProblem(e)).toMatch(/too long/);
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(L.record);
    expect(fit.covers.files.length).toBeGreaterThan(40);
    expect(fit.covers.files.length).toBeLessThan(L.files);
    expect(fit.covers.files[0]!.path.endsWith('f000.ts')).toBe(true);
    expect(fit.covers.total).toBe(L.files);
    // The checks, the result, the gaps and who did it are all still there.
    const { covers: _a, ...rest } = fit;
    const { covers: _b, ...before } = fitEvidence(good());
    expect(rest).toEqual(before);
    // Text that doubles in JSON (quotes) at every limit: still under, and the gaps stay.
    const quotes = good();
    const q = (n: number) => '"'.repeat(n);
    quotes.checks = Array.from({ length: 8 }, (_, n) => ({
      ...good().checks[0]!,
      command: `${n}${q(L.command)}`,
    }));
    quotes.gaps = [
      ...Array.from({ length: 12 }, (_, n) => ({
        kind: 'result-hidden' as const,
        command: `${n}${q(L.command)}`,
      })),
      { kind: 'no-test-change' },
    ];
    quotes.tried = Array.from({ length: 12 }, (_, n) => ({
      ...good().tried[0]!,
      change: `${n}${q(L.change)}`,
    }));
    quotes.relied.shared = Array.from({ length: 6 }, (_, n) => ({
      text: `${n}${q(L.note)}`,
      author: q(L.name),
      at: n,
    }));
    quotes.opinion!.reasons = [q(L.reason), `1${q(L.reason)}`, `2${q(L.reason)}`];
    quotes.goal = q(L.goal);
    quotes.measure!.line = q(L.line);
    quotes.covers.files = e.covers.files;
    quotes.covers.total = L.files;
    const tight = fitEvidence(quotes);
    expect(evidenceProblem(tight)).toBeNull();
    expect(tight.gaps).toHaveLength(12);
    expect(tight.gaps.at(-1)).toEqual({ kind: 'no-test-change' });
    expect(tight.covers.total).toBe(L.files);
    expect(tight.checks.length).toBeGreaterThan(0);
  });

  it('rewrites home folders in text, and keeps paths, branches and keys exact', () => {
    const e = good();
    e.checks[0]!.command = 'cd /home/ann/work/api && pnpm test';
    e.goal = 'Make /Users/ann/api faster.\nSee\tthe notes.';
    e.tried[0]!.change = 'Read the fixtures from /home/ann/cache';
    e.covers.files[0]!.path = 'fixtures/home/ann/setup.ts';
    e.branch = 'ann/home/bob-fix';
    e.repo = 'github.com/home/api';
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    expect(fit.checks[0]!.command).toBe('cd ~/work/api && pnpm test');
    expect(fit.goal).toBe('Make ~/api faster. See the notes.');
    expect(fit.tried[0]!.change).toBe('Read the fixtures from ~/cache');
    expect(fit.covers.files.map((f) => f.path)).toContain('fixtures/home/ann/setup.ts');
    expect(fit.branch).toBe('ann/home/bob-fix');
    expect(fit.repo).toBe('github.com/home/api');
  });

  it('leaves out what seems to hold a secret, and never a gap', () => {
    const e = good();
    e.goal = `Deploy with ${TOKEN}`;
    e.branch = `fix/${RANDOM}`;
    e.ref = TOKEN;
    e.client = TOKEN;
    e.covers.files.push({ path: `keys/${RANDOM}.txt`, id: BLOB });
    e.covers.total = 4;
    e.checks.push({ ...e.checks[0]!, command: `GH_TOKEN=${TOKEN} pnpm test`, at: 9e12 });
    e.measure!.metric = TOKEN;
    e.measure!.line = `confirmed with ${TOKEN}`;
    e.tried.unshift({ change: `Use ${TOKEN}`, expected: 1, measured: 2, result: 'kept' });
    e.opinion!.model = TOKEN;
    e.opinion!.reasons = [`It prints ${TOKEN}.`, 'It misses the cold cache.'];
    e.relied.shared.unshift({ text: `The key is ${TOKEN}`, author: 'Bob', at: 1 });
    e.relied.shared[1]!.author = TOKEN;
    e.repeats.push({ ...e.repeats[0]!, by: TOKEN });
    e.gaps = [
      { kind: 'check-not-run', check: 'lint', command: `T=${TOKEN} pnpm lint` },
      { kind: 'result-hidden', command: `curl -H ${TOKEN} | tail` },
      { kind: 'no-opinion' },
    ];
    e.who = { person: TOKEN, agent: TOKEN, model: TOKEN };
    // A long text whose secret would be cut off is left out whole, not sent with half a secret.
    e.tried.push({
      change: `${'word '.repeat(45)}${TOKEN}`,
      expected: null,
      measured: null,
      result: 'discarded',
    });
    const fit = fitEvidence(e);
    expect(evidenceProblem(fit)).toBeNull();
    expect(JSON.stringify(fit)).not.toContain('ghp_');
    expect(JSON.stringify(fit)).not.toContain(RANDOM);
    expect(fit).toMatchObject({
      ref: '',
      goal: null,
      branch: null,
      client: '',
      measure: { metric: null, line: null, baseline: 412, verdict: 'confirmed' },
      opinion: { model: null, reasons: ['It misses the cold cache.'], verdict: 'pass' },
      who: { person: null, agent: null, model: null },
    });
    // The file is left out and still counted, so the list does not read as the whole change.
    expect(fit.covers.files).toHaveLength(3);
    expect(fit.covers.total).toBe(4);
    expect(fit.checks.map((c) => c.command)).toEqual(['pnpm test']);
    expect(fit.tried.map((t) => t.change)).toEqual(good().tried.map((t) => t.change));
    expect(fit.relied.shared).toEqual([{ ...good().relied.shared[0]!, author: null }]);
    expect(fit.repeats).toEqual(good().repeats);
    // A gap stays without its command: "lint did not run" is never lost.
    expect(fit.gaps).toEqual([
      { kind: 'check-not-run', check: 'lint', command: '' },
      { kind: 'result-hidden', command: '' },
      { kind: 'no-opinion' },
    ]);
  });

  it('never keeps the goal of a session', () => {
    const fit = fitEvidence({ ...good(), source: 'session' });
    expect(fit.goal).toBeNull();
    expect(evidenceProblem(fit)).toBeNull();
  });

  it('always gives a record that passes, whatever it is given', () => {
    // A small fixed random sequence, so a failure can be found again.
    let seed = 20261219;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const int = (max: number) => Math.floor(random() * max);
    const of = <T>(...items: T[]): T => items[int(items.length)]!;
    const text = () =>
      of(
        '',
        'pnpm test',
        'x'.repeat(int(900)),
        `secret ${TOKEN}`,
        RANDOM,
        '/home/ann/work/api',
        'two\nlines\tand a tab\u0000\u001b[31m',
        '"quoted" \\ and 😀 '.repeat(int(60)),
        '😀'.repeat(int(400)),
        `password=${'hunter22'.repeat(2)}`,
        'a/'.repeat(int(200)),
        '../outside',
        'Ünïcode — text',
      );
    const number = () => of(0, 1, -3.5, 412, 1e12, Number.NaN, Number.POSITIVE_INFINITY, -1);
    const maybe = <T>(value: () => T) => (random() < 0.25 ? null : value());
    const hex = () => of(COMMIT, BASE, BLOB, `${COMMIT}${COMMIT.slice(0, 24)}`, 'HEAD', '', text());
    const many = <T>(max: number, item: () => T) => Array.from({ length: int(max) }, item);
    const junk = (): EvidenceV1 =>
      ({
        v: of(1, 2),
        source: of('run', 'session', 'agent'),
        ref: text(),
        goal: maybe(text),
        repo: maybe(() => of('github.com/acme/api', `gitroot:${COMMIT}`, 'home:', text())),
        branch: maybe(() => of('main', 'mypi/research/speed-1', text())),
        base: maybe(hex),
        covers: {
          commit: maybe(hex),
          files: many(400, () => ({
            path: of(`src/f${int(500)}.ts`, `src/dir ${int(9)}/a.ts`, text()),
            id: hex(),
          })),
          total: of(0, int(900), -4, Number.NaN, 2.5),
        },
        checks: many(20, () => ({
          command: text(),
          kind: of('test', 'bench', 'lint', 'types', 'build', 'other', 'coverage'),
          result: of('passed', 'failed', 'unknown', 'ok'),
          why: of('hidden', 'refused', 'no-result', null, 'because'),
          afterLastEdit: of<unknown>(true, false, 1),
          at: number(),
        })),
        measure: maybe(() => ({
          metric: maybe(text),
          direction: of('minimize', 'maximize', null, 'down'),
          baseline: maybe(number),
          best: maybe(number),
          pairs: maybe(number),
          noise: maybe(number),
          verdict: of('confirmed', 'not confirmed', 'worse', 'incomplete', null, 'skipped'),
          line: maybe(text),
        })),
        tried: many(40, () => ({
          change: text(),
          expected: maybe(number),
          measured: maybe(number),
          result: of('kept', 'discarded', 'rejected', 'crashed'),
        })),
        attempts: number(),
        kept: number(),
        opinion: maybe(() => ({
          model: maybe(text),
          verdict: of('pass', 'fail', 'error', 'kept', 'agrees'),
          reasons: many(8, text),
          commit: maybe(hex),
        })),
        relied: {
          shared: many(12, () => ({ text: text(), author: maybe(text), at: maybe(number) })),
          private: number(),
          shown: number(),
        },
        repeats: many(12, () => ({
          by: text(),
          at: number(),
          base: maybe(number),
          head: maybe(number),
          noise: maybe(number),
          verdict: of('confirmed', 'not confirmed', 'worse', 'incomplete', 'passed', 'failed', '?'),
        })),
        gaps: many(30, () =>
          of<unknown>(
            { kind: 'check-not-run', check: of('test', 'lint', 'style'), command: text() },
            { kind: 'result-hidden', command: text() },
            { kind: 'no-opinion' },
            { kind: 'not-repeated' },
            { kind: 'no-test-change' },
            { kind: 'not-reviewed' },
          ),
        ),
        who: { person: maybe(text), agent: maybe(text), model: maybe(text) },
        made: number(),
        client: text(),
      }) as unknown as EvidenceV1;
    for (let i = 0; i < 300; i++) {
      const given = junk();
      const fit = fitEvidence(given);
      expect(evidenceProblem(fit), `record ${i}`).toBeNull();
      expect(fitEvidence(fit), `record ${i} again`).toEqual(fit);
      expect(JSON.stringify(fit)).not.toContain('ghp_');
      expect(JSON.stringify(fit)).not.toContain('/home/ann');
    }
  });
});
