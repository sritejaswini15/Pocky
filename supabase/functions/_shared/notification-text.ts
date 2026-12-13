/**
 * What a notification says (Phase 12): one implementation for the app's list and the push messages
 * the send-push Edge Function sends. A notification's `data` is what the database recorded when it
 * happened (names, titles, amounts as they were); see supabase/migrations/20261230120000_notifications.sql.
 *
 * Runs in the browser and in Deno: no imports.
 */

export const NOTIFICATION_KINDS = [
  'group_invitation',
  'new_member',
  'expense_added',
  'expense_awaiting_approval',
  'expense_disputed',
  'expense_approved',
  'settlement_plan_created',
  'payment_confirmation_requested',
  'payment_marked_paid',
  'settlement_reminder',
  'budget_approaching',
  'budget_exceeded',
] as const

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const isNotificationKind = (k: unknown): k is NotificationKind => (NOTIFICATION_KINDS as readonly unknown[]).includes(k)

/** For the settings page: the kinds, by topic, as people know them. */
export const NOTIFICATION_TOPICS: { topic: string; kinds: { kind: NotificationKind; label: string; about: string }[] }[] = [
  {
    topic: 'Groups',
    kinds: [
      { kind: 'group_invitation', label: 'You’re added to a group', about: 'Someone adds you, or you join a group you were invited to.' },
      { kind: 'new_member', label: 'New group members', about: 'Someone joins a group you’re in.' },
    ],
  },
  {
    topic: 'Expenses',
    kinds: [
      { kind: 'expense_awaiting_approval', label: 'Expenses waiting for you', about: 'An expense you’re in, or a correction of one, needs your answer.' },
      { kind: 'expense_disputed', label: 'Disputes', about: 'Someone disputes an expense you added, or asks for a correction.' },
      { kind: 'expense_approved', label: 'Approved expenses', about: 'Everyone in an expense agreed: it’s in the balances.' },
      { kind: 'expense_added', label: 'Other expenses in your groups', about: 'An expense you aren’t part of is added to one of your groups.' },
    ],
  },
  {
    topic: 'Settling up',
    kinds: [
      { kind: 'settlement_plan_created', label: 'Settlement plans', about: 'A group’s expenses are finalized: what you pay or receive.' },
      { kind: 'payment_confirmation_requested', label: 'Payments to confirm', about: 'Someone says they paid you.' },
      { kind: 'payment_marked_paid', label: 'Your payments confirmed', about: 'A payment you made is confirmed, or recorded as received.' },
      { kind: 'settlement_reminder', label: 'Reminders to settle', about: 'You still owe in a settlement plan: 3 days after it’s made, then weekly.' },
    ],
  },
  {
    topic: 'Budgets',
    kinds: [
      { kind: 'budget_approaching', label: 'Budget at 80%', about: 'A budget reaches 80% of its amount.' },
      { kind: 'budget_exceeded', label: 'Budget reached', about: 'A budget reaches its amount.' },
    ],
  },
]

/** ₹1,23,456.78 (no paise when whole): Indian grouping, as the app shows money. */
export function formatInr(paise: number): string {
  const negative = paise < 0
  const abs = Math.abs(Math.trunc(paise))
  const rupees = Math.trunc(abs / 100)
  const rest = abs % 100
  const digits = String(rupees)
  const last3 = digits.slice(-3)
  const head = digits.slice(0, -3)
  const grouped = head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3
  return `${negative ? '−' : ''}₹${grouped}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`
}

type Data = Record<string, unknown>

const obj = (v: unknown): Data => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {})
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function groupName(d: Data): string {
  const g = obj(d.group)
  const name = str(g.name) ?? 'your group'
  const emoji = str(g.emoji)
  return emoji ? `${emoji} ${name}` : name
}

function expenseOf(d: Data): { title: string; amount: string | null } {
  const e = obj(d.expense)
  const amount = num(e.amount_paise)
  return { title: `“${str(e.title) ?? 'An expense'}”`, amount: amount === null ? null : formatInr(amount) }
}

function budgetName(b: Data): string {
  const name = str(b.name)
  if (name) return name
  const cat = str(b.category_name)
  return cat ? `${cat} budget` : 'Overall budget'
}

function budgetPeriod(b: Data): string {
  switch (b.period) {
    case 'month':
      return 'this month'
    case 'week':
      return 'this week'
    default:
      return 'so far'
  }
}

export type NotificationText = { title: string; body: string }

