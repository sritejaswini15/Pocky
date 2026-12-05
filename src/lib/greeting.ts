/** Friendly, non-financial copy for the dashboard welcome. Depends only on the local time. */

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night'

export function partOfDay(date: Date): PartOfDay {
  const h = date.getHours()
  if (h >= 5 && h < 12) return 'morning'
  if (h >= 12 && h < 17) return 'afternoon'
  if (h >= 17 && h < 22) return 'evening'
  return 'night'
}

const LINES: Record<PartOfDay, string> = {
  morning: 'Good morning! A fresh day and a clean slate.',
  afternoon: "Good afternoon! Hope the day's treating you well.",
  evening: 'Good evening! Time to kick back a little.',
  night: "Up late? Pocky's here whenever you are.",
}

export function friendlyLine(date: Date): string {
  return LINES[partOfDay(date)]
}

/** "Saturday, 5 December 2026" */
export function formatLongDate(date: Date): string {
  return date.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

/** "2026-12-05" in local time, for <time dateTime>. */
export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Short relative label for activity rows: "3:45 pm" today, otherwise "2 Dec". */
export function whenLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return sameDay
    ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase()
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}
