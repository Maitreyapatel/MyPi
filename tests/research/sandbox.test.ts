import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  addDetachedWorktree,
  bwrapArgs,
  bwrapAvailable,
  protectedPaths,
  realPathList,
  runIsolated,
  sandboxEnv,
  systemDirs,
  toolchainDirs,
  withOwnNode,
  type SandboxConfig,
} from '@mypi/research';
import { tempDir } from '../helpers/tmp.js';

test('toolchain detection skips private directories', async () => {
  const dir = await tempDir();
  try {
    const home = join(dir.path, 'home');
    for (const sub of ['anaconda3/bin', '.local/bin', '.local/share/mypi', '.ssh'])
      await mkdir(join(home, sub), { recursive: true });
    const found = toolchainDirs(
      home,
      `${home}/anaconda3/bin:${home}/.local/bin:/usr/bin:${home}/.ssh`,
      [join(home, '.ssh')],
    );
    expect(found).toContain(join(home, 'anaconda3'));
    expect(found).toContain(join(home, '.local', 'bin'));
    expect(found.some((p) => p.includes('.ssh') || p.includes('share'))).toBe(false);
  } finally {
    await dir.cleanup();
  }
});

// 0.32: uv's Pythons, version managers and other toolchains in the home folder are seen in a run,
// read-only, even those in ~/.local/share, which stays hidden as a whole.
test('toolchain folders a run can see, when they exist', async () => {
  const dir = await tempDir();
  try {
    const home = join(dir.path, 'home');
    const names = [
      '.local/share/uv/python',
      '.local/share/mise',
      '.volta',
      '.fnm',
      '.local/share/fnm',
      '.bun',
      '.deno',
      '.asdf',
      '.local/share/pnpm',
      '.rbenv',
      '.sdkman',
      'go/bin',
    ];
    for (const sub of [...names, '.local/share/mypi', '.config/mise']) {
      await mkdir(join(home, sub), { recursive: true });
    }
    const protect = protectedPaths(home, [join(home, '.local', 'share', 'mypi')]);
    const found = toolchainDirs(home, '/usr/bin', protect);
    expect(found).toEqual(
      [
        '.asdf',
        '.bun',
        '.deno',
        '.fnm',
        '.local/share/fnm',
        '.local/share/mise',
        '.local/share/pnpm',
        '.local/share/uv',
        '.rbenv',
        '.sdkman',
        '.volta',
        'go',
      ]
        .map((name) => join(home, name))
        .sort(),
    );
    // MyPi's data and the rest of ~/.local/share and ~/.config stay hidden.
    expect(found.some((p) => p.endsWith('mypi') || p.includes('.config'))).toBe(false);
    expect(found).not.toContain(join(home, '.local', 'share'));
    // A named folder that holds a protected one is not mounted.
    const inUv = protectedPaths(home, [join(home, '.local', 'share', 'uv', 'python')]);
    expect(toolchainDirs(home, '', inUv)).not.toContain(join(home, '.local', 'share', 'uv'));
    // None of them, nothing extra.
    const bare = join(dir.path, 'bare');
    await mkdir(bare, { recursive: true });
    expect(toolchainDirs(bare, '', protectedPaths(bare))).toEqual([]);
    // In the sandbox: each mounted read-only, at its own path.
    await mkdir(join(dir.path, 'project'), { recursive: true });
    const args = bwrapArgs(
      {
        isolation: 'bwrap',
        worktree: join(dir.path, 'project'),
        readOnly: [],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [join(home, '.local', 'share', 'mypi')],
      },
      home,
    ).join(' ');
    for (const name of ['.local/share/uv', '.volta', 'go'])
      expect(args).toContain(`--ro-bind ${join(home, name)} ${join(home, name)}`);
    expect(args).not.toContain(join(home, '.local', 'share', 'mypi'));
  } finally {
    await dir.cleanup();
  }
});

// 0.32: a toolchain folder in the home is mounted whole, so the credentials it keeps, such as
// cargo's crates.io token, are hidden after it, as in any other folder a run sees.
test('credentials inside a toolchain folder are hidden in a run', async () => {
  const dir = await tempDir();
  try {
    const home = join(dir.path, 'home');
    const cargo = join(home, '.cargo');
    await mkdir(join(cargo, 'bin'), { recursive: true });
    await writeFile(join(cargo, 'credentials.toml'), '[registry]\ntoken = "fake"\n');
    await mkdir(join(home, '.bun', 'install'), { recursive: true });
    await writeFile(join(home, '.bun', 'bunfig.toml'), '[install]\ntoken = "fake"\n');
    await mkdir(join(dir.path, 'project'), { recursive: true });
    const args = bwrapArgs(
      {
        isolation: 'bwrap',
        worktree: join(dir.path, 'project'),
        readOnly: [],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      },
      home,
    );
    const at = (...seq: string[]) =>
      args.findIndex((_, i) => seq.every((part, j) => args[i + j] === part));
    for (const [folder, file] of [
      [cargo, 'credentials.toml'],
      [join(home, '.bun'), 'bunfig.toml'],
    ] as const) {
      const mount = at('--ro-bind', folder, folder);
      const hidden = at('--ro-bind', '/dev/null', join(folder, file));
      expect(mount).toBeGreaterThan(-1);
      expect(hidden).toBeGreaterThan(mount);
    }
    // The tools themselves are not hidden.
    expect(args).not.toContain(join(cargo, 'bin'));
  } finally {
    await dir.cleanup();
  }
});

