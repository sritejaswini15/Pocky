import { formatPaise } from '../../lib/money'
import { axisAmount, compactTicks, labelStep, niceTicks } from '../../lib/insights'
import { axisWidth, ChartFrame, ChartTable, placeAxisLabels, Tooltip, useActivePoint, useWidth, type ChartSeries } from './ChartParts'

/* Columns over time or across a few labels, stacked when there's more than one series. Each column
   is at most 24px wide and grows from a single baseline (rounded at its far end, square at the
   baseline); stacked parts are kept apart by a 2px gap in the surface colour. A column still in
   progress (this week so far) is drawn lighter and says so. A column with no data (before your
   records start) draws nothing, rather than a misleading ₹0. */

export type BarDatum = {
  key: string
  /** The axis label ("7 Dec"). */
  label: string
  /** The tooltip's and table's heading ("Mon 7 Dec"). */
  title: string
  /** One value (paise) per series; null: no data for this column. */
  values: number[] | null
  /** Still in progress, or only part of the period. */
  partial?: boolean
  note?: string | null
}

const PLOT_TOP = 14
const AXIS_BOTTOM = 22
const BAR_MAX = 24
const GAP = 2
const RADIUS = 4

/** A column's path: square at the baseline, rounded at the far end (up for positive, down for negative). */
function columnPath(x: number, y0: number, y1: number, w: number, roundEnd: boolean): string {
  const top = Math.min(y0, y1)
  const h = Math.abs(y1 - y0)
  if (h <= 0) return ''
  const r = roundEnd ? Math.min(RADIUS, w / 2, h) : 0
  if (y1 <= y0) {
    // Upwards: rounded at the top.
    return `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${top + h}Z`
  }
  // Downwards: rounded at the bottom.
  return `M${x},${top}V${top + h - r}Q${x},${top + h} ${x + r},${top + h}H${x + w - r}Q${x + w},${top + h} ${x + w},${top + h - r}V${top}Z`
}

