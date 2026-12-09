/**
 * Which way up a photo is. Tesseract straightens small tilts itself, but a receipt photographed
 * sideways or upside down reads as nonsense, with low confidence. So the photo is read the way the
 * person turned it first, and only if that reads badly is it turned a quarter at a time (most
 * phone photos that are wrong are a quarter turn out) until one reads well; failing that, the best
 * of the four is kept.
 */
import type { OcrPage, Rotation } from './types'

/** Words read with confidence that look like words or numbers. */
export function clearWords(page: OcrPage): number {
  return page.lines.flatMap((line) => line.words).filter((word) => word.confidence >= 75 && /[A-Za-z0-9]{2,}/.test(word.text)).length
}

/** A reading good enough not to try other ways up. */
export function readsWell(page: OcrPage): boolean {
  return page.confidence >= 70 && clearWords(page) >= 6
}

const turn = (rotation: Rotation, by: number) => ((rotation + by) % 360) as Rotation

export interface Upright {
  page: OcrPage
  rotation: Rotation
  /** The ways up tried, in order. */
  tried: Rotation[]
}

export async function readUpright(read: (rotation: Rotation) => Promise<OcrPage>, start: Rotation = 0, onTurn?: (rotation: Rotation) => void): Promise<Upright> {
  const tried: Rotation[] = []
  let best: { page: OcrPage; rotation: Rotation } | null = null
  for (const rotation of [start, turn(start, 90), turn(start, 270), turn(start, 180)]) {
    if (tried.length > 0) onTurn?.(rotation)
    tried.push(rotation)
    const page = await read(rotation)
    if (readsWell(page)) return { page, rotation, tried }
    if (!best || clearWords(page) > clearWords(best.page) || (clearWords(page) === clearWords(best.page) && page.confidence > best.page.confidence)) best = { page, rotation }
    // No text at all (a blank or dark photo): turning it won't help.
    if (rotation === start && page.lines.every((line) => line.text.replace(/[^A-Za-z0-9]/g, '').length < 2)) break
  }
  return { ...best!, tried }
}
