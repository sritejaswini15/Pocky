import { describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import type { FirebaseConfig } from './env'
import { deviceLabel, forgetPushOnSignOut, pushSupport, storedPushToken } from './push'

const FIREBASE: FirebaseConfig = { apiKey: 'k', projectId: 'p', messagingSenderId: '1', appId: 'a', vapidKey: 'v' }

/** A window-like object with just what push needs. */
const fakeWindow = (opts: { secure?: boolean; sw?: boolean; push?: boolean; permission?: NotificationPermission | null }) =>
  ({
    isSecureContext: opts.secure ?? true,
    navigator: opts.sw === false ? {} : { serviceWorker: {} },
    ...(opts.push === false ? {} : { PushManager: function PushManager() {} }),
    ...(opts.permission === null ? {} : { Notification: { permission: opts.permission ?? 'default' } }),
  }) as unknown as Window

describe('push support', () => {
  it('needs https, service workers, the Push API and notifications', () => {
    expect(pushSupport(FIREBASE, fakeWindow({}))).toBe('available')
    expect(pushSupport(FIREBASE, fakeWindow({ secure: false }))).toBe('unsupported')
    expect(pushSupport(FIREBASE, fakeWindow({ sw: false }))).toBe('unsupported')
    expect(pushSupport(FIREBASE, fakeWindow({ push: false }))).toBe('unsupported')
    expect(pushSupport(FIREBASE, fakeWindow({ permission: null }))).toBe('unsupported')
    expect(pushSupport(FIREBASE, undefined)).toBe('unsupported')
  })

  it('is not set up without the Firebase configuration, and blocked when you said no', () => {
    expect(pushSupport(null, fakeWindow({}))).toBe('not-configured')
    expect(pushSupport(FIREBASE, fakeWindow({ permission: 'denied' }))).toBe('blocked')
    expect(pushSupport(FIREBASE, fakeWindow({ permission: 'granted' }))).toBe('available')
  })

  it('names devices from the browser', () => {
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe(
      'Chrome on Android',
    )
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0')).toBe(
      'Edge on Windows',
    )
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe(
      'Safari on iOS',
    )
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Firefox on Linux')
    expect(deviceLabel('curl/8')).toBe('Browser')
  })
})

describe('signing out', () => {
  const signedIn = () => createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })

  it('forgets this browser’s token, on this device', async () => {
    const fake = signedIn()
    const token = 'fcm-token-aaaaaaaaaaaaaaaaaaaaaaaa'
    await fake.client.rpc('register_push_token', { p_token: token, p_label: 'Chrome on Android' })
    await fake.client.rpc('register_push_token', { p_token: 'fcm-token-other-device-bbbbbbbbbbbb', p_label: 'Firefox on Linux' })
    localStorage.setItem('pocky-push-token', token)
    expect(storedPushToken()).toBe(token)
    await forgetPushOnSignOut(fake.client)
    expect(storedPushToken()).toBeNull()
    expect(fake.groups.notifications.devices.map((d) => d.label)).toEqual(['Firefox on Linux'])
  })

  it('everywhere: forgets every device', async () => {
    const fake = signedIn()
    await fake.client.rpc('register_push_token', { p_token: 'fcm-token-other-device-bbbbbbbbbbbb', p_label: 'Firefox on Linux' })
    await forgetPushOnSignOut(fake.client, true)
    expect(fake.groups.notifications.devices).toEqual([])
  })

  it('never stops the sign-out when the server can’t be reached', async () => {
    const fake = signedIn()
    localStorage.setItem('pocky-push-token', 'fcm-token-aaaaaaaaaaaaaaaaaaaaaaaa')
    fake.groups.failNext('unregister_push_token', { code: 'network', message: 'Failed to fetch' })
    await expect(forgetPushOnSignOut(fake.client)).resolves.toBeUndefined()
    expect(storedPushToken()).toBeNull()
  })
})
