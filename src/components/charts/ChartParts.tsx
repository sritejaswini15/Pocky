import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../ui'

/* The pieces every chart shares (Phase 10). Charts are plain SVG drawn from the data: thin marks,
   hairline grid, a tooltip on hover, tap and keyboard focus, and the numbers always reachable
   without it, in a table under the chart. Text uses the text colours, never a series colour. */

/** A chart's series: its name and colour (a CSS colour, such as var(--viz-own)). */
export type ChartSeries = { key: string; name: string; color: string }

/** The width of an element, following it as it resizes (640 where it can't be measured). */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(640)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      if (w > 0) setWidth(Math.round(w))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/**
 * Which point of a chart is being read: by pointer (hover, or a tap on a phone) or by keyboard
 * (the arrow keys move along the chart, Home and End jump to its ends).
 */
export function useActivePoint(count: number) {
  const [active, setActive] = useState<number | null>(null)
  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (count === 0) return
      const current = active ?? count - 1
      const next =
        e.key === 'ArrowRight' ? Math.min(count - 1, current + 1)
        : e.key === 'ArrowLeft' ? Math.max(0, current - 1)
        : e.key === 'Home' ? 0
        : e.key === 'End' ? count - 1
        : null
      if (next === null) return
      e.preventDefault()
      setActive(next)
    },
    [active, count],
  )
  return {
    active: active !== null && active < count ? active : null,
    setActive,
    containerProps: {
      tabIndex: 0,
      onKeyDown,
      onFocus: () => setActive((a) => a ?? (count > 0 ? count - 1 : null)),
      onBlur: () => setActive(null),
    },
  }
}

/** A legend: a swatch (a block for bars, a stroke for lines) beside each name. */
export function Legend({ items, className }: { items: (ChartSeries & { kind: 'bar' | 'line'; muted?: boolean })[]; className?: string }) {
  return (
    <ul className={cx('m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-[13px] text-mute', className)}>
      {items.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          {s.kind === 'bar' ? (
            <span aria-hidden="true" className="inline-block size-2.5 rounded-[3px]" style={{ background: s.color }} />
          ) : (
            <span aria-hidden="true" className="inline-block h-0.5 w-3.5 rounded-full" style={{ background: s.color }} />
          )}
          {s.name}
        </li>
      ))}
    </ul>
  )
}

/** The tooltip: the values lead, each keyed by a short stroke of its series' colour. */
export function Tooltip({
  x,
  width,
  heading,
  note,
  rows,
}: {
  x: number
  width: number
  heading: string
  note?: string | null
  rows: { key: string; color: string | null; value: string; name: string | null; strong?: boolean }[]
}) {
  const half = 84
  const left = Math.min(Math.max(x, half), Math.max(half, width - half))
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-0 z-10 w-max max-w-[168px] -translate-x-1/2 rounded-xl border border-line bg-panel px-2.5 py-1.5 text-[12px] shadow-soft"
      style={{ left }}
      data-testid="chart-tooltip"
    >
      <p className="m-0 text-mute">{heading}</p>
      {rows.map((r) => (
        <p key={r.key} className="m-0 flex items-center gap-1.5 whitespace-nowrap">
          {r.color && <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: r.color }} />}
          <b className={cx('tabular-nums', r.strong && 'text-[14px]')}>{r.value}</b>
          {r.name && <span className="text-mute">{r.name}</span>}
        </p>
      ))}
      {note && <p className="m-0 text-mute italic">{note}</p>}
    </div>
  )
}

/** The chart's frame: the keyboard and screen-reader layer, and what the reader is reading now. */
export function ChartFrame({
  label,
  readout,
  count,
  active,
  containerProps,
  widthRef,
  children,
  table,
}: {
  label: string
  /** What the point being read says, for screen readers ("Mon 7 Dec: ₹450"). */
  readout: string | null
  count: number
  active: number | null
  containerProps: ReturnType<typeof useActivePoint>['containerProps']
  widthRef: React.RefObject<HTMLDivElement | null>
  children: ReactNode
  table: ReactNode
}) {
  const hintId = useId()
  return (
    <div>
      <div
        ref={widthRef}
        role="group"
        aria-roledescription="chart"
        aria-label={label}
        aria-describedby={hintId}
        className="relative rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-bar/60"
        {...containerProps}
      >
        <span id={hintId} className="sr-only">
          {count > 1 ? 'Use the left and right arrow keys to read each point. The numbers are also in the table below.' : 'The numbers are also in the table below.'}
        </span>
        {children}
        <span className="sr-only" aria-live="polite">
          {active !== null ? readout : ''}
        </span>
      </div>
      {table}
    </div>
  )
}

/** Every number in the chart, as a table: the tooltip is never the only way to read one. */
export function ChartTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: { key: string; cells: string[] }[] }) {
  return (
    <details className="mt-2 text-sm">
      <summary className="inline-flex min-h-9 cursor-pointer items-center rounded-lg px-1 font-bold text-mute hover:text-ink">Show the numbers</summary>
      <div className="mt-1 max-h-72 overflow-auto rounded-xl border border-line">
        <table className="w-full border-collapse text-left text-[13px]">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 bg-panel">
            <tr>
              {columns.map((c, i) => (
                <th key={c} scope="col" className={cx('border-b border-line px-2.5 py-1.5 font-bold text-mute', i > 0 && 'text-right')}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-line last:border-0">
                {r.cells.map((c, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                      {c}
                    </th>
                  ) : (
                    <td key={i} className="px-2.5 py-1.5 text-right tabular-nums">
                      {c}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** Room for the y-axis labels, from the longest one (about 6.5px a character at 11px). */
export function axisWidth(labels: readonly string[]): number {
  return Math.max(28, Math.ceil(Math.max(0, ...labels.map((l) => l.length)) * 6.5) + 8)
}

const CHAR_WIDTH = 6.2

/**
 * Where the x-axis labels go: every `step`-th one counted back from the latest, each kept inside
 * minX..maxX, and any that would still touch its neighbour left out (the latest always shows).
 */
export function placeAxisLabels(points: { x: number; text: string }[], step: number, minX: number, maxX: number): { i: number; x: number; text: string }[] {
  const placed: { i: number; x: number; text: string; half: number }[] = []
  for (let i = points.length - 1; i >= 0; i -= step) {
    const p = points[i]!
    const half = (p.text.length * CHAR_WIDTH) / 2
    const x = Math.min(Math.max(p.x, minX + half), maxX - half)
    const next = placed.at(-1)
    if (next && next.x - x < next.half + half + 6) continue
    placed.push({ i, x, text: p.text, half })
  }
  return placed.reverse()
}
