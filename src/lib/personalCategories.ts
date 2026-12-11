import { z } from 'zod'
import { describeGroupError, GroupActionError } from './groups'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Personal categories and merchant rules (Phase 9A).
 *
 * Eleven categories are built in (Food … Other); everyone can add their own, which only they see.
 * A category is suggested from where you paid, by the database (suggest_personal_category), in
 * this order: your rules ("Starbucks → Entertainment"), the global rules ("Swiggy → Food"), then
 * words in the merchant's name or the title ("pharmacy" → Healthcare); failing that, Other. Saving
 * an expense in a category other than the one suggested for its merchant saves your rule for that
 * merchant (save_personal_expense returns it, as `learned`).
 * ---------------------------------------------------------------------------------------------- */

export type PersonalCategory = {
  /** A built-in category's key ('food'), or a uuid for one of yours. */
  id: string
  name: string
  emoji: string
  builtIn: boolean
  /** One of yours that you deleted: still on the expenses that have it, but it can't be picked. */
  archived: boolean
}

export const CATEGORY_NAME_MAX = 30
export const MERCHANT_MAX = 80

/** Emojis to offer for a new category (any emoji can be typed in). */
export const CATEGORY_EMOJIS = ['🐶', '🌱', '💄', '🏋️', '🎁', '👶', '🚗', '💼', '🧘', '🎨', '✈️', '🍷', '☕', '🧾', '🏦', '💸'] as const

/** What is shown for a category id that isn't in your list (it can't happen through the app). */
export const UNKNOWN_CATEGORY: PersonalCategory = { id: 'other', name: 'Other', emoji: '🪙', builtIn: true, archived: false }

/** A category from your list by id. */
export function categoryOf(categories: readonly PersonalCategory[], id: string): PersonalCategory {
  return categories.find((c) => c.id === id) ?? categories.find((c) => c.id === 'other') ?? UNKNOWN_CATEGORY
}

/** The categories that can be picked: built in, then yours (not the ones you deleted). */
export function pickableCategories(categories: readonly PersonalCategory[], keep?: string | null): PersonalCategory[] {
  return categories.filter((c) => !c.archived || c.id === keep)
}

export const personalCategorySchema = z
  .object({ id: z.string(), name: z.string(), emoji: z.string(), built_in: z.boolean(), archived: z.boolean() })
  .transform((c): PersonalCategory => ({ id: c.id, name: c.name, emoji: c.emoji, builtIn: c.built_in, archived: c.archived }))

/* ---------- Suggestions ---------- */

/**
 * Where a suggestion came from: one of your rules, a global rule, a word in the merchant's name or
 * the title, or nothing (Other).
 */
export type SuggestionSource = 'yours' | 'global' | 'keyword' | 'none'

export type Suggestion = {
  category: string
  source: SuggestionSource
  /** Your rule's merchant as you wrote it, or the global rule's words. */
  pattern: string | null
}

const suggestionSchema = z.object({
  category: z.string(),
  source: z.enum(['yours', 'global', 'keyword', 'none']),
  pattern: z.string().nullable(),
})

/** Whether there's anything to match a category against yet. */
export function canSuggest(merchant: string, title: string): boolean {
  return /[\p{L}\p{N}]/u.test(merchant) || /[\p{L}\p{N}]/u.test(title)
}

/** The category suggested for a merchant (or, without one, a title). Null when signed out. */
export async function suggestCategory(client: PockyClient, merchant: string, title: string, signal?: AbortSignal): Promise<Suggestion | null> {
  let query = client.rpc('suggest_personal_category', { p_merchant: merchant.trim() || (null as unknown as string), p_title: title.trim() || (null as unknown as string) })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  if (data === null || data === undefined) return null
  return suggestionSchema.parse(data)
}

