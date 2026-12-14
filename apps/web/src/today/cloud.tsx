// What syncs, on Today (0.20): the one-time "MyPi now syncs…" card, a card for each folder that
// asks before it links, and the line that says what syncs. Moved from Home as they were.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { host } from '../host.js';
import { onEvent } from '../store.js';
import { cloudFix, cloudLine, type CloudStatus } from '../sync.js';
import { CopyLine } from '../ui/Copy.js';
import { toast } from '../ui/Toast.js';

/** What syncs (0.20), read again when the sync changes something. */
export function useCloud() {
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const load = useCallback(
    () => void api<CloudStatus>('cloud/status').then(setCloud, () => {}),
    [],
  );
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'team.changed') return;
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load]);
  return { cloud, setCloud, load };
}
/** The one-time "MyPi now syncs…" card, and one card per folder that asks before it links. */
export function CloudCards({
  cloud,
  onDismiss,
  onAnswered,
}: {
  cloud: CloudStatus;
  onDismiss: () => void;
  onAnswered: () => void;
}) {
  const answer = async (folder: string, yes: boolean) => {
    try {
      const r = await api<{ name: string; linked: boolean }>(
        'cloud/link',
        yes ? { cwd: folder } : { cwd: folder, answer: 'no' },
      );
      toast(r.linked ? `Linked: this folder is ${r.name} now.` : `Kept apart from ${r.name}.`);
    } catch (error) {
      toast((error as Error).message);
    }
    onAnswered();
  };
  return (
    <>
      {cloud.notice && (
        <section className="card cloud-card" aria-label="What syncs now">
          <p>{cloud.notice}</p>
          <div className="actions">
            <button onClick={onDismiss}>Dismiss</button>
            <a className="small" href="#/settings">
              Choose what syncs
            </a>
          </div>
        </section>
      )}
      {(cloud.links ?? []).map((q) => (
        <section key={q.folder} className="card cloud-card" aria-label={`Link ${q.folder}`}>
          <p>
            Is <code>{q.folder}</code> the same as <strong>{q.name}</strong> from your other
            computer?
          </p>
          <p className="small muted">
            Yes brings its notes here. No keeps them apart, and MyPi does not ask again.
          </p>
          {host().can('cloud/link') ? (
            <div className="actions">
              <button className="primary" onClick={() => void answer(q.folder, true)}>
                Yes, the same
              </button>
              <button onClick={() => void answer(q.folder, false)}>No, keep apart</button>
            </div>
          ) : (
            <p className="small">
              Answer at the computer: <code>mypi cloud link</code> in that folder.
            </p>
          )}
        </section>
      ))}
    </>
  );
}
/** The cloud line, the command that fixes it, and the projects that do not sync. */
export function CloudLine({ cloud }: { cloud: CloudStatus }) {
  const fix = cloudFix(cloud);
  const cant = cloud.cantSync ?? [];
  const list = (
    <ul className="plain small">
      {cant.map((p) => (
        <li key={p.id}>
          <strong>{p.name}</strong>: {p.why}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="cloud-line">
      <p>
        {cloudLine(cloud)} <a href="#/settings">Choose what syncs</a>
      </p>
      {fix && <CopyLine command={fix} />}
      {cant.length > 0 &&
        (cant.length > 4 ? (
          <details>
            <summary className="small">Not syncing: {cant.length} projects</summary>
            {list}
          </details>
        ) : (
          <>
            <p className="small muted">Not syncing:</p>
            {list}
          </>
        ))}
    </div>
  );
}
