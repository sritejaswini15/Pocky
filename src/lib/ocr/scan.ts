/**
 * Scanning a receipt photo on this device: reading it with Tesseract (turning it if it reads as if
 * sideways), then finding the bill in the text with Pocky's rules. Loaded only when a receipt is
 * scanned, so the rest of the app never downloads any of it.
 */
import { engine } from 'virtual:ocr-assets'
import { MAX_EXTRACTION_TEXT, type ReceiptExtraction } from '../receiptBill'
import type { ReceiptPicture } from '../receiptImage'
import { parseReceipt, PARSER_VERSION, type ParsedReceipt } from '../receiptParser'
import { recognizeImage, type OcrProgress } from './engine'
import { readUpright } from './orient'
import type { Rotation } from './types'

export { OcrError, stopOcr, warmUpOcr } from './engine'

export interface ScanProgress extends OcrProgress {
  /** The photo read badly the way it was, and is being read turned. */
  turning: boolean
}

export interface ScanResult {
  parsed: ParsedReceipt
  /** The way up it read best (clockwise, in degrees). */
  rotation: Rotation
  extraction: ReceiptExtraction
}

export interface ScanOptions {
  signal?: AbortSignal
  onProgress?: (progress: ScanProgress) => void
  /** YYYY-MM-DD: a date after it is marked to check. Defaults to today on this device. */
  today?: string
}

const localToday = () => new Date().toLocaleDateString('en-CA')

export async function scanReceipt(picture: ReceiptPicture, rotation: Rotation, { signal, onProgress, today = localToday() }: ScanOptions = {}): Promise<ScanResult> {
  const started = performance.now()
  let turning = false
  const upright = await readUpright(
    async (way) => recognizeImage(await picture.forReading(way), { signal, onProgress: (progress) => onProgress?.({ ...progress, turning }) }),
    rotation,
    () => {
      turning = true
    },
  )
  const parsed = parseReceipt(upright.page.lines, { today })
  return {
    parsed,
    rotation: upright.rotation,
    extraction: {
      engine,
      parser_version: PARSER_VERSION,
      confidence: upright.page.lines.length ? upright.page.confidence : null,
      rotation: upright.rotation,
      seconds: Math.round((performance.now() - started) / 100) / 10,
      text: upright.page.text.slice(0, MAX_EXTRACTION_TEXT),
    },
  }
}
