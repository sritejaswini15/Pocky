/**
 * Reading text from a photo, on this device: Tesseract (tesseract.js, WebAssembly) in a web worker,
 * with the English model. Nothing is sent anywhere to be read, and there is no API key or paid
 * service: the worker, its WebAssembly core and the model are Pocky's own files (see
 * scripts/ocr-assets-plugin.ts). The model is kept in the browser's storage after the first read.
 *
 * One worker is started when it's first needed (tesseract.js itself is only downloaded then) and
 * reused for the next photo. Readings run one at a time. A cancelled or failed reading ends the
 * worker (Tesseract can't be stopped mid-page), and so does leaving it unused for a while or
 * leaving the page, so it doesn't hold on to memory; the next reading starts a fresh one.
 */
import type { LoggerMessage, OEM, Worker, WorkerParams } from 'tesseract.js'
import { cacheKey, corePath, langPath, workerPath } from 'virtual:ocr-assets'
import { OCR_ENGINE_MODE, OCR_LANGUAGE, OCR_OUTPUT, OCR_PARAMETERS, OCR_RECOGNIZE_OPTIONS } from './settings'
import { toOcrPage, type OcrPage } from './types'

/** How long an unused worker is kept before it is ended. */
export const OCR_IDLE_MS = 90_000

export type OcrStage = 'starting' | 'reading'

export interface OcrProgress {
  /** Starting: getting the reader ready (downloaded the first time). Reading: the photo itself. */
  stage: OcrStage
  /** 0–1 while reading; null while starting. */
  progress: number | null
}

export type OcrErrorReason = 'cancelled' | 'unavailable' | 'failed'

export class OcrError extends Error {
  constructor(
    readonly reason: OcrErrorReason,
    message: string,
  ) {
    super(message)
    this.name = 'OcrError'
  }
}

const cancelled = () => new OcrError('cancelled', 'Reading cancelled.')

let worker: Promise<Worker> | null = null
let listener: ((message: LoggerMessage) => void) | null = null
let queue: Promise<unknown> = Promise.resolve()
let busy = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
let watchingPage = false

const absolute = (path: string) => new URL(path, document.baseURI).href

type Tesseract = typeof import('tesseract.js')

/**
 * tesseract.js's createWorker, made to fail when the worker does. When the model can't be loaded
 * or set up (offline on the first scan, say), tesseract.js only reports the error to errorHandler
 * and its createWorker never settles, which would leave the reader "getting ready" for ever. So
 * starting fails on that report too, and the web worker it made, which createWorker never hands
 * back, is ended so it doesn't hold on to memory.
 */
function createReader(createWorker: Tesseract['createWorker']): Promise<Worker> {
  let fail!: (error: unknown) => void
  const failed = new Promise<never>((_, reject) => (fail = reject))
  failed.catch(() => undefined) // reported after the start too, when a photo fails: nobody listens then
  let spawned: globalThis.Worker | undefined
  const NativeWorker = typeof globalThis.Worker === 'function' ? globalThis.Worker : undefined
  // createWorker makes its web worker before it first waits, so this sees it, and only it.
  if (NativeWorker) {
    globalThis.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof globalThis.Worker>) {
        super(...args)
        spawned = this
      }
    }
  }
  let creating: Promise<Worker>
  try {
    creating = createWorker(OCR_LANGUAGE, OCR_ENGINE_MODE as OEM, {
      workerPath: absolute(workerPath),
      corePath: absolute(corePath),
      langPath: absolute(langPath),
      cachePath: cacheKey,
      cacheMethod: 'write',
      gzip: true,
      // Started from its own file, not a blob: URL, so a strict Content-Security-Policy can allow it.
      workerBlobURL: false,
      logger: (message) => listener?.(message),
      // While starting, a failure fails the start; later, it reaches the reading that caused it.
      // (Without a handler tesseract.js would throw it again, uncaught.)
      errorHandler: (error) => fail(error),
    })
  } finally {
    if (NativeWorker) globalThis.Worker = NativeWorker
  }
  return Promise.race([creating, failed]).catch((error: unknown) => {
    spawned?.terminate()
    throw error
  })
}

function startWorker(): Promise<Worker> {
  if (worker) return worker
  const starting = (async () => {
    const tesseract = await import('tesseract.js')
    const { createWorker } = 'createWorker' in tesseract ? tesseract : (tesseract as { default: Tesseract }).default
    const started = await createReader(createWorker)
    try {
      await started.setParameters(OCR_PARAMETERS as unknown as Partial<WorkerParams>)
    } catch (error) {
      await started.terminate().catch(() => undefined)
      throw error
    }
    return started
  })()
  worker = starting
  starting.catch(() => {
    if (worker === starting) worker = null
  })
  if (!watchingPage && typeof window !== 'undefined') {
    watchingPage = true
    window.addEventListener('pagehide', () => void stopOcr())
  }
  return starting
}

/** Ends the worker now (it is started again when next needed). */
export async function stopOcr(): Promise<void> {
  clearTimeout(idleTimer)
  const ending = worker
  worker = null
  if (!ending) return
  try {
    await (await ending).terminate()
  } catch {
    // It never started, or is already gone.
  }
}

function whenIdle() {
  clearTimeout(idleTimer)
  if (busy === 0 && worker) idleTimer = setTimeout(() => void stopOcr(), OCR_IDLE_MS)
}

/** Starts getting the reader ready (when a photo is chosen), so reading it is quicker. */
export function warmUpOcr(): void {
  startWorker().catch(() => undefined)
  whenIdle()
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(cancelled())
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(cancelled())
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export interface RecognizeOptions {
  signal?: AbortSignal
  onProgress?: (progress: OcrProgress) => void
}

async function read(image: Blob, { signal, onProgress }: RecognizeOptions): Promise<OcrPage> {
  if (signal?.aborted) throw cancelled()
  clearTimeout(idleTimer)
  busy++
  listener = (message) => {
    if (message.status === 'recognizing text') onProgress?.({ stage: 'reading', progress: Math.min(1, Math.max(0, message.progress)) })
  }
  try {
    onProgress?.({ stage: 'starting', progress: null })
    let ready: Worker
    try {
      // Cancelling while it starts leaves it starting, ready for the next photo.
      ready = await untilAborted(startWorker(), signal)
    } catch (error) {
      if (error instanceof OcrError) throw error
      throw new OcrError('unavailable', "The receipt reader couldn't start on this device.")
    }
    onProgress?.({ stage: 'reading', progress: 0 })
    try {
      const { data } = await untilAborted(ready.recognize(image, OCR_RECOGNIZE_OPTIONS, OCR_OUTPUT), signal)
      return toOcrPage(data)
    } catch (error) {
      // Tesseract can't be stopped mid-page, and after a failure the worker can't be trusted.
      await stopOcr()
      if (error instanceof OcrError) throw error
      throw new OcrError('failed', "Pocky couldn't read this photo.")
    }
  } finally {
    listener = null
    busy--
    whenIdle()
  }
}

/** Reads the text in an image, one image at a time. Rejects with an OcrError. */
export function recognizeImage(image: Blob, options: RecognizeOptions = {}): Promise<OcrPage> {
  const reading = queue.then(() => read(image, options))
  queue = reading.catch(() => undefined)
  // Cancelled while waiting its turn: it says so at once (and is skipped when its turn comes).
  return untilAborted(reading, options.signal)
}
