/**
 * Delivering push notifications through Firebase Cloud Messaging (Phase 12): what the send-push
 * Edge Function does, minus the I/O (passed in, so this runs under Deno and in unit tests alike).
 *
 *   1. Claim the notifications to deliver (public.claim_push_notifications: pending ones, marked
 *      'sending', each with its recipient's device tokens and unread count).
 *   2. Without a Firebase service account (FIREBASE_SERVICE_ACCOUNT) nothing can be sent: each is
 *      'skipped'. The in-app list has them all the same.
 *   3. Otherwise sign in to Google as the service account (an RS256 JWT for an OAuth access token),
 *      and send each notification to each of its devices: FCM HTTP v1, a data-only message that
 *      the app's service worker (public/firebase-messaging-sw.js) shows, so the text is Pocky's
 *      own (./notification-text.ts) and a click opens the right screen.
 *   4. Record what happened (public.finish_push_notifications): 'sent' if any device took it,
 *      'pending' to try again later when FCM was busy (429, 5xx), 'failed' when it refused, and
 *      'skipped' when the person has no device left. Devices FCM says are gone are forgotten.
 */
import { describeNotification } from './notification-text.ts'

export type PushTarget = {
  id: string
  kind: string
  data: unknown
  link: string
  created_at: string
  unread: number
  tokens: string[]
}

export type PushOutcome = 'sent' | 'failed' | 'skipped' | 'pending'

export type ServiceAccount = { client_email: string; private_key: string; project_id: string; token_uri?: string }

export type PushDeps = {
  claim: (ids: string[] | null) => Promise<PushTarget[]>
  finish: (results: { id: string; status: PushOutcome }[], deadTokens: string[]) => Promise<void>
  /** The FIREBASE_SERVICE_ACCOUNT secret as set (JSON), or null. */
  serviceAccount: string | null
  fetch: typeof fetch
  now?: () => number
}

export type SendPushResult = { claimed: number; sent: number; failed: number; skipped: number; retry: number; configured: boolean }

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token'

/** The service account JSON, if it's complete. */
export function parseServiceAccount(raw: string | null | undefined): ServiceAccount | null {
  if (!raw || !raw.trim()) return null
  try {
    const v = JSON.parse(raw) as Partial<ServiceAccount>
    if (typeof v.client_email !== 'string' || typeof v.private_key !== 'string' || typeof v.project_id !== 'string') return null
    if (!v.private_key.includes('PRIVATE KEY')) return null
    return { client_email: v.client_email, private_key: v.private_key, project_id: v.project_id, token_uri: typeof v.token_uri === 'string' ? v.token_uri : undefined }
  } catch {
    return null
  }
}

const base64url = (bytes: Uint8Array | string): string => {
  const bin = typeof bytes === 'string' ? unescape(encodeURIComponent(bytes)) : String.fromCharCode(...bytes)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '')
  const bin = atob(body)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** A signed JWT asking Google for an FCM access token as the service account. */
export async function serviceAccountJwt(account: ServiceAccount, nowSeconds: number): Promise<string> {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64url(
    JSON.stringify({ iss: account.client_email, scope: FCM_SCOPE, aud: account.token_uri ?? GOOGLE_TOKEN_URI, iat: nowSeconds, exp: nowSeconds + 3600 }),
  )
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(account.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`)))
  return `${header}.${claims}.${base64url(signature)}`
}

async function accessToken(account: ServiceAccount, deps: PushDeps): Promise<string> {
  const jwt = await serviceAccountJwt(account, Math.floor((deps.now?.() ?? Date.now()) / 1000))
  const res = await deps.fetch(account.token_uri ?? GOOGLE_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(),
  })
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string }
  if (!res.ok || !body.access_token) throw new Error(`Google refused the service account (${res.status}): ${body.error_description ?? 'no access token'}`)
  return body.access_token
}

/** The FCM message for one device: data only (strings), shown by the service worker. */
export function fcmMessage(target: PushTarget, token: string) {
  const text = describeNotification(target.kind, target.data)
  return {
    message: {
      token,
      data: {
        id: target.id,
        kind: target.kind,
        title: text.title,
        body: text.body,
        link: target.link,
        unread: String(target.unread),
        created_at: target.created_at,
      },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } },
    },
  }
}

type SendOutcome = 'ok' | 'dead' | 'retry' | 'refused'

/** What FCM's answer means for this device. */
export async function classifyFcmResponse(res: Response): Promise<SendOutcome> {
  if (res.ok) return 'ok'
  if (res.status === 429 || res.status >= 500) return 'retry'
  const body = (await res.json().catch(() => ({}))) as {
    error?: { status?: string; message?: string; details?: { errorCode?: string }[] }
  }
  const codes = (body.error?.details ?? []).map((d) => d.errorCode).filter(Boolean)
  if (res.status === 404 || codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) return 'dead'
  if (res.status === 400 && /registration token/i.test(body.error?.message ?? '')) return 'dead'
  return 'refused'
}

export async function handleSendPush(ids: string[] | null, deps: PushDeps): Promise<SendPushResult> {
  const targets = await deps.claim(ids)
  const result: SendPushResult = { claimed: targets.length, sent: 0, failed: 0, skipped: 0, retry: 0, configured: false }
  if (targets.length === 0) return result
  const account = parseServiceAccount(deps.serviceAccount)
  if (!account) {
    result.skipped = targets.length
    await deps.finish(targets.map((t) => ({ id: t.id, status: 'skipped' })), [])
    return result
  }
  result.configured = true

  let token: string
  try {
    token = await accessToken(account, deps)
  } catch {
    // Google is unreachable or refused: try again later (the sweep gives up after 3 tries).
    result.retry = targets.length
    await deps.finish(targets.map((t) => ({ id: t.id, status: 'pending' })), [])
    return result
  }

  const dead = new Set<string>()
  const outcomes: { id: string; status: PushOutcome }[] = []
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`
  for (const target of targets) {
    const devices = target.tokens.filter((t) => !dead.has(t))
    if (devices.length === 0) {
      outcomes.push({ id: target.id, status: 'skipped' })
      result.skipped++
      continue
    }
    const answers = await Promise.all(
      devices.map(async (device) => {
        try {
          const res = await deps.fetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(fcmMessage(target, device)),
          })
          const outcome = await classifyFcmResponse(res)
          if (outcome === 'dead') dead.add(device)
          return outcome
        } catch {
          return 'retry' as const
        }
      }),
    )
    let status: PushOutcome
    if (answers.includes('ok')) status = 'sent'
    else if (answers.includes('retry')) status = 'pending'
    else if (answers.every((a) => a === 'dead')) status = 'skipped'
    else status = 'failed'
    outcomes.push({ id: target.id, status })
    if (status === 'sent') result.sent++
    else if (status === 'pending') result.retry++
    else if (status === 'skipped') result.skipped++
    else result.failed++
  }
  await deps.finish(outcomes, [...dead])
  return result
}

/** Compares two secrets in time that doesn't depend on where they differ. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

/** The ids in a request body: up to 500 UUIDs, or null (whatever is pending). */
export function parseSendPushBody(body: unknown): string[] | null | 'invalid' {
  if (body === null || body === undefined) return null
  if (typeof body !== 'object' || Array.isArray(body)) return 'invalid'
  const ids = (body as { ids?: unknown }).ids
  if (ids === undefined || ids === null) return null
  if (!Array.isArray(ids) || ids.length > 500) return 'invalid'
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  return ids.every((i) => typeof i === 'string' && uuid.test(i)) ? (ids as string[]) : 'invalid'
}
