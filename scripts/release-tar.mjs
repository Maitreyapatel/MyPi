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
 * gid, user and group names, type, link target, the pax keys that came with it, and which of
 * `needles` its content or link target mentions.
 */
export async function tarEntries(archive, needles = []) {
  const entries = [];
  const wanted = needles.map((n) => Buffer.from(n));
  const longest = Math.max(1, ...wanted.map((n) => n.length));
  let header = Buffer.alloc(0);
  let skip = 0; // content bytes (with padding) still to pass
  let size = 0; // content bytes of the entry
  let keep = null; // a pax or long-name record, collected as it passes
  let current = null; // the file entry whose content is passing, and its last bytes
  let tail = Buffer.alloc(0);
  let pax = {};
  let longName = null;
  let longLink = null;
  const finish = () => {
    const body = Buffer.concat(keep.parts).subarray(0, keep.size);
    const kind = keep.kind;
    keep = null;
    if (kind === 'L') longName = text(body, 0, body.length);
    else if (kind === 'K') longLink = text(body, 0, body.length);
    else {
      // "LEN key=value\n" records.
      let at = 0;
      while (at < body.length) {
        const space = body.indexOf(32, at);
        const length = Number(body.toString('utf8', at, space));
        if (!length) break;
        const record = body.toString('utf8', space + 1, at + length - 1);
        const eq = record.indexOf('=');
        pax[record.slice(0, eq)] = record.slice(eq + 1);
        at += length;
      }
    }
  };
  const look = (entry, bytes) => {
    for (const [i, needle] of wanted.entries())
      if (bytes.includes(needle) && !entry.mentions.includes(needles[i]))
        entry.mentions.push(needles[i]);
  };
  for await (let chunk of createReadStream(archive).pipe(createGunzip())) {
    while (chunk.length) {
      if (skip > 0) {
        const n = Math.min(skip, chunk.length);
        const part = chunk.subarray(0, n);
        if (keep) keep.parts.push(part);
        else if (current && wanted.length) {
          const window = Buffer.concat([tail, part]);
          look(current, window);
          tail = window.subarray(Math.max(0, window.length - longest + 1));
        }
        skip -= n;
        chunk = chunk.subarray(n);
        if (skip === 0) {
          if (keep) finish();
          current = null;
          tail = Buffer.alloc(0);
        }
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
      size = octal(block, 124, 12);
      skip = Math.ceil(size / 512) * 512;
      // pax records (x, g) and GNU long names (L) and link targets (K) describe the next entry.
      if ('xgLK'.includes(type)) {
        if (type === 'x') pax = {};
        keep = { kind: type, parts: [], size };
        if (skip === 0) finish();
        continue;
      }
      const prefix = text(block, 345, 155);
      const entry = {
        name: longName ?? pax.path ?? (prefix ? `${prefix}/` : '') + text(block, 0, 100),
        type,
        uid: octal(block, 108, 8),
        gid: octal(block, 116, 8),
        uname: pax.uname ?? text(block, 265, 32),
        gname: pax.gname ?? text(block, 297, 32),
        link: longLink ?? pax.linkpath ?? text(block, 157, 100),
        pax: Object.keys(pax),
        mentions: [],
      };
      if (entry.link) look(entry, Buffer.from(entry.link));
      entries.push(entry);
      current = skip > 0 ? entry : null;
      longName = null;
      longLink = null;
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
    if (entry.mentions?.length)
      problems.push(`${entry.name}: mentions ${entry.mentions.join(', ')}`);
  }
  return problems;
}
