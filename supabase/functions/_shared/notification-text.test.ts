import { describe, expect, it } from 'vitest'
import { describeNotification, formatInr, isNotificationKind, NOTIFICATION_KINDS, NOTIFICATION_TOPICS } from './notification-text.ts'

const group = { id: 'g1', name: 'Goa Trip', emoji: '🏖️' }
const expense = { id: 'e1', title: 'Dinner', amount_paise: 90000, category: 'food', version: 1 }

describe('formatInr', () => {
  it('groups digits the Indian way and shows paise only when there are some', () => {
    expect(formatInr(0)).toBe('₹0')
    expect(formatInr(90000)).toBe('₹900')
    expect(formatInr(12345678)).toBe('₹1,23,456.78')
    expect(formatInr(1000000000)).toBe('₹1,00,00,000')
    expect(formatInr(-4550)).toBe('−₹45.50')
  })
})

describe('describeNotification', () => {
  it('names every kind, in the settings topics exactly once', () => {
    const listed = NOTIFICATION_TOPICS.flatMap((t) => t.kinds.map((k) => k.kind))
    expect([...listed].sort()).toEqual([...NOTIFICATION_KINDS].sort())
    for (const kind of NOTIFICATION_KINDS) {
      expect(isNotificationKind(kind)).toBe(true)
      const text = describeNotification(kind, { group, expense, actor: 'Asha' })
      expect(text.title.length).toBeGreaterThan(3)
      expect(text.body.length).toBeGreaterThan(3)
    }
    expect(isNotificationKind('something_else')).toBe(false)
  })

  it('says who added you, and who joined', () => {
    expect(describeNotification('group_invitation', { group, actor: 'Asha' })).toEqual({
      title: 'You’re in 🏖️ Goa Trip',
      body: 'Asha added you to 🏖️ Goa Trip. Split expenses and settle up together.',
    })
    expect(describeNotification('new_member', { group, member: 'Rahul', actor: 'Asha' }).body).toBe('Asha added Rahul to 🏖️ Goa Trip.')
    expect(describeNotification('new_member', { group, member: 'Rahul' }).body).toBe('Rahul joined 🏖️ Goa Trip.')
  })

  it('asks for a review with your share, and says when it is a correction', () => {
    const review = describeNotification('expense_awaiting_approval', { group, expense, actor: 'Asha', share_paise: 45000 })
    expect(review.title).toBe('Review “Dinner”')
    expect(review.body).toBe('Asha added “Dinner” (₹900) in 🏖️ Goa Trip. Your share is ₹450. Accept it or dispute it.')
    const corrected = describeNotification('expense_awaiting_approval', { group, expense, actor: 'Asha', corrected: true, reason: 'Forgot the tip' })
    expect(corrected.title).toBe('“Dinner” was corrected')
    expect(corrected.body).toContain('now ₹900')
    expect(corrected.body).toContain('“Forgot the tip”')
  })

  it('disputes, corrections asked for and approvals', () => {
    expect(describeNotification('expense_disputed', { group, expense, actor: 'Rahul', reason: 'I wasn’t there' })).toEqual({
      title: 'Rahul disputed “Dinner”',
      body: 'In 🏖️ Goa Trip. “I wasn’t there” Look at it and correct it if needed.',
    })
    expect(describeNotification('expense_disputed', { group, expense, actor: 'Rahul', correction: true }).title).toBe('Rahul asked for a correction to “Dinner”')
    expect(describeNotification('expense_approved', { group, expense }).body).toBe(
      'It (₹900) was accepted by everyone in it, and is now in 🏖️ Goa Trip’s balances.',
    )
  })

  it('settlement plans, payments and reminders, with amounts', () => {
    expect(describeNotification('settlement_plan_created', { group, actor: 'Asha', pay_paise: 45000, receive_paise: 0 }).body).toBe(
      'Asha finalized the group’s expenses. You pay ₹450.',
    )
    expect(describeNotification('settlement_plan_created', { group, actor: 'Asha', pay_paise: 0, receive_paise: 90000 }).body).toContain('You receive ₹900.')
    expect(describeNotification('payment_confirmation_requested', { group, actor: 'Rahul', amount_paise: 45000 }).title).toBe('Did you get ₹450?')
    expect(describeNotification('payment_marked_paid', { group, actor: 'Asha', amount_paise: 45000, mode: 'confirmed' }).title).toBe(
      'Asha confirmed your ₹450 payment',
    )
    expect(describeNotification('payment_marked_paid', { group, actor: 'Asha', amount_paise: 45000, mode: 'recorded' }).title).toBe('Asha received ₹450 payment')
    expect(describeNotification('settlement_reminder', { group, to: 'Asha', amount_paise: 45000 }).title).toBe('Reminder: you owe Asha ₹450')
  })

  it('budgets at 80% and over, by name or category', () => {
    const budget = { name: null, category_name: 'Food', period: 'month', amount_paise: 1000000, spent_paise: 850000 }
    expect(describeNotification('budget_approaching', { budget })).toEqual({ title: 'Food budget at 85%', body: '₹8,500 of ₹10,000 this month.' })
    expect(describeNotification('budget_exceeded', { budget: { ...budget, name: 'Goa fund', period: 'custom', spent_paise: 1200000 } })).toEqual({
      title: 'Goa fund reached',
      body: '₹12,000 of ₹10,000 so far (120%).',
    })
    expect(describeNotification('budget_exceeded', { budget: { period: 'week', amount_paise: 100, spent_paise: 100 } }).title).toBe('Overall budget reached')
  })

  it('never fails on missing or odd data', () => {
    expect(describeNotification('expense_added', null)).toEqual({ title: 'New expense in your group', body: 'Someone added “An expense”. You aren’t part of it.' })
    expect(describeNotification('payment_confirmation_requested', { amount_paise: 'lots' }).title).toBe('Did you get a payment?')
    expect(describeNotification('unknown_kind', {})).toEqual({ title: 'Pocky', body: 'Something changed in Pocky.' })
  })
})
