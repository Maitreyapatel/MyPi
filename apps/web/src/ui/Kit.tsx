// What the app is built from, on one page (#/kit; no menu leads here): the shared classes of
// theme/components.css and the pieces in ui/, to look over in both themes and at any width.
// Every value is made up, and nothing here reads or changes the person's data.
import { useState } from 'react';
import type { ChartSpec } from '@mypi/shared';
import { Chart, DataTable } from './Chart.js';
import { CopyButton, CopyLine } from './Copy.js';
import { Logo } from './Logo.js';
import { ThemeChoice } from './ThemeChoice.js';
import { toast } from './Toast.js';
import { attemptResult, RESULT_WORDS, runState, WordBadge } from '../words.js';

const MODES = ['Ask', 'Auto', 'Full auto'];
const TABS = ['Overview', 'Agents', 'Report'];
/** Attempts of a run where lower is better, one for each result. */
const ATTEMPTS = [
  { n: 4, status: 'timeout', metric: null, delta: null, hypothesis: 'Parse the rows in parallel' },
  { n: 3, status: 'kept', metric: 500, delta: -320, hypothesis: 'Read the file once' },
  { n: 2, status: 'discarded', metric: 905, delta: 85, hypothesis: 'Cache the parsed rows' },
  { n: 1, status: 'discarded', metric: 818, delta: -2, hypothesis: 'Skip the empty lines' },
].map((attempt) => ({ ...attempt, word: attemptResult(attempt, 'minimize') }));
const DIFF = ['@@ -1 +1 @@', '-{"iterations": 1000}', '+{"iterations": 500}'];
/** Bars: one value per label, in the labels' order. */
const each = (values: number[]): [number, number][] => values.map((v, i) => [i, v]);
const LINE: ChartSpec = {
  kind: 'line',
  title: 'Score by attempt (lower is better)',
  x: 'attempt',
  y: 'score',
  series: [
    {
      name: 'best so far',
      style: 'step',
      points: [
        [0, 1000],
        [1, 1000],
        [2, 820],
        [3, 820],
        [4, 640],
        [5, 640],
        [6, 500],
      ],
    },
    {
      name: 'each attempt',
      points: [
        [1, 1040],
        [2, 820],
        [3, 905],
        [4, 640],
        [5, 700],
        [6, 500],
      ],
    },
  ],
  band: { lo: 960, hi: 1040, label: 'baseline ± noise' },
};
const BARS: ChartSpec = {
  kind: 'bar',
  title: 'Sessions a day',
  x: 'day',
  y: 'sessions',
  labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  series: [
    { name: 'Pi', points: each([3, 5, 4, 6, 2]) },
    { name: 'Claude Code', points: each([2, 1, 3, 2, 4]) },
    { name: 'Codex', points: each([1, 2, 1, 3, 1]) },
  ],
};
const SIDEWAYS: ChartSpec = {
  kind: 'bar',
  title: 'Seconds by step',
  x: 'step',
  y: 'seconds',
  labels: ['Read the files', 'Build', 'Run the tests', 'Write the report'],
  series: [{ name: 'seconds', points: each([1.2, 8.4, 21.5, 0.6]) }],
};

