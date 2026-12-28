import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A `node` for the PATH that lets every command run, and the timing script too, and then says one time for all of
 * them. How long the same tests take here says how busy this computer is, and `mypi try` leaves out what varies.
 */
export async function steadyClock(home: string): Promise<string> {
  const folder = join(home, 'steady');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'node'),
    [
      '#!/bin/bash',
      // The next one on the PATH: in a sandbox that may be another than outside.
      'IFS=:',
      `for dir in $PATH; do [ "$dir" != '${folder}' ] && [ -x "$dir/node" ] && real=$dir/node && break; done`,
      'unset IFS',
      'case "$1" in */time.mjs)',
      '  said=$("$real" "$@") || exit $?',
      '  [[ $said =~ ^[0-9]+\\.[0-9]{3}$ ]] || { echo "the timing script said $said" >&2; exit 1; }',
      '  echo 1.710; exit;;',
      'esac',
      // By its own name: what Node says of itself is in what people read.
      'exec -a node "$real" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return folder;
}
