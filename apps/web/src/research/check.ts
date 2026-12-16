// The setup check before a run starts (0.29): what `research/check` answers, as the new-run form
// shows it, and when the form may start. MyPi runs the spec's setup and metric once in a copy of
// the repository, the way the run will. Pure, with no host and no store.

/** One problem the check found: what failed, what to change, and what the command printed. */
export interface CheckProblem {
  message: string;
  fix: string;
  tail: string;
}
/** Something the check noticed that does not stop a run. */
export interface CheckNote {
  severity: string;
  text: string;
}
/** What `research/check` answers. `details` has each problem and note in its parts (0.29). */
export interface CheckReply {
  ok: boolean;
  line: string;
  problems: string[];
  notes: string[];
  details?: { problems: CheckProblem[]; notes: CheckNote[] };
}
/** A check of one spec: what was checked, and how far it got. */
export interface SetupCheck {
  repo: string;
  name: string;
  text: string;
  started: number;
  /** `error`: the check itself could not run (the folder, the spec, or the computer said no). */
  state: 'running' | 'passed' | 'failed' | 'error';
  /** One line for the person: "Checked: setup 41 s, metric 12 (9 s), check passed." */
  line: string;
  problems: CheckProblem[];
  notes: CheckNote[];
  error: string;
}
/** A check that just began. */
export const beginCheck = (repo: string, name: string, text: string, now: number): SetupCheck => ({
  repo,
  name,
  text,
  started: now,
  state: 'running',
  line: '',
  problems: [],
  notes: [],
  error: '',
});
/** The check with its answer. Without `details` each problem is one text, as an agent reads it. */
export function endCheck(check: SetupCheck, reply: CheckReply): SetupCheck {
  return {
    ...check,
    state: reply.ok ? 'passed' : 'failed',
    line: reply.line,
    problems:
      reply.details?.problems ?? reply.problems.map((message) => ({ message, fix: '', tail: '' })),
    notes: reply.details?.notes ?? reply.notes.map((text) => ({ severity: 'low', text })),
  };
}
/** Whether a check is of exactly this spec: a change to the text or the name asks for a new one. */
export const checkOf = (
  check: SetupCheck | null,
  repo: string | null,
  name: string,
  text: string,
): SetupCheck | null =>
  check && check.repo === repo && check.name === name && check.text === text ? check : null;
/**
 * Whether Start may be pressed. The spec must read. Where the computer offers the check, it must
 * have passed, or the person chose to start anyway.
 */
export function mayStart(form: {
  /** The spec reads without an error. */
  reads: boolean;
  /** This computer offers the check to this browser. */
  checks: boolean;
  check: SetupCheck | null;
  anyway: boolean;
}): boolean {
  if (!form.reads) return false;
  return !form.checks || form.check?.state === 'passed' || form.anyway;
}
