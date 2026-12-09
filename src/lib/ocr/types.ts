/** What the on-device OCR (Tesseract) read: lines of text, each word with its confidence (0–100). */

export interface OcrWord {
  text: string
  confidence: number
}

export interface OcrLine {
  text: string
  confidence: number
  words: OcrWord[]
}

/** A quarter turn applied to the photo before reading it (clockwise, in degrees). */
export type Rotation = 0 | 90 | 180 | 270

export interface OcrPage {
  text: string
  /** Tesseract's confidence for the whole page, 0–100. */
  confidence: number
  lines: OcrLine[]
}

/**
 * Lines as OCR would give them, from plain text: every word at the same confidence. For tests and
 * for text typed or pasted in; words written ~like~this are given a low confidence (40).
 */
export function ocrLinesFromText(text: string, confidence = 95): OcrLine[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const words = line
        .trim()
        .split(/\s+/)
        .map((w) => (/^~.+~$/.test(w) ? { text: w.slice(1, -1), confidence: 40 } : { text: w, confidence }))
      const clean = line.replace(/~(\S+?)~/g, '$1')
      return { text: clean, confidence: Math.min(confidence, ...words.map((w) => w.confidence)), words }
    })
}

/** The parts of Tesseract's result Pocky uses (tesseract.js `recognize` with `blocks: true`). */
export interface TesseractPage {
  text: string
  confidence: number
  blocks: { paragraphs: { lines: { text: string; confidence: number; words: { text: string; confidence: number }[] }[] }[] }[] | null
}

const round = (n: number) => Math.round(Number.isFinite(n) ? n : 0)

export function toOcrPage(data: TesseractPage): OcrPage {
  const lines = (data.blocks ?? [])
    .flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines))
    .map((line) => ({
      text: line.text.replace(/\s+$/, ''),
      confidence: round(line.confidence),
      words: line.words.map((word) => ({ text: word.text, confidence: round(word.confidence) })),
    }))
    .filter((line) => line.text.trim() !== '')
  return { text: data.text.trim(), confidence: round(data.confidence), lines }
}
