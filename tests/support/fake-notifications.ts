/**
 * Notifications, preferences, push devices, export and account deletion (Phase 12), in memory, for
 * the unit tests: the same rules and shapes as supabase/migrations/20261230120000_notifications.sql
 * and 20261231120000_account_data.sql. Notifications are seeded by the tests (the database writes
 * them from group activity, budgets and reminders; that's tested in pgTAP and integration).
 */
import { NOTIFICATION_KINDS } from '../../supabase/functions/_shared/notification-text'

type DbError = { code?: string; message?: string }
type Result = { data: unknown; error: DbError | null }

export type FakeNotification = {
  id: string
  kind: string
  group_id: string | null
  data: Record<string, unknown>
  link: string
  created_at: string
  read_at: string | null
}

export type FakePushDevice = { id: string; token: string; label: string | null; created_at: string; last_seen_at: string }

export type FakeBlockingGroup = { id: string; name: string; emoji: string | null; role: string; balance_paise: number }

type Deps = {
  now: () => string
  newId: () => string
  /** Groups you're still in (account_deletion_blockers). */
  activeGroups: () => FakeBlockingGroup[]
  /** What export_my_data returns besides notifications. */
  exportRest: () => Record<string, unknown>
}

const invalid = (message: string): Result => ({ data: null, error: { code: '22023', message } })

export function createFakeNotifications(deps: Deps) {
  const notifications: FakeNotification[] = []
  const prefs = new Map<string, { enabled: boolean; push: boolean }>()
  const devices: FakePushDevice[] = []
  let pushAvailable = false
  let deleted = false
  let seq = 0

  const sorted = () =>
    [...notifications].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
  const unread = () => notifications.filter((n) => n.read_at === null).length

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    get_notifications: (args) => {
      const limit = (args.p_limit as number | undefined) ?? 50
      if (!Number.isInteger(limit) || limit < 0 || limit > 200) return invalid('Ask for up to 200 notifications at a time.')
      const before = (args.p_before as string | undefined) ?? null
      const list = sorted().filter((n) => (!before || n.created_at < before) && (!args.p_unread_only || n.read_at === null))
      return { data: { unread: unread(), notifications: structuredClone(list.slice(0, limit)), has_more: list.length > limit }, error: null }
    },
    set_notifications_read: (args) => {
      const ids = args.p_ids as string[] | null
      if (!Array.isArray(ids) || ids.length > 500) return invalid('Choose up to 500 notifications at a time.')
      const read = args.p_read !== false
      let n = 0
      for (const row of notifications) {
        if (!ids.includes(row.id) || (row.read_at === null) !== read) continue
        row.read_at = read ? deps.now() : null
        n++
      }
      return { data: n, error: null }
    },
    mark_all_notifications_read: () => {
      let n = 0
      for (const row of notifications) {
        if (row.read_at !== null) continue
        row.read_at = deps.now()
        n++
      }
      return { data: n, error: null }
    },
    get_notification_preferences: () => ({
      data: {
        push_available: pushAvailable,
        kinds: NOTIFICATION_KINDS.map((kind) => ({ kind, enabled: prefs.get(kind)?.enabled ?? true, push: prefs.get(kind)?.push ?? true })),
        devices: devices.map(({ id, label, created_at, last_seen_at }) => ({ id, label, created_at, last_seen_at })),
      },
      error: null,
    }),
    save_notification_preference: (args) => {
      const kind = args.p_kind as string
      if (!(NOTIFICATION_KINDS as readonly string[]).includes(kind)) return invalid('That isn’t a kind of notification Pocky sends.')
      if (typeof args.p_enabled !== 'boolean' || typeof args.p_push !== 'boolean') return invalid('Say whether you want it, and as a push notification.')
      prefs.set(kind, { enabled: args.p_enabled, push: args.p_push })
      return { data: null, error: null }
    },
    register_push_token: (args) => {
      const token = args.p_token as string
      if (typeof token !== 'string' || token.length < 20 || /\s/.test(token)) return invalid('That isn’t a push token Pocky can use.')
      const existing = devices.find((d) => d.token === token)
      if (existing) existing.last_seen_at = deps.now()
      else devices.push({ id: deps.newId(), token, label: (args.p_label as string | undefined) ?? null, created_at: deps.now(), last_seen_at: deps.now() })
      return { data: null, error: null }
    },
    unregister_push_token: (args) => {
      const i = devices.findIndex((d) => d.token === args.p_token)
      if (i >= 0) devices.splice(i, 1)
      return { data: null, error: null }
    },
    remove_push_device: (args) => {
      const i = devices.findIndex((d) => d.id === args.p_device_id)
      if (i >= 0) devices.splice(i, 1)
      return { data: null, error: null }
    },
    remove_all_push_devices: () => {
      const n = devices.length
      devices.splice(0)
      return { data: n, error: null }
    },
    account_deletion_blockers: () => ({ data: { groups: deps.activeGroups() }, error: null }),
    export_my_data: () => ({
      data: {
        format: 'pocky-export',
        version: 1,
        exported_at: deps.now(),
        ...deps.exportRest(),
        notifications: notifications.map(({ kind, data, link, created_at, read_at }) => ({ kind, data, link, created_at, read_at })),
        notification_preferences: [...prefs].map(([kind, p]) => ({ kind, ...p })),
        push_devices: devices.map(({ label, created_at, last_seen_at }) => ({ label, created_at, last_seen_at })),
      },
      error: null,
    }),
  }

  return {
    handlers,
    /** The delete-account Edge Function's checks (the request handler itself is unit-tested apart). */
    deleteAccount(body: unknown): { status: number; body: unknown } {
      if (!body || (body as { confirm?: unknown }).confirm !== 'DELETE') return { status: 400, body: { error: { code: 'not_confirmed', message: 'Type DELETE to confirm.' } } }
      const groups = deps.activeGroups()
      if (groups.length > 0) {
        return {
          status: 409,
          body: {
            error: {
              code: 'in_groups',
              message: `Leave ${groups.length === 1 ? 'your group' : `your ${groups.length} groups`} before deleting your account.`,
              groups: groups.map(({ id, name, emoji }) => ({ id, name, emoji })),
            },
          },
        }
      }
      deleted = true
      return { status: 200, body: { deleted: true, photos_removed: 0 } }
    },
    /** Adds a notification as the database would record it (newest unless created_at says otherwise). */
    seed(n: Partial<FakeNotification> & Pick<FakeNotification, 'kind'>): FakeNotification {
      seq++
      const row: FakeNotification = {
        id: n.id ?? `00000000-0000-4000-9000-${String(seq).padStart(12, '0')}`,
        kind: n.kind,
        group_id: n.group_id ?? null,
        data: n.data ?? {},
        link: n.link ?? '/app',
        created_at: n.created_at ?? new Date(Date.now() + seq).toISOString(),
        read_at: n.read_at ?? null,
      }
      notifications.push(row)
      return row
    },
    setPushAvailable(on: boolean) {
      pushAvailable = on
    },
    get list() {
      return notifications
    },
    get devices() {
      return devices
    },
    preference(kind: string) {
      return prefs.get(kind) ?? { enabled: true, push: true }
    },
    get deleted() {
      return deleted
    },
  }
}

export type FakeNotifications = ReturnType<typeof createFakeNotifications>