export function KitPage() {
  const [mode, setMode] = useState('Ask');
  const [tab, setTab] = useState('Overview');
  const [pressed, setPressed] = useState(true);
  const [filter, setFilter] = useState('all');
  return (
    <section className="kit">
      <div className="page-head">
        <span className="eyebrow">The app&apos;s own pieces</span>
        <h1>Kit</h1>
        <p className="muted">
          Every shared piece once, with made-up values. Look it over in Light and in Dark.
        </p>
      </div>

      <h2>Buttons</h2>
      <div className="row">
        <button>Plain</button>
        <button className="primary">Primary</button>
        <button className="danger">Danger</button>
        <button className="link">Link</button>
        <button className="icon-btn" aria-label="Menu">
          ☰
        </button>
        <button className="small">Small</button>
        <button disabled>Off</button>
        <button aria-pressed={pressed} onClick={() => setPressed(!pressed)}>
          Lead {pressed ? 'on' : 'off'}
        </button>
        <a className="button" href="#/kit">
          A link as a button
        </a>
        <a className="button primary" href="#/kit">
          A main link
        </a>
      </div>
      <div className="row">
        <div className="segmented" role="radiogroup" aria-label="Mode">
          {MODES.map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
        </div>
        <span className="muted small">Segmented: one choice of a few.</span>
      </div>

      <h2>Inputs</h2>
      <div className="row">
        <input type="text" placeholder="Text" aria-label="Text" />
        <input type="search" placeholder="Search your notes…" aria-label="Search" />
        <select aria-label="Choice" defaultValue="two">
          <option value="one">One</option>
          <option value="two">Two</option>
        </select>
        <label className="small">
          <input type="checkbox" defaultChecked /> A checkbox
        </label>
        <label className="small">
          <input type="radio" name="kit-radio" defaultChecked /> One
        </label>
        <label className="small">
          <input type="radio" name="kit-radio" /> Other
        </label>
      </div>
      <textarea rows={2} placeholder="A longer answer…" aria-label="Longer text" />

      <h2>Tabs</h2>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t}
            {t === 'Agents' && <span className="count">3</span>}
          </button>
        ))}
      </div>

      <h2>Badges, chips and counts</h2>
      <p className="row">
        <span className="badge">plain</span>
        <span className="badge preference">preference</span>
        <span className="badge convention">convention</span>
        <span className="badge decision">decision</span>
        <span className="badge lesson">lesson</span>
        <span className="badge pinned">pinned</span>
        <span className="badge team">from a teammate</span>
        <span className="badge via">via Codex</span>
        <span className="badge warn">not shared: has a secret</span>
        <span className="badge verdict confirmed">confirmed</span>
        <span className="badge verdict not-confirmed">not confirmed</span>
        <span className="badge verdict worse">worse</span>
      </p>
      <p className="row">
        <span className="muted small">A run or a session:</span>
        <WordBadge word={runState({ state: 'running' })} />
        <WordBadge word={runState({ state: 'running', openQuestions: 1 })} />
        <WordBadge word={runState({ state: 'done' })} />
        <WordBadge word={runState({ state: 'stopped', stopReason: 'stopped by you' })} />
        <WordBadge word={runState({ state: 'failed', error: 'The metric printed no number.' })} />
        <span className="muted small">(the last one failed)</span>
      </p>
      <p className="row">
        <span className="muted small">An attempt:</span>
        {RESULT_WORDS.map((label) => {
          const attempt = ATTEMPTS.find((a) => a.word.label === label);
          return attempt && <WordBadge key={label} word={attempt.word} />;
        })}
      </p>
      <p className="row">
        <span className="chip">2 queued</span>
        <span className="chip warn">reconnecting…</span>
        <a className="cite" href="#/kit">
          m:12
        </a>
        <span className="warn-text small">needs you</span>
        <span className="good small">better</span>
        <span className="muted small">muted</span>
        <kbd>Ctrl K</kbd>
        <code>code</code>
      </p>
      <p>
        Unsorted <span className="count">7</span> · Questions <span className="count warn">2</span>
      </p>

      <h2>Cards and the raised sheet</h2>
      <ul className="cards">
        <li>
          <a className="card" href="#/kit">
            <span className="row spread">
              <strong>A card that opens something</strong>
              <span className="badge">label</span>
            </span>
            <span className="muted small">Its second line, in the muted colour.</span>
          </a>
        </li>
        <li className="card">
          <strong>A card that stays</strong>
          <span className="small">It holds a few lines and one quiet action.</span>
          <button className="link small">Write it now</button>
        </li>
        <li className="card kept">
          <strong>A card that is marked</strong>
          <span className="small">The one you came for, or the one that was kept.</span>
        </li>
      </ul>
      <article className="paper">
        <div className="markdown">
          <h2>A sheet to read</h2>
          <p>
            Guides and summaries sit on a raised sheet. A sheet holds running text with{' '}
            <a href="#/kit">a link</a>, <code>code</code> and a block:
          </p>
          <pre>
            <code>mypi research status loader --follow</code>
          </pre>
        </div>
      </article>

      <h2>A note</h2>
      <ul className="notes">
        <li>
          <article className="note pinned">
            <div className="note-meta">
              <span className="badge convention">convention</span>
              <span>used 4×</span>
              <span>· 2d ago</span>
              <span className="badge pinned">pinned</span>
              <a className="id" href="#/kit">
                #12
              </a>
            </div>
            <p className="note-text">Run the tests with pnpm test before every commit.</p>
            <p className="quote">“always run the tests first”</p>
            <div className="actions">
              <button>Correct</button>
              <button>Unpin</button>
              <button>Not useful</button>
              <button className="danger">Forget</button>
            </div>
          </article>
        </li>
        <li>
          <article className="note retired">
            <div className="note-meta">
              <span className="badge lesson">lesson</span>
              <span>used 0×</span>
              <span className="badge retired">retired</span>
              <a className="id" href="#/kit">
                #9
              </a>
            </div>
            <p className="note-text">A note that was retired fades.</p>
          </article>
        </li>
      </ul>

      <h2>Notices and a toast</h2>
      <p className="notice">Something to know. It changes nothing.</p>
      <p className="notice warn">Something to look at soon.</p>
      <p className="notice error">Something failed. This says why and what to do.</p>
      <div className="row">
        <button onClick={() => toast('Saved.')}>Show a toast</button>
        <button
          onClick={() =>
            toast('Forgotten.', { label: 'Undo', run: () => toast('Undid 1 change.') })
          }
        >
          Show a toast with Undo
        </button>
      </div>

      <h2>Progress and figures</h2>
      <span className="progress" aria-hidden>
        <span style={{ width: '40%' }} />
      </span>
      <dl className="stat-tiles">
        <div>
          <dt>Started at</dt>
          <dd>1000</dd>
          <dd className="detail">score · noise ±4 over 5 runs</dd>
        </div>
        <div>
          <dt>Best kept</dt>
          <dd>500</dd>
          <dd className="detail">-50.0% · measured 3 times</dd>
        </div>
        <div>
          <dt>Attempts</dt>
          <dd>6</dd>
          <dd className="detail">of 15 · 3 kept · 1 running</dd>
        </div>
        <div>
          <dt>Budget</dt>
          <dd>2 h 10 min</dd>
          <dd className="detail">of 6 h · $3.40 of $10</dd>
        </div>
      </dl>

      <h2>A table</h2>
      <div className="row filters">
        {['all', ...RESULT_WORDS].map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
        <span className="muted small">{ATTEMPTS.length} total</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Result</th>
              <th>score</th>
              <th>Change</th>
              <th>Hypothesis</th>
            </tr>
          </thead>
          <tbody>
            {ATTEMPTS.filter((a) => filter === 'all' || a.word.label === filter).map((a) => (
              <tr key={a.n} className={a.status}>
                <td>{a.n}</td>
                <td>
                  <WordBadge word={a.word} />
                </td>
                <td>{a.metric ?? '—'}</td>
                <td>{a.delta === null ? '' : `${a.delta > 0 ? '+' : ''}${a.delta}`}</td>
                <td>
                  {a.hypothesis}
                  {a.status === 'kept' && <div className="muted small">A kept row is marked.</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="diff">
        <pre>
          {DIFF.map((line, i) => (
            <span
              key={i}
              className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'hunk'}
            >
              {line}
              {'\n'}
            </span>
          ))}
        </pre>
      </div>

      <h2>An empty state</h2>
      <div className="empty">
        <p>Nothing here yet. This says what will appear, and how to start.</p>
        <p>
          <a className="button primary" href="#/kit">
            Start
          </a>
        </p>
      </div>

      <h2>Charts and a data table</h2>
      <Chart spec={LINE} />
      <Chart spec={BARS} />
      <Chart spec={SIDEWAYS} />
      <DataTable
        columns={['Step', 'Before', 'After']}
        rows={[
          ['Build', 9.1, 8.4],
          ['Run the tests', 30.2, 21.5],
          ['Write the report', 0.6, null],
        ]}
      />

      <h2>Copy</h2>
      <CopyLine command="mypi doctor" where="in a terminal" />
      <p>
        A Copy button alone: <CopyButton text="mypi ui" />
      </p>

      <h2>Theme and logo</h2>
      <div className="setting">
        <span>
          <strong>Theme</strong>
          <span className="muted small">Auto follows your system.</span>
        </span>
        <ThemeChoice />
      </div>
      <p className="brand">
        <Logo />
        MyPi
      </p>
    </section>
  );
}
