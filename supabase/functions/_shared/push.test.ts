import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  classifyFcmResponse,
  fcmMessage,
  handleSendPush,
  parseSendPushBody,
  parseServiceAccount,
  sameSecret,
  serviceAccountJwt,
  type PushDeps,
  type PushTarget,
} from './push.ts'

let privatePem = ''
let publicKey: CryptoKey

const pem = (der: ArrayBuffer) => {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  privatePem = pem(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  publicKey = pair.publicKey
})

const account = () => JSON.stringify({ type: 'service_account', project_id: 'pocky-test', client_email: 'push@pocky-test.iam.gserviceaccount.com', private_key: privatePem })

const target = (patch: Partial<PushTarget> = {}): PushTarget => ({
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'expense_awaiting_approval',
  data: { group: { name: 'Goa Trip', emoji: '🏖️' }, expense: { title: 'Dinner', amount_paise: 90000 }, actor: 'Asha', share_paise: 45000 },
  link: '/app/groups/g/expenses/e',
  created_at: '2026-12-12T10:00:00Z',
  unread: 3,
  tokens: ['token-aaaaaaaaaaaaaaaaaaaaaaaa'],
  ...patch,
})

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function deps(targets: PushTarget[], fcm: (token: string) => Response, serviceAccount: string | null = account()) {
  const finish = vi.fn(async () => {})
  const sent: { url: string; body: unknown }[] = []
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url)
    if (u === 'https://oauth2.googleapis.com/token') return json(200, { access_token: 'ya29.test', expires_in: 3600 })
    const body = JSON.parse(String(init?.body))
    sent.push({ url: u, body })
    return fcm(body.message.token)
  })
  const d: PushDeps = { claim: vi.fn(async () => targets), finish, serviceAccount, fetch: fetchMock as unknown as typeof fetch, now: () => 1_765_000_000_000 }
  return { d, finish, sent, fetchMock }
}

describe('service account and JWT', () => {
  it('accepts a complete service account only', () => {
    expect(parseServiceAccount(account())?.project_id).toBe('pocky-test')
    expect(parseServiceAccount(null)).toBeNull()
    expect(parseServiceAccount('  ')).toBeNull()
    expect(parseServiceAccount('{not json')).toBeNull()
    expect(parseServiceAccount(JSON.stringify({ project_id: 'x', client_email: 'y' }))).toBeNull()
  })

  it('signs an RS256 JWT for the FCM scope that the service account’s public key verifies', async () => {
    const jwt = await serviceAccountJwt(parseServiceAccount(account())!, 1_765_000_000)
    const [header, claims, signature] = jwt.split('.')
    const decode = (s: string) => JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')))
    expect(decode(header!)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decode(claims!)).toEqual({
      iss: 'push@pocky-test.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_765_000_000,
      exp: 1_765_003_600,
    })
    const sig = Uint8Array.from(atob(signature!.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, sig, new TextEncoder().encode(`${header}.${claims}`))).toBe(true)
  })
})

describe('the FCM message', () => {
  it('is data only, with Pocky’s own text and the in-app link, all strings', () => {
    const m = fcmMessage(target(), 'tok')
    expect(m.message.token).toBe('tok')
    expect(m.message.data).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'expense_awaiting_approval',
      title: 'Review “Dinner”',
      body: 'Asha added “Dinner” (₹900) in 🏖️ Goa Trip. Your share is ₹450. Accept it or dispute it.',
      link: '/app/groups/g/expenses/e',
      unread: '3',
      created_at: '2026-12-12T10:00:00Z',
    })
    expect(Object.values(m.message.data).every((v) => typeof v === 'string')).toBe(true)
    expect(m.message).not.toHaveProperty('notification')
  })

  it('reads FCM’s answers: delivered, gone, busy or refused', async () => {
    expect(await classifyFcmResponse(json(200, { name: 'projects/p/messages/1' }))).toBe('ok')
    expect(await classifyFcmResponse(json(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }))).toBe('dead')
    expect(await classifyFcmResponse(json(400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } }))).toBe('dead')
    expect(await classifyFcmResponse(json(403, { error: { details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } }))).toBe('dead')
    expect(await classifyFcmResponse(json(429, {}))).toBe('retry')
    expect(await classifyFcmResponse(json(503, {}))).toBe('retry')
    expect(await classifyFcmResponse(json(401, { error: { details: [{ errorCode: 'THIRD_PARTY_AUTH_ERROR' }] } }))).toBe('refused')
  })
})

