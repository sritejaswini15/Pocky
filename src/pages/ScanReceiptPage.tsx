import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { ArrowLeftIcon, CameraIcon, ImageIcon, PencilIcon, RotateIcon } from '../components/icons'
import { PageHeader } from '../components/PageHeader'
import { RECEIPTS_PATH, receiptPath } from '../components/receipts/ReceiptParts'
import { SectionCard } from '../components/states'
import { Button, cx, Notice, Spinner } from '../components/ui'
import type { OcrError } from '../lib/ocr/engine'
import type { ScanProgress, ScanResult } from '../lib/ocr/scan'
import type { Rotation } from '../lib/ocr/types'
import { emptyBill, type ReceiptBill, type ReceiptExtraction } from '../lib/receiptBill'
import { openReceiptPhoto, PhotoProblem, type KeptPhoto, type ReceiptPicture } from '../lib/receiptImage'
import { readKeepPhoto, rememberLocalPhoto, saveKeepPhoto } from '../lib/receiptPhotos'
import { createReceipt, removeReceiptPhoto, uploadReceiptPhoto } from '../lib/receipts'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

/** The OCR code (Tesseract and the rules) is only downloaded on this page, when it's needed. */
const loadScanner = () => import('../lib/ocr/scan')

type Chosen = { picture: ReceiptPicture; url: string | null; name: string; rotation: Rotation; requestId: string }

type Step =
  | { step: 'idle' }
  | { step: 'reading'; progress: ScanProgress }
  | { step: 'saving'; upload: number | null }

type Failure = {
  message: string
  /** What was read, when it read but found no bill: typing it in starts from there. */
  scan?: ScanResult
  /** Saving failed after reading: trying again saves the same reading. */
  unsaved?: { bill: ReceiptBill; extraction: ReceiptExtraction | null; rotation: Rotation }
}

