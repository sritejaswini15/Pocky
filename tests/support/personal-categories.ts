import type { PersonalCategory } from '../../src/lib/personalCategories'

/**
 * The built-in personal categories as the database seeds them (Phase 9A migration), for tests'
 * books and the fake backend.
 */
export const BUILT_IN_CATEGORIES: readonly PersonalCategory[] = [
  { id: 'food', name: 'Food', emoji: '🍜' },
  { id: 'groceries', name: 'Groceries', emoji: '🛒' },
  { id: 'travel', name: 'Travel', emoji: '🛺' },
  { id: 'shopping', name: 'Shopping', emoji: '🛍️' },
  { id: 'entertainment', name: 'Entertainment', emoji: '🎬' },
  { id: 'education', name: 'Education', emoji: '🎓' },
  { id: 'healthcare', name: 'Healthcare', emoji: '🩺' },
  { id: 'bills', name: 'Bills', emoji: '💡' },
  { id: 'rent', name: 'Rent', emoji: '🔑' },
  { id: 'subscriptions', name: 'Subscriptions', emoji: '🔁' },
  { id: 'other', name: 'Other', emoji: '🪙' },
].map((c) => ({ ...c, builtIn: true, archived: false }))

/** As get_personal_ledger returns them. */
export const rawCategory = (c: PersonalCategory) => ({ id: c.id, name: c.name, emoji: c.emoji, built_in: c.builtIn, archived: c.archived })
