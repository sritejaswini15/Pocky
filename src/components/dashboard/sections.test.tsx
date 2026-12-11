/**
 * The dashboard sections are ready for future modules: these tests feed them through `remote`
 * sources with TEST-ONLY fixtures to check the loading, error and data states. Production code
 * never uses fixtures; there every source is still `notYet(...)`.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderWithAuth } from '../../../tests/support/render-app'
import type { ActivityItem, GroupSummary } from '../../data/dashboard'
import { remote, SourceError } from '../../data/source'
import { FinancialOverview } from './FinancialOverview'
import { GroupsOverview } from './GroupsOverview'
import { RecentActivity } from './RecentActivity'
import { budgetPercent, SpendingOverview } from './SpendingOverview'

const never = <T,>() => new Promise<T>(() => {})
const today = new Date()
const at = (h: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, 15).toISOString()

const GROUP_FIXTURES: GroupSummary[] = [
  { id: 'g1', name: 'Goa Trip', emoji: '🏖️', tint: '#FFE0C2', memberCount: 5, lastActivity: { text: 'Rahul added Sunset dinner', at: at(9) }, myBalancePaise: 210_050 },
  { id: 'g2', name: 'Roommates', emoji: '🏠', tint: '#D4F5DD', memberCount: 4, lastActivity: null, myBalancePaise: -60_000 },
  { id: 'g3', name: 'Family', emoji: '💛', tint: '#D6ECFB', memberCount: 1, lastActivity: { text: 'Mum paid you', at: '2026-11-28T10:00:00Z' }, myBalancePaise: 0 },
]

describe('FinancialOverview states', () => {
  it('renders real figures in rupees, a skeleton while loading, and a retryable error', async () => {
    const user = userEvent.setup()
    let failures = 1
    renderWithAuth(
      <FinancialOverview
        sources={{
          availableBalance: remote('t.balance', async () => 1_234_550),
          youOwe: remote('t.owe', () => never<number>()),
          youAreOwed: remote('t.owed', async () => {
            if (failures-- > 0) throw new SourceError('nope')
            return 50_000
          }),
          pendingApprovals: remote('t.approvals', async () => 3),
          savingsReserved: remote('t.reserved', async () => null),
        }}
      />,
    )
    const cards = screen.getAllByRole('listitem')
    await waitFor(() => expect(cards[0]).toHaveTextContent('₹12,345.50'))
    expect(cards[3]).toHaveTextContent('Loading You owe')
    expect(within(cards[4]!).getByRole('alert')).toHaveTextContent("Couldn't load.")
    await user.click(within(cards[4]!).getByRole('button', { name: /retry/i }))
    await waitFor(() => expect(cards[4]).toHaveTextContent('₹500'))
    expect(cards[5]).toHaveTextContent('3')
    // A figure that isn't known yet is a dash, never ₹0: the balance's card says how to give it.
    expect(cards[1]).toHaveTextContent('—')
    expect(cards[1]).toHaveTextContent('Not known yet.')
  })
})

describe('GroupsOverview states', () => {
  it('lists groups with emoji, member count, latest activity and the user’s balance', async () => {
    renderWithAuth(<GroupsOverview source={remote('t.groups', async () => GROUP_FIXTURES)} />)
    const rows = await screen.findAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Goa Trip')
    expect(rows[0]).toHaveTextContent('5 members · Rahul added Sunset dinner')
    expect(rows[0]).toHaveTextContent('9:15 am')
    expect(rows[0]).toHaveTextContent('You get ₹2,100.50')
    expect(rows[1]).toHaveTextContent('No activity yet')
    expect(rows[1]).toHaveTextContent('You owe ₹600')
    expect(rows[2]).toHaveTextContent('1 member')
    expect(rows[2]).toHaveTextContent('All settled')
  })

  it('distinguishes "no groups" from "groups not built yet", and shows skeleton/error', async () => {
    const { unmount } = renderWithAuth(<GroupsOverview source={remote('t.none', async () => [])} />)
    expect(await screen.findByText("You're not in any groups yet")).toBeInTheDocument()
    unmount()

    const loading = renderWithAuth(<GroupsOverview source={remote('t.slow', () => never<GroupSummary[]>())} />)
    expect(screen.getByText('Loading your groups')).toBeInTheDocument()
    loading.unmount()

    renderWithAuth(<GroupsOverview source={remote('t.fail', async () => Promise.reject(new Error('x')))} />)
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load this right now.")
  })
})

describe('RecentActivity states', () => {
  it('shows expenses, payments, settlements and pending actions', async () => {
    const items: ActivityItem[] = [
      { id: 'a1', kind: 'group-expense', title: 'Ferry tickets', detail: 'Goa Trip · You paid', amountPaise: 92_000, at: at(8) },
      { id: 'a2', kind: 'payment', title: 'Kabir paid you', detail: 'Roommates', amountPaise: 41_250, at: at(7) },
      { id: 'a3', kind: 'pending', title: 'Approve Wi-Fi bill', detail: 'Roommates · waiting on you', amountPaise: null, at: at(6) },
    ]
    renderWithAuth(<RecentActivity source={remote('t.activity', async () => items)} />)
    const rows = await screen.findAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Ferry tickets')
    expect(rows[0]).toHaveTextContent('₹920')
    expect(rows[1]).toHaveTextContent('Payment:')
    expect(rows[1]).toHaveTextContent('₹412.50')
    expect(rows[2]).toHaveTextContent('Needs your action:')
    expect(rows[2]!.textContent).not.toMatch(/₹/)
  })
})

describe('SpendingOverview states', () => {
  it('lists category and period figures and shows budget progress', async () => {
    renderWithAuth(
      <SpendingOverview
        sources={{
          categories: remote('t.cat', async () => [{ category: 'Food', emoji: '🍜', paise: 245_000 }]),
          weekly: remote('t.week', async () => []),
          monthly: remote('t.month', async () => [{ label: 'November', paise: 1_820_000 }]),
          budget: remote('t.budget', async () => ({ spentPaise: 1_500_000, limitPaise: 2_000_000 })),
        }}
      />,
    )
    expect(await screen.findByText('₹2,450')).toBeInTheDocument()
    expect(screen.getByText('Nothing spent this week.')).toBeInTheDocument()
    expect(screen.getByText('₹18,200')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Budget used' })).toHaveAttribute('aria-valuenow', '75')
  })

  it('computes budget progress with integers and caps the bar', () => {
    expect(budgetPercent({ spentPaise: 1, limitPaise: 3 })).toBe(33)
    expect(budgetPercent({ spentPaise: 5_000, limitPaise: 2_000 })).toBe(100)
    expect(budgetPercent({ spentPaise: 5_000, limitPaise: 0 })).toBe(0)
  })
})