/** Phones and tablets: a "Take a photo" button that opens the camera. */
function canUseCamera(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

const isOcrError = (error: unknown): error is OcrError => error instanceof Error && error.name === 'OcrError'

function describeFailure(error: unknown): string {
  if (error instanceof PhotoProblem) return error.message
  if (isOcrError(error) && error.reason === 'unavailable') {
    return "The receipt reader couldn't start. The first scan downloads it (about 4 MB), so check your connection and try again, or type the receipt in."
  }
  if (isOcrError(error)) return "Pocky couldn't read this photo. Try again, turn it, or type the receipt in."
  // The reader's own code didn't load (offline, or Pocky was updated meanwhile).
  return "The receipt reader couldn't load. Check your connection and try again, or type the receipt in."
}

function ReadingProgress({ progress }: { progress: ScanProgress }) {
  const percent = progress.progress === null ? null : Math.round(progress.progress * 100)
  const label =
    progress.stage === 'starting'
      ? 'Getting the reader ready…'
      : progress.turning
        ? `It looked sideways, so Pocky is reading it turned… ${percent ?? 0}%`
        : `Reading the receipt… ${percent ?? 0}%`
  return (
    <div className="mb-3 grid gap-1.5">
      <div
        role="progressbar"
        aria-label="Reading the receipt"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={label}
        className="h-2.5 overflow-hidden rounded-full bg-chip"
      >
        {percent === null ? (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-bar/60" />
        ) : (
          <div className="h-full rounded-full bg-bar transition-[width]" style={{ width: `${percent}%` }} />
        )}
      </div>
      <p role="status" className="m-0 flex items-center gap-2 text-[13px] font-bold text-mute">
        <Spinner /> {label}
      </p>
      {progress.stage === 'starting' && (
        <p className="m-0 text-[13px] text-mute">The first time, this downloads Pocky's reader (about 4 MB). After that it's kept on this device.</p>
      )}
    </div>
  )
}

/**
 * Scan a receipt (/app/receipts/new): take or choose a photo of a bill, receipt or invoice, turn it
 * if needed, and read it. It is read on this device: Tesseract (OCR) finds the text, then Pocky's
 * rules find the bill in it. The photo is uploaded only if its owner chooses to keep it. The
 * receipt then opens to check, correct and confirm. If it can't be read, it can be typed in.
 */
export function ScanReceiptPage() {
  usePageTitle('Scan a receipt')
  const { client, config } = useAuth()
  const navigate = useNavigate()
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [opening, setOpening] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [step, setStep] = useState<Step>({ step: 'idle' })
  const [keepPhoto, setKeepPhoto] = useState(readKeepPhoto)
  const [dragging, setDragging] = useState(false)
  const [camera] = useState(canUseCamera)
  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const running = useRef<AbortController | null>(null)
  const busy = step.step !== 'idle'

  // The preview and the decoded photo go when the photo does (another is chosen, it's removed, or
  // you leave the page), not when it's only turned; a reading stops when you leave the page.
  const picture = chosen?.picture
  const previewUrl = chosen?.url
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      picture?.close()
    },
    [picture, previewUrl],
  )
  useEffect(() => () => running.current?.abort(), [])

  async function choose(file: File | undefined) {
    if (!file || busy) return
    setProblem(null)
    setFailure(null)
    setOpening(true)
    try {
      const picture = await openReceiptPhoto(file)
      const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null
      // A new photo is a new receipt: its own request id, so saving it never reuses another's.
      setChosen({ picture, url, name: file.name, rotation: 0, requestId: crypto.randomUUID() })
      // Start getting the reader ready while the photo is looked at.
      void loadScanner()
        .then((scanner) => scanner.warmUpOcr())
        .catch(() => undefined)
    } catch (err) {
      setProblem(err instanceof PhotoProblem ? err.message : "Pocky couldn't open this photo. Try another one.")
    } finally {
      setOpening(false)
    }
  }

  function rotate() {
    if (!chosen || busy) return
    setFailure(null)
    setChosen({ ...chosen, rotation: ((chosen.rotation + 90) % 360) as Rotation })
  }

  function toggleKeep(keep: boolean) {
    setKeepPhoto(keep)
    saveKeepPhoto(keep)
  }

  async function read() {
    if (!chosen || busy || opening) return
    setProblem(null)
    setFailure(null)
    const controller = new AbortController()
    running.current = controller
    setStep({ step: 'reading', progress: { stage: 'starting', progress: null, turning: false } })
    let scan: ScanResult
    try {
      const scanner = await loadScanner()
      scan = await scanner.scanReceipt(chosen.picture, chosen.rotation, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setStep({ step: 'reading', progress })
        },
      })
    } catch (err) {
      if (controller.signal.aborted) return
      setStep({ step: 'idle' })
      setFailure({ message: describeFailure(err) })
      return
    }
    if (controller.signal.aborted) return
    // The way up it read best is the way it's shown (and kept).
    setChosen((current) => (current === chosen ? { ...chosen, rotation: scan.rotation } : current))
    if (!scan.parsed.usable) {
      setStep({ step: 'idle' })
      setFailure({
        message: "Pocky couldn't find a bill in this photo. Make sure the whole receipt is in it, flat and in good light, then try again, or type it in.",
        scan,
      })
      return
    }
    await save({ bill: scan.parsed.bill, extraction: scan.extraction, rotation: scan.rotation }, controller)
  }

  function retrySave(unsaved: NonNullable<Failure['unsaved']>) {
    setFailure(null)
    const controller = new AbortController()
    running.current = controller
    void save(unsaved, controller)
  }

  function cancel() {
    running.current?.abort()
    setStep({ step: 'idle' })
  }

  /** Saves the receipt (with the photo, if kept) and opens it. */
  async function save(reading: NonNullable<Failure['unsaved']>, controller: AbortController) {
    if (!chosen) return
    setStep({ step: 'saving', upload: null })
    // The photo as it is shown: kept, it's uploaded; not, it stays on this device.
    let photo: KeptPhoto | null = null
    try {
      photo = await chosen.picture.forKeeping(reading.rotation)
    } catch {
      photo = null
    }
    const keep = keepPhoto && photo !== null
    let created: { id: string; imagePath: string | null }
    try {
      created = await createReceipt(client, chosen.requestId, {
        bill: reading.bill,
        extraction: reading.extraction,
        photo: keep && photo ? { type: photo.type, bytes: photo.blob.size } : null,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      setStep({ step: 'idle' })
      setFailure({ message: err instanceof Error ? err.message : 'The receipt couldn’t be saved. Please try again.', unsaved: reading })
      return
    }
    let notice: string | null = null
    let uploaded = false
    if (created.imagePath && keep && photo) {
      try {
        await uploadReceiptPhoto(client, config.supabaseKey, created.imagePath, photo.blob, {
          signal: controller.signal,
          onProgress: (upload) => setStep({ step: 'saving', upload }),
        })
        uploaded = true
      } catch {
        // Saved without it: the receipt doesn't keep a path to a photo that isn't there.
        await removeReceiptPhoto(client, { id: created.id, photo: { path: created.imagePath, type: photo.type } }).catch(() => undefined)
        notice = "The receipt is saved, but its photo couldn't be uploaded. It's shown here until you close Pocky."
      }
    }
    if (photo && !uploaded) rememberLocalPhoto(created.id, photo.blob)
    if (controller.signal.aborted) return
    navigate(receiptPath(created.id), { state: notice ? { notice } : undefined })
  }

  /** Types the receipt in: from what was read, if anything, with the photo (if one was chosen). */
  async function typeItIn() {
    if (busy) return
    const controller = new AbortController()
    running.current = controller
    if (!chosen) {
      // No photo: a blank receipt.
      setStep({ step: 'saving', upload: null })
      try {
        const created = await createReceipt(client, crypto.randomUUID(), { bill: emptyBill(), extraction: null, photo: null })
        navigate(receiptPath(created.id))
      } catch (err) {
        setStep({ step: 'idle' })
        setProblem(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
      }
      return
    }
    const scan = failure?.scan
    await save(
      failure?.unsaved ?? { bill: scan?.parsed.bill ?? emptyBill(), extraction: scan?.extraction ?? null, rotation: scan?.rotation ?? chosen.rotation },
      controller,
    )
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    void choose(e.dataTransfer.files[0])
  }

  const sideways = chosen?.rotation === 90 || chosen?.rotation === 270
  const shape = chosen?.picture.width && chosen.picture.height ? chosen.picture.width / chosen.picture.height : 1
  // Turned a quarter, the photo would overflow its box: scaled to fit.
  const fit = sideways ? Math.min(shape, 1 / shape) : 1

  return (
    <>
      <Link to={RECEIPTS_PATH} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Receipts
      </Link>
      <PageHeader kicker="Receipts" title="Scan a receipt" />
      <div className="grid max-w-2xl gap-[18px]">
        <SectionCard id="receipt-photo" title="Photo" subtitle="A restaurant bill, a shopping receipt or an invoice.">
          {!chosen ? (
            <div
              onDragOver={(e) => {
                e.preventDefault()
                if (!busy) setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={cx(
                'grid justify-items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors',
                dragging ? 'border-bar bg-pink/20' : 'border-line bg-bg',
              )}
            >
              <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-chip text-[28px]">
                🧾
              </span>
              <p className="m-0 max-w-sm text-sm text-mute">Photograph the whole receipt, flat and in good light, so every line and the total can be read.</p>
              <div className="flex flex-wrap justify-center gap-2">
                {camera && (
                  <Button variant="pink" onClick={() => cameraInput.current?.click()} disabled={opening}>
                    <CameraIcon className="size-5" /> Take a photo
                  </Button>
                )}
                <Button variant={camera ? 'default' : 'pink'} onClick={() => fileInput.current?.click()} disabled={opening}>
                  <ImageIcon className="size-5" /> Choose an image
                </Button>
              </div>
              {!camera && <p className="m-0 text-[13px] font-bold text-mute">or drop it here</p>}
            </div>
          ) : (
            <figure className="m-0 grid gap-3">
              {chosen.url && (
                <div className="grid max-h-[40vh] place-items-center overflow-hidden rounded-xl bg-chip sm:max-h-[60vh]">
                  <img
                    src={chosen.url}
                    alt={chosen.rotation ? `The receipt you chose, turned ${chosen.rotation}°` : 'The receipt you chose'}
                    className="max-h-[40vh] w-full object-contain transition-transform sm:max-h-[60vh]"
                    style={chosen.rotation ? { transform: `rotate(${chosen.rotation}deg) scale(${fit})` } : undefined}
                  />
                </div>
              )}
              <figcaption className="text-sm text-mute">
                <span className="font-extrabold text-ink">{chosen.name}</span>
                {chosen.rotation !== 0 && ` · turned ${chosen.rotation}°`}
              </figcaption>
              <div className="flex flex-wrap gap-2">
                <Button onClick={rotate} disabled={busy || opening} title="Turn the photo a quarter clockwise">
                  <RotateIcon className="size-5" /> Rotate
                </Button>
                <Button onClick={() => fileInput.current?.click()} disabled={busy || opening}>
                  Replace
                </Button>
                {camera && (
                  <Button onClick={() => cameraInput.current?.click()} disabled={busy || opening}>
                    <CameraIcon className="size-5" /> Retake
                  </Button>
                )}
                <Button
                  variant="plain"
                  onClick={() => {
                    setChosen(null)
                    setFailure(null)
                  }}
                  disabled={busy || opening}
                >
                  Remove
                </Button>
              </div>
            </figure>
          )}
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Receipt photo from the camera"
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              void choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/*"
            aria-label="Receipt photo"
            tabIndex={-1}
            className="sr-only"
            onChange={(e) => {
              void choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {opening && (
            <p role="status" className="m-0 mt-3 flex items-center gap-2 text-sm font-bold text-mute">
              <Spinner /> Opening the photo…
            </p>
          )}
          {problem && (
            <Notice className="mt-3 mb-0" key={problem}>
              {problem}
            </Notice>
          )}
        </SectionCard>

        <SectionCard id="receipt-read" title="Read it">
          <p className="m-0 mb-3 text-sm text-mute">
            Pocky reads the receipt on this device: the merchant, date, items, taxes, charges and totals. The photo isn't sent anywhere to be read, and no AI
            service is used. Reading isn't perfect, so you check everything before it's saved.
          </p>
          <label className="mb-3 flex items-start gap-3 rounded-xl border border-line bg-bg px-3 py-2.5">
            <input
              type="checkbox"
              checked={keepPhoto}
              onChange={(e) => toggleKeep(e.target.checked)}
              disabled={busy}
              className="mt-0.5 size-[18px] shrink-0 accent-[var(--bar)]"
              aria-labelledby="keep-photo-label"
              aria-describedby="keep-photo-hint"
            />
            <span className="grid">
              <span id="keep-photo-label" className="text-sm font-extrabold">
                Keep the photo with the receipt
              </span>
              <small id="keep-photo-hint" className="text-[13px] text-mute">
                {keepPhoto
                  ? 'It is uploaded to your private storage, so you can look at it later. Only you can see it.'
                  : "It stays on this device and isn't uploaded. You'll see it while you check the receipt, until you close Pocky."}
              </small>
            </span>
          </label>

          {step.step === 'reading' && <ReadingProgress progress={step.progress} />}
          {step.step === 'saving' && (
            <p role="status" className="m-0 mb-3 flex items-center gap-2 text-sm font-bold">
              <Spinner /> {step.upload === null ? 'Saving the receipt…' : `Uploading the photo… ${Math.round(step.upload * 100)}%`}
            </p>
          )}
          {failure && (
            <Notice className="mb-3" key={failure.message}>
              {failure.message}
            </Notice>
          )}

          <div className="flex flex-wrap gap-2">
            {step.step === 'reading' ? (
              <Button wide onClick={cancel}>
                Cancel
              </Button>
            ) : failure ? (
              <>
                <Button
                  variant="pink"
                  loading={busy}
                  disabled={!chosen || opening}
                  onClick={() => (failure.unsaved ? retrySave(failure.unsaved) : void read())}
                >
                  Try again
                </Button>
                {!failure.unsaved && (
                  <Button onClick={rotate} disabled={busy || !chosen}>
                    <RotateIcon className="size-5" /> Rotate
                  </Button>
                )}
                <Button onClick={() => void typeItIn()} disabled={busy}>
                  <PencilIcon className="size-4" /> Type it in
                </Button>
              </>
            ) : (
              <Button variant="pink" wide loading={busy} disabled={!chosen || opening} onClick={() => void read()}>
                {step.step === 'saving' ? 'Saving…' : 'Read receipt'}
              </Button>
            )}
          </div>
          {!chosen && !busy && (
            <p className="m-0 mt-3 text-sm text-mute">
              No photo?{' '}
              <button type="button" onClick={() => void typeItIn()} className="font-extrabold text-ink underline underline-offset-2">
                Type a receipt in
              </button>
            </p>
          )}
        </SectionCard>
      </div>
    </>
  )
}
