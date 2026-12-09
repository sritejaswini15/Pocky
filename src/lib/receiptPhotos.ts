/**
 * Receipt photos on this device.
 *
 * Whether to keep a scanned photo with its receipt is a device preference (off unless chosen):
 * kept, it is uploaded to its owner's private storage; not kept, it never leaves the device. A photo
 * that isn't kept is still shown with its receipt until Pocky is closed or reloaded (in memory
 * only, a few at most), so it can be compared with the bill while it is checked.
 */

const KEEP_KEY = 'pocky.receipts.keepPhoto'
const MAX_LOCAL = 5

export function readKeepPhoto(storage: Storage | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(KEEP_KEY) === 'yes'
  } catch {
    return false
  }
}

export function saveKeepPhoto(keep: boolean, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    if (keep) storage?.setItem(KEEP_KEY, 'yes')
    else storage?.removeItem(KEEP_KEY)
  } catch {
    // Private browsing without storage: the choice lasts as long as the page.
  }
}

const local = new Map<string, string>()

/** Shows this photo with the receipt on this device, without uploading it. */
export function rememberLocalPhoto(receiptId: string, photo: Blob): void {
  if (typeof URL.createObjectURL !== 'function') return
  forgetLocalPhoto(receiptId)
  local.set(receiptId, URL.createObjectURL(photo))
  // The oldest go first: each holds a photo in memory.
  while (local.size > MAX_LOCAL) forgetLocalPhoto(local.keys().next().value!)
}

/** The photo read on this device for a receipt, while Pocky stays open. */
export function localPhotoUrl(receiptId: string): string | null {
  return local.get(receiptId) ?? null
}

export function forgetLocalPhoto(receiptId: string): void {
  const url = local.get(receiptId)
  if (url === undefined) return
  local.delete(receiptId)
  URL.revokeObjectURL?.(url)
}
