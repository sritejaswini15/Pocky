/**
 * A receipt photo, opened on this device: decoded by the browser (so the camera's orientation is
 * respected), then drawn as needed: turned a quarter at a time, at a size Tesseract reads well and
 * quickly, for reading; or as a smaller JPEG, only if it is to be kept with the receipt.
 *
 * Tesseract reads best when text is around 20–40 px tall. A phone photo of a receipt at its full
 * 12 MP is slower to read without reading better, so it is scaled down to at most 2560 px and
 * 5 megapixels; a small image (a screenshot) is scaled up, to at most twice its size. Tesseract
 * makes its own black-and-white copy, so no other processing is done here.
 *
 * Where the browser can't decode images (tests), a JPEG, PNG or WebP is used as it is.
 */
import { MAX_RECEIPT_IMAGE_BYTES, type ReceiptImageType } from './receiptBill'
import type { Rotation } from './ocr/types'

export const OCR_MAX_EDGE = 2560
export const OCR_MAX_PIXELS = 5_000_000
export const OCR_MIN_EDGE = 1600
export const KEPT_MAX_EDGE = 2000
/** Larger photos are refused before decoding, to spare the phone's memory. */
export const MAX_PHOTO_FILE_BYTES = 30 * 1024 * 1024

export const RECEIPT_IMAGE_TYPES: readonly ReceiptImageType[] = ['image/jpeg', 'image/png', 'image/webp']

export class PhotoProblem extends Error {}

type Size = { width: number; height: number }

const scaled = ({ width, height }: Size, scale: number): Size => ({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) })

/** The size to read a photo at: within 2560 px and 5 MP; a small image up to twice as large. */
export function readingSize(width: number, height: number): Size {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 }
  const long = Math.max(width, height)
  let scale = Math.min(OCR_MAX_EDGE / long, Math.sqrt(OCR_MAX_PIXELS / (width * height)))
  if (scale >= 1) scale = Math.min(2, Math.max(1, OCR_MIN_EDGE / long))
  return scaled({ width, height }, scale)
}

/** The size a kept photo is stored at: within 2000 px, never larger than it was. */
export function keepingSize(width: number, height: number): Size {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 }
  return scaled({ width, height }, Math.min(1, KEPT_MAX_EDGE / Math.max(width, height)))
}

export interface KeptPhoto {
  blob: Blob
  type: ReceiptImageType
}

export interface ReceiptPicture {
  /** As decoded (upright as the camera recorded it), or null where it can't be decoded here. */
  width: number | null
  height: number | null
  /** The photo for reading: turned clockwise by `rotation`, sized for OCR. */
  forReading(rotation: Rotation): Promise<Blob>
  /** The photo to keep with the receipt: turned, as a JPEG of at most 2000 px and 5 MB. */
  forKeeping(rotation: Rotation): Promise<KeptPhoto>
  /** Lets the decoded photo go. */
  close(): void
}

function check(file: File) {
  if (file.type && !file.type.startsWith('image/')) throw new PhotoProblem('Choose a photo of the receipt (an image file).')
  if (file.size === 0) throw new PhotoProblem('This file is empty.')
  if (file.size > MAX_PHOTO_FILE_BYTES) throw new PhotoProblem('This photo is larger than 30 MB. Try a smaller one.')
}

const CANT_OPEN = "Pocky can't open this kind of image. Use a JPEG, PNG or WebP photo."

/** Where images can't be decoded: the file as it is, if it is a kind both Tesseract and storage take. */
function asIs(file: File): ReceiptPicture {
  if (!RECEIPT_IMAGE_TYPES.includes(file.type as ReceiptImageType)) throw new PhotoProblem(CANT_OPEN)
  return {
    width: null,
    height: null,
    forReading: () => Promise.resolve(file),
    forKeeping: () => {
      if (file.size > MAX_RECEIPT_IMAGE_BYTES) return Promise.reject(new PhotoProblem('This photo is larger than 5 MB, too large to keep.'))
      return Promise.resolve({ blob: file, type: file.type as ReceiptImageType })
    },
    close: () => undefined,
  }
}

function draw(bitmap: ImageBitmap, rotation: Rotation, size: Size): HTMLCanvasElement {
  const sideways = rotation === 90 || rotation === 270
  const canvas = document.createElement('canvas')
  canvas.width = sideways ? size.height : size.width
  canvas.height = sideways ? size.width : size.height
  const context = canvas.getContext('2d')
  if (!context) throw new PhotoProblem("This device couldn't prepare the photo.")
  context.fillStyle = '#fff' // a transparent image gets a white background, like paper
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate((rotation * Math.PI) / 180)
  context.drawImage(bitmap, -size.width / 2, -size.height / 2, size.width, size.height)
  return canvas
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob && blob.size > 0 ? resolve(blob) : reject(new PhotoProblem("This device couldn't prepare the photo."))), 'image/jpeg', quality),
  )
}

/** Opens a chosen photo. Throws a PhotoProblem for a file that isn't a photo Pocky can use. */
export async function openReceiptPhoto(file: File): Promise<ReceiptPicture> {
  check(file)
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return asIs(file)
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new PhotoProblem(CANT_OPEN)
  }
  if (bitmap.width === 0 || bitmap.height === 0) {
    bitmap.close()
    throw new PhotoProblem(CANT_OPEN)
  }
  const reading = readingSize(bitmap.width, bitmap.height)
  const keeping = keepingSize(bitmap.width, bitmap.height)
  return {
    width: bitmap.width,
    height: bitmap.height,
    // A high-quality JPEG: far quicker to make than a PNG, and no worse to read.
    forReading: (rotation) => encode(draw(bitmap, rotation, reading), 0.92),
    forKeeping: async (rotation) => {
      const canvas = draw(bitmap, rotation, keeping)
      for (const quality of [0.85, 0.75, 0.6]) {
        const blob = await encode(canvas, quality)
        if (blob.size <= MAX_RECEIPT_IMAGE_BYTES) return { blob, type: 'image/jpeg' }
      }
      throw new PhotoProblem('This photo is too large to keep.')
    },
    close: () => bitmap.close(),
  }
}

/** "JPEG · 1.2 MB" */
export function describePhoto(photo: KeptPhoto): string {
  const kind = photo.type === 'image/jpeg' ? 'JPEG' : photo.type === 'image/png' ? 'PNG' : 'WebP'
  const bytes = photo.blob.size
  const size = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${kind} · ${size}`
}
