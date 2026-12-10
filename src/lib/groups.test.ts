import { describe, expect, it } from 'vitest'
import {
  activityAmount,
  activityText,
  activityTitle,
  describeGroupError,
  isMoneyActivity,
  messageLength,
  normalizeMessage,
  filterGroups,
  groupChanges,
  groupFormSchema,
  inviteExpiryLabel,
  maskedPhone,
  memberDisplayName,
  membersSummary,
  normalizeDescription,
  type Group,
  type GroupActivity,
} from './groups'

const ME = '11111111-1111-4111-8111-111111111111'

function activity(overrides: Partial<GroupActivity>): GroupActivity {
  return {
    id: 1,
    kind: 'group_created',
    actorId: ME,
    actorName: 'Asha',
    actorAvatarEmoji: '🦊',
    actorAvatarUrl: null,
    subjectId: null,
    subjectName: null,
    details: {},
    body: null,
    at: '2026-12-06T10:00:00Z',
    ...overrides,
  }
}

function group(overrides: Partial<Group>): Group {
  return {
    id: 'g',
    name: 'Group',
    emoji: '🏖️',
    theme: 'peach',
    description: null,
    status: 'active',
    archivedAt: null,
    createdBy: ME,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    myRole: 'admin',
    joinedAt: '2026-12-01T10:00:00Z',
    memberCount: 1,
    pendingCount: 0,
    membersCanAdd: true,
    canAddMembers: true,
    myBalancePaise: 0,
    totalSpentPaise: 0,
    myPaidPaise: 0,
    lastActivity: null,
    ...overrides,
  }
}

describe('group form validation (mirrors the database constraints)', () => {
  const valid = { name: 'Goa Trip', emoji: '🏖️', theme: 'peach', description: '' }

  it('tidies the name and turns an empty description into null', () => {
    expect(groupFormSchema.parse({ ...valid, name: '  Goa   Trip  ' })).toEqual({ name: 'Goa Trip', emoji: '🏖️', theme: 'peach', description: null })
  })

  it.each([
    ['empty', '   ', 'Give your group a name.'],
    ['too long', 'x'.repeat(51), 'Keep it under 50 characters.'],
    ['control characters', 'Goa\u0007', 'That name has characters we can’t use.'],
  ])('rejects a %s name', (_case, name, message) => {
    const result = groupFormSchema.safeParse({ ...valid, name })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe(message)
  })

  it('accepts 50 characters exactly', () => {
    expect(groupFormSchema.safeParse({ ...valid, name: 'x'.repeat(50) }).success).toBe(true)
  })

  it('requires an emoji icon and a known colour', () => {
    expect(groupFormSchema.safeParse({ ...valid, emoji: undefined }).success).toBe(false)
    expect(groupFormSchema.safeParse({ ...valid, emoji: 'goa' }).success).toBe(false)
    expect(groupFormSchema.safeParse({ ...valid, emoji: '🧑🏽‍💻' }).success).toBe(true)
    expect(groupFormSchema.safeParse({ ...valid, theme: 'neon' }).success).toBe(false)
  })

  it('caps descriptions at 300 characters', () => {
    expect(groupFormSchema.safeParse({ ...valid, description: 'x'.repeat(300) }).success).toBe(true)
    expect(groupFormSchema.safeParse({ ...valid, description: 'x'.repeat(301) }).success).toBe(false)
  })
})

describe('normalizeDescription', () => {
  it('keeps line breaks but trims lines, collapses spaces and extra blank lines', () => {
    expect(normalizeDescription('  Beach,   scooters \r\n\r\n\r\n and  sunsets  ')).toBe('Beach, scooters\n\nand sunsets')
  })
  it('returns null for whitespace only', () => {
    expect(normalizeDescription(' \n\t ')).toBeNull()
  })
})

