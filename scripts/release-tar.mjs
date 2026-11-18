// tar for release archives, the same on GNU tar (Linux) and bsdtar (macOS). Archives are
// public, so they carry no owner names or ids, no extended attributes, and no macOS ._ files.
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';

/** Which tar this is: 'gnu' or 'bsd'. */
export function tarFlavor(version = execFileSync('tar', ['--version'], { encoding: 'utf8' })) {
  if (/GNU tar/.test(version)) return 'gnu';
  if (/bsdtar|libarchive/.test(version)) return 'bsd';
  throw new Error(`Unknown tar: ${version.split('\n')[0]}`);
}
/** Arguments that pack `name` from `dir` into `archive`, owned by root (uid 0), with nothing extra. */
export function packArgs(flavor, archive, dir, name) {
  const clean =
    flavor === 'gnu'
      ? ['--owner=0', '--group=0', '--numeric-owner', '--sort=name']
      : [
          '--uid',
          '0',
          '--gid',
          '0',
          '--numeric-owner',
          '--no-xattrs',
          '--no-acls',
          '--no-fflags',
          '--no-mac-metadata',
        ];
  return [...clean, '-czf', archive, '-C', dir, name];
}
/** The environment for packing: macOS's tar would otherwise add a ._ file per extended attribute. */
export const packEnv = (env = process.env) => ({ ...env, COPYFILE_DISABLE: '1' });

const text = (block, start, length) => {
  const end = block.indexOf(0, start);
  return block.toString('utf8', start, end >= 0 && end < start + length ? end : start + length);
};
const octal = (block, start, length) => parseInt(text(block, start, length).trim() || '0', 8);
/**
 * Each entry of a .tar.gz, read as a stream (archives are hundreds of MB unpacked): its name, uid,
 * gid, user and group names, type, and the pax keys that came with it.
 */
export async function tarEntries(archive) {
  const entries = [];
  let header = Buffer.alloc(0);
  let skip = 0;
  let keep = null; // the content of a pax or long-name entry, collected as it passes
  let wanted = 0;
  let pax = {};
  let longName = null;
  const finish = () => {
    const kind = keep.kind;
    const body = Buffer.concat(keep.parts).subarray(0, wanted);
    keep = null;
    if (kind === 'L') longName = text(body, 0, body.length);
    else if (kind === 'K')
      return; // a long link target: nothing to check
    else {
      // "LEN key=value\n" records.
      let at = 0;
      while (at < body.length) {
        const space = body.indexOf(32, at);
        const size = Number(body.toString('utf8', at, space));
        if (!size) break;
        const record = body.toString('utf8', space + 1, at + size - 1);
        const eq = record.indexOf('=');
        pax[record.slice(0, eq)] = record.slice(eq + 1);
        at += size;
      }
    }
  };
  for await (let chunk of createReadStream(archive).pipe(createGunzip())) {
    while (chunk.length) {
      if (skip > 0) {
        const n = Math.min(skip, chunk.length);
        if (keep) keep.parts.push(chunk.subarray(0, n));
        skip -= n;
        chunk = chunk.subarray(n);
        if (skip === 0 && keep) finish();
        continue;
      }
      const n = Math.min(512 - header.length, chunk.length);
      header = Buffer.concat([header, chunk.subarray(0, n)]);
      chunk = chunk.subarray(n);
      if (header.length < 512) continue;
      const block = header;
      header = Buffer.alloc(0);
      if (block.every((b) => b === 0)) continue;
      const type = String.fromCharCode(block[156] || 48);
      const size = octal(block, 124, 12);
      skip = Math.ceil(size / 512) * 512;
      // pax records (x, g) and GNU long names (L) and link targets (K) describe the next entry.
      if ('xgLK'.includes(type)) {
        if (type !== 'g') pax = type === 'x' ? {} : pax;
        keep = { kind: type, parts: [] };
        wanted = size;
        if (skip === 0) finish();
        continue;
      }
      const prefix = text(block, 345, 155);
      const name = longName ?? pax.path ?? (prefix ? `${prefix}/` : '') + text(block, 0, 100);
      entries.push({
        name,
        type,
        uid: octal(block, 108, 8),
        gid: octal(block, 116, 8),
        uname: pax.uname ?? text(block, 265, 32),
        gname: pax.gname ?? text(block, 297, 32),
        pax: Object.keys(pax),
      });
      longName = null;
      pax = {};
    }
  }
  return entries;
}
/** What is wrong with an archive's entries for a public release (an empty list when nothing). */
export function tarProblems(entries) {
  const problems = [];
  for (const entry of entries) {
    const base = entry.name.replace(/\/$/, '').split('/').pop();
    if (entry.uid !== 0 || entry.gid !== 0)
      problems.push(`${entry.name}: owned by ${entry.uid}:${entry.gid}`);
    if (![entry.uname, entry.gname].every((owner) => ['', 'root', 'wheel'].includes(owner)))
      problems.push(`${entry.name}: names its owner (${entry.uname}/${entry.gname})`);
    if (entry.name !== 'mypi/' && entry.name !== 'mypi' && !entry.name.startsWith('mypi/'))
      problems.push(`${entry.name}: outside mypi/`);
    if (base.startsWith('._')) problems.push(`${entry.name}: a macOS ._ file`);
    if (entry.pax.some((key) => /xattr|ACL|fflags/i.test(key)))
      problems.push(`${entry.name}: carries extended attributes`);
  }
  return problems;
}
