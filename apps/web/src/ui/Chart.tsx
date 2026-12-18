import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChartSeries, ChartSpec } from '@mypi/shared';
import { fmt, roundStep } from '../util.js';
import { axisNumbers, readableNumber, readableNumbers } from '../words.js';

const H = 260;
const PAD = { l: 64, r: 16, t: 12, b: 36 };
type Hover = { x: number; y: number; lines: string[] } | null;
const ticks = (lo: number, hi: number, step: number | null, n = 4) =>
  step
    ? Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) =>
        Number((lo + i * step).toPrecision(12)),
      )
    : Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n);
/** Rounded data end at the top, square at the baseline. */
function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
const markOf = (spec: ChartSpec, s: ChartSeries) =>
  s.style ??
  (spec.kind === 'scatter'
    ? 'dots'
    : spec.kind === 'line' || spec.kind === 'area'
      ? 'line'
      : 'bar');
/** One chart for MyPi: line, area, scatter or bars, with a legend, hover, a table view and a noise band. */
export function Chart({ spec, height: tall = H }: { spec: ChartSpec; height?: number }) {
  const [hover, setHover] = useState<Hover>(null);
  const [table, setTable] = useState(false);
  // Draw at the real pixel width so text stays readable in narrow panels.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setW(Math.max(280, Math.round(el.clientWidth))));
    observer.observe(el);
    return () => observer.disconnect();
  }, [table]);
  // Category bars with one or two series read best sideways: labels stay whole.
  const sideways =
    (spec.kind === 'bar' || spec.kind === 'histogram') &&
    Boolean(spec.labels?.length) &&
    spec.series.length <= 2;
  const height = sideways
    ? PAD.t + PAD.b + (spec.labels?.length ?? 0) * 22 * spec.series.length + 8
    : tall;
  const geo = useMemo(() => {
    const ys = spec.series.flatMap((s) => s.points.map((p) => p[1]));
    const xs = spec.series.flatMap((s) => s.points.map((p) => p[0]));
    if (spec.band) ys.push(spec.band.lo, spec.band.hi);
    const bars = spec.kind === 'bar' || spec.kind === 'histogram';
    if (bars) ys.push(0);
    let lo = Math.min(...ys);
    let hi = Math.max(...ys);
    const log = !bars && (spec.log ?? (lo > 0 && hi / lo > 50));
    const t = (v: number) => (log ? Math.log10(Math.max(v, 1e-12)) : v);
    if (lo === hi) [lo, hi] = [lo - 1, hi + 1];
    // A linear axis runs between round values, so its labels read 500, 550, 600, not 503.2.
    const step = log ? null : roundStep(lo, hi);
    if (step) [lo, hi] = [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
    const span = t(hi) - t(lo) || 1;
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const n = bars ? (spec.labels?.length ?? x1 + 1) : 0;
    const plotW = W - PAD.l - PAD.r;
    const x = (v: number) =>
      bars
        ? PAD.l + ((v + 0.5) / Math.max(1, n)) * plotW
        : PAD.l + ((v - x0) / (x1 - x0 || 1)) * plotW;
    const y = (v: number) => height - PAD.b - ((t(v) - t(lo)) / span) * (height - PAD.t - PAD.b);
    return { lo, hi, step, log, x, y, bars, n, x0, x1, plotW };
  }, [spec, height, W]);
  if (!spec.series.some((s) => s.points.length))
    return <p className="muted small chart-empty">Nothing to chart yet.</p>;
  if (sideways && !table)
    return <Sideways spec={spec} W={W} box={box} onTable={() => setTable(true)} />;
  const { x, y, bars, n, plotW } = geo;
  const base = height - PAD.b;
  const groups = spec.series.filter((s) => markOf(spec, s) === 'bar');
  const slot = bars ? plotW / Math.max(1, n) : 0;
  const barW = groups.length ? Math.max(3, (slot * 0.8) / groups.length - 2) : 0;
  const label = (v: number) => (spec.labels ? (spec.labels[Math.round(v)] ?? '') : fmt(v));
  const yTicks = ticks(geo.lo, geo.hi, geo.step);
  const yText = axisNumbers(yTicks);
  // Values in a tip, in the table and on the value axis read as people read them (0.32).
  const tip = (s: ChartSeries, i: number) => [
    `${s.name}: ${readableNumber(s.points[i]![1])}`,
    `${spec.x} ${label(s.points[i]![0])}`,
    ...(s.tips?.[i] ? [s.tips[i]!] : []),
  ];
  // Crosshair hover for lines: the nearest x across line series.
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (bars || spec.kind === 'scatter') return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best: { d: number; s: ChartSeries; i: number } | null = null;
    for (const s of spec.series)
      s.points.forEach((p, i) => {
        const d = Math.abs(x(p[0]) - px);
        if (!best || d < best.d) best = { d, s, i };
      });
    if (!best) return;
    const { s, i } = best as { s: ChartSeries; i: number };
    const at = s.points[i]![0];
    // The series at one x read side by side: none reads the same as a different one.
    const found = spec.series.map((ser) => ser.points.findIndex((p) => p[0] === at));
    const values = readableNumbers(found.map((k, j) => spec.series[j]!.points[k]?.[1]));
    const lines = spec.series.flatMap((ser, j) => {
      const k = found[j]!;
      return k < 0 ? [] : [`${ser.name}: ${values[j]}${ser.tips?.[k] ? ` · ${ser.tips[k]}` : ''}`];
    });
    setHover({ x: x(at), y: y(s.points[i]![1]), lines: [`${spec.x} ${label(at)}`, ...lines] });
  };
  return (
    <figure className="viz">
      <Head spec={spec} table={table} onToggle={() => setTable(!table)} />
      {table ? (
        <div className="viz-table" ref={box}>
          <table>
            <thead>
              <tr>
                <th>{spec.x}</th>
                {spec.series.map((s) => (
                  <th key={s.name}>{s.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...new Set(spec.series.flatMap((s) => s.points.map((p) => p[0])))]
                .sort((a, b) => a - b)
                .map((at) => {
                  // A row's values read side by side, as the tip says them.
                  const values = readableNumbers(
                    spec.series.map((s) => s.points.find((q) => q[0] === at)?.[1]),
                  );
                  return (
                    <tr key={at}>
                      <td>{label(at)}</td>
                      {spec.series.map((s, j) => (
                        <td key={s.name}>{values[j] ?? ''}</td>
                      ))}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="viz-plot" ref={box}>
          <svg
            viewBox={`0 0 ${W} ${height}`}
            role="img"
            aria-label={spec.title}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          >
            {yTicks.map((v, i) => (
              <g key={v}>
                <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid" />
                <text x={PAD.l - 6} y={y(v) + 4} className="tick" textAnchor="end">
                  {yText[i]}
                </text>
              </g>
            ))}
            {spec.band && (
              <rect
                x={PAD.l}
                width={plotW}
                y={y(spec.band.hi)}
                height={Math.max(1, y(spec.band.lo) - y(spec.band.hi))}
                className="band"
              />
            )}
            <line x1={PAD.l} x2={W - PAD.r} y1={base} y2={base} className="axis" />
            {bars
              ? (spec.labels ?? []).map((l, i) =>
                  n <= 12 || i % Math.ceil(n / 12) === 0 ? (
                    <text key={i} x={x(i)} y={base + 16} className="tick" textAnchor="middle">
                      {l.length > 14 ? `${l.slice(0, 13)}…` : l}
                    </text>
                  ) : null,
                )
              : [geo.x0, geo.x1].map((v) => (
                  <text
                    key={v}
                    x={x(v)}
                    y={base + 16}
                    className="tick"
                    textAnchor={v === geo.x0 ? 'start' : 'end'}
                  >
                    {label(v)}
                  </text>
                ))}
            <text x={W - PAD.r} y={height - 4} className="tick" textAnchor="end">
              {spec.x}
              {geo.log ? ' · log scale' : ''}
            </text>
            {spec.series.map((s, si) => {
              const mark = markOf(spec, s);
              const tone = { color: `var(--s-${(si % 8) + 1})` };
              if (mark === 'bar')
                return s.points.map((p, i) => {
                  const g = groups.indexOf(s);
                  const left = x(p[0]) - (groups.length * (barW + 2)) / 2 + g * (barW + 2);
                  const top = y(Math.max(0, p[1]));
                  return (
                    <path
                      key={`${si}-${i}`}
                      d={barPath(left, top, barW, Math.max(1, base - top))}
                      className="bar"
                      style={tone}
                      onMouseEnter={() =>
                        setHover({ x: left + barW / 2, y: top, lines: tip(s, i) })
                      }
                      onMouseLeave={() => setHover(null)}
                    />
                  );
                });
              if (mark === 'dots')
                return s.points.map((p, i) => (
                  <g
                    key={`${si}-${i}`}
                    onMouseEnter={() => setHover({ x: x(p[0]), y: y(p[1]), lines: tip(s, i) })}
                    onMouseLeave={() => setHover(null)}
                  >
                    <circle cx={x(p[0])} cy={y(p[1])} r={10} className="hit" />
                    <circle cx={x(p[0])} cy={y(p[1])} r={4.5} className="dot" style={tone} />
                  </g>
                ));
              const pts = s.points.map((p) => [x(p[0]), y(p[1])] as const);
              const d =
                mark === 'step'
                  ? pts.map(([px, py], i) => (i ? `H${px}V${py}` : `M${px},${py}`)).join('')
                  : pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join('');
              return (
                <g key={si}>
                  {spec.kind === 'area' && mark === 'line' && (
                    <path d={`${d}V${base}H${pts[0]![0]}Z`} className="area" style={tone} />
                  )}
                  <path d={d} className="line" style={tone} />
                </g>
              );
            })}
            {hover && !bars && spec.kind !== 'scatter' && (
              <line x1={hover.x} x2={hover.x} y1={PAD.t} y2={base} className="crosshair" />
            )}
          </svg>
          {hover && (
            <div
              className="viz-tip small"
              style={{ left: `${(hover.x / W) * 100}%`, top: `${(hover.y / height) * 100}%` }}
            >
              {hover.lines.map((l, i) => (
                <div key={i}>{l}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
/** Title, legend (two or more series) and the chart/table switch. */
function Head({
  spec,
  table,
  onToggle,
}: {
  spec: ChartSpec;
  table: boolean;
  onToggle: () => void;
}) {
  return (
    <figcaption className="viz-head">
      <strong>{spec.title}</strong>
      {spec.series.length > 1 && (
        <span className="viz-legend small">
          {spec.series.map((s, i) => (
            <span key={s.name}>
              <i
                className={`key ${markOf(spec, s)}`}
                style={{ color: `var(--s-${(i % 8) + 1})` }}
              />{' '}
              {s.name}
            </span>
          ))}
          {spec.band && (
            <span>
              <i className="key band" /> {spec.band.label}
            </span>
          )}
        </span>
      )}
      <button className="link small" onClick={onToggle}>
        {table ? 'Chart' : 'Table'}
      </button>
    </figcaption>
  );
}
/** Horizontal bars: a label column, bars, and the value at each bar's end. */
function Sideways({
  spec,
  W,
  box,
  onTable,
}: {
  spec: ChartSpec;
  W: number;
  box: React.RefObject<HTMLDivElement | null>;
  onTable: () => void;
}) {
  const [hover, setHover] = useState<Hover>(null);
  const labels = spec.labels ?? [];
  const row = 22 * spec.series.length;
  const left = Math.min(200, Math.round(W * 0.38));
  const right = 48;
  const values = spec.series.flatMap((s) => s.points.map((p) => p[1]));
  const max = Math.max(0, ...values);
  // Each bar's value as people read it (0.32), the bars side by side: its label and its tip agree.
  const words = readableNumbers(values);
  const said = (v: number) => words[values.indexOf(v)] ?? '';
  const x = (v: number) => left + (Math.max(0, v) / (max || 1)) * (W - left - right);
  const height = labels.length * row + 8;
  const chars = Math.floor((left - 12) / 7.4);
  return (
    <figure className="viz">
      <Head spec={spec} table={false} onToggle={onTable} />
      <div className="viz-plot" ref={box}>
        <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={spec.title}>
          <line x1={left} x2={left} y1={0} y2={height - 4} className="axis" />
          {labels.map((label, i) => (
            <text
              key={i}
              x={left - 8}
              y={i * row + row / 2 + 8}
              className="tick label"
              textAnchor="end"
            >
              <title>{label}</title>
              {label.length > chars ? `${label.slice(0, chars - 1)}…` : label}
            </text>
          ))}
          {spec.series.map((s, si) =>
            s.points.map((p, i) => {
              const y = Math.round(p[0]) * row + 4 + si * 22;
              const end = x(p[1]);
              return (
                <g
                  key={`${si}-${i}`}
                  onMouseEnter={() =>
                    setHover({
                      x: end,
                      y,
                      lines: [`${labels[Math.round(p[0])] ?? ''}`, `${s.name}: ${said(p[1])}`],
                    })
                  }
                  onMouseLeave={() => setHover(null)}
                >
                  <rect x={left} y={y} width={W - left} height={20} className="hit" />
                  <path
                    d={`M${left},${y + 2}H${Math.max(left + 1, end - 4)}Q${end},${y + 2} ${end},${y + 6}V${y + 14}Q${end},${y + 18} ${Math.max(left + 1, end - 4)},${y + 18}H${left}Z`}
                    className="bar"
                    style={{ color: `var(--s-${(si % 8) + 1})` }}
                  />
                  <text x={end + 6} y={y + 14} className="tick">
                    {said(p[1])}
                  </text>
                </g>
              );
            }),
          )}
        </svg>
        {hover && (
          <div
            className="viz-tip small"
            style={{ left: `${(hover.x / W) * 100}%`, top: `${(hover.y / height) * 100}%` }}
          >
            {hover.lines.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
/** A small table the assistant showed. */
export function DataTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: (string | number | null)[][];
}) {
  return (
    <div className="viz-table">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{typeof c === 'number' ? fmt(c) : (c ?? '—')}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