describe('activityText', () => {
  it('says "You" for the signed-in user and names others', () => {
    expect(activityText(activity({}), ME)).toBe('You created the group')
    expect(activityText(activity({ actorId: 'other', actorName: 'Priya' }), ME)).toBe('Priya created the group')
    expect(activityText(activity({ actorId: null, actorName: null }), ME)).toBe('Someone created the group')
  })

  it('describes each kind of change', () => {
    expect(activityText(activity({ kind: 'group_renamed', details: { from: 'Goa', to: 'Goa 2026' } }), ME)).toBe('You renamed the group to “Goa 2026”')
    expect(activityText(activity({ kind: 'emoji_changed', details: { to: '🌴' } }), ME)).toBe('You changed the icon to 🌴')
    expect(activityText(activity({ kind: 'theme_changed', details: { to: 'mint' } }), ME)).toBe('You changed the colour to mint')
    expect(activityText(activity({ kind: 'description_changed' }), ME)).toBe('You updated the description')
    expect(activityText(activity({ kind: 'group_archived' }), ME)).toBe('You archived the group')
    expect(activityText(activity({ kind: 'group_restored' }), ME)).toBe('You restored the group')
    expect(activityText(activity({ kind: 'member_left', actorId: 'x', actorName: 'Rahul' }), ME)).toBe('Rahul left the group')
    expect(activityText(activity({ kind: 'admin_assigned', actorId: null, subjectId: 'x', subjectName: 'Priya' }), ME)).toBe('Priya is now an admin')
    expect(activityText(activity({ kind: 'admin_assigned', actorId: null, subjectId: ME, subjectName: 'Asha' }), ME)).toBe('You are now an admin')
    expect(activityText(activity({ kind: 'something_new' }), ME)).toBe('You updated the group')
  })
})

describe('describeGroupError', () => {
  it('turns database error codes into friendly messages', () => {
    expect(describeGroupError({ code: 'PKY01' }, 'leave').message).toMatch(/settle up before leaving/i)
    expect(describeGroupError({ code: 'PKY01' }, 'delete').message).toMatch(/settle up before deleting/i)
    expect(describeGroupError({ code: 'PKY02' }, 'leave').message).toMatch(/only member/i)
    expect(describeGroupError({ code: 'PKY03' }, 'update').message).toMatch(/archived/i)
    expect(describeGroupError({ code: '42501' }, 'archive').message).toMatch(/admins/i)
    expect(describeGroupError({ code: '23514' }, 'create').message).toMatch(/not accepted/i)
    expect(describeGroupError({ code: 'PGRST301', message: 'JWT expired' }, 'load').message).toMatch(/session has ended/i)
    expect(describeGroupError({ message: 'TypeError: Failed to fetch' }, 'create').message).toBe("We couldn't create the group. Please try again.")
  })

  it('never shows raw database messages', () => {
    expect(describeGroupError({ code: 'XX000', message: 'internal: relation "x" does not exist' }, 'update').message).not.toMatch(/relation/)
  })
})

describe('groupChanges', () => {
  it('returns only the fields that changed', () => {
    const g = group({ name: 'Goa', emoji: '🏖️', theme: 'peach', description: null })
    expect(groupChanges(g, { name: 'Goa', emoji: '🏖️', theme: 'peach', description: null })).toEqual({})
    expect(groupChanges(g, { name: 'Goa 2026', emoji: '🏖️', theme: 'mint', description: 'Beach' })).toEqual({ name: 'Goa 2026', theme: 'mint', description: 'Beach' })
  })
})

describe('filterGroups', () => {
  const groups = [
    group({ id: 'a', name: 'Goa Trip', description: 'Beach & scooters', lastActivity: activity({ at: '2026-12-05T10:00:00Z' }) }),
    group({ id: 'b', name: 'Roommates', createdAt: '2026-12-06T09:00:00Z' }),
    group({ id: 'c', name: 'café club', status: 'archived', lastActivity: activity({ at: '2026-12-04T10:00:00Z' }) }),
  ]
  const ids = (list: Group[]) => list.map((g) => g.id)

  it('filters by status and sorts by latest activity by default', () => {
    expect(ids(filterGroups(groups, { query: '', status: 'active', sort: 'recent' }))).toEqual(['b', 'a'])
    expect(ids(filterGroups(groups, { query: '', status: 'archived', sort: 'recent' }))).toEqual(['c'])
    expect(ids(filterGroups(groups, { query: '', status: 'all', sort: 'name' }))).toEqual(['c', 'a', 'b'])
  })

  it('searches names and descriptions, ignoring case and accents', () => {
    expect(ids(filterGroups(groups, { query: 'SCOOT', status: 'all', sort: 'recent' }))).toEqual(['a'])
    expect(ids(filterGroups(groups, { query: 'Cafe', status: 'all', sort: 'recent' }))).toEqual(['c'])
    expect(ids(filterGroups(groups, { query: 'goa beach', status: 'all', sort: 'recent' }))).toEqual(['a'])
    expect(ids(filterGroups(groups, { query: 'cafe', status: 'active', sort: 'recent' }))).toEqual([])
  })
})

