import { formatPaise } from '../../lib/money'
import { axisAmount, compactTicks, labelStep, niceTicks } from '../../lib/insights'
import { axisWidth, ChartFrame, ChartTable, placeAxisLabels, Tooltip, useActivePoint, useWidth, type ChartSeries } from './ChartParts'

/* Lines over time: 2px strokes, a dot at each line's latest point, a crosshair and one tooltip
   for every series at the point being read. A gap in the data (null) breaks the line rather than
   drawing through it; a lone point is drawn as a dot. A recessive series (last month) is drawn
   in the muted grey, under the others. */

export type LineSeries = ChartSeries & {
  values: (number | null)[]
  /** Context, not the subject: drawn thinner, under the others. */
  muted?: boolean
}

const PLOT_TOP = 14
const AXIS_BOTTOM = 22

/** The pieces of a line, broken where a value is missing. */
function segments(values: (number | null)[]): { from: number; points: number[] }[] {
  const out: { from: number; points: number[] }[] = []
  let current: { from: number; points: number[] } | null = null
  values.forEach((v, i) => {
    if (v === null) {
      current = null
      return
    }
    if (!current) {
      current = { from: i, points: [] }
      out.push(current)
    }
    current.points.push(v)
  })
  return out
}

export function LineChart({
  label,
  labels,
  titles,
  series,
  height = 200,
  formatValue = formatPaise,
  caption,
  firstColumn = '',
}: {
  label: string
  /** The axis label of each point ("7 Dec"). */
  labels: string[]
  /** The tooltip's and table's heading for each point ("Mon 7 Dec"). */
  titles: string[]
  series: LineSeries[]
  height?: number
  formatValue?: (paise: number) => string
  caption?: string
  firstColumn?: string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const count = labels.length
  const { active, setActive, containerProps } = useActivePoint(count)

  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null))
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all))
  const compact = compactTicks(ticks)
  const tickLabels = ticks.map((t) => axisAmount(t, compact))
  const left = axisWidth(tickLabels)
  const plotW = Math.max(40, width - left - 10)
  const plotH = height - PLOT_TOP - AXIS_BOTTOM
  const lo = ticks[0]!
  const hi = ticks[ticks.length - 1]!
  const x = (i: number) => left + (count <= 1 ? plotW / 2 : (i / (count - 1)) * plotW)
  const y = (v: number) => PLOT_TOP + plotH - ((v - lo) / (hi - lo || 1)) * plotH
  const step = labelStep(count, plotW, Math.max(...labels.map((l) => l.length), 3) * 6.2)

  const readoutOf = (i: number) =>
    `${titles[i]}: ${series.map((s) => `${s.name} ${s.values[i] === null || s.values[i] === undefined ? 'no record' : formatValue(s.values[i]!)}`).join(', ')}`

  // The recessive series first, so the subject is drawn over them.
  const ordered = [...series].sort((a, b) => Number(!!b.muted) - Number(!!a.muted))

  return (
    <ChartFrame
      label={label}
      readout={active !== null ? readoutOf(active) : null}
      count={count}
      active={active}
      containerProps={containerProps}
      widthRef={ref}
      table={
        <ChartTable
          caption={caption ?? label}
          columns={[firstColumn, ...series.map((s) => s.name)]}
          rows={labels.map((_, i) => ({
            key: String(i),
            cells: [titles[i] ?? '', ...series.map((s) => (s.values[i] === null || s.values[i] === undefined ? '—' : formatValue(s.values[i]!)))],
          }))}
        />
      }
    >
      <svg
        width={width}
        height={height}
        className="block overflow-visible"
        onPointerLeave={() => setActive(null)}
        onPointerMove={(e) => {
          const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const px = e.clientX - box.left
          const i = count <= 1 ? 0 : Math.round(((px - left) / plotW) * (count - 1))
          setActive(Math.max(0, Math.min(count - 1, i)))
        }}
        onPointerDown={(e) => {
          const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const px = e.clientX - box.left
          const i = count <= 1 ? 0 : Math.round(((px - left) / plotW) * (count - 1))
          setActive(Math.max(0, Math.min(count - 1, i)))
        }}
      >
        {ticks.map((t, i) => (
          <g key={t}>
            <line
              x1={left}
              x2={left + plotW}
              y1={y(t)}
              y2={y(t)}
              stroke={t === 0 ? 'var(--mute)' : 'var(--line)'}
              strokeOpacity={t === 0 ? 0.45 : 1}
              strokeWidth={1}
              shapeRendering="crispEdges"
            />
            <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--mute)" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {tickLabels[i]}
            </text>
          </g>
        ))}
        {placeAxisLabels(
          labels.map((text, i) => ({ x: x(i), text })),
          step,
          left - 4,
          width - 2,
        ).map((l) => (
          <text key={l.i} x={l.x} y={height - 6} textAnchor="middle" fontSize={11} fill="var(--mute)">
            {l.text}
          </text>
        ))}
        {active !== null && <line x1={x(active)} x2={x(active)} y1={PLOT_TOP} y2={PLOT_TOP + plotH} stroke="var(--mute)" strokeOpacity={0.5} strokeWidth={1} />}
        {ordered.map((s) =>
          segments(s.values).map((seg) =>
            seg.points.length === 1 ? (
              <circle key={`${s.key}-${seg.from}`} cx={x(seg.from)} cy={y(seg.points[0]!)} r={3} fill={s.color} />
            ) : (
              <polyline
                key={`${s.key}-${seg.from}`}
                points={seg.points.map((v, k) => `${x(seg.from + k)},${y(v)}`).join(' ')}
                fill="none"
                stroke={s.color}
                strokeWidth={s.muted ? 1.5 : 2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ),
          ),
        )}
        {/* A dot at each line's latest point, ringed in the surface colour. */}
        {ordered.map((s) => {
          let last = -1
          s.values.forEach((v, i) => {
            if (v !== null) last = i
          })
          if (last < 0 || s.muted) return null
          return <circle key={`${s.key}-end`} cx={x(last)} cy={y(s.values[last]!)} r={4} fill={s.color} stroke="var(--panel)" strokeWidth={2} />
        })}
        {active !== null &&
          ordered.map((s) =>
            s.values[active] === null || s.values[active] === undefined ? null : (
              <circle key={`${s.key}-active`} cx={x(active)} cy={y(s.values[active]!)} r={4} fill={s.color} stroke="var(--panel)" strokeWidth={2} />
            ),
          )}
      </svg>
      {active !== null && (
        <Tooltip
          x={x(active)}
          width={width}
          heading={titles[active] ?? ''}
          rows={series.map((s) => ({
            key: s.key,
            color: s.color,
            value: s.values[active] === null || s.values[active] === undefined ? '—' : formatValue(s.values[active]!),
            name: s.name,
          }))}
        />
      )}
    </ChartFrame>
  )
}
