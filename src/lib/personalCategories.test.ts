import { describe, expect, it, vi } from 'vitest'
import { BUILT_IN_CATEGORIES } from '../../tests/support/personal-categories'
import { canSuggest, categoryOf, categoryProblem, pickableCategories, savePersonalCategory, suggestCategory, suggestionReason } from './personalCategories'
import type { PockyClient } from './supabase'

const PETS = { id: 'c-pets', name: 'Pet care', emoji: '🐶', builtIn: false, archived: false }
const GYM = { id: 'c-gym', name: 'Gym', emoji: '🏋️', builtIn: false, archived: true }
const CATEGORIES = [...BUILT_IN_CATEGORIES, PETS, GYM]

describe('categories', () => {
  it('finds one by id; an unknown id shows as Other', () => {
    expect(categoryOf(CATEGORIES, 'c-pets')).toBe(PETS)
    expect(categoryOf(CATEGORIES, 'nonsense')).toMatchObject({ id: 'other', name: 'Other' })
    expect(categoryOf([], 'food')).toMatchObject({ id: 'other', name: 'Other', emoji: '🪙' })
  })

  it('offers the eleven built in and yours, but not the ones you deleted (unless the expense has it)', () => {
    expect(BUILT_IN_CATEGORIES.map((c) => c.name)).toEqual(['Food', 'Groceries', 'Travel', 'Shopping', 'Entertainment', 'Education', 'Healthcare', 'Bills', 'Rent', 'Subscriptions', 'Other'])
    expect(pickableCategories(CATEGORIES).map((c) => c.id)).toEqual([...BUILT_IN_CATEGORIES.map((c) => c.id), 'c-pets'])
    expect(pickableCategories(CATEGORIES, 'c-gym').at(-1)).toBe(GYM)
  })

  it('checks a new category’s name: there, short enough, and not already taken', () => {
    expect(categoryProblem('  Pet   things ', '🐶', CATEGORIES)).toBeNull()
    expect(categoryProblem(' ', '🐶', CATEGORIES)).toBe('Give the category a name.')
    expect(categoryProblem('x'.repeat(31), '🐶', CATEGORIES)).toBe('Keep the name to 30 characters.')
    expect(categoryProblem('Vet', ' ', CATEGORIES)).toBe('Pick an emoji for it.')
    expect(categoryProblem('food', '🍕', CATEGORIES)).toBe('“Food” is already a category.')
    expect(categoryProblem('PET CARE', '🐶', CATEGORIES)).toBe('You already have a category called “Pet care”.')
    // Renaming it to itself, or reusing a deleted one's name, is fine.
    expect(categoryProblem('Pet Care', '🐶', CATEGORIES, 'c-pets')).toBeNull()
    expect(categoryProblem('Gym', '🏋️', CATEGORIES)).toBeNull()
  })

  it('passes on what the database says is wrong', async () => {
    const client = { rpc: vi.fn(() => Promise.resolve({ data: null, error: { code: '22023', message: 'You can have up to 50 categories of your own.' } })) } as unknown as PockyClient
    await expect(savePersonalCategory(client, null, 'Vet', '🐶')).rejects.toThrow('You can have up to 50 categories of your own.')
  })
})

describe('suggestions', () => {
  it('asks only once there is a word to go on, sending nothing for what is empty', async () => {
    expect(canSuggest('', '  ')).toBe(false)
    expect(canSuggest(' - ', '')).toBe(false)
    expect(canSuggest('', 'Lunch')).toBe(true)
    const rpc = vi.fn(() => ({ abortSignal: () => Promise.resolve({ data: { category: 'food', source: 'keyword', pattern: 'lunch' }, error: null }) }))
    const client = { rpc } as unknown as PockyClient
    expect(await suggestCategory(client, '  ', ' Lunch ', new AbortController().signal)).toEqual({ category: 'food', source: 'keyword', pattern: 'lunch' })
    expect(rpc).toHaveBeenCalledWith('suggest_personal_category', { p_merchant: null, p_title: 'Lunch' })
  })

  it('says why a category is suggested', () => {
    const food = BUILT_IN_CATEGORIES[0]!
    expect(suggestionReason({ category: 'food', source: 'yours', pattern: 'Starbucks' }, food)).toBe('Your rule for “Starbucks”')
    expect(suggestionReason({ category: 'food', source: 'global', pattern: 'swiggy' }, food)).toBe('“swiggy” is usually Food')
    expect(suggestionReason({ category: 'food', source: 'keyword', pattern: 'lunch' }, food)).toBe('Suggested from “lunch”')
    expect(suggestionReason({ category: 'other', source: 'none', pattern: null }, food)).toBeNull()
  })
})