/** Why a category is suggested, in a few words ("Your rule for Starbucks"). */
export function suggestionReason(s: Suggestion, category: PersonalCategory): string | null {
  switch (s.source) {
    case 'yours':
      return `Your rule for “${s.pattern}”`
    case 'global':
      return `“${s.pattern}” is usually ${category.name}`
    case 'keyword':
      return `Suggested from “${s.pattern}”`
    default:
      return null
  }
}

/* ---------- Your categories ---------- */

const ERRORS: Record<string, string> = {
  '42501': 'You can only change your own categories and rules.',
  PKY18: 'That category was deleted.',
}

function describe(error: { code?: string; message?: string }, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) return describeGroupError(error, 'load')
  // The database says exactly what's wrong with a value ("You already have a category called…").
  if (code === '22023' && error.message) return new GroupActionError(error.message, code)
  return new GroupActionError((code && ERRORS[code]) ?? fallback, code)
}

/** What's wrong with a category's name and emoji, for the form (null: nothing). */
export function categoryProblem(name: string, emoji: string, existing: readonly PersonalCategory[], editing: string | null = null): string | null {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) return 'Give the category a name.'
  if ([...clean].length > CATEGORY_NAME_MAX) return `Keep the name to ${CATEGORY_NAME_MAX} characters.`
  if (!emoji.trim()) return 'Pick an emoji for it.'
  const same = existing.find((c) => !c.archived && c.id !== editing && c.name.toLowerCase() === clean.toLowerCase())
  if (same) return same.builtIn ? `“${same.name}” is already a category.` : `You already have a category called “${same.name}”.`
  return null
}

/** Adds a category of yours (id null) or renames one; returns its id. */
export async function savePersonalCategory(client: PockyClient, id: string | null, name: string, emoji: string): Promise<string> {
  const { data, error } = await client.rpc('save_personal_category', { p_category_id: id as string, p_name: name, p_emoji: emoji.trim() })
  if (error) throw describe(error, "We couldn't save the category. Please try again.")
  if (typeof data !== 'string') throw new GroupActionError("We couldn't save the category. Please try again.")
  return data
}

/** Deletes a category of yours: expenses keep it; your rules for it go. */
export async function deletePersonalCategory(client: PockyClient, id: string): Promise<void> {
  const { error } = await client.rpc('delete_personal_category', { p_category_id: id })
  if (error) throw describe(error, "We couldn't delete the category. Please try again.")
}

/* ---------- Your merchant rules ---------- */

export type MerchantRule = {
  id: string
  /** As written when the rule was made. */
  merchant: string
  category: string
  /** learned: from correcting a suggestion · manual: added or changed by you */
  origin: 'learned' | 'manual'
  updatedAt: string
}

const ruleSchema = z
  .object({ id: z.string(), merchant: z.string(), category: z.string(), origin: z.enum(['learned', 'manual']), updated_at: z.string() })
  .transform((r): MerchantRule => ({ id: r.id, merchant: r.merchant, category: r.category, origin: r.origin, updatedAt: r.updated_at }))

/** Your rules, by merchant. */
export async function fetchMerchantRules(client: PockyClient, signal?: AbortSignal): Promise<MerchantRule[]> {
  let query = client.from('personal_merchant_rules').select('id, merchant, category, origin, updated_at').order('merchant_key')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(ruleSchema).parse(data)
}

/** Adds or changes your rule for a merchant; returns its id. */
export async function saveMerchantRule(client: PockyClient, merchant: string, category: string): Promise<string> {
  const { data, error } = await client.rpc('save_merchant_rule', { p_merchant: merchant, p_category: category })
  if (error) throw describe(error, "We couldn't save the rule. Please try again.")
  if (typeof data !== 'string') throw new GroupActionError("We couldn't save the rule. Please try again.")
  return data
}

export async function deleteMerchantRule(client: PockyClient, id: string): Promise<void> {
  const { error } = await client.rpc('delete_merchant_rule', { p_rule_id: id })
  if (error) throw describe(error, "We couldn't delete the rule. Please try again.")
}
