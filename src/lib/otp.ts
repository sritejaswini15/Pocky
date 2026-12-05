import { z } from 'zod'

export const OTP_LENGTH = 6

export const otpSchema = z
  .string()
  .regex(new RegExp(`^\\d{${OTP_LENGTH}}$`), `Enter the ${OTP_LENGTH}-digit code.`)

/**
 * What the verify screen needs to survive a page refresh. The OTP itself is never stored by
 * Pocky: only the destination number, why it was sent and when.
 */
export const pendingOtpSchema = z.object({
  phone: z.string().regex(/^\+[1-9]\d{6,14}$/),
  purpose: z.enum(['sign-in', 'add-phone']),
  sentAt: z.number().int().positive(),
})
export type PendingOtp = z.infer<typeof pendingOtpSchema>

const PENDING_KEY = 'pocky.pendingOtp'

export function savePendingOtp(pending: PendingOtp, storage: Storage = sessionStorage): void {
  storage.setItem(PENDING_KEY, JSON.stringify(pendingOtpSchema.parse(pending)))
}

export function readPendingOtp(storage: Storage = sessionStorage): PendingOtp | null {
  const raw = storage.getItem(PENDING_KEY)
  if (!raw) return null
  try {
    const parsed = pendingOtpSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function clearPendingOtp(storage: Storage = sessionStorage): void {
  storage.removeItem(PENDING_KEY)
}

/** Whole seconds left until `sentAt + windowSeconds`, never negative. */
export function secondsLeft(sentAt: number, windowSeconds: number, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((sentAt + windowSeconds * 1000 - now) / 1000))
}

export function formatCountdown(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
