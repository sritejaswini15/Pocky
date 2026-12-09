import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OcrProgress } from './engine'

// Tesseract itself is replaced: these tests are about how Pocky runs it, not what it reads (that is
// tests/ocr, with the real thing).
const tesseract = vi.hoisted(() => ({ createWorker: vi.fn() }))
vi.mock('tesseract.js', () => tesseract)

type Logger = (message: { status: string; progress: number }) => void

interface FakeWorker {
  setParameters: ReturnType<typeof vi.fn>
  recognize: ReturnType<typeof vi.fn>
  terminate: ReturnType<typeof vi.fn>
  logger: Logger
}

let workers: FakeWorker[]
let options: Record<string, unknown>[]

const PAGE = {
  text: 'TOTAL 120.00\n',
  confidence: 91.4,
  blocks: [{ paragraphs: [{ lines: [{ text: 'TOTAL 120.00\n', confidence: 91.4, words: [{ text: 'TOTAL', confidence: 95.2 }, { text: '120.00', confidence: 88.6 }] }] }] }],
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function fakeWorker(logger: Logger): FakeWorker {
  return {
    logger,
    setParameters: vi.fn(async () => ({})),
    recognize: vi.fn(async () => {
      logger({ status: 'recognizing text', progress: 0.5 })
      logger({ status: 'recognizing text', progress: 1 })
      return { data: PAGE }
    }),
    terminate: vi.fn(async () => ({})),
  }
}

const image = () => new Blob(['photo'], { type: 'image/jpeg' })

/** A fresh copy of the engine (it keeps its worker between readings, as it should). */
const engine = async () => {
  vi.resetModules()
  return import('./engine')
}

beforeEach(() => {
  workers = []
  options = []
  tesseract.createWorker.mockImplementation(async (_lang: string, _oem: number, opts: Record<string, unknown>) => {
    options.push(opts)
    const worker = fakeWorker(opts.logger as Logger)
    workers.push(worker)
    return worker
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the OCR engine', () => {
  it("doesn't load Tesseract until a photo is to be read", async () => {
    const { recognizeImage } = await engine()
    expect(tesseract.createWorker).not.toHaveBeenCalled()
    await recognizeImage(image())
    expect(tesseract.createWorker).toHaveBeenCalledTimes(1)
  })

  it("runs Tesseract from Pocky's own origin: English, LSTM, its own worker file, the model kept on the device", async () => {
    const { recognizeImage } = await engine()
    await recognizeImage(image())
    expect(tesseract.createWorker).toHaveBeenCalledWith('eng', 1, expect.any(Object))
    const [opts] = options
    expect(opts).toMatchObject({ cacheMethod: 'write', workerBlobURL: false, gzip: true, cachePath: expect.stringMatching(/^pocky-ocr\/eng-/) })
    const origin = window.location.origin
    for (const key of ['workerPath', 'corePath', 'langPath']) {
      const url = new URL(opts![key] as string)
      expect(url.origin, key).toBe(origin)
      expect(url.pathname, key).toMatch(/^\/ocr\//)
    }
    expect(JSON.stringify(opts)).not.toMatch(/jsdelivr|unpkg|cdn|googleapis|anthropic|openai/i)
    expect(workers[0]!.setParameters).toHaveBeenCalledWith({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1', user_defined_dpi: '300' })
  })

  it('gives the lines read with their confidence', async () => {
    const { recognizeImage } = await engine()
    expect(await recognizeImage(image())).toEqual({
      text: 'TOTAL 120.00',
      confidence: 91,
      lines: [{ text: 'TOTAL 120.00', confidence: 91, words: [{ text: 'TOTAL', confidence: 95 }, { text: '120.00', confidence: 89 }] }],
    })
    expect(workers[0]!.recognize).toHaveBeenCalledWith(expect.any(Blob), { rotateAuto: true }, { text: true, blocks: true })
  })

  it('reuses one worker for photo after photo', async () => {
    const { recognizeImage } = await engine()
    await recognizeImage(image())
    await recognizeImage(image())
    await recognizeImage(image())
    expect(tesseract.createWorker).toHaveBeenCalledTimes(1)
    expect(workers[0]!.setParameters).toHaveBeenCalledTimes(1)
    expect(workers[0]!.recognize).toHaveBeenCalledTimes(3)
  })

  it('reads one photo at a time', async () => {
    const { recognizeImage } = await engine()
    let running = 0
    let most = 0
    tesseract.createWorker.mockImplementationOnce(async (_l: string, _o: number, opts: Record<string, unknown>) => {
      const worker = fakeWorker(opts.logger as Logger)
      worker.recognize.mockImplementation(async () => {
        most = Math.max(most, ++running)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running--
        return { data: PAGE }
      })
      workers.push(worker)
      return worker
    })
    await Promise.all([recognizeImage(image()), recognizeImage(image()), recognizeImage(image())])
    expect(most).toBe(1)
  })

  it('reports getting ready, then how far through the photo it is', async () => {
    const { recognizeImage } = await engine()
    const progress: OcrProgress[] = []
    await recognizeImage(image(), { onProgress: (p) => progress.push(p) })
    expect(progress).toEqual([
      { stage: 'starting', progress: null },
      { stage: 'reading', progress: 0 },
      { stage: 'reading', progress: 0.5 },
      { stage: 'reading', progress: 1 },
    ])
  })

  it('warms up when asked, so the reading itself starts at once', async () => {
    const { warmUpOcr, recognizeImage } = await engine()
    warmUpOcr()
    await vi.waitFor(() => expect(workers).toHaveLength(1))
    await recognizeImage(image())
    expect(tesseract.createWorker).toHaveBeenCalledTimes(1)
  })

  it('cancels a reading at once, ends the worker (Tesseract cannot stop mid-page) and starts afresh next time', async () => {
    const { recognizeImage, OcrError } = await engine()
    await recognizeImage(image())
    const never = deferred<never>()
    workers[0]!.recognize.mockReturnValueOnce(never.promise)
    const controller = new AbortController()
    const reading = recognizeImage(image(), { signal: controller.signal })
    await vi.waitFor(() => expect(workers[0]!.recognize).toHaveBeenCalledTimes(2))
    controller.abort()
    await expect(reading).rejects.toMatchObject({ reason: 'cancelled' })
    await expect(reading).rejects.toBeInstanceOf(OcrError)
    expect(workers[0]!.terminate).toHaveBeenCalled()
    await recognizeImage(image())
    expect(workers).toHaveLength(2)
  })

  it('cancels a reading still waiting its turn without reading it', async () => {
    const { recognizeImage } = await engine()
    const first = recognizeImage(image())
    const controller = new AbortController()
    const second = recognizeImage(image(), { signal: controller.signal })
    controller.abort()
    await expect(second).rejects.toMatchObject({ reason: 'cancelled' })
    await first
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(workers[0]!.recognize).toHaveBeenCalledTimes(1)
  })

  it('says when the reader could not start (offline the first time), and tries again next time', async () => {
    const { recognizeImage } = await engine()
    tesseract.createWorker.mockRejectedValueOnce(new Error('Network error while fetching eng.traineddata.gz'))
    await expect(recognizeImage(image())).rejects.toMatchObject({ reason: 'unavailable', message: "The receipt reader couldn't start on this device." })
    await expect(recognizeImage(image())).resolves.toMatchObject({ text: 'TOTAL 120.00' })
    expect(tesseract.createWorker).toHaveBeenCalledTimes(2)
  })

  it("doesn't wait for ever when the model can't be loaded, and ends the worker that was started", async () => {
    // tesseract.js reports a failed model download to errorHandler, and its createWorker never settles.
    const spawned: { url: unknown; terminate: ReturnType<typeof vi.fn> }[] = []
    class FakeWebWorker {
      terminate = vi.fn()
      constructor(readonly url: unknown) {
        spawned.push(this)
      }
    }
    vi.stubGlobal('Worker', FakeWebWorker)
    try {
      const { recognizeImage } = await engine()
      tesseract.createWorker.mockImplementationOnce((_lang: string, _oem: number, opts: Record<string, unknown>) => {
        new Worker('/ocr/tesseract-7.0.0/worker.min.js')
        queueMicrotask(() => (opts.errorHandler as (error: string) => void)('TypeError: Failed to fetch'))
        return new Promise(() => undefined)
      })
      await expect(recognizeImage(image())).rejects.toMatchObject({ reason: 'unavailable' })
      expect(spawned).toHaveLength(1)
      expect(spawned[0]!.terminate).toHaveBeenCalled()
      // Only while createWorker runs: nothing else is changed.
      expect(globalThis.Worker).toBe(FakeWebWorker)
      // The next photo starts afresh.
      await expect(recognizeImage(image())).resolves.toMatchObject({ text: 'TOTAL 120.00' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says when a photo could not be read, and does not reuse a worker that failed', async () => {
    const { recognizeImage } = await engine()
    await recognizeImage(image())
    workers[0]!.recognize.mockRejectedValueOnce('Error attempting to read image.')
    await expect(recognizeImage(image())).rejects.toMatchObject({ reason: 'failed', message: "Pocky couldn't read this photo." })
    expect(workers[0]!.terminate).toHaveBeenCalled()
    await recognizeImage(image())
    expect(workers).toHaveLength(2)
  })

  it('ends a worker left unused, to free its memory', async () => {
    vi.useFakeTimers()
    const { recognizeImage, OCR_IDLE_MS } = await engine()
    await recognizeImage(image())
    await vi.advanceTimersByTimeAsync(OCR_IDLE_MS - 1000)
    expect(workers[0]!.terminate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)
  })

  it('ends the worker when the page is left', async () => {
    const { recognizeImage } = await engine()
    await recognizeImage(image())
    window.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(() => expect(workers[0]!.terminate).toHaveBeenCalled())
  })
})
