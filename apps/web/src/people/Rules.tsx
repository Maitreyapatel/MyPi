// Your MyPi, Projects (0.35, STEP3 A1): who gets an answer from each project without you, and who gets
// more. A rule about one person shows all that it opens, in full, before the yes: a private note that is
// opened by a word nobody read would be the worst this page can do.
import { useEffect, useRef, useState } from 'react';
import type {
  AgentUse,
  MyPiAllowView,
  MyPiOpenNote,
  MyPiOpens,
  MyPiProjectView,
  MyPiTeamView,
} from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { andList } from '../sync.js';
import { withCode } from '../today/GetStarted.js';
import { toast } from '../ui/Toast.js';
import { allowWords, day, EVERYONE, opensWords, useOf, usesFor } from './model.js';
import { Sure } from './parts.js';
import { AtYourComputer, type PartProps } from './YourMyPi.js';

const can = (route: string) => host().can(route);
/** One project and who gets an answer from it, with what that means for it now. */
function ProjectUse({
  project: p,
  own,
  still,
  onUse,
}: {
  project: MyPiProjectView;
  /** It is in your private workspace. */
  own: boolean;
  /** People who get more from it by a rule, also when it asks you first. */
  still: string[];
  onUse: (use: AgentUse) => void;
}) {
  const now = useOf(p.use);
  const means = (
    <span className="muted small">
      {now.means}
      {p.use === 'ask' &&
        still.length > 0 &&
        ` ${andList(still)} ${still.length === 1 ? 'gets' : 'get'} more, by a rule below.`}
    </span>
  );
  if (!can('team/agent/use'))
    return (
      <div className="setting">
        <span>
          <strong>{p.name}</strong>
          {means}
        </span>
        <span className="use-text">{now.label}</span>
      </div>
    );
  return (
    <label className="setting">
      <span>
        <strong>{p.name}</strong>
        {means}
      </span>
      <select
        aria-label={`Who gets an answer from ${p.name}`}
        value={p.use}
        onChange={(e) => onUse(e.target.value as AgentUse)}
      >
        {usesFor(own).map((u) => (
          <option key={u.use} value={u.use}>
            {u.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface AllowAnswer {
  rule: MyPiAllowView;
  opens: MyPiOpens;
  use: AgentUse;
  team: string;
  on: boolean;
}
const Notes = ({ notes }: { notes: MyPiOpenNote[] }) => (
  <ul>
    {notes.map((n) => (
      <li key={n.id}>
        <span className="opens-text">{n.text}</span>
        <span className="small muted">{day(n.created)}</span>
      </li>
    ))}
  </ul>
);
/**
 * Everything a rule opens, to read before the yes: each note and summary in full, in a box that
 * scrolls. Under it, what no list can show: what is added later, and what stays closed.
 */
function Opens({
  look,
  onYes,
  onBack,
  busy,
}: {
  look: AllowAnswer;
  onYes: () => void;
  onBack: () => void;
  busy: boolean;
}) {
  const { rule, opens, use, team, on } = look;
  const who = rule.person === EVERYONE ? `everyone in ${rule.projectName}` : rule.name;
  const head = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** How many are still below the box's edge: a list that ends at a line's end must not look whole. */
  const [below, setBelow] = useState(0);
  useEffect(() => {
    head.current?.focus();
    const box = list.current;
    if (!box) return;
    const look = () => {
      const edge = box.getBoundingClientRect().bottom - 8;
      setBelow(
        [...box.querySelectorAll('li')].filter((li) => li.getBoundingClientRect().bottom > edge)
          .length,
      );
    };
    look();
    box.addEventListener('scroll', look);
    const size = new ResizeObserver(look);
    size.observe(box);
    return () => {
      box.removeEventListener('scroll', look);
      size.disconnect();
    };
  }, []);
  const counted = opensWords(opens);
  const shared = `${opens.shared === 1 ? 'the note' : `the ${opens.shared} notes`} you shared in ${rule.projectName}`;
  const more = [
    opens.shared > 0 &&
      (counted
        ? `Also opened: ${shared}, which its people have already.`
        : "The project's people have those already. Nothing private is opened now."),
    rule.notes && 'Later: what you add there is opened too, without asking you again.',
    opens.personal > 0 &&
      `Not opened: ${opens.personal === 1 ? '1 private note that looks' : `${opens.personal} private notes that look`} personal. Go back and tick “Notes about me” to open ${opens.personal === 1 ? 'it' : 'them'}.`,
    !rule.about && 'Not opened: notes about you.',
    use === 'ask' && `For everyone else, ${rule.projectName} still asks you first.`,
    !on && `Your MyPi is off in ${team}, so nothing goes yet.`,
  ].filter((line): line is string => !!line);
  return (
    <section className="opens" aria-labelledby="opens-head">
      <h3 id="opens-head" ref={head} tabIndex={-1}>
        {counted
          ? `Without asking you, ${who} would get answers from all of this`
          : opens.shared > 0
            ? `Without asking you, ${who} would get answers from ${shared}`
            : `Nothing to open to ${who} yet`}
      </h3>
      {counted && (
        <>
          <p className="opens-count">{counted}</p>
          <div
            className="opens-list"
            ref={list}
            tabIndex={0}
            role="region"
            aria-label="All that it opens"
          >
            {opens.notes.length > 0 && (
              <>
                <h4>
                  Private notes of {rule.projectName} ({opens.notes.length})
                </h4>
                <Notes notes={opens.notes} />
              </>
            )}
            {opens.summaries.length > 0 && (
              <>
                <h4>
                  Session summaries of {rule.projectName} ({opens.summaries.length})
                </h4>
                <ul>
                  {opens.summaries.map((s) => (
                    <li key={s.id}>
                      {s.goal && <strong>{s.goal}</strong>}
                      <span className="opens-text">{s.summary}</span>
                      {[
                        ['Decided', s.decisions],
                        ['Open', s.openThreads],
                        ['Next', s.nextStep ? [s.nextStep] : []],
                      ].map(
                        ([label, lines]) =>
                          lines!.length > 0 && (
                            <span key={String(label)} className="small">
                              {String(label)}: {(lines as string[]).join('; ')}
                            </span>
                          ),
                      )}
                      {s.at && <span className="small muted">{day(s.at)}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {opens.about.length > 0 && (
              <>
                <h4>Notes about you ({opens.about.length})</h4>
                <Notes notes={opens.about} />
              </>
            )}
          </div>
          {below > 0 && (
            <button
              type="button"
              className="link small opens-below"
              onClick={() =>
                list.current?.scrollBy({ top: list.current.clientHeight - 60, behavior: 'smooth' })
              }
            >
              {below} more below ↓
            </button>
          )}
        </>
      )}
      <ul className="opens-more small">
        {more.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="actions">
        <button className="primary" disabled={busy} onClick={onYes}>
          {busy
            ? 'Opening…'
            : `Open ${counted ? 'all this' : opens.shared > 0 ? 'them' : 'it'} to ${who}`}
        </button>
        <button disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </section>
  );
}
/** Choose who gets more, from which project, and what; then read what that opens; then say yes. */
function AddMore({
  team,
  own,
  onDone,
}: {
  team: MyPiTeamView;
  own: MyPiProjectView[];
  onDone: () => void;
}) {
  const [person, setPerson] = useState('');
  const [project, setProject] = useState('');
  const [notes, setNotes] = useState(true);
  const [about, setAbout] = useState(false);
  const [look, setLook] = useState<AllowAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);
  const body = { team: team.id, person, project, notes, about };
  const call = async (preview: boolean) => {
    setBusy(true);
    setError('');
    try {
      const answer = await api<AllowAnswer>('team/agent/allow', {
        ...body,
        ...(preview && { preview }),
      });
      if (preview) return setLook(answer);
      toast(`${answer.rule.name} gets more from ${answer.rule.projectName} now.`);
      onDone();
    } catch (e) {
      setError(errorText(e));
      setLook(null);
    } finally {
      setBusy(false);
    }
  };
  if (look)
    return (
      <Opens look={look} busy={busy} onYes={() => void call(false)} onBack={() => setLook(null)} />
    );
  // "Everyone in it" is nobody but you in your private workspace.
  const places = [...team.projects, ...(person === EVERYONE ? [] : own)];
  return (
    <form
      className="card add-more"
      onSubmit={(e) => {
        e.preventDefault();
        void call(true);
      }}
    >
      <div className="add-more-row">
        <label>
          <span className="small muted">Who</span>
          <select ref={first} value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Choose a person…</option>
            {team.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value={EVERYONE}>Everyone in the project</option>
          </select>
        </label>
        <label>
          <span className="small muted">Project</span>
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Choose a project…</option>
            {places.map((p) => (
              <option key={p.key} value={p.key} disabled={p.use === 'never'}>
                {p.name}
                {p.use === 'never' ? ' (set to Never)' : own.includes(p) ? ' (private)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="tick">
        <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
        <span>My private notes and session summaries of that project</span>
      </label>
      <label className="tick">
        <input type="checkbox" checked={about} onChange={(e) => setAbout(e.target.checked)} />
        <span>Notes about me</span>
      </label>
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      <div className="actions">
        <button className="primary" disabled={busy || !person || !project || (!notes && !about)}>
          {busy ? 'Reading…' : 'Show what this opens'}
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <span className="small muted">Nothing is opened yet.</span>
      </div>
    </form>
  );
}
/** The rules about one person in a team, each with a way to take it away, and one to add another. */
function WhoGetsMore({
  team,
  own,
  reload,
}: {
  team: MyPiTeamView;
  own: MyPiProjectView[];
  reload: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const add = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!adding && back.current) add.current?.focus();
    back.current = adding;
  }, [adding]);
  return (
    <div className="more-rules">
      {team.allow.length > 0 && (
        <ul className="allow-rows">
          {team.allow.map((r) => (
            <li key={`${r.person} ${r.project}`}>
              <span>
                <strong>{r.name}</strong>, from <strong>{r.projectName}</strong>: {allowWords(r)}
                {!r.holds && <span className="muted">. It opens nothing now.</span>}
              </span>
              {can('team/agent/disallow') && (
                <Sure
                  label="Take away"
                  question={`Take this away from ${r.name}?`}
                  onYes={() =>
                    api('team/agent/disallow', {
                      team: team.id,
                      person: r.person,
                      project: r.project,
                    }).then(
                      () => {
                        toast(`${r.name} no longer gets more from ${r.projectName}.`);
                        reload();
                      },
                      (e: unknown) => setError(errorText(e)),
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!team.allow.length && !adding && <p className="muted">Nobody gets more.</p>}
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      {can('team/agent/allow') &&
        (adding ? (
          <AddMore
            team={team}
            own={own}
            onDone={() => {
              setAdding(false);
              reload();
            }}
          />
        ) : (
          <button ref={add} onClick={() => setAdding(true)}>
            Let someone get more
          </button>
        ))}
    </div>
  );
}
export function ProjectsPart({ view, show, reload }: PartProps) {
  const [error, setError] = useState('');
  const several = view.teams.length > 1;
  const use = (p: MyPiProjectView, next: AgentUse) => {
    const chosen = (list: MyPiProjectView[]) =>
      list.map((one) => (one.key === p.key ? { ...one, use: next } : one));
    // As chosen, at once; then as it is kept.
    show({
      ...view,
      teams: view.teams.map((t) => ({ ...t, projects: chosen(t.projects) })),
      own: chosen(view.own),
    });
    void api('team/agent/use', { project: p.key, use: next })
      .then(
        () => {
          setError('');
          toast(`${p.name}: ${useOf(next).label}.`);
        },
        (e: unknown) => setError(errorText(e)),
      )
      .finally(reload);
  };
  const row = (own: boolean, rules: MyPiAllowView[]) => (p: MyPiProjectView) => (
    <ProjectUse
      key={p.key}
      project={p}
      own={own}
      still={rules.filter((r) => r.project === p.key && r.holds).map((r) => r.name)}
      onUse={(next) => use(p, next)}
    />
  );
  return (
    <section className="my-projects">
      {!can('team/agent/use') && <AtYourComputer command="mypi team agent use PROJECT ask" />}
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      <section className="my-part" aria-labelledby="my-uses">
        <h2 id="my-uses">Who gets an answer without you</h2>
        {view.teams.map((team) => (
          <div key={team.id} className="my-uses">
            {(several || view.own.length > 0) && <h3>{team.name}</h3>}
            {team.projects.length ? (
              team.projects.map(row(false, team.allow))
            ) : (
              <p className="muted">
                This team has no project on this computer. <code>mypi team share</code> shares one.
              </p>
            )}
          </div>
        ))}
        {view.own.length > 0 && (
          <div className="my-uses">
            <h3>Your private workspace</h3>
            {view.own.map(
              row(
                true,
                view.teams.flatMap((t) => t.allow),
              ),
            )}
          </div>
        )}
      </section>
      {view.teams.map((team) => (
        <section key={team.id} className="my-part" aria-label={`Who gets more in ${team.name}`}>
          <h2>Who gets more{several && ` in ${team.name}`}</h2>
          <p className="muted small">
            An exception for one person: answers from your private notes, too.
          </p>
          <WhoGetsMore team={team} own={view.own} reload={reload} />
        </section>
      ))}
    </section>
  );
}
