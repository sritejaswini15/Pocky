import type { FirebaseConfig } from './env'
import { registerPushToken, unregisterPushToken } from './notifications'
import type { PockyClient } from './supabase'

/**
 * Push notifications on this device, through Firebase Cloud Messaging (Phase 12).
 *
 * Turning them on asks the browser's permission, registers Pocky's service worker
 * (public/firebase-messaging-sw.js, which shows each push and opens the right screen on a click),
 * gets this browser's FCM token and saves it to your account (public.register_push_token). The
 * Firebase SDK is loaded only then, never on a normal page load.
 *
 * Push needs a browser that supports it (service workers, the Push API and notifications, on
 * https or localhost), and the Firebase web configuration (VITE_FIREBASE_*). Which notifications
 * are pushed is up to your notification settings.
 */

export const PUSH_WORKER_URL = '/firebase-messaging-sw.js'
const TOKEN_KEY = 'pocky-push-token'

export type PushSupport =
  /** This browser can't receive push notifications. */
  | 'unsupported'
  /** Pocky isn't set up for push here (no Firebase configuration). */
  | 'not-configured'
  /** You blocked notifications for Pocky in this browser. */
  | 'blocked'
  | 'available'

export function pushSupport(firebase: FirebaseConfig | null, w: Window | undefined = typeof window === 'undefined' ? undefined : window): PushSupport {
  if (!w || !w.isSecureContext || !('serviceWorker' in w.navigator) || !('PushManager' in w) || !('Notification' in w)) return 'unsupported'
  if (!firebase) return 'not-configured'
  if ((w as Window & { Notification: typeof Notification }).Notification.permission === 'denied') return 'blocked'
  return 'available'
}

/** The token this browser registered, if push is on here. */
export function storedPushToken(storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): string | null {
  try {
    return storage?.getItem(TOKEN_KEY) ?? null
  } catch {
    return null
  }
}

function storeToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Private mode: push still works until the page is closed.
  }
}

/** "Chrome on Android", from the browser's user agent, for the list of your devices. */
export function deviceLabel(userAgent: string): string {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /OPR\//.test(userAgent)
      ? 'Opera'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /SamsungBrowser\//.test(userAgent)
          ? 'Samsung Internet'
          : /Chrome\//.test(userAgent)
            ? 'Chrome'
            : /Safari\//.test(userAgent)
              ? 'Safari'
              : 'Browser'
  const os = /Android/.test(userAgent)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(userAgent)
      ? 'iOS'
      : /Windows/.test(userAgent)
        ? 'Windows'
        : /Mac OS X/.test(userAgent)
          ? 'macOS'
          : /CrOS/.test(userAgent)
            ? 'ChromeOS'
            : /Linux/.test(userAgent)
              ? 'Linux'
              : null
  return os ? `${browser} on ${os}` : browser
}

export class PushError extends Error {}

async function messagingFor(firebase: FirebaseConfig) {
  const [{ initializeApp, getApps }, messaging] = await Promise.all([import('firebase/app'), import('firebase/messaging')])
  if (!(await messaging.isSupported())) throw new PushError('This browser can’t receive push notifications.')
  const app = getApps().find((a) => a.name === 'pocky') ?? initializeApp(
    { apiKey: firebase.apiKey, projectId: firebase.projectId, messagingSenderId: firebase.messagingSenderId, appId: firebase.appId },
    'pocky',
  )
  return { messaging, instance: messaging.getMessaging(app) }
}

async function currentToken(firebase: FirebaseConfig): Promise<string> {
  const registration = await navigator.serviceWorker.register(PUSH_WORKER_URL)
  await navigator.serviceWorker.ready
  const { messaging, instance } = await messagingFor(firebase)
  const token = await messaging.getToken(instance, { vapidKey: firebase.vapidKey, serviceWorkerRegistration: registration })
  if (!token) throw new PushError('Push notifications couldn’t be turned on. Please try again.')
  return token
}

/** Turns push notifications on in this browser, for your account. */
export async function enablePush(client: PockyClient, firebase: FirebaseConfig): Promise<void> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new PushError(
      permission === 'denied'
        ? 'Notifications are blocked for Pocky in this browser. Allow them in the browser’s site settings, then try again.'
        : 'Allow notifications when your browser asks, to get them on this device.',
    )
  }
  let token: string
  try {
    token = await currentToken(firebase)
  } catch (err) {
    throw err instanceof PushError ? err : new PushError('Push notifications couldn’t be turned on in this browser. Please try again.')
  }
  await registerPushToken(client, token, deviceLabel(navigator.userAgent))
  storeToken(token)
}

/** Turns them off in this browser. */
export async function disablePush(client: PockyClient, firebase: FirebaseConfig | null): Promise<void> {
  const token = storedPushToken()
  if (token) await unregisterPushToken(client, token)
  storeToken(null)
  if (firebase) {
    try {
      const { messaging, instance } = await messagingFor(firebase)
      await messaging.deleteToken(instance)
    } catch {
      // The account no longer has the token, so nothing more is sent here either way.
    }
  }
}

/**
 * Once per app start, where push is on: FCM may have replaced this browser's token, so the
 * current one is saved again (the same token just updates when it was last seen).
 */
export async function refreshPushToken(client: PockyClient, firebase: FirebaseConfig | null): Promise<void> {
  if (!firebase || !storedPushToken() || pushSupport(firebase) !== 'available' || Notification.permission !== 'granted') return
  try {
    const token = await currentToken(firebase)
    if (token !== storedPushToken()) {
      const old = storedPushToken()
      if (old) await unregisterPushToken(client, old).catch(() => undefined)
    }
    await registerPushToken(client, token, deviceLabel(navigator.userAgent))
    storeToken(token)
  } catch {
    // Not now: the next start tries again.
  }
}

/**
 * When you sign out, this browser stops getting your notifications (everywhere: every device
 * does). Runs while the session still works; a failure never stops the sign-out.
 */
export async function forgetPushOnSignOut(client: PockyClient, everywhere = false): Promise<void> {
  const token = storedPushToken()
  storeToken(null)
  try {
    if (everywhere) {
      await client.rpc('remove_all_push_devices')
    } else if (token) {
      await unregisterPushToken(client, token)
    }
  } catch {
    // Signed out all the same.
  }
}