/** The notification's title (what happened) and body (the details), in plain words. */
export function describeNotification(kind: string, raw: unknown): NotificationText {
  const d = obj(raw)
  const actor = str(d.actor) ?? 'Someone'
  const group = groupName(d)
  switch (kind) {
    case 'group_invitation':
      return { title: `You’re in ${group}`, body: `${actor} added you to ${group}. Split expenses and settle up together.` }
    case 'new_member': {
      const member = str(d.member) ?? 'Someone'
      const by = str(d.actor)
      return { title: `${member} joined ${group}`, body: by ? `${by} added ${member} to ${group}.` : `${member} joined ${group}.` }
    }
    case 'expense_added': {
      const e = expenseOf(d)
      return { title: `New expense in ${group}`, body: `${actor} added ${e.title}${e.amount ? ` (${e.amount})` : ''}. You aren’t part of it.` }
    }
    case 'expense_awaiting_approval': {
      const e = expenseOf(d)
      const share = num(d.share_paise)
      const yours = share && share > 0 ? ` Your share is ${formatInr(share)}.` : ''
      if (d.corrected === true) {
        const reason = str(d.reason)
        return {
          title: `${e.title} was corrected`,
          body: `${actor} corrected ${e.title} in ${group}${e.amount ? `: now ${e.amount}` : ''}.${reason ? ` “${reason}”` : ''}${yours} Review it.`,
        }
      }
      return { title: `Review ${e.title}`, body: `${actor} added ${e.title}${e.amount ? ` (${e.amount})` : ''} in ${group}.${yours} Accept it or dispute it.` }
    }
    case 'expense_disputed': {
      const e = expenseOf(d)
      const reason = str(d.reason)
      const what = d.correction === true ? `asked for a correction to ${e.title}` : `disputed ${e.title}`
      return { title: `${actor} ${what}`, body: `In ${group}.${reason ? ` “${reason}”` : ''} Look at it and correct it if needed.` }
    }
    case 'expense_approved': {
      const e = expenseOf(d)
      return {
        title: `${e.title} is approved`,
        body: `${d.corrected === true ? 'The correction' : 'It'}${e.amount ? ` (${e.amount})` : ''} was accepted by everyone in it, and is now in ${group}’s balances.`,
      }
    }
    case 'settlement_plan_created': {
      const pay = num(d.pay_paise) ?? 0
      const receive = num(d.receive_paise) ?? 0
      const part = pay > 0 ? `You pay ${formatInr(pay)}.` : receive > 0 ? `You receive ${formatInr(receive)}.` : 'You have nothing to pay or receive.'
      return { title: `Time to settle up in ${group}`, body: `${actor} finalized the group’s expenses. ${part}` }
    }
    case 'payment_confirmation_requested': {
      const amount = num(d.amount_paise)
      return {
        title: `Did you get ${amount === null ? 'a payment' : formatInr(amount)}?`,
        body: `${actor} says they paid you${amount === null ? '' : ` ${formatInr(amount)}`} in ${group}. Confirm it once it reaches you.`,
      }
    }
    case 'payment_marked_paid': {
      const amount = num(d.amount_paise)
      const money = amount === null ? 'your payment' : `your ${formatInr(amount)} payment`
      return d.mode === 'recorded'
        ? { title: `${actor} received ${money.replace('your ', '')}`, body: `${actor} recorded ${money} as received in ${group}. It counts in the balances.` }
        : { title: `${actor} confirmed ${money}`, body: `It counts in ${group}’s balances now.` }
    }
    case 'settlement_reminder': {
      const amount = num(d.amount_paise)
      const to = str(d.to) ?? 'someone'
      return {
        title: `Reminder: you owe ${to}${amount === null ? '' : ` ${formatInr(amount)}`}`,
        body: `From ${group}’s settlement plan. Pay it, or record what you’ve paid.`,
      }
    }
    case 'budget_approaching':
    case 'budget_exceeded': {
      const b = obj(d.budget)
      const spent = num(b.spent_paise) ?? 0
      const amount = num(b.amount_paise) ?? 0
      const pct = amount > 0 ? Math.floor((spent * 100) / amount) : 0
      const name = budgetName(b)
      return kind === 'budget_exceeded'
        ? { title: `${name} reached`, body: `${formatInr(spent)} of ${formatInr(amount)} ${budgetPeriod(b)} (${pct}%).` }
        : { title: `${name} at ${pct}%`, body: `${formatInr(spent)} of ${formatInr(amount)} ${budgetPeriod(b)}.` }
    }
    default:
      return { title: 'Pocky', body: 'Something changed in Pocky.' }
  }
}
