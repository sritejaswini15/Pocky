/**
 * TEST-ONLY in-memory stand-in for the groups API (the RPCs and the groups table update), so unit
 * tests can drive the Groups UI deterministically. It mimics the database's responses closely
 * enough for the UI; the real rules are tested against Postgres in supabase/tests and
 * tests/integration. It must never be imported by app code.
 */
import { handleCreateExpense, type SaveExpenseArgs } from '../../supabase/functions/_shared/create-expense.ts'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

export type FakeGroupRow = {
  id: string
  name: string
  emoji: string
  theme: string
  description: string | null
  status: 'active' | 'archived'
  archived_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  members_can_add: boolean
  my_role: 'admin' | 'member'
  joined_at: string
  my_balance_paise: number
}

/** A row of get_group_members. */
export type FakeMemberRow = {
  member_id: string
  user_id: string | null
  full_name: string | null
  avatar_emoji: string | null
  avatar_url: string | null
  role: 'admin' | 'member'
  status: 'active' | 'pending' | 'left' | 'removed'
  joined_at: string | null
  added_at: string
  left_at: string | null
  added_by: string | null
  added_by_name: string | null
  phone: string | null
  phone_last4: string | null
  invite_expires_at: string | null
}

export type FakeActivityRow = {
  id: number
  kind: string
  actor_id: string | null
  actor_name: string | null
  actor_avatar_emoji: string | null
  actor_avatar_url: string | null
  subject_name: string | null
  details: Record<string, unknown>
  body: string | null
  created_at: string
}

/** An activity row to seed: the newer columns are optional. */
export type FakeActivityInput = Omit<FakeActivityRow, 'id' | 'actor_avatar_emoji' | 'actor_avatar_url' | 'body'> &
  Partial<Pick<FakeActivityRow, 'actor_avatar_emoji' | 'actor_avatar_url' | 'body'>>

type FakeGroupLink = { token: string; expires_at: string; created_at: string; created_by_name: string | null }

/** An expense saved by the create-group-expense function (save_group_expense's arguments, plus its id). */
export type FakeExpense = {
  id: string
  group_id: string
  total_paise: number
  paid_by: string
  status: 'approved' | 'pending'
  created_at: string
  args: SaveExpenseArgs
}

/** A journal entry, as get_group_ledger returns it (plus its group). */
export type FakeEntry = {
  id: number
  group_id: string
  kind: 'expense' | 'reversal'
  expense_id: string
  reverses_entry_id: number | null
  description: string
  entry_date: string
  posted_at: string
  postings: { member_id: string; kind: 'paid' | 'share'; amount_paise: number }[]
}

/** An expense to seed: who paid, and each share (member id → paise). */
export type FakeExpenseSeed = {
  title: string
  totalPaise: number
  paidBy: string
  shares: [memberId: string, paise: number][]
  status?: 'approved' | 'pending'
  date?: string
  category?: string
  splitType?: SaveExpenseArgs['p_split_type']
  note?: string | null
  /** Extra per-participant fields, e.g. percentage_basis_points or share_count. */
  extra?: Record<string, { percentage_basis_points?: number; share_count?: number }>
  items?: SaveExpenseArgs['p_items']
}

/** A registered Pocky user the fake knows about (found by phone; suggested if `known`). */
export type FakePerson = { id: string; name: string; emoji: string | null; phone: string; known?: boolean }

/** A row of get_group_invite. */
export type FakeInviteRow = {
  group_id: string
  group_name: string
  group_emoji: string
  group_theme: string
  invited_name: string | null
  inviter_name: string | null
  member_count: number
  invite_status: 'pending' | 'joined' | 'used' | 'expired' | 'cancelled'
  expires_at: string | null
}