export function BarChart({
  label,
  data,
  series,
  height = 200,
  reference,
  formatValue = formatPaise,
  caption,
}: {
  /** What the chart shows, for screen readers ("Spending by day, 12 Nov – 11 Dec"). */
  label: string
  data: BarDatum[]
  series: ChartSeries[]
  height?: number
  /** A level to compare against (a target), drawn as a labelled line. */
  reference?: { value: number; label: string } | null
  formatValue?: (paise: number) => string
  caption?: string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const { active, setActive, containerProps } = useActivePoint(data.length)
  const stacked = series.length > 1

  const sums = data.map((d) => {
    if (!d.values) return { up: 0, down: 0 }
    return {
      up: d.values.reduce((s, v) => s + Math.max(0, v), 0),
      down: d.values.reduce((s, v) => s + Math.min(0, v), 0),
    }
  })
  const max = Math.max(0, ...sums.map((s) => s.up), reference?.value ?? 0)
  const min = Math.min(0, ...sums.map((s) => s.down))
  const ticks = niceTicks(min, max)
  const compact = compactTicks(ticks)
  const tickLabels = ticks.map((t) => axisAmount(t, compact))
  const left = axisWidth(tickLabels)
  const plotW = Math.max(40, width - left - 4)
  const plotH = height - PLOT_TOP - AXIS_BOTTOM
  const lo = ticks[0]!
  const hi = ticks[ticks.length - 1]!
  const y = (v: number) => PLOT_TOP + plotH - ((v - lo) / (hi - lo || 1)) * plotH
  const band = plotW / Math.max(1, data.length)
  const barW = Math.max(2, Math.min(BAR_MAX, band * 0.62))
  const step = labelStep(data.length, plotW, Math.max(...data.map((d) => d.label.length), 3) * 6.2)

  const total = (d: BarDatum) => (d.values ?? []).reduce((s, v) => s + v, 0)
  const readoutOf = (d: BarDatum) => {
    if (!d.values) return `${d.title}: ${d.note ?? 'no records'}`
    const parts = stacked ? series.map((s, i) => `${s.name} ${formatValue(d.values![i] ?? 0)}`).join(', ') : ''
    return `${d.title}: ${formatValue(total(d))}${stacked ? ` (${parts})` : ''}${d.partial && d.note ? `, ${d.note}` : ''}`
  }
  const current = active !== null ? data[active] : null

  return (
    <ChartFrame
      label={label}
      readout={current ? readoutOf(current) : null}
      count={data.length}
      active={active}
      containerProps={containerProps}
      widthRef={ref}
      table={
        <ChartTable
          caption={caption ?? label}
          columns={['', ...(stacked ? [...series.map((s) => s.name), 'Total'] : [series[0]?.name ?? 'Amount'])]}
          rows={data.map((d) => ({
            key: d.key,
            cells: [
              `${d.title}${(d.partial || !d.values) && d.note ? ` (${d.note})` : ''}`,
              ...(d.values
                ? stacked
                  ? [...series.map((_, i) => formatValue(d.values![i] ?? 0)), formatValue(total(d))]
                  : [formatValue(total(d))]
                : series.map(() => '—').concat(stacked ? ['—'] : [])),
            ],
          }))}
        />
      }
    >
      <svg width={width} height={height} className="block overflow-visible" onPointerLeave={() => setActive(null)}>
        {/* Gridlines and the y-axis. */}
        {ticks.map((t, i) => (
          <g key={t}>
            <line x1={left} x2={left + plotW} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} shapeRendering="crispEdges" />
            <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--mute)" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {tickLabels[i]}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x0 = left + i * band
          const bx = x0 + (band - barW) / 2
          const parts: { key: string; path: string; color: string }[] = []
          if (d.values) {
            let up = 0
            let down = 0
            const positives = d.values.map((v, j) => ({ v, j })).filter((p) => p.v > 0)
            const negatives = d.values.map((v, j) => ({ v, j })).filter((p) => p.v < 0)
            positives.forEach((p, k) => {
              const last = k === positives.length - 1
              const y0 = y(up) - (k > 0 ? GAP / 2 : 0)
              const y1 = y(up + p.v) + (last ? 0 : GAP / 2)
              up += p.v
              if (y0 - y1 > 0.5) parts.push({ key: `u${p.j}`, path: columnPath(bx, y0, y1, barW, last), color: series[p.j]!.color })
            })
            negatives.forEach((p, k) => {
              const last = k === negatives.length - 1
              const y0 = y(down) + (k > 0 ? GAP / 2 : 0)
              const y1 = y(down + p.v) - (last ? 0 : GAP / 2)
              down += p.v
              if (y1 - y0 > 0.5) parts.push({ key: `d${p.j}`, path: columnPath(bx, y0, y1, barW, last), color: series[p.j]!.color })
            })
          }
          return (
            <g key={d.key} opacity={d.partial ? 0.55 : 1}>
              {active === i && <rect x={x0 + 1} y={PLOT_TOP} width={Math.max(0, band - 2)} height={plotH} rx={6} fill="var(--chip)" />}
              {parts.map((p) => (
                <path key={p.key} d={p.path} fill={p.color} />
              ))}
            </g>
          )
        })}
        {/* The baseline. */}
        <line x1={left} x2={left + plotW} y1={y(0)} y2={y(0)} stroke="var(--mute)" strokeOpacity={0.45} strokeWidth={1} shapeRendering="crispEdges" />
        {reference && reference.value > 0 && (
          <g>
            <line x1={left} x2={left + plotW} y1={y(reference.value)} y2={y(reference.value)} stroke="var(--mute)" strokeWidth={1} strokeDasharray="4 3" />
            <text x={left + plotW} y={y(reference.value) - 4} textAnchor="end" fontSize={11} fill="var(--mute)">
              {reference.label}
            </text>
          </g>
        )}
        {/* The x-axis labels, thinned so they don't collide, counted back from the latest. */}
        {placeAxisLabels(
          data.map((d, i) => ({ x: left + i * band + band / 2, text: d.label })),
          step,
          left,
          width - 2,
        ).map((l) => (
          <text key={l.i} x={l.x} y={height - 6} textAnchor="middle" fontSize={11} fill="var(--mute)">
            {l.text}
          </text>
        ))}
        {/* Hit areas: the whole column's band, bigger than the mark. */}
        {data.map((d, i) => (
          <rect
            key={d.key}
            x={left + i * band}
            y={PLOT_TOP}
            width={band}
            height={plotH}
            fill="transparent"
            onPointerEnter={() => setActive(i)}
            onPointerDown={() => setActive(i)}
            data-testid="chart-hit"
          />
        ))}
      </svg>
      {current && (
        <Tooltip
          x={left + active! * band + band / 2}
          width={width}
          heading={current.title}
          note={current.values ? (current.partial ? current.note : null) : (current.note ?? 'No records')}
          rows={
            !current.values
              ? []
              : stacked
                ? [
                    { key: 'total', color: null, value: formatValue(total(current)), name: null, strong: true },
                    ...series.map((s, j) => ({ key: s.key, color: s.color, value: formatValue(current.values![j] ?? 0), name: s.name })),
                  ]
                : [{ key: 'v', color: null, value: formatValue(total(current)), name: null, strong: true }]
          }
        />
      )}
    </ChartFrame>
  )
}
