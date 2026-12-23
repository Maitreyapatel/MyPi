import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  keptNote,
  keptOf,
  keptWhenWritten,
  mergeProjects,
  moveNote,
  projectHub,
  renameProject,
  type Items,
} from '@mypi/memory';
import {
  agentLine,
  ago,
  truncate,
  UserError,
  ITEM_TYPES,
  type ItemType,
  type MemoryItem,
} from '@mypi/shared';
import type { Actions, Undo } from './actions.js';
import { findScope, mapSummary } from './sources.js';
import type { DatabaseSync } from 'node:sqlite';

/** What a chat's tools share during one turn. */
export interface TurnEnv {
  chat: string;
  turn: number;
  actions: Actions;
  /** Pages opened this turn (a few at most). */
  opens: number;
  /** The page the owner is looking at, e.g. a project scope or a run. */
  page: { scope?: string | undefined; run?: string | undefined };
  /** What its owner wrote in this chat, as far as the service still has it (0.34.2). */
  said?: readonly string[];
}
export interface MemoryToolDeps {
  db: DatabaseSync;
  items: Items;
  search: (query: string, scope?: string) => Promise<MemoryItem[]>;
  changed: () => void;
}
export const toolText = (value: string, details?: unknown) => ({
  content: [{ type: 'text' as const, text: truncate(value, 6000) }],
  details: details as undefined,
});
export const noteLine = (i: MemoryItem) =>
  `[m:${i.id}] (${i.type}${i.status === 'pinned' ? ', pinned' : ''}${i.projectName ? `, ${agentLine(i.projectName)}` : i.kind === 'profile' ? ', you' : ''}) ${truncate(agentLine(i.text), 300)}`;
let seq = 0;
export const batchFor = (env: TurnEnv) => `chat:${env.chat}:${env.turn}:${++seq}`;