describe('handleSendPush', () => {
  it('without a service account, marks everything skipped and sends nothing', async () => {
    const { d, finish, fetchMock } = deps([target(), target({ id: '00000000-0000-4000-8000-000000000002' })], () => json(200, {}), null)
    expect(await handleSendPush(null, d)).toEqual({ claimed: 2, sent: 0, failed: 0, skipped: 2, retry: 0, configured: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledWith(
      [
        { id: '00000000-0000-4000-8000-000000000001', status: 'skipped' },
        { id: '00000000-0000-4000-8000-000000000002', status: 'skipped' },
      ],
      [],
    )
  })

  it('does nothing when nothing is pending', async () => {
    const { d, finish } = deps([], () => json(200, {}))
    expect((await handleSendPush(['00000000-0000-4000-8000-000000000009'], d)).claimed).toBe(0)
    expect(finish).not.toHaveBeenCalled()
    expect(d.claim).toHaveBeenCalledWith(['00000000-0000-4000-8000-000000000009'])
  })

  it('sends to every device; sent if any took it, and forgets devices that are gone', async () => {
    const gone = 'token-gone-bbbbbbbbbbbbbbbbbbbbb'
    const { d, finish, sent } = deps(
      [target({ tokens: ['token-ok-cccccccccccccccccccccccc', gone] }), target({ id: '00000000-0000-4000-8000-000000000002', tokens: [gone] })],
      (token) => (token === gone ? json(404, { error: { details: [{ errorCode: 'UNREGISTERED' }] } }) : json(200, { name: 'm' })),
    )
    const result = await handleSendPush(null, d)
    expect(result).toEqual({ claimed: 2, sent: 1, failed: 0, skipped: 1, retry: 0, configured: true })
    // The gone token isn't tried again for the second notification.
    expect(sent.map((s) => (s.body as { message: { token: string } }).message.token)).toEqual(['token-ok-cccccccccccccccccccccccc', gone])
    expect(sent[0]!.url).toBe('https://fcm.googleapis.com/v1/projects/pocky-test/messages:send')
    expect(finish).toHaveBeenCalledWith(
      [
        { id: '00000000-0000-4000-8000-000000000001', status: 'sent' },
        { id: '00000000-0000-4000-8000-000000000002', status: 'skipped' },
      ],
      [gone],
    )
  })

  it('tries again later when FCM is busy or unreachable, and records refusals as failed', async () => {
    const busy = deps([target()], () => json(503, {}))
    expect((await handleSendPush(null, busy.d)).retry).toBe(1)
    expect(busy.finish).toHaveBeenCalledWith([{ id: '00000000-0000-4000-8000-000000000001', status: 'pending' }], [])

    const refused = deps([target()], () => json(401, { error: { details: [{ errorCode: 'THIRD_PARTY_AUTH_ERROR' }] } }))
    expect((await handleSendPush(null, refused.d)).failed).toBe(1)
    expect(refused.finish).toHaveBeenCalledWith([{ id: '00000000-0000-4000-8000-000000000001', status: 'failed' }], [])
  })

  it('when Google refuses the service account, everything waits for the next try', async () => {
    const { d, finish } = deps([target()], () => json(200, {}))
    d.fetch = vi.fn(async () => json(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' })) as unknown as typeof fetch
    expect(await handleSendPush(null, d)).toMatchObject({ retry: 1, sent: 0, configured: true })
    expect(finish).toHaveBeenCalledWith([{ id: '00000000-0000-4000-8000-000000000001', status: 'pending' }], [])
  })
})

describe('the request', () => {
  it('takes up to 500 notification ids, or none', () => {
    expect(parseSendPushBody(null)).toBeNull()
    expect(parseSendPushBody({})).toBeNull()
    expect(parseSendPushBody({ ids: ['00000000-0000-4000-8000-000000000001'] })).toEqual(['00000000-0000-4000-8000-000000000001'])
    expect(parseSendPushBody({ ids: ['nope'] })).toBe('invalid')
    expect(parseSendPushBody({ ids: Array(501).fill('00000000-0000-4000-8000-000000000001') })).toBe('invalid')
    expect(parseSendPushBody([1])).toBe('invalid')
  })

  it('compares the bearer secret exactly', () => {
    expect(sameSecret('service-key', 'service-key')).toBe(true)
    expect(sameSecret('service-key', 'service-kez')).toBe(false)
    expect(sameSecret('service-key', 'service-key-longer')).toBe(false)
    expect(sameSecret('', 'x')).toBe(false)
  })
})