test('the Nix store and Homebrew on Linux are system folders, read-only when they exist', async () => {
  const present = new Set(['/usr', '/etc', '/nix', '/home/linuxbrew']);
  expect(systemDirs((p) => present.has(p))).toEqual(['/usr', '/etc', '/nix', '/home/linuxbrew']);
  expect(systemDirs(() => false)).toEqual([]);
  // Those of this computer, in the sandbox's arguments.
  const dir = await tempDir();
  try {
    const config: SandboxConfig = {
      isolation: 'bwrap',
      worktree: dir.path,
      readOnly: [],
      data: [],
      network: false,
      cache: join(dir.path, 'cache'),
      protect: [],
    };
    const args = bwrapArgs(config, join(dir.path, 'home')).join(' ');
    for (const path of systemDirs()) expect(args).toContain(`--ro-bind ${path} ${path}`);
    expect(args.includes('--ro-bind /nix /nix')).toBe(existsSync('/nix'));
  } finally {
    await dir.cleanup();
  }
});

test('PATH names the real folder behind a link', async () => {
  const dir = await tempDir();
  try {
    await mkdir(join(dir.path, 'v2', 'bin'), { recursive: true });
    await symlink(join(dir.path, 'v2'), join(dir.path, 'current'));
    expect(realPathList(`${join(dir.path, 'current', 'bin')}:relative/bin:/no/such:`)).toBe(
      `${join(dir.path, 'v2', 'bin')}:relative/bin:/no/such:`,
    );
  } finally {
    await dir.cleanup();
  }
});

// fnm puts a link in /run on PATH, and Nix a link in the home folder: neither is in the sandbox,
// but the toolchain each leads to is.
test.skipIf(!bwrapAvailable())(
  'a toolchain reached through a link on PATH runs in the sandbox',
  async () => {
    const dir = await tempDir();
    const oldHome = process.env.HOME;
    const oldPath = process.env.PATH;
    try {
      const home = join(dir.path, 'home');
      const worktree = join(home, 'project');
      const installed = join(home, '.local', 'share', 'fnm', 'node-versions', 'v1', 'bin');
      await mkdir(installed, { recursive: true });
      await writeFile(join(installed, 'hello'), '#!/bin/sh\necho hello-from-fnm\n', {
        mode: 0o755,
      });
      await mkdir(join(dir.path, 'run', 'fnm_multishells'), { recursive: true });
      const link = join(dir.path, 'run', 'fnm_multishells', '1_2');
      await symlink(dirname(installed), link);
      await mkdir(worktree, { recursive: true });
      process.env.HOME = home;
      process.env.PATH = `${join(link, 'bin')}:/usr/bin:/bin`;
      const config: SandboxConfig = {
        isolation: 'bwrap',
        worktree,
        readOnly: [],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      };
      const out = await runIsolated(
        config,
        `hello 2>&1; ls ${join(home, '.local', 'share')} 2>&1; touch ${join(installed, 'x')} 2>&1; echo exit=$?`,
      );
      expect(out.stdout).toContain('hello-from-fnm');
      // Only fnm's folder is there, read-only.
      expect(out.stdout).toMatch(/^fnm$/m);
      expect(out.stdout).toMatch(/Read-only file system/);
    } finally {
      process.env.HOME = oldHome;
      process.env.PATH = oldPath;
      await dir.cleanup();
    }
  },
);

