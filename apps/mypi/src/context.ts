import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { contextDirs, mypiPaths, UserError, writeJsonAtomic, type Paths } from '@mypi/shared';
import { COMMAND } from './version.js';

export interface Context {
  id: string;
  name: string;
  vault: string;
}
export interface ResolvedContext extends Context {
  dirs: ReturnType<typeof contextDirs>;
  paths: Paths;
}
/** Contexts live in <config>/contexts/<id>.json, one file per memory. */
export class Contexts {
  constructor(readonly paths: Paths = mypiPaths()) {}
  private get dir() {
    return join(this.paths.config, 'contexts');
  }
  async list(): Promise<Context[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const result: Context[] = [];
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      try {
        const raw = JSON.parse(await readFile(join(this.dir, name), 'utf8')) as {
          id: string;
          name: string;
          kind: string;
          vault_path?: string;
        };
        // Only memories this MyPi wrote; any other file here is left alone.
        if (raw.kind !== 'personal') continue;
        result.push({ id: raw.id, name: raw.name, vault: raw.vault_path ?? '' });
      } catch {
        /* skip unreadable context */
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }
  async activeId(): Promise<string | null> {
    try {
      return (await readFile(join(this.dir, 'active'), 'utf8')).trim() || null;
    } catch {
      return null;
    }
  }
  resolve(context: Context): ResolvedContext {
    return { ...context, dirs: contextDirs(this.paths, context.id), paths: this.paths };
  }
  /** The selected context, or null when none exists yet. */
  async current(name?: string): Promise<ResolvedContext | null> {
    const all = await this.list();
    const wanted = name ?? process.env.MYPI_CONTEXT;
    const active = await this.activeId();
    const context = wanted
      ? all.find((c) => c.name === wanted || c.id === wanted)
      : (all.find((c) => c.id === active) ?? (all.length === 1 ? all[0] : undefined));
    if (wanted && !context)
      throw new UserError(
        `No context named "${wanted}".`,
        `List them with \`${COMMAND} context\`.`,
      );
    if (!context) return null;
    return this.resolve(context);
  }
  /** The selected memory; the first time, "Personal" is created in ~/MyPi/Personal. */
  async require(name?: string): Promise<ResolvedContext> {
    const context = await this.current(name);
    if (context) return context;
    const created = (await this.setup()).context;
    process.stderr.write(`Created your memory in ${created.vault}.\n`);
    return created;
  }
  async use(name: string) {
    const context = (await this.list()).find((c) => c.name === name || c.id === name);
    if (!context) throw new UserError(`No context named "${name}".`);
    await writeFile(join(this.dir, 'active'), `${context.id}\n`, { mode: 0o600 });
    return context;
  }
  /** Create (or select) a personal context and its vault directory. */
  async setup(
    name = 'Personal',
    path?: string,
  ): Promise<{ context: ResolvedContext; created: boolean }> {
    const existing = (await this.list()).find((c) => c.name === name);
    if (existing) {
      await this.use(existing.id);
      return { context: this.resolve(existing), created: false };
    }
    const vault = resolve(path ?? join(process.env.HOME ?? homedir(), 'MyPi', name));
    await mkdir(vault, { recursive: true, mode: 0o700 });
    const context: Context = { id: randomUUID(), name, vault };
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeJsonAtomic(join(this.dir, `${context.id}.json`), {
      id: context.id,
      name,
      kind: 'personal',
      vault_path: vault,
    });
    await writeFile(join(this.dir, 'active'), `${context.id}\n`, { mode: 0o600 });
    const resolved = this.resolve(context);
    // The Pi folder is shared with plain `pi`; only MyPi's own folders are per context.
    for (const dir of [resolved.dirs.agent, resolved.dirs.sessions, resolved.dirs.state])
      await mkdir(dir, { recursive: true, mode: 0o700 });
    return { context: resolved, created: true };
  }
}
