import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { BarChart } from './BarChart'
import { placeAxisLabels } from './ChartParts'
import { LineChart } from './LineChart'
import { RankedBars } from './RankedBars'

/* The Insights charts (Phase 10): drawn from the data, read by hovering, tapping or the arrow keys,
   and every number also in a table. */

const SERIES = [
  { key: 'own', name: 'Your own', color: 'var(--viz-1)' },
  { key: 'group', name: 'Your share in groups', color: 'var(--viz-2)' },
]

const days = [
  { key: 'a', label: '9 Dec', title: 'Wed 9 Dec', values: null, note: 'Before your first record' },
  { key: 'b', label: '10 Dec', title: 'Thu 10 Dec', values: [45_000, 30_000] },
  { key: 'c', label: '11 Dec', title: 'Fri 11 Dec', values: [12_000, 0], partial: true, note: 'So far' },
]

describe('BarChart', () => {
  it('stacks each column’s parts, and draws nothing where there’s no data', () => {
    const { container } = render(<BarChart label="Spending by day" data={days} series={SERIES} />)
    const chart = screen.getByRole('group', { name: 'Spending by day' })
    expect(chart).toHaveAttribute('aria-roledescription', 'chart')
    // 10 Dec: two parts; 11 Dec: one (₹0 draws nothing); 9 Dec: none.
    const fills = [...container.querySelectorAll('path')].map((p) => p.getAttribute('fill'))
    expect(fills).toEqual(['var(--viz-1)', 'var(--viz-2)', 'var(--viz-1)'])
    // Amounts on the axis in full, under ₹10,000.
    expect(within(chart).getByText('₹800')).toBeInTheDocument()
  })

  it('a column’s tooltip gives its total and parts, on hover', () => {
    render(<BarChart label="Spending by day" data={days} series={SERIES} />)
    fireEvent.pointerEnter(screen.getAllByTestId('chart-hit')[1]!)
    const tip = screen.getByTestId('chart-tooltip')
    expect(tip).toHaveTextContent('Thu 10 Dec')
    expect(tip).toHaveTextContent('₹750')
    expect(tip).toHaveTextContent('₹450Your own')
    expect(tip).toHaveTextContent('₹300Your share in groups')
    fireEvent.pointerEnter(screen.getAllByTestId('chart-hit')[0]!)
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('Wed 9 DecBefore your first record')
  })

  it('reads with the keyboard: the latest first, then along with the arrow keys', async () => {
    const user = userEvent.setup()
    render(<BarChart label="Spending by day" data={days} series={SERIES} />)
    await user.tab()
    const chart = screen.getByRole('group', { name: 'Spending by day' })
    expect(chart).toHaveFocus()
    expect(chart).toHaveTextContent('Fri 11 Dec: ₹120 (Your own ₹120, Your share in groups ₹0), So far')
    await user.keyboard('{ArrowLeft}')
    expect(chart).toHaveTextContent('Thu 10 Dec: ₹750 (Your own ₹450, Your share in groups ₹300)')
    await user.keyboard('{Home}')
    expect(chart).toHaveTextContent('Wed 9 Dec: Before your first record')
    await user.keyboard('{End}')
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('Fri 11 Dec')
  })

  it('every number is in a table too', async () => {
    const user = userEvent.setup()
    render(<BarChart label="Spending by day" data={days} series={SERIES} />)
    await user.click(screen.getByText('Show the numbers'))
    const table = screen.getByRole('table', { name: 'Spending by day' })
    const rows = within(table).getAllByRole('row').map((r) => r.textContent)
    expect(rows).toEqual(['Your ownYour share in groupsTotal', 'Wed 9 Dec (Before your first record)———', 'Thu 10 Dec₹450₹300₹750', 'Fri 11 Dec (So far)₹120₹0₹120'])
  })

  it('a single series has no legend of its own and a one-column table; a target is drawn and labelled', async () => {
    const user = userEvent.setup()
    render(
      <BarChart
        label="Set aside each month"
        series={[{ key: 'saved', name: 'Set aside', color: 'var(--viz-1)' }]}
        data={[{ key: 'n', label: 'Nov', title: 'November 2026', values: [2_000_000] }]}
        reference={{ value: 5_000_000, label: 'Target ₹50,000' }}
      />,
    )
    expect(screen.getByText('Target ₹50,000')).toBeInTheDocument()
    // Compact amounts from ₹10,000 up.
    expect(screen.getByText('₹60K')).toBeInTheDocument()
    await user.click(screen.getByText('Show the numbers'))
    expect(within(screen.getByRole('table')).getAllByRole('row').map((r) => r.textContent)).toEqual(['Set aside', 'November 2026₹20,000'])
  })
})

