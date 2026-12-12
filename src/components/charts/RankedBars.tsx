import { cx } from '../ui'

/* Ranked horizontal bars: the part-to-whole chart (categories, merchants, groups), largest first,
   every value written beside its bar so nothing needs hovering. Bars are 8px, square at the start
   and rounded at the end, scaled to the largest row; a row of two parts (your own, your share in
   groups) splits its bar with a 2px gap. */

export type RankedRow = {
  key: string
  label: string
  emoji?: string
  /** The amount, already formatted ("₹4,200"). */
  value: string
  /** What's under the label ("34% · 6 expenses"). */
  detail?: string
  /** The row's parts (paise, at least 0), drawn in the series' colours. */
  parts: number[]
}

export function RankedBars({
  label,
  rows,
  colors,
  highlight,
}: {
  /** What the list ranks, for screen readers ("Spending by category"). */
  label: string
  rows: RankedRow[]
  colors: string[]
  /** The key of the row to mark as the highest. */
  highlight?: string | null
}) {
  const max = Math.max(1, ...rows.map((r) => r.parts.reduce((s, p) => s + Math.max(0, p), 0)))
  return (
    <ol aria-label={label} className="m-0 grid list-none gap-3 p-0">
      {rows.map((r) => {
        const total = r.parts.reduce((s, p) => s + Math.max(0, p), 0)
        const widths = r.parts.map((p) => (Math.max(0, p) / max) * 100)
        const drawn = widths.map((w, i) => ({ w, i })).filter((p) => p.w > 0)
        return (
          <li key={r.key} className="grid gap-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0">
                <span className="font-bold">
                  {r.emoji && <span aria-hidden="true">{r.emoji} </span>}
                  {r.label}
                </span>
                {highlight === r.key && <span className="ml-1.5 rounded-full bg-chip px-2 py-0.5 text-[11px] font-bold text-mute">Highest</span>}
                {r.detail && <span className="block text-[13px] text-mute">{r.detail}</span>}
              </span>
              <b className="shrink-0 tabular-nums">{r.value}</b>
            </div>
            <div aria-hidden="true" className="flex h-2 gap-0.5" style={{ width: `${Math.max(total > 0 ? 1 : 0, (total / max) * 100)}%` }}>
              {drawn.map((p, k) => (
                <span
                  key={p.i}
                  className={cx('h-full', k === drawn.length - 1 && 'rounded-r-[4px]')}
                  style={{ flexGrow: p.w, flexBasis: 0, minWidth: 2, background: colors[p.i] }}
                />
              ))}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
