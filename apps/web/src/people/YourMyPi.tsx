// Your MyPi (0.35, `#/you/agent`), in four parts: the page about you, what it does in each of your teams,
// what it may use and for whom, and what it did. The page is yours to edit from a browser you paired
// too. Who gets what is chosen at the computer only: elsewhere it is shown as text.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AnswerDone, MyPiTab, MyPiTeamView, MyPiView } from '@mypi/shared';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { href } from '../routes.js';
import { onEvent } from '../store.js';
import { withCode } from '../today/GetStarted.js';
import { CopyLine } from '../ui/Copy.js';
import { toast } from '../ui/Toast.js';
import { ago } from '../util.js';
import { andList } from '../sync.js';
import { lengthWords, LIMIT, TAKES } from './model.js';
import { Mark, Sure, SwitchText, UsedNote, UsedRow, Words } from './parts.js';
import { threadHref } from './People.js';
import { ProjectsPart } from './Rules.js';
import { getTyped, useTyped } from './typed.js';

const TABS: readonly [MyPiTab | undefined, string][] = [
  [undefined, 'About you'],
  ['team', 'In your team'],
  ['projects', 'Projects'],
  ['did', 'What it did'],
];
const PAGE_KEY = 'my-page';
/** What a paired browser reads in place of a choice that only the person at the computer makes. */
export function AtYourComputer({ command }: { command: string }) {
  return (
    <p className="notice small">
      Change this at your computer{host().computer ? ` (${host().computer})` : ''}:{' '}
      <code>{command}</code>
    </p>
  );
}