type Op = {
  op: string;
  query?: string | undefined;
  scope?: string | undefined;
  topic?: number | undefined;
  id?: number | undefined;
  ids?: number[] | undefined;
  text?: string | undefined;
  type?: string | undefined;
  from?: string | undefined;
  into?: string | undefined;
};
/** Apply one memory change; returns what to say and how to undo it. */
export function applyMemory(
  deps: MemoryToolDeps,
  p: Op,
  batch: string,
  said: readonly string[] = [],
): { summary: string; undo: Undo } {
  const { items } = deps;
  // This model may have read any note: words of one its person keeps make the new one theirs too.
  const kept = (text: string, project: string | null, old?: MemoryItem) =>
    keptWhenWritten(deps.db, items, text, { said, project, ...(old ? { old } : {}) });
  const ending = (item: MemoryItem, how: unknown) =>
    how && keptOf(item) ? `. ${keptNote(item.id)}` : '';
  const id = () => {
    if (!p.id) throw new UserError('Give the note id.');
    return items.require(p.id);
  };
  let summary: string;
  if (p.op === 'save') {
    if (!p.text?.trim()) throw new UserError('Give the text to save.');
    const scope = p.scope && p.scope !== 'profile' ? p.scope : null;
    const type = (ITEM_TYPES as readonly string[]).includes(p.type ?? '')
      ? (p.type as ItemType)
      : 'fact';
    const how = scope ? kept(p.text, scope) : null;
    const item = items.add(
      {
        kind: scope ? 'project' : 'profile',
        type,
        project: scope,
        text: p.text,
        source: 'user',
        confidence: 0.9,
        kept: how,
      },
      'assistant',
      batch,
    );
    summary = `Saved [m:${item.id}]: ${truncate(item.text, 120)}${ending(item, how)}`;
  } else if (p.op === 'edit') {
    const old = id();
    if (!p.text?.trim()) throw new UserError('Give the corrected text.');
    const how = old.kind === 'project' && !keptOf(old) ? kept(p.text, old.project, old) : null;
    const next = items.supersede(
      old.id,
      p.text,
      'user correction (assistant)',
      batch,
      undefined,
      undefined,
      undefined,
      how,
    );
    summary = `Corrected [m:${old.id}] → [m:${next.id}]: ${truncate(next.text, 120)}${ending(next, how)}`;
  } else if (p.op === 'pin' || p.op === 'unpin') {
    const item = items.pin(id().id, p.op === 'pin', 'assistant', batch);
    summary = `${p.op === 'pin' ? 'Pinned' : 'Unpinned'} [m:${item.id}]`;
  } else if (p.op === 'restore') {
    items.update(id().id, { status: 'active', supersededBy: null }, 'restore', 'assistant', batch);
    summary = `Restored [m:${p.id}]`;
  } else if (p.op === 'forget' || p.op === 'purge') {
    const ids = p.ids?.length ? p.ids : p.id ? [p.id] : [];
    if (!ids.length) throw new UserError('Give the note ids.');
    for (const n of ids) items.forget(items.require(n).id, 'assistant', p.op === 'purge', batch);
    summary = `${p.op === 'purge' ? 'Deleted for good' : 'Forgot'} ${ids.map((n) => `[m:${n}]`).join(', ')}`;
  } else if (p.op === 'move') {
    moveNote(deps.db, items, id().id, p.topic || null, batch);
    summary = `Moved [m:${p.id}] to ${p.topic ? `topic ${p.topic}` : 'Unsorted'}`;
  } else if (p.op === 'merge') {
    const [from, into] = [findScope(deps.db, p.from ?? ''), findScope(deps.db, p.into ?? '')];
    summary = mergeProjects(deps.db, from.scope, into.scope, 'assistant', batch).text;
  } else if (p.op === 'rename') {
    summary = renameProject(
      deps.db,
      findScope(deps.db, p.scope ?? '').scope,
      p.text ?? null,
      'assistant',
      batch,
    ).text;
  } else throw new UserError(`Unknown memory change ${p.op}.`);
  deps.changed();
  return { summary, undo: p.op === 'purge' ? null : { batch } };
}
/** One `memory` tool: look up and change saved notes. Changes are journaled and undoable. */
export function memoryTool(deps: MemoryToolDeps, env: () => TurnEnv) {
  return defineTool({
    name: 'memory',
    label: 'Memory',
    description:
      'Saved notes, organized by project and topic. Read: search {query, scope?}, map, browse {scope, topic?}, get {id}, ' +
      'changes {hours?} (what changed lately). ' +
      'Change now (undoable): save {text, scope?, type?}, edit {id, text}, pin {id}, unpin {id}, forget {ids}, restore {id}, ' +
      'move {id, topic (0 = Unsorted)}, merge {from, into} (two projects), rename {scope, text}. ' +
      'Proposed for a click: purge {ids} (delete for good). Scopes are project ids or names from map, or "profile".',
    parameters: Type.Object({
      op: Type.Union(
        ['search', 'map', 'browse', 'get', 'changes', 'save', 'edit', 'pin', 'unpin']
          .concat(['forget', 'restore', 'move', 'merge', 'rename', 'purge'])
          .map((o) => Type.Literal(o)),
      ),
      from: Type.Optional(Type.String()),
      into: Type.Optional(Type.String()),
      hours: Type.Optional(Type.Number({ minimum: 1, maximum: 720 })),
      query: Type.Optional(Type.String()),
      scope: Type.Optional(Type.String()),
      topic: Type.Optional(Type.Number()),
      id: Type.Optional(Type.Number()),
      ids: Type.Optional(Type.Array(Type.Number(), { maxItems: 50 })),
      text: Type.Optional(Type.String({ maxLength: 600 })),
      type: Type.Optional(Type.String()),
    }),
    async execute(_call, p) {
      const e = env();
      const scope = p.scope ?? e.page.scope;
      switch (p.op) {
        case 'search': {
          const found = await deps.search(p.query ?? '', scope);
          return toolText(found.length ? found.map(noteLine).join('\n') : 'No matching notes.');
        }
        case 'map':
          return toolText(mapSummary(deps.db));
        case 'browse': {
          const hub = projectHub(deps.db, scope ?? 'profile');
          if (p.topic) {
            const group = hub.groups.find((g) => g.topic?.id === p.topic);
            if (!group) throw new UserError(`No topic ${p.topic} in ${hub.name}.`);
            return toolText(
              `${group.topic!.name}: ${group.topic!.summary}\n${group.notes.map(noteLine).join('\n')}`,
            );
          }
          return toolText(
            [
              `${agentLine(hub.name)}: ${hub.notes} notes.`,
              ...hub.summary.map((s) => `- ${s.text}`),
              'Topics:',
              ...hub.groups.map(
                (g) =>
                  `- ${g.topic ? `${g.topic.name} [topic ${g.topic.id}]` : 'Unsorted'}: ${g.notes.length} notes${g.topic?.summary ? ` — ${truncate(g.topic.summary, 160)}` : ''}`,
              ),
              ...(hub.research.length
                ? [
                    'Research runs:',
                    ...hub.research.map(
                      (r) =>
                        `- ${r.name} [${r.id}] ${r.state}, ${r.metricName ?? r.kind}: ${r.baseline ?? '—'} → ${r.best ?? '—'}`,
                    ),
                  ]
                : []),
              ...(hub.findings.length
                ? [
                    'Findings:',
                    ...hub.findings.slice(0, 6).map((f) => `- ${truncate(f.text, 200)}`),
                  ]
                : []),
              ...hub.episodes
                .slice(0, 6)
                .map(
                  (x) =>
                    `Session ${ago(x.ended ?? x.started)}: ${x.goal ?? truncate(x.summary, 140)}`,
                ),
            ].join('\n'),
          );
        }
        case 'get':
          if (!p.id) throw new UserError('Give the note id.');
          return toolText(noteLine(deps.items.require(p.id)));
        case 'changes': {
          const since = Date.now() - (p.hours ?? 24 * 7) * 3_600_000;
          const batches = new Map<string, string[]>();
          for (const j of deps.items.journal(400).filter((x) => x.at >= since && !x.undone))
            batches.set(`${ago(j.at)} · ${j.cause}`, [
              ...(batches.get(`${ago(j.at)} · ${j.cause}`) ?? []),
              `${j.op}${j.item ? ` [m:${j.item}]` : ''} ${truncate(agentLine(String(j.after?.text ?? j.before?.text ?? '')), 90)}`,
            ]);
          return toolText(
            [...batches].map(([k, v]) => `${k}: ${v.slice(0, 6).join('; ')}`).join('\n') ||
              'No changes in that time.',
          );
        }
      }
      const op = { ...p, scope };
      // Deleting for good cannot be undone, so it waits for the owner's click.
      if (p.op === 'purge') {
        const a = e.actions.record({
          chat: e.chat,
          turn: e.turn,
          kind: 'memory.purge',
          summary: `Delete ${p.ids?.length ?? 1} note${(p.ids?.length ?? 1) === 1 ? '' : 's'} for good. This cannot be undone.`,
          status: 'proposed',
          payload: { tool: 'memory', op },
        });
        return toolText(`Proposed as action ${a.id}; it needs the owner's click.`);
      }
      const done = applyMemory(deps, op, batchFor(e), e.said);
      e.actions.record({
        chat: e.chat,
        turn: e.turn,
        kind: `memory.${p.op}`,
        summary: done.summary,
        status: 'done',
        undo: done.undo,
      });
      return toolText(`${done.summary.replace(/\.$/, '')}. (Undoable.)`);
    },
  });
}