describe('LineChart', () => {
  const props = {
    label: 'Running totals',
    labels: ['1', '2', '3', '4'],
    titles: ['Day 1', 'Day 2', 'Day 3', 'Day 4'],
    series: [
      { key: 'last', name: 'Last month', color: 'var(--viz-muted)', values: [100, 200, 300, 400], muted: true },
      { key: 'now', name: 'This month', color: 'var(--viz-1)', values: [500, null, 700, null] },
    ],
  }

  it('breaks a line where a value is missing, and marks each line’s latest point', () => {
    const { container } = render(<LineChart {...props} />)
    // Last month: one line; this month: two lone points (drawn as dots), plus its end dot.
    expect(container.querySelectorAll('polyline')).toHaveLength(1)
    expect(container.querySelectorAll('circle')).toHaveLength(3)
  })

  it('reads every series at a point, with the keyboard', async () => {
    const user = userEvent.setup()
    render(<LineChart {...props} />)
    await user.tab()
    const chart = screen.getByRole('group', { name: 'Running totals' })
    expect(chart).toHaveTextContent('Day 4: Last month ₹4, This month no record')
    await user.keyboard('{ArrowLeft}')
    expect(chart).toHaveTextContent('Day 3: Last month ₹3, This month ₹7')
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('Day 3₹3Last month₹7This month')
  })

  it('every value is in the table, a missing one as a dash', async () => {
    const user = userEvent.setup()
    render(<LineChart {...props} firstColumn="Day" />)
    await user.click(screen.getByText('Show the numbers'))
    expect(within(screen.getByRole('table')).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'DayLast monthThis month',
      'Day 1₹1₹5',
      'Day 2₹2—',
      'Day 3₹3₹7',
      'Day 4₹4—',
    ])
  })
})

describe('RankedBars', () => {
  it('lists every row with its value, the highest marked', () => {
    render(
      <RankedBars
        label="Spending by category"
        colors={['red', 'blue']}
        highlight="travel"
        rows={[
          { key: 'travel', label: 'Travel', emoji: '🛺', value: '₹3,450', detail: '37%', parts: [45_000, 300_000] },
          { key: 'food', label: 'Food', emoji: '🍜', value: '₹3,350', detail: '36%', parts: [335_000, 0] },
        ]}
      />,
    )
    const items = within(screen.getByRole('list', { name: 'Spending by category' })).getAllByRole('listitem')
    expect(items.map((i) => i.textContent)).toEqual(['🛺 TravelHighest37%₹3,450', '🍜 Food36%₹3,350'])
  })
})

describe('axis labels', () => {
  const points = (n: number, gap: number) => Array.from({ length: n }, (_, i) => ({ x: 40 + i * gap, text: `${i + 1} Dec` }))

  it('keeps the latest, every step-th before it, and none that touch', () => {
    expect(placeAxisLabels(points(10, 60), 3, 30, 640).map((l) => l.i)).toEqual([0, 3, 6, 9])
    // Squeezed together: those that would overlap are left out.
    const tight = placeAxisLabels(points(10, 20), 1, 30, 640)
    tight.slice(1).forEach((l, k) => expect(l.x - tight[k]!.x).toBeGreaterThanOrEqual(6))
    expect(tight.at(-1)!.i).toBe(9)
  })

  it('keeps labels inside the chart', () => {
    const [only] = placeAxisLabels([{ x: 400, text: '11 Dec' }], 1, 0, 400)
    expect(only!.x).toBeLessThanOrEqual(400 - (6 * 6.2) / 2)
  })
})
