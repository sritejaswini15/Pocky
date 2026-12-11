/**
 * TEST-ONLY in-memory personal categories, merchant rules, suggestions and expense versions
 * (Phase 9A), as the database keeps them. fake-groups.ts uses it for save_personal_expense and
 * get_personal_ledger; fake-supabase.ts routes the tables and functions here.
 */
import { BUILT_IN_CATEGORIES, rawCategory } from './personal-categories'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

export type FakeCategoryRow = { id: string; user_id: string; name: string; emoji: string; archived_at: string | null; created_at: string }
export type FakeRuleRow = {
  id: string
  user_id: string
  merchant: string
  merchant_key: string
  category: string
  origin: 'learned' | 'manual'
  created_at: string
  updated_at: string
}
export type FakeVersionRow = {
  expense_id: string
  user_id: string
  version: number
  change: 'created' | 'edited' | 'deleted' | 'legacy'
  title: string
  description: string | null
  category: string
  merchant: string | null
  payment_method: string | null
  amount_paise: number
  expense_date: string
  status: 'recorded' | 'deleted'
  created_at: string
}

/** private.merchant_key: lower case, no apostrophes or punctuation, without "Pvt Ltd" and the like. */
export function merchantKey(text: string | null | undefined): string | null {
  if (!text) return null
  const key = text
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/( (pvt|private))? (ltd|limited)$| (llp|inc)$/, '')
    .trim()
  return key || null
}

/** A few of the global rules the migration seeds (the real list is much longer). */
const GLOBAL_MERCHANTS: [string, string][] = [
  ['swiggy', 'food'],
  ['zomato', 'food'],
  ['starbucks', 'food'],
  ['swiggy instamart', 'groceries'],
  ['dmart', 'groceries'],
  ['bigbasket', 'groceries'],
  ['uber', 'travel'],
  ['ola', 'travel'],
  ['amazon', 'shopping'],
  ['myntra', 'shopping'],
  ['bookmyshow', 'entertainment'],
  ['apollo pharmacy', 'healthcare'],
  ['netflix', 'subscriptions'],
  ['amazon prime video', 'subscriptions'],
  ['airtel', 'bills'],
]
const KEYWORDS: [string, string][] = [
  ['lunch', 'food'],
  ['dinner', 'food'],
  ['cafe', 'food'],
  ['pharmacy', 'healthcare'],
  ['rent', 'rent'],
  ['electricity', 'bills'],
  ['course', 'education'],
]
const POSITION = new Map(BUILT_IN_CATEGORIES.map((c, i) => [c.id, i]))

const hasWords = (haystack: string, needle: string) => ` ${haystack} `.includes(` ${needle} `)

