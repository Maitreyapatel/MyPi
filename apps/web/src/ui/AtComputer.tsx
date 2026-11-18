import { host } from '../host.js';

/** Said where a setting can only be changed at the computer (the page is in the cloud). */
export function AtComputer({ what }: { what: string }) {
  return (
    <p className="notice small">
      {what} is set at {host().computer ?? 'the computer'} only: <code>mypi settings</code> there.
    </p>
  );
}
