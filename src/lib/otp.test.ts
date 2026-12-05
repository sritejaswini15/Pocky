import { describe, expect, it } from 'vitest'
import { clearPendingOtp, formatCountdown, otpSchema, readPendingOtp, savePendingOtp, secondsLeft } from './otp'

describe('otpSchema', () => {
  it('accepts exactly six digits', () => {
    expect(otpSchema.safeParse('123456').success).toBe(true)
    for (const bad of ['12345', '1234567', '12a456', ' 123456', '']) expect(otpSchema.safeParse(bad).success).toBe(false)
  })
})

describe('pending OTP storage', () => {
  it('round-trips the destination and send time, never a code', () => {
    savePendingOtp({ phone: '+919876543210', purpose: 'sign-in', sentAt: 1_700_000_000_000 })
    const raw = sessionStorage.getItem('pocky.pendingOtp') ?? ''
    expect(raw).not.toMatch(/otp|token|code/i)
    expect(readPendingOtp()).toEqual({ phone: '+919876543210', purpose: 'sign-in', sentAt: 1_700_000_000_000 })
    clearPendingOtp()
    expect(readPendingOtp()).toBeNull()
  })

  it('ignores tampered or malformed values', () => {
    sessionStorage.setItem('pocky.pendingOtp', '{"phone":"not-a-phone","purpose":"sign-in","sentAt":1}')
    expect(readPendingOtp()).toBeNull()
    sessionStorage.setItem('pocky.pendingOtp', '{oops')
    expect(readPendingOtp()).toBeNull()
  })
})

describe('countdowns', () => {
  it('counts whole seconds down to zero', () => {
    expect(secondsLeft(0, 60, 0)).toBe(60)
    expect(secondsLeft(0, 60, 59_001)).toBe(1)
    expect(secondsLeft(0, 60, 61_000)).toBe(0)
    expect(formatCountdown(300)).toBe('5:00')
    expect(formatCountdown(9)).toBe('0:09')
  })
})
