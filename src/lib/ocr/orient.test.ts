import { describe, expect, it, vi } from 'vitest'
import { clearWords, readsWell, readUpright } from './orient'
import type { OcrPage, Rotation } from './types'

const page = (confidence: number, words: [string, number][]): OcrPage => ({
  text: words.map(([t]) => t).join(' '),
  confidence,
  lines: [{ text: words.map(([t]) => t).join(' '), confidence, words: words.map(([text, c]) => ({ text, confidence: c })) }],
})

const GOOD = page(92, [
  ['SPICE', 96],
  ['GARDEN', 96],
  ['Butter', 95],
  ['Naan', 95],
  ['330.00', 94],
  ['TOTAL', 96],
  ['1752.00', 96],
])
const SIDEWAYS = page(48, [
  ['_', 30],
  ['i', 41],
  ['Sa', 77],
  ['ee', 52],
  ['|', 20],
  ['WM', 76],
])
const BLANK = page(0, [])

describe('which way up a photo is', () => {
  it('counts clear words, and calls a reading good with enough of them read confidently', () => {
    expect(clearWords(GOOD)).toBe(7)
    expect(readsWell(GOOD)).toBe(true)
    expect(clearWords(SIDEWAYS)).toBe(2)
    expect(readsWell(SIDEWAYS)).toBe(false)
    expect(readsWell(BLANK)).toBe(false)
  })

  it('reads a photo once when it reads well the way it is', async () => {
    const read = vi.fn(async () => GOOD)
    expect(await readUpright(read, 0)).toEqual({ page: GOOD, rotation: 0, tried: [0] })
  })

  it('turns a sideways photo a quarter each way, then over, stopping when one reads well', async () => {
    const reads: Record<Rotation, OcrPage> = { 0: SIDEWAYS, 90: SIDEWAYS, 180: SIDEWAYS, 270: GOOD }
    const turns: Rotation[] = []
    const result = await readUpright(async (r) => reads[r], 0, (r) => turns.push(r))
    expect(result).toEqual({ page: GOOD, rotation: 270, tried: [0, 90, 270] })
    expect(turns).toEqual([90, 270])
  })

  it('turns from the way the person set it', async () => {
    const read = vi.fn(async (r: Rotation) => (r === 0 ? GOOD : SIDEWAYS))
    const result = await readUpright(read, 90)
    expect(result.tried).toEqual([90, 180, 0])
    expect(result.rotation).toBe(0)
  })

  it('keeps the best of the four when none reads well', async () => {
    const better = page(60, [
      ['Masala', 80],
      ['Dosa', 82],
      ['80.00', 79],
      ['x', 40],
    ])
    const reads: Record<Rotation, OcrPage> = { 0: SIDEWAYS, 90: SIDEWAYS, 180: better, 270: SIDEWAYS }
    const result = await readUpright(async (r) => reads[r], 0)
    expect(result).toEqual({ page: better, rotation: 180, tried: [0, 90, 270, 180] })
  })

  it("doesn't turn a photo with no text in it", async () => {
    const read = vi.fn(async () => BLANK)
    expect(await readUpright(read, 0)).toEqual({ page: BLANK, rotation: 0, tried: [0] })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('stops when a reading is cancelled', async () => {
    const read = vi.fn(async (r: Rotation) => {
      if (r === 90) throw new Error('Reading cancelled.')
      return SIDEWAYS
    })
    await expect(readUpright(read, 0)).rejects.toThrow('Reading cancelled.')
    expect(read).toHaveBeenCalledTimes(2)
  })
})
