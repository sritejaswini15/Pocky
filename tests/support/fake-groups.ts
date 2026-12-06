/**
 * TEST-ONLY in-memory stand-in for the groups API (the RPCs and the groups table update), so unit
 * tests can drive the Groups UI deterministically. It mimics the database's responses closely
 * enough for the UI; the real rules are tested against Postgres in supabase/tests and
 * tests/integration. It must never be imported by app code.
 */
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
  my_role: 'admin' | 'member'
  joined_at: string
  my_balance_paise: number
}

export type FakeMemberRow = {
  user_id: string
  full_name: string | null
  avatar_emoji: string | null
  avatar_url: string | null
  role: 'admin' | 'member'
  joined_at: string
}

export type FakeActivityRow = {
  id: number
  kind: string
  actor_id: string | null
  actor_name: string | null
  subject_name: string | null
  details: Record<string, unknown>
  created_at: string
}

let idSeq = 0
export const fakeGroupId = () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`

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
    my_role: 'admin',
    joined_at: '2026-12-01T10:00:00.000Z',
    my_balance_paise: 0,
    ...overrides,
  }
}

export function createFakeGroups(me: { id: string; name: string; emoji: string | null }) {
  const groups: FakeGroupRow[] = []
  const members = new Map<string, FakeMemberRow[]>()
  const activity = new Map<string, FakeActivityRow[]>()
  const requestIds = new Map<string, string>()
  const failures = new Map<string, DbError>()
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  let activitySeq = 0

  const now = () => new Date().toISOString()
  const find = (id: unknown) => groups.find((g) => g.id === id)
  const notAllowed: Result = { data: null, error: { code: '42501', message: 'permission denied' } }

  function log(groupId: string, kind: string, details: Record<string, unknown> = {}, actor: 'me' | null = 'me') {
    const list = activity.get(groupId) ?? []
    list.unshift({
      id: ++activitySeq,
      kind,
      actor_id: actor ? me.id : null,
      actor_name: actor ? me.name : null,
      subject_name: null,
      details,
      created_at: now(),
    })
    activity.set(groupId, list)
  }

  function listRow(g: FakeGroupRow) {
    return {
      ...g,
      member_count: members.get(g.id)?.length ?? 1,
      last_activity: activity.get(g.id)?.[0] ?? null,
    }
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    list_my_groups: () => ({ data: groups.map(listRow), error: null }),
    get_group_members: (args) => ({ data: find(args.p_group_id) ? structuredClone(members.get(args.p_group_id as string) ?? []) : [], error: null }),
    get_group_activity: (args) => ({ data: find(args.p_group_id) ? structuredClone(activity.get(args.p_group_id as string) ?? []) : [], error: null }),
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
      members.set(row.id, [{ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, avatar_url: null, role: 'admin', joined_at: row.joined_at }])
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
      const list = members.get(g.id) ?? []
      if (list.length <= 1) return { data: null, error: { code: 'PKY02', message: 'last member' } }
      if (g.my_balance_paise !== 0) return { data: null, error: { code: 'PKY01', message: 'balance' } }
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
    delete_group: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
  }

  /** client.rpc(fn, args): a thenable builder supporting eq(), abortSignal() and maybeSingle(). */
  function rpc(fn: string, args: Record<string, unknown> = {}) {
    calls.push({ fn, args })
    const filters: [string, unknown][] = []
    const run = (single: boolean): Result => {
      const failure = failures.get(fn)
      if (failure) {
        failures.delete(fn)
        return { data: null, error: failure }
      }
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
      maybeSingle: () => Promise.resolve(run(true)),
      then<A, B>(resolve: (r: Result) => A, reject?: (e: unknown) => B) {
        return Promise.resolve(run(false)).then(resolve, reject)
      },
    }
    return builder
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
        return Promise.resolve({ data: [{ id: g.id }], error: null })
      },
    }
    return builder
  }

  return {
    rpc,
    table,
    calls,
    /** Adds an existing group (as list_my_groups would return it) with its members and history. */
    seed(row: FakeGroupRow, extra: { members?: FakeMemberRow[]; activity?: Omit<FakeActivityRow, 'id'>[] } = {}) {
      groups.push(row)
      members.set(
        row.id,
        extra.members ?? [{ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, avatar_url: null, role: row.my_role, joined_at: row.joined_at }],
      )
      activity.set(
        row.id,
        (extra.activity ?? [{ kind: 'group_created', actor_id: me.id, actor_name: me.name, subject_name: null, details: {}, created_at: row.created_at }]).map(
          (a) => ({ ...a, id: ++activitySeq }),
        ),
      )
      return row
    },
    /** The next call to `fn` ('create_group', 'groups.update', …) fails with this error. */
    failNext(fn: string, error: DbError) {
      failures.set(fn, error)
    },
    get groups() {
      return groups
    },
  }
}

export type FakeGroups = ReturnType<typeof createFakeGroups>
