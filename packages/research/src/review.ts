import type { ReviewItem } from '@mypi/shared';
import { globMatcher, type Spec } from './spec.js';

/**
 * Cheap checks on a spec before agents start: can they change what is measured, can a speedup
 * break correctness, will noise look like wins? A model critic can add to this (see the worker).
 * `ownTest` (0.35): the measure is a request's own test, which no agent can change.
 */
export function lintSpec(spec: Spec, { ownTest = false } = {}): ReviewItem[] {
  const items: ReviewItem[] = [];
  const add = (severity: ReviewItem['severity'], text: string) =>
    items.push({ severity, text, source: 'lint' });
  if (spec.kind === 'explore') return items;
  const editable = globMatcher(spec.scope.editable);
  const readOnly = globMatcher(spec.scope.readOnly);
  const files = (
    spec.metric.command.match(/[\w./-]+\.(?:py|js|ts|mjs|sh|rb|go|rs|jl|R)\b/g) ?? []
  ).map((f) => f.replace(/^\.\//, ''));
  for (const file of files)
    if (editable(file) && !readOnly(file))
      add(
        'high',
        `Agents may edit ${file}, which the metric command runs. Mark it read-only so the measurement cannot be changed.`,
      );
  if (!ownTest && spec.scope.readOnly.filter((g) => g !== '.mypi/**').length === 0)
    add(
      'medium',
      'Nothing is read-only. List the evaluation code and data under read-only so agents cannot change them.',
    );
  if (spec.kind === 'optimize' && !spec.check)
    add(
      'low',
      'There is no # Check command. Add your tests so a faster change cannot quietly break correctness.',
    );
  if (
    spec.kind === 'optimize' &&
    spec.metric.repeat === 1 &&
    spec.metric.minImprovement.value === 0
  )
    add(
      'low',
      'One run per measurement and no minimum improvement: MyPi measures the noise at the start and adjusts.',
    );
  if (spec.scope.network)
    add('low', 'Network is on for agent commands. Turn it off if the task does not need it.');
  return items;
}