test.skipIf(!bwrapAvailable())(
  'bubblewrap hides home secrets, protects read-only files and allows worktree writes',
  async () => {
    const dir = await tempDir();
    const oldHome = process.env.HOME;
    try {
      const home = join(dir.path, 'home');
      const worktree = join(home, 'project');
      await mkdir(join(home, '.ssh'), { recursive: true });
      await writeFile(join(home, '.ssh', 'id_test'), 'PRIVATE');
      await mkdir(worktree, { recursive: true });
      await writeFile(join(worktree, 'metric.js'), 'frozen');
      process.env.HOME = home;
      const config: SandboxConfig = {
        isolation: 'bwrap',
        worktree,
        readOnly: [join(worktree, 'metric.js')],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      };
      const secret = await runIsolated(
        config,
        `cat ${join(home, '.ssh', 'id_test')} 2>&1; echo exit=$?`,
      );
      expect(secret.stdout).not.toContain('PRIVATE');
      expect(secret.stdout).toContain('exit=1');
      const ro = await runIsolated(config, '{ echo hack >> metric.js; } 2>&1; echo exit=$?');
      expect(ro.stdout).toMatch(/Read-only file system/);
      const rw = await runIsolated(config, 'echo ok > out.txt && cat out.txt && pwd');
      expect(rw.stdout).toContain('ok');
      expect(rw.stdout).toContain(worktree);
      const net = await runIsolated(config, 'cat /proc/net/dev | wc -l');
      expect(Number(net.stdout.trim())).toBeLessThanOrEqual(3);
    } finally {
      process.env.HOME = oldHome;
      await dir.cleanup();
    }
  },
);

test('new copies get the installed packages and top-level links of the checkout, nothing else ignored', async () => {
  const dir = await tempDir();
  try {
    const repo = join(dir.path, 'repo');
    const files: Record<string, string> = {
      '.gitignore': 'node_modules/\ndist/\ntool\n',
      'pkg/index.js': 'x\n',
      'node_modules/a/index.js': 'a\n',
      'pkg/node_modules/b/index.js': 'b\n',
      'dist/out.js': 'built\n',
    };
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(repo, name)), { recursive: true });
      await writeFile(join(repo, name), text);
    }
    await mkdir(join(dir.path, 'toolchain'), { recursive: true });
    await symlink(join(dir.path, 'toolchain'), join(repo, 'tool'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const lane = join(dir.path, 'lane');
    await addDetachedWorktree(repo, lane, 'HEAD');
    expect(existsSync(join(lane, 'pkg', 'index.js'))).toBe(true);
    expect(existsSync(join(lane, 'node_modules', 'a', 'index.js'))).toBe(true);
    expect(existsSync(join(lane, 'pkg', 'node_modules', 'b', 'index.js'))).toBe(true);
    expect(readlinkSync(join(lane, 'tool'))).toBe(join(dir.path, 'toolchain'));
    expect(existsSync(join(lane, 'dist'))).toBe(false);
  } finally {
    await dir.cleanup();
  }
});

// 0.33, the third security review (F4): a pull request's .gitattributes picked the person's
// git-lfs filter, which ran on the computer against an address the pull request chose. A copy of
// someone else's commit runs no filter driver; one of the person's own commits still does.
test("a foreign commit's checkout runs none of the person's filters", async () => {
  const dir = await tempDir();
  try {
    const repo = join(dir.path, 'repo');
    const ran = join(dir.path, 'filter-ran');
    await mkdir(repo, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: repo,
        encoding: 'utf8',
      });
    git('init', '-q');
    await writeFile(
      join(repo, '.gitattributes'),
      '*.bin filter=fetchy\n*.dat filter=dotted.name\n',
    );
    await writeFile(join(repo, 'model.bin'), 'version https://git-lfs.example/spec/v1\noid x\n');
    await writeFile(join(repo, 'data.dat'), 'rows\n');
    git('add', '-A');
    git('commit', '-qm', 'pr');
    // An lfs-like driver, as `git lfs install` sets one up: required, a smudge and a process.
    git('config', 'filter.fetchy.smudge', `sh -c 'echo smudge >> "${ran}"; cat'`);
    git('config', 'filter.fetchy.process', `sh -c 'echo process >> "${ran}"; exit 1'`);
    git('config', 'filter.fetchy.required', 'true');
    git('config', 'filter.fetchy.clean', 'cat');
    git('config', 'filter.dotted.name.smudge', `sh -c 'echo dotted >> "${ran}"; cat'`);
    const copy = join(dir.path, 'copy');
    await addDetachedWorktree(repo, copy, 'HEAD', { foreign: true });
    expect(existsSync(ran)).toBe(false);
    expect(readFileSync(join(copy, 'model.bin'), 'utf8')).toContain('git-lfs.example');
    expect(readFileSync(join(copy, 'data.dat'), 'utf8')).toBe('rows\n');
    // The person's own commit: the driver runs, as git runs it in their clone.
    await addDetachedWorktree(repo, join(dir.path, 'own'), 'HEAD').catch(() => undefined);
    expect(readFileSync(ran, 'utf8')).toMatch(/process|smudge/);
  } finally {
    await dir.cleanup();
  }
});

