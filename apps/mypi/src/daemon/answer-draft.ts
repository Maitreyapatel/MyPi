// The draft of an answer, for its person to read (0.35, STEP3 A3). It may use far more than an answer
// that goes by itself: private notes, session summaries and, when the person allows it, their code.
// So it stays on this computer until they send it, and what it used is told with it.
import { existsSync } from 'node:fs';
import { draftRequest } from '@mypi/assistant';
import { projectIdentity, retrievalParams, retrieveItems, type Row } from '@mypi/memory';
import { copiedLines, type CopiedLines } from '@mypi/research';
import { cleanLines, redact, THREAD_LIMITS, truncate, type ThreadDetail } from '@mypi/shared';
import { draftSources, rulesFor, type DraftSources, type TeamSync } from '@mypi/team';
import { Type } from 'typebox';
import { chatModel, type ModelSettings } from '../models.js';
import { askedIn } from './answer.js';
import { readSession, type ReadSession, type ReadSessionDeps } from './read-session.js';

/** Why there is no draft. The question reaches its person all the same. */
export type NoDraft =
  /** It is no question to you, or your MyPi is not on in this team. */
  | 'off'
  | 'no-model'
  /** The day's drafts are used up. */
  | 'day-limit'
  | NonNullable<ReadSession['why']>;
export interface Draft {
  text: string;
  /** Every note and summary it read. `cited`: the draft comes from it. */
  used: { kind: 'note' | 'summary'; id: number; private: boolean; cited: boolean }[];
  /** Your page was in it. */
  page: boolean;
  /** The project whose files it could read, by its key, and those it read. */
  project: string | null;
  files: string[];
  /** Runs of 3 or more lines in the draft that equal lines of a file it read. */
  copied: CopiedLines[];
}
export type Drafted = { draft: Draft } | { none: NoDraft };

const SUBMIT = {
  name: 'submit_draft',
  description:
    'Hand in the draft, once, when it is ready. With an empty answer when you found nothing useful.',
  parameters: Type.Object({
    answer: Type.String({ description: 'The draft, in plain text, as the person would write it.' }),
    cites: Type.Array(Type.Number(), {
      description: 'The numbers of the notes and summaries it comes from.',
    }),
  }),
};

/**
 * The repository a draft may read, or null: of a project of this team, not set to never, with its
 * folder on this computer, and only with "look in my code" on. When the thread names a project it is
 * that one or none. Else it is the one whose notes match the question best, or the only one there is.
 */
export async function draftRepo(
  sync: TeamSync,
  thread: Pick<ThreadDetail, 'team' | 'project'>,
  question: string,
  sources: DraftSources,
): Promise<{ key: string; root: string } | null> {
  const rules = rulesFor(sync, thread.team);
  if (!rules.on || !rules.code) return null;
  const here = rules.projects.flatMap(({ key, project, use }) => {
    if (use !== 'people' && use !== 'team' && use !== 'ask') return [];
    if (thread.project && key !== thread.project) return [];
    const row = sync.db.prepare('SELECT root FROM projects WHERE id = ?').get(project) as
      | Row
      | undefined;
    const root = typeof row?.root === 'string' ? row.root : null;
    // The folder may hold another repository by now, also one of another team.
    return root && existsSync(root) && projectIdentity(root).key === key
      ? [{ key, project, root }]
      : [];
  });
  if (here.length < 2) return here[0] ?? null;
  const found = await retrieveItems(sync.db, {
    project: null,
    everywhere: true,
    query: question,
    only: new Set(sources.notes.map((n) => n.id)),
    embedder: sync.options.memory.embedder,
    vectors: sync.options.memory.vectors,
    params: { ...retrievalParams(sync.db), tau: 0 },
  });
  const score = (project: string) =>
    found.reduce((sum, { item, score }) => sum + (item.project === project ? score : 0), 0);
  const [best] = here
    .map((p) => ({ ...p, score: score(p.project) }))
    .sort((a, b) => b.score - a.score);
  return best?.score ? best : null;
}

/** Draft an answer to the last message of a thread. Nothing of it is sent, stored or logged here. */
export async function composeDraft(
  deps: ReadSessionDeps,
  { thread }: { thread: ThreadDetail },
  signal?: AbortSignal,
): Promise<Drafted> {
  const { sync } = deps;
  const question = askedIn(sync, thread);
  const sources = draftSources(sync, { team: thread.team });
  if (!question || !sources.page) return { none: 'off' };
  const model = chatModel(deps.agentDir, sync.options.memory.settings() as ModelSettings);
  if (!model) return { none: 'no-model' };
  const repo = await draftRepo(sync, thread, question.question, sources);
  const session = await readSession(
    deps,
    {
      sources,
      repo: repo?.root ?? null,
      model,
      request: draftRequest(question),
      submit: SUBMIT,
    },
    signal,
  );
  const answer = session.handedIn?.answer;
  const text = truncate(
    redact(cleanLines(typeof answer === 'string' ? answer : '')),
    THREAD_LIMITS.text,
  );
  if (!text) return { none: session.why ?? 'nothing' };
  const cites = Array.isArray(session.handedIn?.cites) ? session.handedIn.cites : [];
  return {
    draft: {
      text,
      used: session.sources.map(({ n, ...source }) => ({ ...source, cited: cites.includes(n) })),
      page: question.page !== null,
      project: repo?.key ?? null,
      files: [...session.files.keys()],
      copied: copiedLines(text, session.files),
    },
  };
}