let idSeq = 0
export const fakeGroupId = () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`
const fakeExpenseId = () => `00000000-0000-4000-a000-${String(++idSeq).padStart(12, '0')}`
const fakeMemberId = () => `00000000-0000-4000-9000-${String(++idSeq).padStart(12, '0')}`

/** A valid-looking 43-character invitation token, different each time. */
let tokenSeq = 0
export const fakeInviteToken = () => `tok${String(++tokenSeq).padStart(4, '0')}`.padEnd(43, 'x')

export function makeGroupRow(overrides: Partial<FakeGroupRow> = {}): FakeGroupRow {
  return {
    id: fakeGroupId(),
    name: 'Goa Trip',
    emoji: '🏖️',
    theme: 'peach',
    description: null,
    status: 'active',
    archived_at: null,
    created_by: null,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    members_can_add: true,
    my_role: 'admin',
    joined_at: '2026-12-01T10:00:00.000Z',
    my_balance_paise: 0,
    ...overrides,
  }
}

export function makeMemberRow(overrides: Partial<FakeMemberRow> = {}): FakeMemberRow {
  return {
    member_id: fakeMemberId(),
    user_id: null,
    full_name: null,
    avatar_emoji: null,
    avatar_url: null,
    role: 'member',
    status: 'active',
    joined_at: '2026-12-01T10:00:00.000Z',
    added_at: '2026-12-01T10:00:00.000Z',
    left_at: null,
    added_by: null,
    added_by_name: null,
    phone: null,
    phone_last4: null,
    invite_expires_at: null,
    ...overrides,
  }
}

const WEEK_MS = 7 * 86_400_000

export function createFakeGroups(me: { id: string; name: string; emoji: string | null }) {
  const groups: FakeGroupRow[] = []
  const members = new Map<string, FakeMemberRow[]>()
  const activity = new Map<string, FakeActivityRow[]>()
  const requestIds = new Map<string, string>()
  const failures = new Map<string, DbError>()
  const people: FakePerson[] = []
  const invites = new Map<string, FakeInviteRow>()
  const links = new Map<string, FakeGroupLink>()
  const messageRequests = new Map<string, number>()
  const expenses: FakeExpense[] = []
  const entries: FakeEntry[] = []
  let entrySeq = 0
  const expenseRequests = new Map<string, string>()
  const holds = new Map<string, Promise<void>>()
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  let activitySeq = 0

  const now = () => new Date().toISOString()
  const find = (id: unknown) => groups.find((g) => g.id === id)
  const fail = (code: string): Result => ({ data: null, error: { code, message: code } })
  const notAllowed = fail('42501')
  const listOf = (groupId: string) => members.get(groupId) ?? []
  const memberById = (id: unknown) => {
    for (const [groupId, list] of members) {
      const row = list.find((m) => m.member_id === id)
      if (row) return { group: find(groupId), row, list }
    }
    return null
  }
  const myRow = (groupId: string) => listOf(groupId).find((m) => m.user_id === me.id && m.status === 'active')
  const canAdd = (g: FakeGroupRow) => g.status === 'active' && (g.my_role === 'admin' || g.members_can_add)

  function log(groupId: string, kind: string, details: Record<string, unknown> = {}, subjectName: string | null = null, body: string | null = null) {
    const list = activity.get(groupId) ?? []
    const row: FakeActivityRow = {
      id: ++activitySeq,
      kind,
      actor_id: me.id,
      actor_name: me.name,
      actor_avatar_emoji: me.emoji,
      actor_avatar_url: null,
      subject_name: subjectName,
      details,
      body,
      created_at: now(),
    }
    list.unshift(row)
    activity.set(groupId, list)
    return row
  }

  /** Newest first, like the database; activity is stored newest first. */
  function activityPage(groupId: string, limit: unknown, before: unknown) {
    const size = Math.min(Math.max(typeof limit === 'number' ? limit : 30, 1), 100)
    return (activity.get(groupId) ?? []).filter((a) => typeof before !== 'number' || a.id < before).slice(0, size)
  }

  /* The group's books, as the database keeps them: an approved expense posts one balanced entry;
     changing it posts a reversal and, if still approved, a new entry. */
  const postingsOf = (groupId: string) => entries.filter((j) => j.group_id === groupId).flatMap((j) => j.postings)
  const inForce = (expenseId: string) => {
    const reversed = new Set(entries.map((j) => j.reverses_entry_id))
    return entries.find((j) => j.expense_id === expenseId && j.kind === 'expense' && !reversed.has(j.id)) ?? null
  }
  function syncLedger(e: FakeExpense) {
    const current = inForce(e.id)
    if (current) {
      entries.push({
        ...structuredClone(current),
        id: ++entrySeq,
        kind: 'reversal',
        reverses_entry_id: current.id,
        posted_at: now(),
        postings: current.postings.map((p) => ({ ...p, amount_paise: -p.amount_paise })),
      })
    }
    if (e.status === 'approved') {
      entries.push({
        id: ++entrySeq,
        group_id: e.group_id,
        kind: 'expense',
        expense_id: e.id,
        reverses_entry_id: null,
        description: e.args.p_title,
        entry_date: e.args.p_expense_date,
        posted_at: now(),
        postings: [
          { member_id: e.paid_by, kind: 'paid', amount_paise: e.total_paise },
          ...e.args.p_participants.map((p) => ({ member_id: p.member_id, kind: 'share' as const, amount_paise: -p.share_paise })),
        ],
      })
    }
  }
  /** The seeded balance (for tests that only need a figure) plus what the books say. */
  const myBalance = (g: FakeGroupRow) => {
    const mine = myRow(g.id)?.member_id
    return g.my_balance_paise + postingsOf(g.id).filter((p) => p.member_id === mine).reduce((sum, p) => sum + p.amount_paise, 0)
  }

  function ledgerOf(g: FakeGroupRow) {
    const list = listOf(g.id)
    const groupExpenses = expenses.filter((e) => e.group_id === g.id)
    const groupEntries = entries.filter((j) => j.group_id === g.id)
    const referenced = new Set([
      ...groupExpenses.flatMap((e) => [e.paid_by, ...e.args.p_participants.map((p) => p.member_id)]),
      ...groupEntries.flatMap((j) => j.postings.map((p) => p.member_id)),
    ])
    const order = { active: 0, pending: 1, left: 2, removed: 2 } as const
    const nameOf = (m: FakeMemberRow) => m.full_name ?? (m.phone_last4 ? `•••• ${m.phone_last4}` : null)
    return {
      members: list
        .filter((m) => m.status === 'active' || m.status === 'pending' || referenced.has(m.member_id))
        .sort((a, b) => order[a.status] - order[b.status])
        .map((m) => ({ member_id: m.member_id, user_id: m.user_id, name: nameOf(m), avatar_emoji: m.avatar_emoji, avatar_url: m.avatar_url, status: m.status })),
      expenses: [...groupExpenses]
        .sort((a, b) => b.args.p_expense_date.localeCompare(a.args.p_expense_date) || b.created_at.localeCompare(a.created_at))
        .map((e) => {
          const creator = list.find((m) => m.user_id === e.args.p_user_id)
          return {
            id: e.id,
            title: e.args.p_title,
            description: e.args.p_description,
            category: e.args.p_category,
            expense_date: e.args.p_expense_date,
            total_amount_paise: e.total_paise,
            split_type: e.args.p_split_type,
            status: e.status,
            paid_by: e.paid_by,
            created_by: e.args.p_user_id,
            created_by_name: creator?.full_name ?? null,
            created_at: e.created_at,
            participants: e.args.p_participants.map((p) => ({
              member_id: p.member_id,
              share_paise: p.share_paise,
              percentage_basis_points: p.percentage_basis_points ?? null,
              share_count: p.share_count ?? null,
            })),
            items: (e.args.p_items ?? []).map((i) => ({
              name: i.name,
              unit_price_paise: i.unit_price_paise,
              quantity: i.quantity,
              amount_paise: i.unit_price_paise * i.quantity,
              split_method: i.split,
              consumers: i.consumers,
            })),
          }
        }),
      entries: groupEntries.map(({ group_id: _group, ...j }) => structuredClone(j)),
    }
  }

  function listRow(g: FakeGroupRow) {
    const list = listOf(g.id)
    const mine = myRow(g.id)?.member_id
    const paid = postingsOf(g.id).filter((p) => p.kind === 'paid')
    return {
      ...g,
      my_balance_paise: myBalance(g),
      member_count: list.filter((m) => m.status === 'active').length || 1,
      pending_count: list.filter((m) => m.status === 'pending').length,
      can_add_members: canAdd(g),
      total_spent_paise: paid.reduce((sum, p) => sum + p.amount_paise, 0),
      my_paid_paise: paid.filter((p) => p.member_id === mine).reduce((sum, p) => sum + p.amount_paise, 0),
      last_activity: activity.get(g.id)?.[0] ?? null,
    }
  }

  function newInvite() {
    return { token: fakeInviteToken(), expiresAt: new Date(Date.now() + WEEK_MS).toISOString() }
  }

  function addPerson(g: FakeGroupRow, person: FakePerson, name: string | null): Result {
    const list = listOf(g.id)
    const existing = list.find((m) => m.user_id === person.id)
    if (existing?.status === 'active') return fail('PKY06')
    const row = existing ?? makeMemberRow({ user_id: person.id })
    Object.assign(row, {
      full_name: person.name ?? name,
      avatar_emoji: person.emoji,
      status: 'active',
      role: 'member',
      joined_at: now(),
      added_at: now(),
      left_at: null,
      added_by: me.id,
      added_by_name: me.name,
      phone_last4: person.phone.slice(-4),
    })
    if (!existing) list.push(row)
    members.set(g.id, list)
    log(g.id, 'member_added', { user_id: person.id, member_id: row.member_id }, person.name)
    return { data: row.member_id, error: null }
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    list_my_groups: () => ({ data: groups.map(listRow), error: null }),
    get_group_ledger: (args) => {
      const g = find(args.p_group_id)
      return { data: g && myRow(g.id) ? ledgerOf(g) : null, error: null }
    },
    get_group_members: (args) => ({
      data: find(args.p_group_id) ? structuredClone(listOf(args.p_group_id as string).filter((m) => !(m.status === 'removed' && m.user_id === null))) : [],
      error: null,
    }),
    get_group_activity: (args) => ({
      data: find(args.p_group_id) ? structuredClone(activityPage(args.p_group_id as string, args.p_limit, args.p_before)) : [],
      error: null,
    }),
    post_group_message: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      const requestId = args.p_request_id as string | undefined
      if (requestId && messageRequests.has(requestId)) return { data: messageRequests.get(requestId), error: null }
      if (g.status === 'archived') return fail('PKY03')
      const body = String(args.p_body ?? '').trim()
      if (!body || [...body].length > 1000) return fail('22023')
      const row = log(g.id, 'message', {}, null, body)
      if (requestId) messageRequests.set(requestId, row.id)
      return { data: row.id, error: null }
    },
    // Callable only by the create-group-expense function (see invoke below), like the real one.
    save_group_expense: (args) => {
      const a = args as unknown as SaveExpenseArgs
      const g = find(a.p_group_id)
      if (!g || !listOf(g.id).some((m) => m.user_id === a.p_user_id && m.status === 'active')) return notAllowed
      const repeat = expenseRequests.get(a.p_request_id)
      if (repeat) return { data: repeat, error: null }
      if (g.status === 'archived') return fail('PKY03')
      const inGroup = (id: unknown) => listOf(g.id).find((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
      if (!a.p_participants.length || !a.p_participants.every((p) => inGroup(p.member_id))) return fail('PKY14')
      const payer = inGroup(a.p_paid_by)
      if (!payer) return fail('PKY14')
      // What the database checks before it commits: everything adds up.
      const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
      if (sum(a.p_participants.map((p) => p.share_paise)) !== a.p_total_paise) return fail('PKY15')
      if (a.p_items && sum(a.p_items.map((i) => i.unit_price_paise * i.quantity)) !== a.p_total_paise) return fail('PKY15')
      if (a.p_split_type === 'PERCENTAGE' && sum(a.p_participants.map((p) => p.percentage_basis_points ?? 0)) !== 10_000) return fail('PKY15')
      const expense: FakeExpense = {
        id: fakeExpenseId(),
        group_id: g.id,
        total_paise: a.p_total_paise,
        paid_by: payer.member_id,
        status: 'approved',
        created_at: now(),
        args: structuredClone(a),
      }
      expenses.push(expense)
      syncLedger(expense)
      expenseRequests.set(a.p_request_id, expense.id)
      log(
        g.id,
        'expense_created',
        {
          expense_id: expense.id,
          title: a.p_title,
          amount_paise: a.p_total_paise,
          category: a.p_category,
          split_type: a.p_split_type,
          participant_count: a.p_participants.length,
          payer_member_id: payer.member_id,
          ...(payer.user_id ? { user_id: payer.user_id } : { name: payer.full_name }),
        },
        payer.full_name,
      )
      return { data: expense.id, error: null }
    },
    get_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      const link = g && canAdd(g) ? links.get(g.id) : undefined
      return { data: link && Date.parse(link.expires_at) > Date.now() ? [structuredClone(link)] : [], error: null }
    },
    create_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      if (!canAdd(g)) return notAllowed
      const current = links.get(g.id)
      const live = !!current && Date.parse(current.expires_at) > Date.now()
      if (live && !args.p_reset) return { data: [{ token: current.token, expires_at: current.expires_at }], error: null }
      if (live && g.my_role !== 'admin') return notAllowed
      const link: FakeGroupLink = { token: fakeInviteToken(), expires_at: new Date(Date.now() + WEEK_MS).toISOString(), created_at: now(), created_by_name: me.name }
      links.set(g.id, link)
      log(g.id, 'invite_link_created', { reset: live })
      return { data: [{ token: link.token, expires_at: link.expires_at }], error: null }
    },
    disable_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      if (links.delete(g.id)) log(g.id, 'invite_link_disabled')
      return { data: null, error: null }
    },
    create_group: (args) => {
      const existing = requestIds.get(args.p_request_id as string)
      if (existing) return { data: existing, error: null }
      const row = makeGroupRow({
        name: args.p_name as string,
        emoji: args.p_emoji as string,
        theme: args.p_theme as string,
        description: (args.p_description as string | undefined) ?? null,
        created_by: me.id,
        created_at: now(),
        updated_at: now(),
        joined_at: now(),
      })
      groups.unshift(row)
      members.set(row.id, [
        makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, role: 'admin', joined_at: row.joined_at, added_by: me.id, added_by_name: me.name }),
      ])
      log(row.id, 'group_created')
      requestIds.set(args.p_request_id as string, row.id)
      return { data: row.id, error: null }
    },
    set_group_archived: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      const next = args.p_archived ? 'archived' : 'active'
      if (g.status !== next) {
        g.status = next
        g.archived_at = next === 'archived' ? now() : null
        log(g.id, next === 'archived' ? 'group_archived' : 'group_restored')
      }
      return { data: null, error: null }
    },
    leave_group: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      if (listOf(g.id).filter((m) => m.status === 'active').length <= 1) return fail('PKY02')
      if (myBalance(g) !== 0) return fail('PKY01')
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
    delete_group: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
    add_group_member_by_phone: (args) => {
      const g = find(args.p_group_id)
      if (!g || !canAdd(g)) return g?.status === 'archived' ? fail('PKY03') : notAllowed
      const phone = args.p_phone as string
      if (!/^\+[1-9]\d{6,14}$/.test(phone)) return fail('22023')
      const name = (args.p_name as string | undefined) ?? null
      const person = people.find((p) => p.phone === phone)
      if (person) {
        const added = addPerson(g, person, name)
        if (added.error) return added
        return { data: [{ member_id: added.data, member_status: 'active', invite_token: null, invite_expires_at: null }], error: null }
      }
      const list = listOf(g.id)
      if (list.some((m) => m.status === 'pending' && m.phone === phone)) return fail('PKY06')
      const invite = newInvite()
      const row = makeMemberRow({
        full_name: name,
        status: 'pending',
        joined_at: null,
        added_at: now(),
        added_by: me.id,
        added_by_name: me.name,
        phone,
        phone_last4: phone.slice(-4),
        invite_expires_at: invite.expiresAt,
      })
      list.push(row)
      members.set(g.id, list)
      log(g.id, 'member_invited', { member_id: row.member_id, name: name ?? `•••• ${phone.slice(-4)}` })
      return { data: [{ member_id: row.member_id, member_status: 'pending', invite_token: invite.token, invite_expires_at: invite.expiresAt }], error: null }
    },
    add_group_member_by_user: (args) => {
      const g = find(args.p_group_id)
      const person = people.find((p) => p.id === args.p_user_id && p.known)
      if (!g || !canAdd(g) || !person) return notAllowed
      return addPerson(g, person, null)
    },
    suggest_group_members: (args) => {
      if (!find(args.p_group_id)) return { data: [], error: null }
      const inGroup = new Set(listOf(args.p_group_id as string).filter((m) => m.status === 'active').map((m) => m.user_id))
      return {
        data: people
          .filter((p) => p.known && !inGroup.has(p.id))
          .map((p) => ({ user_id: p.id, full_name: p.name, avatar_emoji: p.emoji, avatar_url: null, phone_last4: p.phone.slice(-4), shared_groups: 1 })),
        error: null,
      }
    },
    resend_group_invite: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group || myRow(found.group.id) === undefined) return notAllowed
      if (found.row.status !== 'pending') return fail('PKY09')
      const invite = newInvite()
      found.row.invite_expires_at = invite.expiresAt
      return { data: [{ invite_token: invite.token, invite_expires_at: invite.expiresAt }], error: null }
    },
    remove_group_member: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group) return notAllowed
      const { group: g, row } = found
      const isAdmin = g.my_role === 'admin'
      if (!(isAdmin || (row.status === 'pending' && row.added_by === me.id))) return notAllowed
      if (row.user_id === me.id) return fail('PKY07')
      if (g.status === 'archived') return fail('PKY03')
      const wasPending = row.status === 'pending'
      Object.assign(row, { status: 'removed', role: 'member', left_at: now() })
      if (wasPending) log(g.id, 'invitation_cancelled', { member_id: row.member_id, name: row.full_name ?? `•••• ${row.phone_last4}` })
      else log(g.id, 'member_removed', { user_id: row.user_id, member_id: row.member_id }, row.full_name)
      return { data: null, error: null }
    },
    set_group_member_role: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group || found.group.my_role !== 'admin') return notAllowed
      const { group: g, row, list } = found
      const role = args.p_role as 'admin' | 'member'
      if (role === 'member' && !list.some((m) => m.status === 'active' && m.role === 'admin' && m !== row)) return fail('PKY08')
      row.role = role
      if (row.user_id === me.id) g.my_role = role
      log(g.id, 'role_changed', { user_id: row.user_id, role }, row.full_name)
      return { data: null, error: null }
    },
    get_group_invite: (args) => {
      const row = invites.get(args.p_token as string)
      return { data: row ? [structuredClone(row)] : [], error: null }
    },
    accept_group_invite: (args) => {
      const row = invites.get(args.p_token as string)
      if (!row) return fail('PKY09')
      if (row.invite_status === 'expired') return fail('PKY10')
      if (row.invite_status === 'used') return fail('PKY11')
      if (row.invite_status === 'cancelled') return fail('PKY09')
      if (!find(row.group_id)) {
        groups.push(makeGroupRow({ id: row.group_id, name: row.group_name, emoji: row.group_emoji, theme: row.group_theme, my_role: 'member' }))
        members.set(row.group_id, [makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji })])
      }
      row.invite_status = 'joined'
      return { data: row.group_id, error: null }
    },
  }

  /** client.rpc(fn, args): a thenable builder supporting eq(), abortSignal() and maybeSingle(). */
  function rpc(fn: string, args: Record<string, unknown> = {}) {
    calls.push({ fn, args })
    const filters: [string, unknown][] = []
    const hold = holds.get(fn)
    if (hold) holds.delete(fn)
    const later = <T,>(f: () => T) => (hold ?? Promise.resolve()).then(f)
    const run = (single: boolean): Result => {
      const failure = failures.get(fn)
      if (failure) {
        failures.delete(fn)
        return { data: null, error: failure }
      }
      // Only the server (the create-group-expense function) may save expenses.
      if (fn === 'save_group_expense') return { data: null, error: { code: '42501', message: 'permission denied for function save_group_expense' } }
      const handler = handlers[fn]
      if (!handler) return { data: null, error: { code: 'PGRST202', message: `unknown function ${fn}` } }
      const result = handler(args)
      if (result.error) return result
      let data = result.data
      if (Array.isArray(data)) data = structuredClone(data.filter((row) => filters.every(([k, v]) => (row as Record<string, unknown>)[k] === v)))
      if (single) return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null }
      return { data, error: null }
    }
    const builder = {
      eq(column: string, value: unknown) {
        filters.push([column, value])
        return builder
      },
      abortSignal() {
        return builder
      },
      maybeSingle: () => later(() => run(true)),
      then<A, B>(resolve: (r: Result) => A, reject?: (e: unknown) => B) {
        return later(() => run(false)).then(resolve, reject)
      },
    }
    return builder
  }

  /**
   * client.functions.invoke(name, { body }): the Edge Functions. create-group-expense runs the real
   * request handler (the same expense splitting engine and checks as the deployed function) against
   * this in-memory backend. Errors come back like supabase-js's FunctionsHttpError.
   */
  async function invoke(name: string, options: { body?: unknown } = {}) {
    const body = structuredClone(options.body)
    calls.push({ fn: name, args: (body ?? {}) as Record<string, unknown> })
    const hold = holds.get(name)
    if (hold) {
      holds.delete(name)
      await hold
    }
    const httpError = (status: number, error: unknown) => {
      const context = new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } })
      return { data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { name: 'FunctionsHttpError', context }) }
    }
    const failure = failures.get(name)
    if (failure) {
      failures.delete(name)
      if (!failure.code) return { data: null, error: Object.assign(new Error(failure.message), { name: 'FunctionsFetchError' }) }
      return httpError(failure.code === '42501' ? 403 : 422, failure)
    }
    if (name !== 'create-group-expense') return httpError(404, { code: 'not_found', message: `unknown function ${name}` })
    const result = await handleCreateExpense(body, {
      authenticate: async () => me.id,
      loadGroup: async (groupId) => {
        const g = find(groupId)
        if (!g) return null
        return {
          status: g.status === 'archived' ? 'archived' : 'active',
          members: listOf(g.id)
            .filter((m) => m.status === 'active' || m.status === 'pending')
            .map((m) => ({ id: m.member_id, userId: m.user_id, status: m.status as 'active' | 'pending' })),
        }
      },
      save: async (args) => {
        const saved = handlers.save_group_expense!({ ...args })
        return saved.error ? { ok: false, code: saved.error.code ?? null, message: saved.error.message } : { ok: true, id: saved.data as string }
      },
    })
    return result.status === 200 ? { data: result.body, error: null } : httpError(result.status, (result.body as { error: unknown }).error)
  }

  /** client.from('groups').update(patch).eq('id', id).select('id') */
  function table() {
    let patch: Record<string, unknown> = {}
    let id: unknown
    const builder = {
      update(p: Record<string, unknown>) {
        patch = p
        return builder
      },
      eq(_column: string, value: unknown) {
        id = value
        return builder
      },
      select: () => {
        calls.push({ fn: 'groups.update', args: { id, ...patch } })
        const failure = failures.get('groups.update')
        if (failure) {
          failures.delete('groups.update')
          return Promise.resolve({ data: null, error: failure })
        }
        const g = find(id)
        if (!g || g.my_role !== 'admin') return Promise.resolve({ data: [], error: null })
        if (g.status === 'archived') return Promise.resolve({ data: null, error: { code: 'PKY03', message: 'archived' } })
        const before = { ...g }
        Object.assign(g, patch, { updated_at: now() })
        if (before.name !== g.name) log(g.id, 'group_renamed', { from: before.name, to: g.name })
        if (before.emoji !== g.emoji) log(g.id, 'emoji_changed', { from: before.emoji, to: g.emoji })
        if (before.theme !== g.theme) log(g.id, 'theme_changed', { from: before.theme, to: g.theme })
        if (before.description !== g.description) log(g.id, 'description_changed')
        if (before.members_can_add !== g.members_can_add) log(g.id, 'permissions_changed', { members_can_add: g.members_can_add })
        return Promise.resolve({ data: [{ id: g.id }], error: null })
      },
    }
    return builder
  }

  return {
    rpc,
    invoke,
    table,
    calls,
    /** Adds an existing group (as list_my_groups would return it) with its members and history. */
    seed(row: FakeGroupRow, extra: { members?: FakeMemberRow[]; activity?: FakeActivityInput[] } = {}) {
      groups.push(row)
      members.set(
        row.id,
        extra.members ? structuredClone(extra.members) : [makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, role: row.my_role, joined_at: row.joined_at })],
      )
      // Given newest first; ids increase from the oldest, like the database's.
      const history: FakeActivityInput[] = extra.activity ?? [
        { kind: 'group_created', actor_id: me.id, actor_name: me.name, subject_name: null, details: {}, created_at: row.created_at },
      ]
      activity.set(
        row.id,
        [...history]
          .reverse()
          .map((a): FakeActivityRow => ({ actor_avatar_emoji: null, actor_avatar_url: null, body: null, ...a, id: ++activitySeq }))
          .reverse(),
      )
      return row
    },
    /** Something someone else did (a message, a money event…): added as the newest activity. */
    addActivity(groupId: string, input: Partial<FakeActivityInput> & Pick<FakeActivityInput, 'kind'>) {
      const row: FakeActivityRow = {
        actor_id: null,
        actor_name: null,
        actor_avatar_emoji: null,
        actor_avatar_url: null,
        subject_name: null,
        details: {},
        body: null,
        created_at: now(),
        ...input,
        id: ++activitySeq,
      }
      activity.set(groupId, [row, ...(activity.get(groupId) ?? [])])
      return row
    },
    /** The group's activity, newest first. */
    activity(groupId: string) {
      return activity.get(groupId) ?? []
    },
    /** Sets the group's invite link (as get_group_invite_link returns it). */
    seedLink(groupId: string, link: FakeGroupLink) {
      links.set(groupId, link)
    },
    /** A registered Pocky user: added directly by phone, and suggested when `known`. */
    addPerson(person: FakePerson) {
      people.push(person)
      return person
    },
    /** What get_group_invite returns for this token. */
    seedInvite(token: string, row: FakeInviteRow) {
      invites.set(token, row)
    },
    /** The next call to `fn` ('create_group', 'groups.update', …) fails with this error. */
    failNext(fn: string, error: DbError) {
      failures.set(fn, error)
    },
    /** The next call to `fn` waits until the returned function is called, to see the states in between. */
    holdNext(fn: string) {
      let release!: () => void
      holds.set(fn, new Promise<void>((r) => (release = r)))
      return () => release()
    },
    members(groupId: string) {
      return listOf(groupId)
    },
    /** Expenses saved so far, oldest first. */
    get expenses() {
      return expenses
    },
    /** The journal so far, in the order it was posted. */
    get entries() {
      return entries
    },
    /** An expense someone added earlier (approved unless `status` says otherwise), posted to the books. */
    seedExpense(groupId: string, seed: FakeExpenseSeed) {
      const payerRow = listOf(groupId).find((m) => m.member_id === seed.paidBy)
      const expense: FakeExpense = {
        id: fakeExpenseId(),
        group_id: groupId,
        total_paise: seed.totalPaise,
        paid_by: seed.paidBy,
        status: seed.status ?? 'approved',
        created_at: now(),
        args: {
          p_user_id: payerRow?.user_id ?? me.id,
          p_group_id: groupId,
          p_request_id: `seed-${idSeq}`,
          p_title: seed.title,
          p_description: seed.note ?? null,
          p_category: seed.category ?? 'food',
          p_expense_date: seed.date ?? '2026-12-01',
          p_paid_by: seed.paidBy,
          p_split_type: seed.splitType ?? 'SPLIT',
          p_total_paise: seed.totalPaise,
          p_participants: seed.shares.map(([member_id, share_paise]) => ({ member_id, share_paise, ...seed.extra?.[member_id] })),
          p_items: seed.items ?? null,
        },
      }
      expenses.push(expense)
      syncLedger(expense)
      return expense
    },
    /** Someone changed an expense (its shares, payer, date or status): the books are corrected by reversal. */
    changeExpense(expenseId: string, change: { status?: 'approved' | 'pending'; shares?: [string, number][]; paidBy?: string; totalPaise?: number; date?: string }) {
      const e = expenses.find((x) => x.id === expenseId)
      if (!e) throw new Error(`No expense ${expenseId}`)
      if (change.status) e.status = change.status
      if (change.paidBy) e.paid_by = e.args.p_paid_by = change.paidBy
      if (change.totalPaise !== undefined) e.total_paise = e.args.p_total_paise = change.totalPaise
      if (change.date) e.args.p_expense_date = change.date
      if (change.shares) e.args.p_participants = change.shares.map(([member_id, share_paise]) => ({ member_id, share_paise }))
      syncLedger(e)
      return e
    },
    get groups() {
      return groups
    },
  }
}

export type FakeGroups = ReturnType<typeof createFakeGroups>
