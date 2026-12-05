import { describe, expect, it } from 'vitest'
import { formatLongDate, friendlyLine, isoDate, partOfDay, whenLabel } from './greeting'

describe('greeting helpers', () => {
  it('picks the part of the day from local time', () => {
    expect(partOfDay(new Date(2026, 11, 5, 8))).toBe('morning')
    expect(partOfDay(new Date(2026, 11, 5, 13))).toBe('afternoon')
    expect(partOfDay(new Date(2026, 11, 5, 19))).toBe('evening')
    expect(partOfDay(new Date(2026, 11, 5, 2))).toBe('night')
    expect(friendlyLine(new Date(2026, 11, 5, 8))).toMatch(/good morning/i)
  })

  it('formats dates for people and for <time>', () => {
    const d = new Date(2026, 11, 5, 10)
    expect(formatLongDate(d)).toBe('Saturday, 5 December 2026')
    expect(isoDate(d)).toBe('2026-12-05')
  })

  it('labels activity times relative to today', () => {
    const now = new Date(2026, 11, 5, 18)
    expect(whenLabel(new Date(2026, 11, 5, 15, 45).toISOString(), now)).toBe('3:45 pm')
    expect(whenLabel(new Date(2026, 11, 2, 9).toISOString(), now)).toBe('2 Dec')
  })
})
