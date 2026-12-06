import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canPickContacts,
  clearPendingInvite,
  inviteMessage,
  inviteUrl,
  isInviteToken,
  pickContact,
  readPendingInvite,
  savePendingInvite,
  smsHref,
  tokenFromHash,
  whatsappHref,
} from './invites'

const TOKEN = 'QXRgGFEN6RxTtLPfokMGeRY8REJ8xJLqbB_rDDHMlKQ'

describe('invitation links', () => {
  it('recognises tokens in the database’s format only', () => {
    expect(isInviteToken(TOKEN)).toBe(true)
    expect(isInviteToken(TOKEN.slice(1))).toBe(false)
    expect(isInviteToken(`${TOKEN.slice(1)}=`)).toBe(false)
    expect(isInviteToken('<script>alert(1)</script>xxxxxxxxxxxxxxxxxxxxxx')).toBe(false)
    expect(isInviteToken(null)).toBe(false)
  })

  it('keeps the token in the URL fragment, which never reaches a server', () => {
    expect(inviteUrl(TOKEN, 'https://pocky.example')).toBe(`https://pocky.example/join#${TOKEN}`)
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN)
    expect(tokenFromHash('#not-a-token')).toBeNull()
    expect(tokenFromHash('')).toBeNull()
  })

  it('writes a message naming the inviter and the group', () => {
    expect(inviteMessage({ groupName: 'Goa Trip', inviterName: 'Asha', url: 'https://x/join#t' })).toBe(
      'Asha invited you to join “Goa Trip” on Pocky to split costs together. Join here: https://x/join#t',
    )
    expect(inviteMessage({ groupName: 'Goa Trip', inviterName: null, url: 'u' })).toMatch(/^You're invited to join “Goa Trip”/)
  })

  it('opens WhatsApp and SMS with the message filled in', () => {
    expect(whatsappHref('Hi & join', '+91 98765 43210')).toBe('https://wa.me/919876543210?text=Hi%20%26%20join')
    expect(whatsappHref('Hi')).toBe('https://wa.me/?text=Hi')
    expect(smsHref('Hi & join', '+919876543210', 'Mozilla/5.0 (Linux; Android 14)')).toBe('sms:+919876543210?body=Hi%20%26%20join')
    expect(smsHref('Hi', '+919876543210', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('sms:+919876543210&body=Hi')
  })
})

describe('carrying a link through sign-in', () => {
  afterEach(() => clearPendingInvite())

  it('remembers a valid token for this tab, and forgets it', () => {
    expect(readPendingInvite()).toBeNull()
    savePendingInvite(TOKEN)
    expect(readPendingInvite()).toBe(TOKEN)
    clearPendingInvite()
    expect(readPendingInvite()).toBeNull()
  })

  it('ignores anything that isn’t a token', () => {
    savePendingInvite('nope')
    expect(readPendingInvite()).toBeNull()
    sessionStorage.setItem('pocky.invite', 'tampered')
    expect(readPendingInvite()).toBeNull()
  })
})

describe('phone contacts', () => {
  afterEach(() => {
    delete (navigator as { contacts?: unknown }).contacts
  })

  it('is offered only where the browser has a contact picker', async () => {
    expect(canPickContacts()).toBe(false)
    expect(await pickContact()).toBeNull()
  })

  it('returns only the contact the person picked', async () => {
    const select = vi.fn().mockResolvedValue([{ name: ['', 'Esha Nair'], tel: ['+91 97000 00099', ' +91 97000 00099 ', '080 1234 5678'] }])
    Object.defineProperty(navigator, 'contacts', { value: { select }, configurable: true })
    expect(canPickContacts()).toBe(true)
    expect(await pickContact()).toEqual({ name: 'Esha Nair', phones: ['+91 97000 00099', '080 1234 5678'] })
    expect(select).toHaveBeenCalledWith(['name', 'tel'], { multiple: false })
  })

  it('returns null when the picker is closed without choosing', async () => {
    Object.defineProperty(navigator, 'contacts', { value: { select: vi.fn().mockResolvedValue([]) }, configurable: true })
    expect(await pickContact()).toBeNull()
  })
})