export function createFakePersonal(me: { id: string }, deps: { now: () => string; newId: () => string }) {
  const categories: FakeCategoryRow[] = []
  const rules: FakeRuleRow[] = []
  const versions: FakeVersionRow[] = []
  const fail = (code: string, message = code): Result => ({ data: null, error: { code, message } })

  const mine = () => categories.filter((c) => c.user_id === me.id)
  const builtIn = (id: string) => POSITION.has(id)
  /** private.category_usable: built in, or one of yours that isn't deleted. */
  const usable = (id: string) => builtIn(id) || mine().some((c) => c.id === id && c.archived_at === null)

  /** private.suggest_category: your rules, then global merchants, then words; else Other. */
  function suggest(merchant: string | null, title: string | null) {
    const name = merchantKey(merchant) ?? merchantKey(title)
    if (name) {
      const yours = rules
        .filter((r) => r.user_id === me.id && usable(r.category) && hasWords(name, r.merchant_key))
        .sort((a, b) => b.merchant_key.length - a.merchant_key.length)[0]
      if (yours) return { category: yours.category, source: 'yours', pattern: yours.merchant }
      const global = GLOBAL_MERCHANTS.filter(([p]) => hasWords(name, p)).sort((a, b) => b[0].length - a[0].length)[0]
      if (global) return { category: global[1], source: 'global', pattern: global[0] }
    }
    const words = [merchantKey(merchant), merchantKey(title)].filter(Boolean).join(' ')
    const keyword = KEYWORDS.filter(([p]) => hasWords(words, p)).sort((a, b) => b[0].length - a[0].length || POSITION.get(a[1])! - POSITION.get(b[1])!)[0]
    if (keyword) return { category: keyword[1], source: 'keyword', pattern: keyword[0] }
    return { category: 'other', source: 'none', pattern: null }
  }

  function upsertRule(merchant: string, category: string, origin: 'learned' | 'manual'): FakeRuleRow {
    const key = merchantKey(merchant)!
    const existing = rules.find((r) => r.user_id === me.id && r.merchant_key === key)
    if (existing) {
      Object.assign(existing, { merchant, category, origin, updated_at: deps.now() })
      return existing
    }
    const row: FakeRuleRow = { id: deps.newId(), user_id: me.id, merchant, merchant_key: key, category, origin, created_at: deps.now(), updated_at: deps.now() }
    rules.push(row)
    return row
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    suggest_personal_category: (args) => ({ data: suggest((args.p_merchant as string | null) ?? null, (args.p_title as string | null) ?? null), error: null }),
    save_personal_category: (args) => {
      const id = (args.p_category_id as string | null) ?? null
      const name = String(args.p_name ?? '').replace(/\s+/g, ' ').trim()
      const emoji = String(args.p_emoji ?? '').trim()
      if (!name || [...name].length > 30) return fail('22023', 'Give the category a name of up to 30 characters.')
      if (!emoji) return fail('22023', 'Pick an emoji for the category.')
      const asBuiltIn = BUILT_IN_CATEGORIES.find((c) => c.name.toLowerCase() === name.toLowerCase())
      if (asBuiltIn) return fail('22023', `“${asBuiltIn.name}” is already a category.`)
      const same = mine().find((c) => c.archived_at === null && c.name.toLowerCase() === name.toLowerCase() && c.id !== id)
      if (id) {
        const row = mine().find((c) => c.id === id)
        if (!row) return fail('42501', 'You can only change your own categories.')
        if (row.archived_at) return fail('PKY18', 'This category was deleted.')
        if (same) return fail('22023', `You already have a category called “${same.name}”.`)
        Object.assign(row, { name, emoji })
        return { data: row.id, error: null }
      }
      if (same) return same.emoji === emoji ? { data: same.id, error: null } : fail('22023', `You already have a category called “${same.name}”.`)
      const archived = mine().find((c) => c.archived_at !== null && c.name.toLowerCase() === name.toLowerCase())
      if (archived) {
        Object.assign(archived, { emoji, archived_at: null })
        return { data: archived.id, error: null }
      }
      if (mine().filter((c) => c.archived_at === null).length >= 50) return fail('22023', 'You can have up to 50 categories of your own.')
      const row: FakeCategoryRow = { id: deps.newId(), user_id: me.id, name, emoji, archived_at: null, created_at: deps.now() }
      categories.push(row)
      return { data: row.id, error: null }
    },
    delete_personal_category: (args) => {
      const row = mine().find((c) => c.id === args.p_category_id)
      if (!row) return fail('42501', 'You can only delete your own categories.')
      if (!row.archived_at) {
        row.archived_at = deps.now()
        for (let i = rules.length - 1; i >= 0; i--) if (rules[i]!.user_id === me.id && rules[i]!.category === row.id) rules.splice(i, 1)
      }
      return { data: null, error: null }
    },
    save_merchant_rule: (args) => {
      const merchant = String(args.p_merchant ?? '').replace(/\s+/g, ' ').trim()
      const category = String(args.p_category ?? '')
      if (!merchantKey(merchant) || [...merchant].length > 80) return fail('22023', "Enter the merchant's name (up to 80 characters).")
      if (!usable(category)) return fail('22023', 'Pick one of your categories.')
      return { data: upsertRule(merchant, category, 'manual').id, error: null }
    },
    delete_merchant_rule: (args) => {
      const i = rules.findIndex((r) => r.id === args.p_rule_id)
      if (i < 0 || rules[i]!.user_id !== me.id) return fail('42501', 'You can only delete your own rules.')
      rules.splice(i, 1)
      return { data: null, error: null }
    },
  }

  /** A thenable query on personal_merchant_rules or personal_expense_versions (your rows only). */
  function table(name: 'personal_merchant_rules' | 'personal_expense_versions', failure: () => DbError | undefined) {
    const filters: [string, unknown][] = []
    let ordering: { column: string; ascending: boolean } | null = null
    const run = (): Result => {
      const error = failure()
      if (error) return { data: null, error }
      let rows: Record<string, unknown>[] = (name === 'personal_merchant_rules' ? rules : versions).filter((r) => r.user_id === me.id)
      rows = rows.filter((row) => filters.every(([k, v]) => row[k] === v))
      if (ordering) {
        const { column, ascending } = ordering
        rows = [...rows].sort((a, b) => ((a[column] as string | number) < (b[column] as string | number) ? -1 : (a[column] as string | number) > (b[column] as string | number) ? 1 : 0) * (ascending ? 1 : -1))
      }
      return { data: structuredClone(rows), error: null }
    }
    const builder = {
      select: () => builder,
      eq(column: string, value: unknown) {
        filters.push([column, value])
        return builder
      },
      order(column: string, options: { ascending?: boolean } = {}) {
        ordering = { column, ascending: options.ascending ?? true }
        return builder
      },
      abortSignal: () => builder,
      then<A, B>(resolve: (r: Result) => A, reject?: (e: unknown) => B) {
        return Promise.resolve().then(run).then(resolve, reject)
      },
    }
    return builder
  }

  return {
    handlers,
    table,
    usable,
    suggest,
    /** The rule saved when you pick a category other than the one suggested (save_personal_expense). */
    learn(merchant: string, title: string, category: string): { merchant: string; category: string } | null {
      if (!merchantKey(merchant) || !usable(category)) return null
      if (suggest(merchant, title).category === category) return null
      upsertRule(merchant, category, 'learned')
      return { merchant, category }
    },
    addVersion(row: Omit<FakeVersionRow, 'user_id' | 'created_at'>) {
      versions.push({ ...row, user_id: me.id, created_at: deps.now() })
    },
    /** As get_personal_ledger lists them: built in, then yours (deleted ones marked). */
    ledgerCategories() {
      return [
        ...BUILT_IN_CATEGORIES.map(rawCategory),
        ...mine().map((c) => ({ id: c.id, name: c.name, emoji: c.emoji, built_in: false, archived: c.archived_at !== null })),
      ]
    },
    /** A category of yours. */
    seedCategory(name: string, emoji: string, { archived = false } = {}) {
      const row: FakeCategoryRow = { id: deps.newId(), user_id: me.id, name, emoji, archived_at: archived ? deps.now() : null, created_at: deps.now() }
      categories.push(row)
      return row
    },
    /** A rule of yours. */
    seedRule(merchant: string, category: string, origin: 'learned' | 'manual' = 'manual') {
      return upsertRule(merchant, category, origin)
    },
    get categories() {
      return categories
    },
    get rules() {
      return rules
    },
    get versions() {
      return versions
    },
  }
}

export type FakePersonal = ReturnType<typeof createFakePersonal>
