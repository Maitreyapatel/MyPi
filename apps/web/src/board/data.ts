// What the board's pages read from this computer (0.36, STEP4), and how they do something: the routes `goals/…` of the
// background service, and the team's runs, which only the server has.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GoalBody } from '../../../../packages/protocol/src/goals.js';
import { api, errorText } from '../api.js';
import { host } from '../host.js';
import { onEvent } from '../store.js';
import { toast } from '../ui/Toast.js';
import type { TeamLive, TeamWork } from '../work/list.js';
import type { BoardView, GoalPage, GoalRunNow, RunCard } from './model.js';

/** What `goals/board` answers (packages/team, goal-routes.ts). */
export interface LocalBoard extends BoardView {
  /** The server has a board, or had one when it last answered. */
  offered: boolean;
  /** Goals that an agent proposed here. */
  proposals: {
    id: string;
    body: Omit<GoalBody, 'id'>;
    agent: string | null;
    at: number;
    /** Null: no team has its project any more. */
    place: { id: string; name: string } | null;
    /** It says what one of your private notes says. */
    private: boolean;
  }[];
}
/** What `goals/get` answers, and every route that changes a goal. */
export interface LocalGoal extends GoalPage {
  /** The run of this computer that works on it, or did last. */
  task: string | null;
  /** Its project is on this computer. */
  here: boolean;
  /** A teammate wrote its command, and this computer cannot isolate it. */
  bare: boolean;
  /** Results of runs go to the team. */
  tells: boolean;
}
/** What `files/state` answers: the heads-up on this computer (packages/team, files.ts). */
export interface FilesState {
  open: boolean;
  from: string | null;
  projects: { id: string; name: string; yes: boolean; others: number | null }[];
}
/** Hear of these events, a moment after the last of several. */
function useNews(kinds: RegExp, heard: () => void, wait = 200) {
  const latest = useRef(heard);
  latest.current = heard;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (!kinds.test(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(() => latest.current(), wait);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
}
/** The board, read again when a goal, a file name or a team changed. `all`: those too that are not on it. */
export function useBoard(all = false) {
  const [board, setBoard] = useState<LocalBoard | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (!host().can('goals/board')) return Promise.resolve();
    return api<LocalBoard>('goals/board', all ? { all: true } : {}).then(
      (view) => {
        setBoard(view);
        setError('');
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, [all]);
  useEffect(() => void load(), [load]);
  useNews(/^(team\.(goal|files|changed)|reset)$/, () => void load());
  return { board, error, load };
}
/**
 * One goal. The service asks the server for it, and that is news for every page: so what is heard is first held against
 * the board, which is here, and the goal is read again only when it is another one than on screen.
 */
export function useGoal(id: string) {
  const [goal, setGoal] = useState<LocalGoal | null>(null);
  const [error, setError] = useState('');
  const seen = useRef(0);
  const show = useCallback((next: LocalGoal) => {
    seen.current = next.seq;
    setGoal(next);
    setError('');
  }, []);
  const load = useCallback(
    () => api<LocalGoal>('goals/get', { id }).then(show, (e: unknown) => setError(errorText(e))),
    [id, show],
  );
  useEffect(() => void load(), [load]);
  useNews(/^(team\.goal|reset)$/, () => {
    void api<LocalBoard>('goals/board', { all: true }).then(
      ({ cards }) => {
        // Gone from the list: it was deleted, and reading it says so.
        if (cards.find((card) => card.id === id)?.seq !== seen.current) void load();
      },
      () => {},
    );
  });
  return { goal, error, load, show };
}
/** The team's runs: those at work now, and the results that were shared. Asked of the server while `on`. */
export function useTeamRuns(on: boolean) {
  const [view, setView] = useState<TeamWork | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    () =>
      void api<TeamWork>('team/view').then(
        (next) => {
          setView(next);
          setError('');
        },
        (e: unknown) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    if (on) load();
  }, [on, load]);
  // A run says how far it got twice a minute, and so does each of a teammate's.
  useNews(/^team\.(changed|live)$/, () => on && load(), 1000);
  return { view, error, load };
}
/** A run at work as the board's parts draw it. */
export const runNow = ({ uid, by, project, card }: TeamLive): GoalRunNow => ({
  uid,
  by,
  mine: by === 'You',
  project,
  card: card as RunCard,
});
/** Do one thing at a time: `busy` meanwhile, and why it was refused. */
export function useDo() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      if (done) toast(done);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
