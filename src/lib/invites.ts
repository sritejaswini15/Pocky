import { browser } from './browser'

/* ------------------------------------------------------------------------------------------------
 * Invitation links: building and sharing them, carrying one through sign-in, and picking a phone
 * contact.
 *
 * A link looks like https://pocky.app/join#<token>. The token sits in the URL fragment, which
 * browsers never send to a server or in a Referer header, so it stays out of logs. The database
 * stores only its SHA-256 hash; it's valid for 7 days and works once.
 * ---------------------------------------------------------------------------------------------- */

export const JOIN_PATH = '/join'

/** 32 random bytes, base64url without padding (see private.new_invite_token). */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export function isInviteToken(value: string | null | undefined): value is string {
  return !!value && TOKEN_PATTERN.test(value)
}

export function inviteUrl(token: string, origin: string = browser.origin()): string {
  return `${origin}${JOIN_PATH}#${token}`
}

/** "#abc…" → "abc…" when it looks like a token. */
export function tokenFromHash(hash: string): string | null {
  const value = decodeURIComponent(hash.replace(/^#/, '')).trim()
  return isInviteToken(value) ? value : null
}

/** The message sent with a link: who's inviting, to what, and the link. */
export function inviteMessage({ groupName, inviterName, url }: { groupName: string; inviterName: string | null; url: string }): string {
  const from = inviterName?.trim() ? `${inviterName.trim()} invited you` : "You're invited"
  return `${from} to join “${groupName}” on Pocky to split costs together. Join here: ${url}`
}

/** wa.me link: opens WhatsApp with the message, addressed to the number when we have it. */
export function whatsappHref(message: string, phone?: string | null): string {
  const to = phone ? phone.replace(/\D/g, '') : ''
  return `https://wa.me/${to}?text=${encodeURIComponent(message)}`
}

/** sms: link with the message filled in. iOS separates the body with "&", everyone else with "?". */
export function smsHref(message: string, phone?: string | null, userAgent: string = navigator.userAgent): string {
  const separator = /iPad|iPhone|iPod/.test(userAgent) ? '&' : '?'
  return `sms:${phone ?? ''}${separator}body=${encodeURIComponent(message)}`
}

/** The system share sheet (Web Share API), where the browser has one. */
export function canShareNatively(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

/* ---------- Carrying a link through sign-in ---------- */

/**
 * Someone who opens a link while signed out signs in (and maybe sets up their profile) first. The
 * token waits in this tab's session storage meanwhile, and the app returns to /join afterwards.
 */
const PENDING_INVITE_KEY = 'pocky.invite'

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function savePendingInvite(token: string, storage: Storage | null = sessionStore()): void {
  if (!isInviteToken(token)) return
  try {
    storage?.setItem(PENDING_INVITE_KEY, token)
  } catch {
    // Storage full or blocked: the link still works if opened again after signing in.
  }
}

export function readPendingInvite(storage: Storage | null = sessionStore()): string | null {
  try {
    const value = storage?.getItem(PENDING_INVITE_KEY) ?? null
    return isInviteToken(value) ? value : null
  } catch {
    return null
  }
}

export function clearPendingInvite(storage: Storage | null = sessionStore()): void {
  try {
    storage?.removeItem(PENDING_INVITE_KEY)
  } catch {
    // Nothing to clear.
  }
}

/* ---------- Phone contacts (Contact Picker API) ---------- */

/**
 * Where supported (Chrome on Android), the browser's own contact picker lets the person choose one
 * contact. Pocky sees only the contact they pick, only when they pick it, and keeps nothing else.
 */
type ContactsManager = {
  select: (properties: Array<'name' | 'tel'>, options?: { multiple?: boolean }) => Promise<Array<{ name?: string[]; tel?: string[] }>>
}

function contactsManager(): ContactsManager | null {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { contacts?: ContactsManager }) : null
  return nav?.contacts && typeof nav.contacts.select === 'function' ? nav.contacts : null
}

export function canPickContacts(): boolean {
  return contactsManager() !== null
}

export type PickedContact = { name: string | null; phones: string[] }

/** Opens the contact picker. Null if the person closed it without choosing. */
export async function pickContact(): Promise<PickedContact | null> {
  const manager = contactsManager()
  if (!manager) return null
  const [contact] = await manager.select(['name', 'tel'], { multiple: false })
  if (!contact) return null
  const phones = [...new Set((contact.tel ?? []).map((t) => t.trim()).filter(Boolean))]
  return { name: contact.name?.find((n) => n.trim())?.trim() ?? null, phones }
}
