import {
  ago,
  slugOf,
  UserError,
  type ExpertNote,
  type ExpertState,
  type ExpertsView,
  type ExpertView,
} from '@mypi/shared';
import type { Contexts } from '../context.js';
import { call } from '../daemon/client.js';
import { emit, flag, parseFlags } from '../output.js';
import { COMMAND } from '../version.js';

type ExpertList = Pick<ExpertsView, 'experts' | 'waiting'>;
const STATE: Record<ExpertState, string> = {
  used: 'in use',
  proposed: 'proposed',
  aside: 'set aside',
};
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** One expert in a line or two. */
const expertLines = (e: ExpertView, places: boolean): string[] => [
  `  @${e.slug}  ${STATE[e.state]}${places ? ` · ${e.projectName}` : ''} · ${many(e.notes, 'note')} from ${many(e.sessions, 'session')}${
    e.state === 'used' ? ` · came along in ${many(e.sessionsUsed, 'session')}` : ''
  }`,
  ...(e.summary
    ? [`      ${e.summary.length > 160 ? `${e.summary.slice(0, 157)}...` : e.summary}`]
    : []),
  ...(e.reason ? [`      ${e.reason}`] : []),
  ...(e.unnamed && e.state === 'used'
    ? [
        '      MyPi names it again from its notes first, usually within 3 hours. It comes along then, or when you rename it.',
      ]
    : e.unnamed && e.state === 'proposed'
      ? [
          '      After a yes, MyPi names it again from its notes first, unless you rename it. Its @name may change.',
        ]
      : []),
];
export function listLines(list: ExpertList, all: boolean): string[] {
  if (!list.experts.length)
    return [
      all ? 'No experts yet.' : 'No experts for this project yet.',
      'MyPi proposes one when a topic of a project has 3 notes from 2 sessions.',
    ];
  const places = all && new Set(list.experts.map((e) => e.scope)).size > 1;
  return [
    ...list.experts.flatMap((e) => expertLines(e, places)),
    ...(list.waiting ? [`  ${many(list.waiting, 'more proposal')} after these.`] : []),
    '',
    `What one knows: ${COMMAND} experts show NAME. Let it come along: ${COMMAND} experts use NAME.`,
  ];
}
const noteLines = (notes: ExpertNote[]) =>
  notes.map(
    (n) => `  [m:${n.id}] ${n.type}${n.pinned ? ' · pinned' : ''} · ${ago(n.updated)} — ${n.text}`,
  );

/**
 * `mypi experts` (0.38, STEP2 in the plans): the experts of this folder's project, MyPi's topics that its person lets come
 * along when an agent works here, and what the person decides about one.
 */
export async function expertsCommand(contexts: Contexts, args: string[]) {
  const flags = parseFlags(args, ['json', 'all']);
  const [word = 'list', name, ...more] = flags.positionals;
  const context = await contexts.require(flag(flags, 'context'));
  const all = flags.values.has('all');
  const list = await call<ExpertList>(
    context,
    '/experts',
    all ? { every: true } : { cwd: process.cwd(), every: true },
  );
  if (word === 'list') {
    const shown = {
      ...list,
      experts: list.experts.filter((e) => e.state !== 'proposed' || e.shown),
    };
    return emit(flags, shown, () => listLines(shown, all));
  }
  const usage = `Usage: ${COMMAND} experts [list|show|use|set-aside|rename] NAME`;
  if (!name || !['show', 'use', 'set-aside', 'rename'].includes(word)) throw new UserError(usage);
  const expert = list.experts.find((e) => e.slug === slugOf(name.replace(/^@/, '')));
  if (!expert)
    throw new UserError(
      `No expert @${slugOf(name.replace(/^@/, ''))} ${all ? 'anywhere' : 'in this project'}.`,
      `See them with ${COMMAND} experts${all ? ' --all' : ''}.`,
      'NOT_FOUND',
    );
  if (word === 'show') {
    const one = await call<{ expert: ExpertView; notes: ExpertNote[] }>(context, '/experts/one', {
      id: expert.id,
    });
    await call(context, '/experts/change', { id: expert.id, seen: true });
    return emit(flags, one, () => [
      `@${one.expert.slug} · ${one.expert.name} · ${STATE[one.expert.state]} · ${one.expert.projectName}`,
      `What agents see first: ${one.expert.summary || 'nothing yet.'}`,
      `What it knows, ${many(one.notes.length, 'note')} from ${many(one.expert.sessions, 'session')}:`,
      ...noteLines(one.notes),
    ]);
  }
  if (word === 'rename') {
    const to = more.join(' ').trim();
    if (!to) throw new UserError(`Usage: ${COMMAND} experts rename NAME "NEW NAME"`);
    const changed = await call<{ expert: ExpertView }>(context, '/experts/change', {
      id: expert.id,
      name: to,
    });
    return emit(flags, changed, () => `It is @${changed.expert.slug} now.`);
  }
  const state = word === 'use' ? 'used' : 'aside';
  const changed = await call<{ expert: ExpertView }>(context, '/experts/change', {
    id: expert.id,
    state,
  });
  emit(flags, changed, () =>
    state === 'used' && changed.expert.unnamed
      ? `MyPi names it again from its notes first, usually within 3 hours. It comes along then, or when you rename it: ${COMMAND} experts rename ${changed.expert.slug} "NEW NAME".`
      : state === 'used'
        ? `@${changed.expert.slug} comes along at the start of each session in ${changed.expert.projectName} now.`
        : `@${changed.expert.slug} is set aside. It no longer comes along.`,
  );
}