test.skipIf(!bwrapAvailable())(
  'a linked toolchain and path folders work in the sandbox, with credentials hidden',
  async () => {
    const dir = await tempDir();
    const oldHome = process.env.HOME;
    try {
      const home = join(dir.path, 'home');
      const worktree = join(home, 'project');
      const tool = join(dir.path, 'toolchain');
      await mkdir(join(tool, 'bin'), { recursive: true });
      await mkdir(join(tool, 'docker-config'), { recursive: true });
      await writeFile(join(tool, 'docker-config', 'token'), 'SECRET');
      await writeFile(join(tool, '.npmrc'), '//registry/:_authToken=SECRET\n');
      await writeFile(join(tool, 'bin', 'hello'), '#!/bin/sh\necho hello-from-tool\n', {
        mode: 0o755,
      });
      await mkdir(worktree, { recursive: true });
      await symlink(tool, join(worktree, '.tooling'));
      process.env.HOME = home;
      const config: SandboxConfig = {
        isolation: 'bwrap',
        worktree,
        readOnly: [],
        data: [],
        path: ['.tooling/bin'],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      };
      const out = await runIsolated(
        config,
        'hello; cat .tooling/docker-config/token .tooling/.npmrc 2>&1; echo exit=$?',
      );
      expect(out.stdout).toContain('hello-from-tool');
      expect(out.stdout).not.toContain('SECRET');
    } finally {
      process.env.HOME = oldHome;
      await dir.cleanup();
    }
  },
);

// A toolchain folder reached through a link (`.tooling/node -> node-v24…`, nvm's `current`, fnm's
// aliases): the real folder is mounted, so PATH must name it, not the link the sandbox lacks.
test.skipIf(!bwrapAvailable())(
  'an absolute path folder behind a link is on PATH in the sandbox',
  async () => {
    const dir = await tempDir();
    const oldHome = process.env.HOME;
    try {
      const home = join(dir.path, 'home');
      const worktree = join(home, 'project');
      const versioned = join(dir.path, 'tools', 'hello-v2');
      await mkdir(join(versioned, 'bin'), { recursive: true });
      await writeFile(join(versioned, 'bin', 'hello'), '#!/bin/sh\necho hello-v2\n', {
        mode: 0o755,
      });
      await symlink('hello-v2', join(dir.path, 'tools', 'hello'));
      await mkdir(worktree, { recursive: true });
      process.env.HOME = home;
      const config: SandboxConfig = {
        isolation: 'bwrap',
        worktree,
        readOnly: [],
        data: [],
        path: [join(dir.path, 'tools', 'hello', 'bin')],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      };
      const out = await runIsolated(config, 'hello 2>&1; echo exit=$?');
      expect(out.stdout).toContain('hello-v2');
      expect(out.stdout).toContain('exit=0');
    } finally {
      process.env.HOME = oldHome;
      await dir.cleanup();
    }
  },
);

const resolv = existsSync('/etc/resolv.conf') ? realpathSync('/etc/resolv.conf') : '/etc/none';
test.skipIf(resolv.startsWith('/etc/'))('names resolve when the network is on', async () => {
  const dir = await tempDir();
  try {
    const config: SandboxConfig = {
      isolation: 'bwrap',
      worktree: dir.path,
      readOnly: [],
      data: [],
      network: true,
      cache: join(dir.path, 'cache'),
      protect: [],
    };
    expect(bwrapArgs(config, join(dir.path, 'home'))).toContain(dirname(resolv));
    expect(bwrapArgs({ ...config, network: false }, join(dir.path, 'home'))).not.toContain(
      dirname(resolv),
    );
  } finally {
    await dir.cleanup();
  }
});

// 0.32: someone whose only Node is MyPi's own runtime still has `node` in a run, after their tools.
test("MyPi's own Node folder goes last on a run's PATH, once", async () => {
  expect(withOwnNode('/usr/bin:/bin', '/opt/mypi/node/bin')).toBe(
    '/usr/bin:/bin:/opt/mypi/node/bin',
  );
  expect(withOwnNode('/opt/mypi/node/bin:/usr/bin', '/opt/mypi/node/bin')).toBe(
    '/opt/mypi/node/bin:/usr/bin',
  );
  expect(withOwnNode('', '/opt/mypi/node/bin')).toBe('/opt/mypi/node/bin');
  const own = dirname(process.execPath);
  const dir = await tempDir();
  const oldPath = process.env.PATH;
  try {
    // A PATH with no node on it: the run finds MyPi's own.
    process.env.PATH = join(dir.path, 'empty');
    expect(sandboxEnv(dir.path).PATH).toBe(`${join(dir.path, 'empty')}:${own}`);
    const out = await runIsolated(
      {
        isolation: 'worktree',
        worktree: dir.path,
        readOnly: [],
        data: [],
        network: false,
        cache: join(dir.path, 'cache'),
        protect: [],
      },
      'command -v node',
    );
    expect(out.stdout.trim()).toBe(join(own, 'node'));
  } finally {
    process.env.PATH = oldPath;
    await dir.cleanup();
  }
});
