// What was tried in a project (0.30, ADR 0009): its findings, dead ends first, then the changes
// that were kept, each with its attempts. Everything comes as props (no host, no store, no
// routes), so MyPi Cloud can draw the same list from the records it keeps.
import {
  triedComparedWith,
  type SessionAgent,
  type TriedFinding,
  type TriedRow,
} from '@mypi/shared';
import { AGENT_NAME } from '../sessions/agents.js';
import { ago, fmt } from '../util.js';
import { attemptResult, WordBadge } from '../words.js';

/** A finding shows this many of its attempts, newest first. */
const SHOWN = 3;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Who ran an attempt, where it was not this computer: you on another one, or a teammate. */
export function whoRanIt(row: Pick<TriedRow, 'origin' | 'by'>): string | null {
  if (!row.origin) return null;
  if (row.by?.mine) return 'on your other computer';
  return `by ${row.by?.name ?? 'a teammate'}`;
}
/** Whether an attempt is yours: from this computer, or another of yours. */
export const triedByYou = (row: Pick<TriedRow, 'origin' | 'by'>) => !row.origin || !!row.by?.mine;
/**
 * The findings with only the attempts `keep` keeps, and their counts again: a finding whose
 * kept attempts are all left out is a dead end among the rest.
 */
export function narrowTried(
  findings: TriedFinding[],
  keep: (row: TriedRow) => boolean,
): TriedFinding[] {
  return findings.flatMap((f) => {
    const rows = f.rows.filter(keep);
    if (!rows.length) return [];
    const kept = rows.filter((r) => r.result === 'kept').length;
    const gains = rows.map((r) => r.gain).filter((g): g is number => g !== null);
    return [
      {
        ...f,
        rows,
        kept,
        bestGain: gains.length ? Math.max(...gains) : null,
        deadEnd: kept === 0 && rows.some((r) => r.measured !== null),
        at: rows[0]!.at,
      },
    ];
  });
}
/**
 * What an attempt expected and measured, against the version it was built on (as its result word
 * is), or the run's baseline when the record has no gain.
 */
function numbers(row: TriedRow): string {
  const against = triedComparedWith(row);
  const fromGain = row.gain !== null && row.measured !== null && row.direction !== null;
  const parts = [
    ...(row.expected !== null ? [`expected ${fmt(row.expected)}`] : []),
    row.measured !== null ? `measured ${fmt(row.measured)}` : 'not measured',
    ...(against !== null ? [`${fromGain ? 'against' : 'baseline'} ${fmt(against)}`] : []),
  ];
  return `${row.metric ? `${row.metric}: ` : ''}${parts.join(', ')}`;
}
function Attempt({
  row,
  cause,
  runHref,
}: {
  row: TriedRow;
  cause: string;
  runHref?: ((row: TriedRow) => string | undefined) | undefined;
}) {
  const run = runHref?.(row);
  const name = `${row.runName ?? 'A run'} #${row.n}`;
  const agent = row.agent && AGENT_NAME[row.agent as SessionAgent];
  return (
    <li>
      <WordBadge
        word={attemptResult({ status: row.result, decision: { gain: row.gain } }, row.direction)}
      />
      <span className="tried-what">
        {row.change !== cause && <span className="tried-change">{row.change}</span>}
        <span className="small">{numbers(row)}</span>
        <span className="small muted">
          {run ? <a href={run}>{name}</a> : name}
          {[whoRanIt(row), agent, ago(row.at)]
            .filter(Boolean)
            .map((part) => ` · ${part}`)
            .join('')}
        </span>
      </span>
    </li>
  );
}
function Finding({
  finding: f,
  runHref,
}: {
  finding: TriedFinding;
  runHref?: ((row: TriedRow) => string | undefined) | undefined;
}) {
  const more = f.rows.length - SHOWN;
  return (
    <li className={`finding${f.deadEnd ? ' dead-end' : f.kept ? ' kept' : ''}`}>
      <p className="finding-cause">
        <strong>{f.cause}</strong>{' '}
        <span className="small muted">
          {plural(f.rows.length, 'attempt')}
          {f.kept ? ` · ${f.kept} kept` : ''}
        </span>
      </p>
      <ul className="tried-rows">
        {f.rows.slice(0, SHOWN).map((row) => (
          <Attempt
            key={`${row.origin}:${row.task}:${row.n}`}
            row={row}
            cause={f.cause}
            runHref={runHref}
          />
        ))}
      </ul>
      {more > 0 && <p className="small muted">And {plural(more, 'earlier attempt')}.</p>}
    </li>
  );
}
/**
 * A project's findings: dead ends, then kept changes, then what broke before it was measured, each
 * newest first. `runHref` links an attempt to its run where that run can open. `heading` is the
 * level of each part's title: h3 where the list sits under a section of its own (a run's page).
 */
export function TriedList({
  findings,
  runHref,
  heading: Heading = 'h2',
}: {
  findings: TriedFinding[];
  runHref?: (row: TriedRow) => string | undefined;
  heading?: 'h2' | 'h3';
}) {
  const parts: [string, string, TriedFinding[]][] = [
    ['dead-ends', 'Dead ends', findings.filter((f) => f.deadEnd)],
    ['kept', 'Kept changes', findings.filter((f) => !f.deadEnd && f.kept > 0)],
    ['unmeasured', 'Not measured', findings.filter((f) => !f.deadEnd && !f.kept)],
  ];
  for (const [, , list] of parts) list.sort((a, b) => b.at - a.at);
  return (
    <div className="tried-list">
      {parts
        .filter(([, , list]) => list.length)
        .map(([id, title, list]) => (
          <section key={id} className="tried-part" aria-labelledby={`tried-${id}`}>
            <Heading id={`tried-${id}`}>
              {title} <span className="count">{list.length}</span>
            </Heading>
            <ul className="findings-tried">
              {list.map((f, i) => (
                <Finding key={`${i}:${f.cause}`} finding={f} runHref={runHref} />
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}
