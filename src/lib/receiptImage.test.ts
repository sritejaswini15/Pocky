import { afterEach, describe, expect, it, vi } from 'vitest'
import { describePhoto, keepingSize, OCR_MAX_EDGE, OCR_MAX_PIXELS, openReceiptPhoto, PhotoProblem, readingSize } from './receiptImage'

const file = (bytes: number | BlobPart[], name: string, type: string) => new File(typeof bytes === 'number' ? [new Uint8Array(bytes)] : bytes, name, { type })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sizes', () => {
  it('reads a phone photo scaled down to within 2560 px and 5 megapixels, keeping its shape', () => {
    for (const [w, h] of [
      [4032, 3024],
      [3024, 4032],
      [4000, 6000],
      [1200, 9000], // a long receipt
    ] as const) {
      const size = readingSize(w, h)
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(OCR_MAX_EDGE)
      expect(size.width * size.height).toBeLessThanOrEqual(OCR_MAX_PIXELS * 1.001)
      expect(Math.abs(size.width / size.height - w / h)).toBeLessThan(0.01 * (w / h))
    }
    expect(readingSize(4032, 3024)).toEqual({ width: 2560, height: 1920 })
  })

  it('reads a small image (a screenshot) scaled up, to at most twice its size', () => {
    expect(readingSize(1000, 1400)).toEqual({ width: 1143, height: 1600 })
    expect(readingSize(400, 600)).toEqual({ width: 800, height: 1200 })
    expect(readingSize(1800, 1200)).toEqual({ width: 1800, height: 1200 })
    expect(readingSize(0, 10)).toEqual({ width: 0, height: 0 })
  })

  it('keeps a photo at most 2000 px, never larger than it was', () => {
    expect(keepingSize(4032, 3024)).toEqual({ width: 2000, height: 1500 })
    expect(keepingSize(800, 1200)).toEqual({ width: 800, height: 1200 })
  })
})

describe('opening a photo', () => {
  // jsdom can't decode images: a JPEG, PNG or WebP is used as it is.
  it('uses a JPEG, PNG or WebP as it is where the browser cannot decode it', async () => {
    const photo = file([new Uint8Array([0xff, 0xd8, 0xff])], 'r.jpg', 'image/jpeg')
    const picture = await openReceiptPhoto(photo)
    expect(picture.width).toBeNull()
    expect(await picture.forReading(90)).toBe(photo)
    expect(await picture.forKeeping(0)).toEqual({ blob: photo, type: 'image/jpeg' })
  })

  it('refuses what is not a photo it can use', async () => {
    await expect(openReceiptPhoto(file(['x'], 'r.pdf', 'application/pdf'))).rejects.toThrow('Choose a photo of the receipt (an image file).')
    await expect(openReceiptPhoto(file(['x'], 'r.heic', 'image/heic'))).rejects.toThrow(PhotoProblem)
    await expect(openReceiptPhoto(file(0, 'r.png', 'image/png'))).rejects.toThrow('This file is empty.')
    await expect(openReceiptPhoto(file(30 * 1024 * 1024 + 1, 'r.jpg', 'image/jpeg'))).rejects.toThrow('This photo is larger than 30 MB. Try a smaller one.')
  })

  it('reads a large photo but will not keep one over 5 MB it cannot shrink', async () => {
    const picture = await openReceiptPhoto(file(6 * 1024 * 1024, 'r.png', 'image/png'))
    await expect(picture.forReading(0)).resolves.toBeInstanceOf(File)
    await expect(picture.forKeeping(0)).rejects.toThrow('This photo is larger than 5 MB, too large to keep.')
  })

  it("refuses a photo the browser can't decode", async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode')))
    await expect(openReceiptPhoto(file(10, 'r.heic', 'image/heic'))).rejects.toThrow("Pocky can't open this kind of image. Use a JPEG, PNG or WebP photo.")
  })
})

describe('drawing a decoded photo', () => {
  function stubCanvas(blobBytes: (quality: number) => number) {
    const bitmap = { width: 4032, height: 3024, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
    const drawn: { width: number; height: number; calls: unknown[][] }[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const record = { width: this.width, height: this.height, calls: [] as unknown[][] }
      drawn.push(record)
      const log =
        (name: string) =>
        (...args: unknown[]) =>
          record.calls.push([name, ...args])
      return { fillRect: log('fillRect'), translate: log('translate'), rotate: log('rotate'), drawImage: log('drawImage'), fillStyle: '', imageSmoothingQuality: 'low' } as never
    })
    const encoded: [string, number][] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type, quality) => {
      encoded.push([type!, quality as number])
      callback(new Blob([new Uint8Array(blobBytes(quality as number))], { type }))
    })
    return { bitmap, drawn, encoded }
  }

  it('turns the photo on a canvas and sizes it for reading, as a high-quality JPEG', async () => {
    const { bitmap, drawn, encoded } = stubCanvas(() => 1000)
    const picture = await openReceiptPhoto(file(10, 'r.jpg', 'image/jpeg'))
    expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' })
    expect([picture.width, picture.height]).toEqual([4032, 3024])

    await picture.forReading(90)
    expect(drawn[0]).toMatchObject({ width: 1920, height: 2560 })
    expect(drawn[0]!.calls).toEqual([
      ['fillRect', 0, 0, 1920, 2560],
      ['translate', 960, 1280],
      ['rotate', Math.PI / 2],
      ['drawImage', bitmap, -1280, -960, 2560, 1920],
    ])
    expect(encoded).toEqual([['image/jpeg', 0.92]])

    await picture.forReading(180)
    expect(drawn[1]).toMatchObject({ width: 2560, height: 1920 })
    picture.close()
    expect(bitmap.close).toHaveBeenCalled()
  })

  it('keeps a smaller JPEG, lowering its quality until it is within 5 MB', async () => {
    const { drawn, encoded } = stubCanvas((quality) => (quality > 0.7 ? 6 * 1024 * 1024 : 900_000))
    const picture = await openReceiptPhoto(file(10, 'r.jpg', 'image/jpeg'))
    const kept = await picture.forKeeping(0)
    expect(drawn[0]).toMatchObject({ width: 2000, height: 1500 })
    expect(encoded).toEqual([
      ['image/jpeg', 0.85],
      ['image/jpeg', 0.75],
      ['image/jpeg', 0.6],
    ])
    expect(kept.type).toBe('image/jpeg')
    expect(kept.blob.size).toBe(900_000)
  })
})

describe('describePhoto', () => {
  it('says what kind of photo it is and how large', () => {
    expect(describePhoto({ blob: new Blob([new Uint8Array(1_300_000)]), type: 'image/jpeg' })).toBe('JPEG · 1.2 MB')
    expect(describePhoto({ blob: new Blob([new Uint8Array(300)]), type: 'image/png' })).toBe('PNG · 1 KB')
  })
})