describe('members and invitations', () => {
  const BILAL = '22222222-2222-4222-8222-222222222222'

  it('describes membership events from the reader’s point of view', () => {
    expect(activityText(activity({ kind: 'member_added', subjectId: BILAL, subjectName: 'Bilal' }), ME)).toBe('You added Bilal')
    expect(activityText(activity({ kind: 'member_added', actorId: BILAL, actorName: 'Bilal', subjectId: ME, subjectName: 'Asha' }), ME)).toBe(
      'Bilal added you',
    )
    expect(activityText(activity({ kind: 'member_invited', details: { name: 'Esha' } }), ME)).toBe('You invited Esha')
    expect(activityText(activity({ kind: 'member_invited', actorId: BILAL, actorName: 'Bilal', details: { name: '•••• 0099' } }), ME)).toBe(
      'Bilal invited •••• 0099',
    )
    expect(activityText(activity({ kind: 'invitation_cancelled', details: { name: 'Esha' } }), ME)).toBe('You cancelled the invitation for Esha')
    expect(activityText(activity({ kind: 'member_removed', subjectId: BILAL, subjectName: 'Bilal' }), ME)).toBe('You removed Bilal')
    expect(activityText(activity({ kind: 'role_changed', subjectId: BILAL, subjectName: 'Bilal', details: { role: 'admin' } }), ME)).toBe(
      'You made Bilal an admin',
    )
    expect(activityText(activity({ kind: 'role_changed', subjectId: BILAL, subjectName: 'Bilal', details: { role: 'member' } }), ME)).toBe(
      'You made Bilal a member',
    )
    expect(activityText(activity({ kind: 'role_changed', subjectId: ME, details: { role: 'member' } }), ME)).toBe('You stepped down as admin')
    expect(activityText(activity({ kind: 'member_joined', actorId: BILAL, actorName: 'Bilal' }), ME)).toBe('Bilal joined the group')
    expect(activityText(activity({ kind: 'permissions_changed', details: { members_can_add: false } }), ME)).toBe('You let only admins add people')
    expect(activityText(activity({ kind: 'permissions_changed', details: { members_can_add: true } }), ME)).toBe('You let every member add people')
  })

  it('explains each refusal from the members functions', () => {
    expect(describeGroupError({ code: 'PKY04' }, 'add-member').message).toMatch(/full/)
    expect(describeGroupError({ code: 'PKY05' }, 'add-member').message).toMatch(/a lot of people/)
    expect(describeGroupError({ code: 'PKY06' }, 'add-member').message).toMatch(/already in this group/)
    expect(describeGroupError({ code: 'PKY07' }, 'remove-member').message).toMatch(/leave the group instead/)
    expect(describeGroupError({ code: 'PKY08' }, 'change-role').message).toMatch(/at least one admin/)
    expect(describeGroupError({ code: 'PKY09' }, 'join').message).toMatch(/isn't valid any more/)
    expect(describeGroupError({ code: 'PKY10' }, 'join').message).toMatch(/expired/)
    expect(describeGroupError({ code: 'PKY11' }, 'join').message).toMatch(/already been used/)
    expect(describeGroupError({ code: 'PKY01' }, 'remove-member').message).toMatch(/before removing them/)
    expect(describeGroupError({ code: '42501' }, 'add-member').message).toMatch(/can't add people/)
    expect(describeGroupError({ code: '42501' }, 'cancel-invite').message).toMatch(/whoever sent the invitation/)
    expect(describeGroupError({ code: '22023' }, 'add-member').message).toMatch(/valid mobile number/)
    // Raw database messages are never shown.
    expect(describeGroupError({ code: 'XX000', message: 'internal: relation "x" does not exist' }, 'invite').message).not.toMatch(/relation/)
  })

  it('summarises members and invitations', () => {
    expect(membersSummary({ memberCount: 3, pendingCount: 0 })).toBe('3 members')
    expect(membersSummary({ memberCount: 1, pendingCount: 2 })).toBe('1 member · 2 invited')
  })

  it('names a member by name, then full number, then the masked number', () => {
    expect(memberDisplayName({ name: 'Esha', phone: '+919700000099', phoneLast4: '0099' })).toBe('Esha')
    expect(memberDisplayName({ name: null, phone: '+919700000099', phoneLast4: '0099' })).toBe('+91 97000 00099')
    expect(memberDisplayName({ name: null, phone: null, phoneLast4: '0099' })).toBe('•••• 0099')
    expect(maskedPhone(null)).toBeNull()
  })

  it('says when an invitation link runs out', () => {
    const now = Date.parse('2026-12-06T10:00:00Z')
    expect(inviteExpiryLabel('2026-12-13T09:59:58Z', now)).toBe('Link expires in 7 days')
    expect(inviteExpiryLabel('2026-12-07T12:00:00Z', now)).toBe('Link expires in 1 day')
    expect(inviteExpiryLabel('2026-12-06T18:00:00Z', now)).toBe('Link expires in 8 hours')
    expect(inviteExpiryLabel('2026-12-06T10:30:00Z', now)).toBe('Link expires within an hour')
    expect(inviteExpiryLabel('2026-12-06T09:59:00Z', now)).toBe('Link expired')
  })
})

describe('the group feed', () => {
  const RAHUL = '22222222-2222-4222-8222-222222222222'

  it('describes messages, money events and the invite link', () => {
    const text = (overrides: Partial<GroupActivity>) => activityText(activity(overrides), ME)
    expect(text({ kind: 'message', actorId: RAHUL, actorName: 'Rahul', body: 'Hi all' })).toBe('Rahul: Hi all')
    expect(text({ kind: 'expense_created', details: { amount_paise: 240000, title: 'Groceries' } })).toBe('You added an expense of ₹2,400 for “Groceries”')
    expect(text({ kind: 'expense_approved', actorId: RAHUL, actorName: 'Rahul', details: { amount_paise: 99950 } })).toBe('Rahul approved an expense of ₹999.50')
    expect(text({ kind: 'expense_disputed', details: { title: 'Taxi' } })).toBe('You disputed an expense for “Taxi”')
    // Phase 8: waiting for answers, corrections, answers through a share link.
    expect(text({ kind: 'expense_created', details: { amount_paise: 240000, title: 'Groceries', status: 'pending' } })).toBe(
      'You added an expense of ₹2,400 for “Groceries”, waiting for approval',
    )
    expect(text({ kind: 'expense_approved', actorId: RAHUL, actorName: 'Rahul', details: { amount_paise: 99950, title: 'Taxi', corrected: true } })).toBe(
      'Rahul approved the correction of “Taxi”, now ₹999.50',
    )
    expect(text({ kind: 'expense_disputed', actorId: RAHUL, actorName: 'Rahul', details: { title: 'Taxi', correction: true } })).toBe(
      'Rahul asked for a correction to an expense for “Taxi”',
    )
    expect(text({ kind: 'expense_disputed', actorId: null, actorName: null, details: { title: 'Taxi', via: 'link', name: 'Isha' } })).toBe(
      'Isha disputed an expense for “Taxi” (through a share link)',
    )
    expect(text({ kind: 'expense_revised', details: { title: 'Taxi', amount_paise: 50000, version: 2, status: 'pending' } })).toBe(
      'You corrected an expense “Taxi” (version 2): now ₹500, waiting for approval',
    )
    expect(text({ kind: 'payment_recorded', actorId: RAHUL, actorName: 'Rahul', subjectId: ME, details: { amount_paise: 50000, user_id: ME } })).toBe(
      'Rahul paid you ₹500',
    )
    expect(text({ kind: 'payment_recorded', details: { amount_paise: 50000 } })).toBe('You recorded a payment of ₹500')
    expect(text({ kind: 'settlement_completed', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 120000, user_id: RAHUL } })).toBe(
      'You settled up with Rahul (₹1,200)',
    )
    // Phase 5B's payment and refund cards.
    expect(text({ kind: 'payment_recorded', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 20000, user_id: RAHUL, direction: 'paid', status: 'pending' } })).toBe(
      'You paid Rahul ₹200, waiting to be confirmed',
    )
    expect(text({ kind: 'payment_recorded', actorId: RAHUL, actorName: 'Rahul', subjectId: ME, details: { amount_paise: 20000, user_id: ME, direction: 'received', status: 'confirmed' } })).toBe(
      'You paid Rahul ₹200',
    )
    expect(text({ kind: 'settlement_completed', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 20000, user_id: RAHUL, settlement_id: 's1' } })).toBe(
      "You confirmed Rahul's payment of ₹200",
    )
    expect(text({ kind: 'expense_refunded', actorId: RAHUL, actorName: 'Rahul', subjectId: ME, details: { amount_paise: 30000, title: 'Dinner', user_id: ME } })).toBe(
      'Rahul recorded ₹300 back on “Dinner”, received by you',
    )
    expect(isMoneyActivity({ kind: 'expense_refunded' })).toBe(true)
    // Phase 6B: how a payment was made, and settlement rounds.
    expect(text({ kind: 'payment_recorded', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 40000, user_id: RAHUL, direction: 'paid', status: 'pending', method: 'upi' } })).toBe(
      'You paid Rahul ₹400 by UPI, waiting to be confirmed',
    )
    expect(text({ kind: 'payment_recorded', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 40000, user_id: RAHUL, direction: 'received', method: 'cash' } })).toBe(
      'Rahul paid you ₹400 in cash',
    )
    expect(text({ kind: 'payment_recorded', subjectId: RAHUL, subjectName: 'Rahul', details: { amount_paise: 40000, user_id: RAHUL, method: 'manual' } })).toBe('You paid Rahul ₹400')
    expect(text({ kind: 'settlement_round_finalized', details: { number: 2, amount_paise: 100000, payment_count: 2 } })).toBe(
      "You finalized the group's expenses: ₹1,000 to settle in 2 payments",
    )
    expect(text({ kind: 'settlement_round_carried_forward', actorId: RAHUL, actorName: 'Rahul', details: { number: 2, amount_paise: 80000 } })).toBe(
      'Rahul carried the round forward: ₹800 still to settle',
    )
    expect(text({ kind: 'settlement_round_carried_forward', details: { number: 3, amount_paise: 80000, payment_count: 2 } })).toBe(
      'You saved the balances and carried them forward (₹800)',
    )
    expect(text({ kind: 'settlement_round_settled', details: { number: 2, amount_paise: 100000 } })).toBe('Everyone has paid: the round is settled (₹1,000)')
    expect(activityTitle(activity({ kind: 'settlement_round_settled', details: { number: 2 } }))).toBe('Round 2')
    expect(activityTitle(activity({ kind: 'payment_recorded', details: { number: 2 } }))).toBeNull()
    expect(isMoneyActivity({ kind: 'settlement_round_finalized' })).toBe(true)
    expect(text({ kind: 'invite_link_created', details: { reset: false } })).toBe('You created an invite link')
    expect(text({ kind: 'invite_link_created', details: { reset: true } })).toBe('You reset the invite link')
    expect(text({ kind: 'invite_link_disabled', actorId: RAHUL, actorName: 'Rahul' })).toBe('Rahul turned off the invite link')
    expect(text({ kind: 'invite_link_disabled', details: { automatic: true } })).toBe('The invite link was turned off')
    expect(text({ kind: 'member_joined', actorId: RAHUL, actorName: 'Rahul', details: { via: 'link' } })).toBe('Rahul joined with the invite link')
  })

  it('only trusts well-formed amounts', () => {
    expect(activityAmount(activity({ details: { amount_paise: 1250 } }))).toBe(1250)
    for (const amount of [0, -5, 12.5, '1250', null, Number.MAX_SAFE_INTEGER + 2]) {
      expect(activityAmount(activity({ details: { amount_paise: amount } }))).toBeNull()
    }
    expect(isMoneyActivity({ kind: 'payment_recorded' })).toBe(true)
    expect(isMoneyActivity({ kind: 'message' })).toBe(false)
  })

  it('tidies messages like the database does', () => {
    expect(normalizeMessage('  Hello\r\n\r\n\r\n\tflat  ')).toBe('Hello\n\n flat')
    expect(normalizeMessage('a  \nb\u0007c')).toBe('a\nbc')
    expect(normalizeMessage(' \n\t ')).toBe('')
    expect(messageLength('é'.repeat(3) + '🙂')).toBe(4)
  })

  it('explains refusals when posting', () => {
    expect(describeGroupError({ code: 'PKY12' }, 'post').message).toBe("You're sending messages quickly. Wait a moment and try again.")
    expect(describeGroupError({ code: '22023' }, 'post').message).toBe('Write a message of up to 1000 characters.')
    expect(describeGroupError({ code: '42501' }, 'post').message).toBe("You can't post in this group. You may no longer be a member.")
    expect(describeGroupError({ code: 'PKY03' }, 'post').message).toBe('This group is archived. Restore it to make changes.')
    expect(describeGroupError({ code: 'PKY13' }, 'join').message).toMatch(/You were removed from this group/)
  })
})
