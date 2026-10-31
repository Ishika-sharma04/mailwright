/**
 * charts.tsx — Small, dependency-free SVG charts used by the admin dashboard
 * (and the user Analytics page).
 *
 * WHY HAND-WRITTEN: no chart library was installable offline, and these four
 * shapes (stacked bars, line, funnel, horizontal bars) are ~300 lines.
 *
 * DESIGN RULES THESE FOLLOW (so every chart reads the same way):
 *  - Colours come from CSS tokens --chart-1 / --chart-2 (blue / orange). That
 *    pair was checked with a colour-blindness validator in light AND dark mode.
 *  - Two or more series always get a legend, so colour is never the only cue.
 *  - Every chart has a hover tooltip and a "Table" view with the exact numbers.
 *  - One y-axis only; gridlines and axes stay quiet so the data stands out.
 *  - Entrance animations are pure CSS and switch off with prefers-reduced-motion.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

// NOTE: colours are applied with style={{ fill }} rather than the fill="" attribute,
// because SVG presentation attributes do not understand CSS variables like var(--chart-1).

// ------------------------------------------------------------------ helpers ---

/** Width of a container in px, kept up to date on resize, so SVG text stays crisp (no viewBox stretching). */
function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** A "nice" axis maximum (1, 2, 5 × 10ⁿ) at or above `v`, plus evenly spaced ticks. */
function niceTicks(v: number, count = 4): number[] {
  if (v <= 0) return [0, 1];
  const raw = v / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const ticks: number[] = [];
  for (let t = 0; t <= v + step * 0.001; t += step) ticks.push(Math.round(t * 100) / 100);
  if (ticks[ticks.length - 1] < v) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

const shortDay = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/** Rectangle with only the top corners rounded (data end rounded, baseline square). */
function topRoundedRect(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0 || w <= 0) return "";
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

/** Animate a number from 0 to `value` (respects reduced motion). Used by the KPI tiles. */
export function useCountUp(value: number, ms = 700): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce || value === 0) {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      setShown(Math.round(value * (1 - (1 - p) ** 3))); // ease-out cubic
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

// --------------------------------------------------------------- chart card ---

export interface SeriesDef { key: string; label: string; color: string }

/**
 * Frame shared by every chart: title, optional legend, and a Chart/Table toggle.
 * `table` is rendered when the reader picks "Table" — the accessible view with exact values.
 */
export function ChartCard({ title, subtitle, legend, table, children, empty }: {
  title: string; subtitle?: string; legend?: SeriesDef[]; table: ReactNode; children: ReactNode; empty?: string | false;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className="panel panel-pad chart-card">
      <div className="chart-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <div className="small muted">{subtitle}</div>}
        </div>
        <div className="seg seg-sm" role="group" aria-label={`${title}: view`}>
          <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart</button>
          <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
        </div>
      </div>
      {legend && legend.length > 1 && (
        <div className="legend" aria-hidden={view === "table"}>
          {legend.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
        </div>
      )}
      {empty ? <p className="muted chart-empty">{empty}</p> : view === "chart" ? children : <div className="chart-table">{table}</div>}
    </section>
  );
}

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  // Flip to the left of the cursor near the right edge so it never overflows the card.
  const flip = x > width - 170;
  return <div className="chart-tip" style={flip ? { right: width - x + 12 } : { left: x + 12 }} role="presentation">{children}</div>;
}

// ------------------------------------------------------------ stacked bars ---

/** Daily stacked bars, e.g. real vs simulated sends. Series are stacked bottom → top in the given order. */
export function StackedBars({ data, series, height = 200, label }: {
  data: ({ day: string } & Record<string, number | string>)[]; series: SeriesDef[]; height?: number; label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 34, padB = 22, padT = 8;
  const plotW = Math.max(0, width - padL);
  const plotH = height - padB - padT;
  const totals = data.map((d) => series.reduce((s, x) => s + Number(d[x.key] ?? 0), 0));
  const ticks = niceTicks(Math.max(1, ...totals));
  const yMax = ticks[ticks.length - 1];
  const slot = data.length ? plotW / data.length : 0;
  const barW = Math.max(2, Math.min(28, slot - 2)); // thin bars, ≥2px gap between neighbours
  const y = (v: number) => padT + plotH - (v / yMax) * plotH;
  const labelIdx = new Set([0, Math.floor((data.length - 1) / 2), data.length - 1]);

  return (
    <div ref={ref} className="chart" style={{ height }} role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width} y1={y(t)} y2={y(t)} className="grid" />
              <text x={padL - 6} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{t}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x = padL + i * slot + (slot - barW) / 2;
            let acc = 0;
            const topKey = [...series].reverse().find((s) => Number(d[s.key]) > 0)?.key;
            return (
              <g key={d.day} className="bar-g" style={{ animationDelay: `${Math.min(i * 12, 400)}ms` }} opacity={hover === null || hover === i ? 1 : 0.45}>
                {series.map((s) => {
                  const v = Number(d[s.key] ?? 0);
                  if (v <= 0) return null;
                  const y0 = y(acc), y1 = y(acc + v);
                  acc += v;
                  // 2px surface gap between stacked segments (only below the top one).
                  const gap = s.key === topKey ? 0 : 1;
                  const h = Math.max(1, y0 - y1 - gap);
                  return s.key === topKey
                    ? <path key={s.key} d={topRoundedRect(x, y1, barW, y0 - y1, 4)} style={{ fill: s.color }} />
                    : <rect key={s.key} x={x} y={y1 + gap} width={barW} height={h} style={{ fill: s.color }} />;
                })}
              </g>
            );
          })}
          <line x1={padL} x2={width} y1={y(0)} y2={y(0)} className="baseline" />
          {data.map((d, i) => labelIdx.has(i) && (
            <text key={d.day} x={padL + i * slot + slot / 2} y={height - 6} className="axis" textAnchor={i === 0 ? "start" : i === data.length - 1 ? "end" : "middle"}>{shortDay(d.day)}</text>
          ))}
          {/* Invisible full-height hit targets: bigger than the bars, so thin bars are easy to hover. */}
          {data.map((d, i) => (
            <rect key={d.day} x={padL + i * slot} y={padT} width={slot} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
          ))}
        </svg>
      )}
      {hover !== null && data[hover] && (
        <Tooltip x={padL + hover * slot + slot / 2} width={width}>
          <strong>{shortDay(data[hover].day)}</strong>
          {series.map((s) => <div key={s.key} className="tip-row"><i style={{ background: s.color }} />{s.label}<b>{Number(data[hover][s.key] ?? 0)}</b></div>)}
        </Tooltip>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- line ---

/** Single-series line with a soft area, crosshair and tooltip (e.g. sign-ups per day). */
export function LineChart({ data, valueLabel, color = "var(--chart-1)", height = 200, label }: {
  data: { day: string; count: number }[]; valueLabel: string; color?: string; height?: number; label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 34, padB = 22, padT = 10, padR = 8;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padB - padT;
  const ticks = niceTicks(Math.max(1, ...data.map((d) => d.count)));
  const yMax = ticks[ticks.length - 1];
  const x = (i: number) => padL + (data.length <= 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / yMax) * plotH;
  const line = data.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d.count)}`).join(" ");
  const area = data.length ? `${line} L${x(data.length - 1)},${y(0)} L${x(0)},${y(0)} Z` : "";

  const onMove = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const px = e.clientX - r.left - padL;
    const i = Math.round((px / Math.max(1, plotW)) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, i)));
  };

  return (
    <div ref={ref} className="chart" style={{ height }} role="img" aria-label={label} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} className="grid" />
              <text x={padL - 6} y={y(t)} className="axis" textAnchor="end" dominantBaseline="middle">{t}</text>
            </g>
          ))}
          <path d={area} style={{ fill: color }} className="area" />
          {/* pathLength=1 lets CSS draw the line in with stroke-dashoffset 1 → 0. */}
          <path d={line} fill="none" style={{ stroke: color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" pathLength={1} className="line-draw" />
          <line x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} className="baseline" />
          {[0, Math.floor((data.length - 1) / 2), data.length - 1].filter((v, i, a) => a.indexOf(v) === i && data[v]).map((i, k, a) => (
            <text key={i} x={x(i)} y={height - 6} className="axis" textAnchor={k === 0 ? "start" : k === a.length - 1 ? "end" : "middle"}>{shortDay(data[i].day)}</text>
          ))}
          {hover !== null && data[hover] && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={padT} y2={y(0)} className="crosshair" />
              {/* 2px surface ring keeps the marker readable where it overlaps the line. */}
              <circle cx={x(hover)} cy={y(data[hover].count)} r={5} style={{ fill: color, stroke: "var(--surface)" }} strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {hover !== null && data[hover] && (
        <Tooltip x={x(hover)} width={width}>
          <strong>{shortDay(data[hover].day)}</strong>
          <div className="tip-row">{valueLabel}<b>{data[hover].count}</b></div>
        </Tooltip>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ funnel ---

/** Horizontal funnel: each stage's bar is relative to the first stage, with step-to-step conversion. */
export function Funnel({ stages }: { stages: { stage: string; count: number }[] }) {
  const first = Math.max(1, stages[0]?.count ?? 1);
  return (
    <ol className="funnel">
      {stages.map((s, i) => {
        const prev = i ? stages[i - 1].count : null;
        const conv = prev ? Math.round((s.count / prev) * 100) : null;
        return (
          <li key={s.stage} style={{ animationDelay: `${i * 90}ms` }} title={`${s.stage}: ${s.count}`}>
            <div className="funnel-label"><span>{s.stage}</span><b>{s.count.toLocaleString()}</b></div>
            <div className="funnel-track"><div className="funnel-bar" style={{ width: `${(s.count / first) * 100}%`, animationDelay: `${i * 90}ms` }} /></div>
            {conv !== null && <div className="funnel-conv small muted">{conv}% of previous step</div>}
          </li>
        );
      })}
    </ol>
  );
}

// --------------------------------------------------------- horizontal bars ---

/** Labelled horizontal bars for a small set of categories (e.g. campaigns by status). One colour: magnitude, not identity. */
export function HBars({ rows }: { rows: { label: ReactNode; key: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="hbars">
      {rows.map((r, i) => (
        <li key={r.key} title={`${r.key}: ${r.value}`}>
          <span className="hbar-label">{r.label}</span>
          <span className="hbar-track"><span className="hbar" style={{ width: `${(r.value / max) * 100}%`, animationDelay: `${i * 60}ms` }} /></span>
          <b className="hbar-val">{r.value}</b>
        </li>
      ))}
    </ul>
  );
}
