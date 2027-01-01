import { IMPORTED_LABEL, sourceLabel, sourceOf } from '@mypi/shared';
export function ago(at: number | null | undefined): string {
  if (!at) return 'never';
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  const d = Math.round(s / 86400);
  return d < 14
    ? `${d}d ago`
    : d < 60
      ? `${Math.round(d / 7)}w ago`
      : `${Math.round(d / 30)}mo ago`;
}
export const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : Number(v.toPrecision(6)).toString();
export const pct = (from: number | null, to: number | null) =>
  from !== null && to !== null && from !== 0
    ? `${(((to - from) / Math.abs(from)) * 100).toFixed(1)}%`
    : '';
/** GitHub's heading anchors (the same rule as scripts/check-docs.mjs), so docs links work in Help. */
export const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
/** A link inside a Help page: `x.md#y` → `#/help/x/y`, `#y` → this page; other files are not links. */
export function helpLink(href: string, page: string, site = false): string | null {
  const [file, anchor] = href.split('#');
  // On the public docs site (`site`) the pages are /docs/NAME, with ordinary #anchors.
  if (!file) return anchor ? (site ? `#${anchor}` : `#/help/${page}/${anchor}`) : null;
  const match = /^(?:\.\/)?([\w-]+)\.md$/.exec(file);
  if (!match) return null;
  if (site) return `/docs/${match[1]}${anchor ? `#${anchor}` : ''}`;
  return `#/help/${match[1]}${anchor ? `/${anchor}` : ''}`;
}
/**
 * "Claude Code" or "Codex" for a session id or note source from another agent, and since 0.40 "OpenCode", "ChatGPT" or
 * "Claude.ai" for one an import brought; null for Pi's own.
 */
export function viaAgent(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const id = ref.replace(/^session:/, '');
  if (id.startsWith('claude:') || ref === 'tool:claude-code') return 'Claude Code';
  if (id.startsWith('codex:') || ref === 'tool:codex') return 'Codex';
  const imported = sourceOf(ref);
  return imported && imported in IMPORTED_LABEL ? sourceLabel(imported) : null;
}
/** A chart's title: the metric, and which way is better. A Build passes or fails: no direction. */
export function metricTitle(
  name: string | null | undefined,
  direction: 'minimize' | 'maximize' | null | undefined,
): string {
  const metric = name ?? 'Metric';
  return direction
    ? `${metric} (${direction === 'maximize' ? 'higher' : 'lower'} is better)`
    : metric;
}
/** A round step for about five labels between lo and hi: 1, 2, 2.5 or 5 times a power of ten. */
export function roundStep(lo: number, hi: number): number {
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
}