export interface PartProps {
  view: MyPiView;
  /** Show what was chosen at once, while it is being saved. Then it is read again, as it is kept. */
  choose: (view: MyPiView, saving: Promise<unknown>) => void;
  reload: () => void;
}
/** The page about you: its text in a box, a first draft on request, and Save. */
function AboutYou({ view, reload }: { view: MyPiView; reload: () => void }) {
  const saved = view.page?.text ?? '';
  const [typed, setText] = useTyped(PAGE_KEY);
  const text = typed?.text ?? saved;
  const [busy, setBusy] = useState<'save' | 'draft' | null>(null);
  const [error, setError] = useState('');
  /** A draft that came while something unsaved is in the box: it waits for a yes. */
  const [offered, setOffered] = useState<string | null>(null);
  const [isDraft, setIsDraft] = useState(false);
  const can = host().can('team/agent/page');
  const changed = typed !== null;
  const other = changed && typed.of !== undefined && typed.of !== (view.page?.at ?? 0);
  const edit = (next: string) =>
    setText(next === saved ? null : { text: next, of: typed?.of ?? view.page?.at ?? 0 });
  const save = async () => {
    setBusy('save');
    setError('');
    try {
      await api('team/agent/page', { text });
      // What was typed while it was being saved is not saved yet.
      if (getTyped(PAGE_KEY)?.text === text) setText(null);
      setIsDraft(false);
      toast(text.trim() ? "Saved. Teammates' answers can use it." : 'Saved. Your page is empty.');
      reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const put = (draft: string) => {
    const before = getTyped(PAGE_KEY);
    setText({ text: draft, of: view.page?.at ?? 0 });
    setIsDraft(true);
    setOffered(null);
    toast(
      'A draft is in the box. Nothing is saved yet.',
      before || saved ? { label: 'Undo', run: () => setText(before) } : undefined,
    );
  };
  const write = async () => {
    const at = getTyped(PAGE_KEY)?.text ?? null;
    setBusy('draft');
    setError('');
    try {
      const { text: draft } = await api<{ text: string }>('team/agent/draft');
      const now = getTyped(PAGE_KEY)?.text ?? null;
      // Yes was said for what stood there then, not for what was typed since.
      if (now !== null && now !== at) setOffered(draft);
      else put(draft);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const long = text.length > LIMIT.page;
  const teams = view.teams.map((t) => t.name);
  return (
    <section className="my-page" aria-label="About you">
      <p id="my-page-who">
        Teammates' answers can use this page. Leave out anything they should not learn.
      </p>
      {teams.length > 1 && (
        <p className="small muted">All your teams get the same page: {andList(teams)}.</p>
      )}
      <textarea
        aria-label="The page about you"
        rows={18}
        value={text}
        readOnly={!can}
        placeholder={'I own\n…\n\nNow\n…\n\nHow I answer\n…\n\nMy standards\n…\n\nBring to me\n…'}
        aria-describedby="my-page-who my-page-size"
        onChange={(e) => edit(e.target.value)}
      />
      {other && (
        <p className="notice warn small">
          Your page changed on another computer since you began.{' '}
          <button
            className="link small"
            onClick={() => {
              const mine = getTyped(PAGE_KEY);
              setText(null);
              toast('This is the newest page.', { label: 'Undo', run: () => setText(mine) });
            }}
          >
            Show that one
          </button>
        </p>
      )}
      {offered !== null && (
        <div className="notice small">
          Your draft is ready, and you wrote more meanwhile.{' '}
          <Sure
            loses
            label="Put it in the box"
            question="Replace what you wrote? It is not saved."
            yes="Replace"
            onYes={() => put(offered)}
          />
        </div>
      )}
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      <div className="my-page-row">
        {can && (
          <button
            className="primary"
            disabled={!changed || long || busy === 'save'}
            onClick={() => void save()}
          >
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        )}
        {host().can('team/agent/draft') &&
          (busy === 'draft' ? (
            <span className="small muted" role="status">
              Writing a draft from your notes, sessions and projects…
            </span>
          ) : changed && text.trim() ? (
            <Sure
              loses
              label="Write a first draft for me"
              question="Replace what you wrote? It is not saved."
              yes="Replace"
              onYes={() => void write()}
            />
          ) : (
            <button onClick={() => void write()}>Write a first draft for me</button>
          ))}
        <span id="my-page-size" className={long ? 'small warn-text' : 'small muted'}>
          {lengthWords(text.length, LIMIT.page)}
        </span>
        <span className="small muted my-page-state">
          {changed
            ? isDraft
              ? 'A draft: nothing uses it until you save'
              : 'Not saved yet'
            : view.page
              ? `Saved ${ago(view.page.at)}`
              : 'No page yet'}
        </span>
      </div>
      {!view.synced && <p className="small muted">Your page and rules stay on this computer.</p>}
    </section>
  );
}

/** What each tick means, under its name. */
const MEANS = {
  answers: 'From the notes your rules allow. Anything else comes to you.',
  code: 'Only for a draft that you read first.',
  work: 'Requests come to you. Nothing starts before you say yes.',
};
/** One team: the switch and its three ticks; as text where only the computer may change them. */
function TeamSwitch({
  team,
  change,
}: {
  team: MyPiTeamView;
  change: (body: Partial<MyPiTeamView> & { id: string }) => void;
}) {
  const can = host().can('team/agent/switch');
  if (!can) return <SwitchText team={team} />;
  return (
    <fieldset className="team-switch">
      <legend className="sr-only">{team.name}</legend>
      <label className="setting">
        <input
          type="checkbox"
          checked={team.on}
          onChange={(e) => change({ id: team.id, on: e.target.checked })}
        />
        <span>
          <strong>Let teammates in {team.name} ask your MyPi</strong>
          <span className="muted small">
            {team.on
              ? 'On. You see every question, and every answer it gives.'
              : 'Off. When on, it answers from notes you shared, takes requests for work, and brings you the rest.'}
          </span>
        </span>
      </label>
      {team.on && (
        <div className="team-ticks">
          {TAKES.map(([key, label]) => (
            <label key={key} className="setting">
              <input
                type="checkbox"
                checked={team[key]}
                onChange={(e) => change({ id: team.id, [key]: e.target.checked })}
              />
              <span>
                <strong>{label}</strong>
                <span className="muted small">{MEANS[key]}</span>
              </span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
/** The switches, then whether this computer can answer now, each thing it needs with what to do. */
function InYourTeam({ view, choose }: PartProps) {
  const [error, setError] = useState('');
  const change = (body: Partial<MyPiTeamView> & { id: string }) => {
    const { id: team, ...patch } = body;
    choose(
      { ...view, teams: view.teams.map((t) => (t.id === team ? { ...t, ...patch } : t)) },
      api('team/agent/switch', { team, ...patch }).then(
        () => setError(''),
        (e: unknown) => setError(errorText(e)),
      ),
    );
  };
  const { ready } = view;
  const wrong = ready?.lines.filter((line) => !line.ok) ?? [];
  return (
    <section className="my-teams">
      {!host().can('team/agent/switch') && <AtYourComputer command="mypi team agent on" />}
      {error && (
        <p className="notice error small" role="alert">
          {withCode(error)}
        </p>
      )}
      {view.teams.map((team) => (
        <TeamSwitch key={team.id} team={team} change={change} />
      ))}
      {ready && (
        <section className="my-ready" aria-labelledby="my-ready">
          <h2 id="my-ready">
            {wrong.length
              ? 'It cannot answer by itself now'
              : `Ready on ${host().computer ?? 'this computer'}`}
          </h2>
          <ul>
            {ready.lines.map((line) => (
              <li key={line.text} className={line.ok ? 'fine' : 'wrong'}>
                <span aria-hidden="true">{line.ok ? '✓' : '○'}</span>
                <span>
                  {withCode(line.text)}
                  {line.fix && <span className="ready-fix">{withCode(line.fix)}</span>}
                </span>
              </li>
            ))}
          </ul>
          {view.atLogin === false && host().can('team/agent/switch') && (
            <div className="my-login">
              <p className="small">
                It answers only while MyPi runs. To start MyPi when you log in, run this and say
                yes:
              </p>
              <CopyLine command="mypi team agent on" where="in a terminal" />
            </div>
          )}
        </section>
      )}
    </section>
  );
}

/** Each answer your MyPi sent by itself: who asked what, what it said, and what it came from. */
function WhatItDid() {
  const [answers, setAnswers] = useState<AnswerDone[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      void api<{ answers: AnswerDone[] }>('threads/answers').then(
        (r) => {
          setAnswers(r.answers);
          setError('');
        },
        (e: unknown) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    load();
    return onEvent((e) => (e.type === 'team.thread' || e.type === 'reset') && load());
  }, [load]);
  if (!answers) return <p className="muted">{error ? withCode(error) : 'Loading…'}</p>;
  if (!answers.length)
    return (
      <p className="empty">
        Nothing yet. Each answer it sends a teammate by itself is listed here, with what it used.
      </p>
    );
  return (
    <>
      {error && <p className="notice error small">{withCode(error)}</p>}
      <ul className="did">
        {answers.map((a) => {
          const cited = a.used?.filter((u) => u.kind === 'page' || u.cited) ?? null;
          return (
            <li key={a.message} className="card">
              <p className="small muted">
                <strong className="did-who">{a.asker.name} asked</strong> · {a.team.name} ·{' '}
                {ago(a.at)}
              </p>
              <p className="did-question">{a.question}</p>
              <div className="did-answer">
                <Mark name="" mypi />
                <p>
                  <Words text={a.answer} />
                </p>
              </div>
              <div className="did-used small">
                <span className="muted">It used</span>
                {cited ? (
                  <ul className="draft-used">
                    {cited.map((u) =>
                      u.kind === 'page' ? (
                        <UsedRow key="page" tag="your page">
                          The page about you
                        </UsedRow>
                      ) : (
                        <UsedNote key={`${u.kind}${u.id}`} source={u}>
                          {u.private && ' · opened by a rule of yours'}
                        </UsedNote>
                      ),
                    )}
                  </ul>
                ) : (
                  <p>Another of your computers answered this. What it used is listed there.</p>
                )}
              </div>
              <div className="actions">
                <a className="button" href={threadHref(a.thread)}>
                  Open thread
                </a>
                {host().can('threads/takeback') && (
                  <Sure
                    loses
                    label="Take back"
                    question={`Take this answer back? ${a.asker.name} will no longer see it, and the question comes to you.`}
                    onYes={() =>
                      api('threads/takeback', { id: a.thread, message: a.message }).then(
                        () => {
                          toast('Taken back. The question is on Today.');
                          load();
                        },
                        (e: unknown) => setError(errorText(e)),
                      )
                    }
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
/** "On in Acme · Off in Beta". */
function Switched({ teams }: { teams: MyPiTeamView[] }) {
  const on = teams.filter((t) => t.on).map((t) => t.name);
  const off = teams.filter((t) => !t.on).map((t) => t.name);
  return (
    <>
      {on.length > 0 && <span className="good">On in {andList(on)}</span>}
      {off.length > 0 && <span>Off in {andList(off)}</span>}
    </>
  );
}
export function YourMyPiPage({ tab }: { tab?: MyPiTab | undefined }) {
  const [view, setView] = useState<MyPiView | null>(null);
  const [error, setError] = useState('');
  // A choice stands until it is saved: what was read before that is older than what the page shows.
  const choices = useRef({ made: 0, unsaved: 0 });
  const load = useCallback(() => {
    const before = choices.current.made;
    if (choices.current.unsaved) return;
    void api<MyPiView>('team/agent').then(
      (v) => {
        if (choices.current.made !== before) return;
        setView(v);
        setError('');
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, []);
  const choose = (next: MyPiView, saving: Promise<unknown>) => {
    choices.current.made++;
    choices.current.unsaved++;
    setView(next);
    void saving.finally(() => {
      choices.current.unsaved--;
      load();
    });
  };
  useEffect(() => {
    load();
    return onEvent((e) => (e.type === 'team.changed' || e.type === 'reset') && load());
  }, [load]);
  const page = (body: ReactNode, sub?: ReactNode) => (
    <section className="people my-mypi">
      <header className="project-head">
        <div className="person-name">
          <Mark name="" mypi />
          <h1>Your MyPi</h1>
        </div>
        {sub}
      </header>
      {body}
    </section>
  );
  if (!view)
    return error ? (
      page(<p className="notice warn">{withCode(error)}</p>)
    ) : (
      <p className="muted">Loading…</p>
    );
  if (!view.teams.length)
    return page(
      <div className="empty">
        <p>Your MyPi answers your teammates. You are not in a team yet.</p>
        <p>
          <a href={href({ page: 'team' })}>Team</a> says how to start or join one.
        </p>
      </div>,
    );
  const on = view.teams.some((t) => t.on);
  return page(
    <>
      {/* The others go by what they had before. On the tab with "Ready on …" it is a line of that. */}
      {view.unsent && !(tab === 'team' && view.ready) && (
        <p className="notice warn small" role="status">
          {withCode(view.unsent.text)} {withCode(view.unsent.fix)}
        </p>
      )}
      {!tab && <AboutYou view={view} reload={load} />}
      {tab === 'team' && <InYourTeam view={view} choose={choose} reload={load} />}
      {tab === 'projects' && <ProjectsPart view={view} choose={choose} reload={load} />}
      {tab === 'did' && <WhatItDid />}
    </>,
    <>
      <p className="project-sub">
        <Switched teams={view.teams} />
        {!on && tab !== 'team' && <a href={href({ page: 'your-mypi', tab: 'team' })}>Turn it on</a>}
      </p>
      <nav className="tabs" aria-label="Your MyPi">
        {TABS.map(([name, label]) => (
          <a
            key={label}
            href={href({ page: 'your-mypi', ...(name && { tab: name }) })}
            aria-current={tab === name ? 'page' : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
    </>,
  );
}
