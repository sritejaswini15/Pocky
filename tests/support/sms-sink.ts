/**
 * TEST-ONLY SMS sink for the local Supabase stack.
 *
 * Local GoTrue is configured (supabase/config.jsonc → auth.hook.send_sms) to hand outgoing SMS to
 * this HTTP endpoint instead of a real provider. Requests are authenticated with the Standard
 * Webhooks signature. Codes are kept in memory for the life of the test process only: they are
 * never written to disk and never printed.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'

export const SMS_SINK_PORT = 54330

type Message = { phone: string; otp: string; receivedAt: number }
type Waiter = { phone: string; after: number; resolve: (otp: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function verifySignature(secret: string, headers: IncomingMessage['headers'], body: string): boolean {
  const id = headers['webhook-id']
  const timestamp = headers['webhook-timestamp']
  const signatures = headers['webhook-signature']
  if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof signatures !== 'string') return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
  const key = Buffer.from(secret.replace(/^v1,/, '').replace(/^whsec_/, ''), 'base64')
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  return signatures.split(' ').some((part) => {
    const [version, sig] = part.split(',')
    if (version !== 'v1' || !sig) return false
    const given = Buffer.from(sig, 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

const normalize = (phone: string) => `+${phone.replace(/\D/g, '')}`

export class SmsSink {
  private server: Server | null = null
  private messages: Message[] = []
  private waiters: Waiter[] = []
  rejectedRequests = 0

  constructor(private readonly secret: string, private readonly port = SMS_SINK_PORT) {
    if (!secret) throw new Error('SmsSink needs POCKY_LOCAL_SMS_SINK_SECRET (see supabase/.env.example)')
  }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/send-sms') {
        res.writeHead(404).end()
        return
      }
      const body = await readBody(req)
      if (!verifySignature(this.secret, req.headers, body)) {
        this.rejectedRequests++
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad signature' }))
        return
      }
      const payload = JSON.parse(body) as {
        user?: { phone?: string; phone_change?: string; new_phone?: string }
        sms?: { otp?: string; phone?: string }
      }
      const otp = payload.sms?.otp
      // Phone changes are sent to the *new* number; sign-in codes to the account's number.
      const destination = payload.sms?.phone || payload.user?.phone_change || payload.user?.new_phone || payload.user?.phone
      if (!otp || !destination) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unexpected payload' }))
        return
      }
      const message = { phone: normalize(destination), otp, receivedAt: Date.now() }
      this.messages.push(message)
      for (const w of [...this.waiters]) {
        if (w.phone === message.phone && message.receivedAt >= w.after) {
          clearTimeout(w.timer)
          this.waiters = this.waiters.filter((x) => x !== w)
          w.resolve(message.otp)
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', (err: NodeJS.ErrnoException) =>
        reject(
          err.code === 'EADDRINUSE'
            ? new Error(`Port ${this.port} is busy. Stop the local SMS inbox (npm run sms:inbox) before running the automated tests.`)
            : err,
        ),
      )
      // Loopback only: Docker Desktop forwards host.docker.internal to the host's loopback.
      this.server!.listen(this.port, '127.0.0.1', () => resolve())
    })
  }

  async stop(): Promise<void> {
    for (const w of this.waiters) {
      clearTimeout(w.timer)
      w.reject(new Error('SMS sink stopped'))
    }
    this.waiters = []
    this.messages = []
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server = null
  }

  /** Resolves with the next code sent to `phone` at or after `after` (ms epoch). */
  waitForCode(phone: string, { after = 0, timeoutMs = 15_000 }: { after?: number; timeoutMs?: number } = {}): Promise<string> {
    const target = normalize(phone)
    const existing = this.messages.filter((m) => m.phone === target && m.receivedAt >= after).at(-1)
    if (existing) return Promise.resolve(existing.otp)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer)
        reject(new Error(`No SMS reached the sink for ${target.slice(0, 4)}… within ${timeoutMs} ms`))
      }, timeoutMs)
      this.waiters.push({ phone: target, after, resolve, reject, timer })
    })
  }

  countFor(phone: string): number {
    const target = normalize(phone)
    return this.messages.filter((m) => m.phone === target).length
  }
}
