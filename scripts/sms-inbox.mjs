#!/usr/bin/env node
/**
 * LOCAL DEVELOPMENT ONLY: an SMS inbox for the local Supabase stack (like Mailpit for email).
 *
 *   npm run sms:inbox      then open http://127.0.0.1:54330
 *
 * The local stack has no SMS provider. Its Send SMS hook (supabase/config.jsonc →
 * auth.hook.send_sms) posts each code that Supabase Auth generates to this port. This inbox
 * checks the hook's signature and shows the message on a local page, so any phone number
 * (your own included) can sign in locally without buying SMS credits. Nothing is actually
 * texted to anyone.
 *
 * Codes are kept in memory only. They are never written to disk or printed in the terminal,
 * and they disappear after 10 minutes or when the inbox stops. It listens on 127.0.0.1 only.
 *
 * The automated tests run their own SMS sink on the same port. Stop the inbox (Ctrl+C) before
 * `npm run test:integration` or `npm run test:e2e`.
 */
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PORT = 54330
const KEEP_MS = 10 * 60 * 1000
const MAX_MESSAGES = 30
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function readSupabaseEnv() {
  const path = resolve(root, 'supabase', '.env')
  if (!existsSync(path)) return {}
  const out = {}
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) out[m[1]] = m[2]
  }
  return out
}

const env = readSupabaseEnv()
const secret = env.POCKY_LOCAL_SMS_SINK_SECRET ?? ''
if (!secret) {
  console.error('POCKY_LOCAL_SMS_SINK_SECRET is missing from supabase/.env (see supabase/.env.example).')
  process.exit(1)
}
if (env.POCKY_LOCAL_SMS_SINK_ENABLED !== 'true') {
  console.warn(
    'Note: POCKY_LOCAL_SMS_SINK_ENABLED is not "true" in supabase/.env, so the local stack will not send codes here.',
  )
}

/** Standard Webhooks signature check (the format Supabase Auth hooks use). */
function verifySignature(headers, body) {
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

/** @type {{ phone: string; otp: string; receivedAt: number }[]} */
let messages = []

const prune = () => {
  const cutoff = Date.now() - KEEP_MS
  messages = messages.filter((m) => m.receivedAt >= cutoff).slice(-MAX_MESSAGES)
}

/** "+917012345678" → "+91 70•••••678": enough to recognise in the terminal, no code. */
const mask = (phone) => `${phone.slice(0, 5)}${'•'.repeat(Math.max(0, phone.length - 8))}${phone.slice(-3)}`

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pocky · local SMS inbox</title>
<style>
  body { margin: 0; font-family: Nunito, system-ui, sans-serif; background: #FFF6EC; color: #2B2118; }
  main { max-width: 560px; margin: 0 auto; padding: 24px 16px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .note { color: #7A6A5C; font-size: 14px; margin: 0 0 18px; }
  .card { background: #FFFDF8; border: 1px solid #F1E3D3; border-radius: 16px; padding: 14px 16px; margin-bottom: 10px; }
  .row { display: flex; justify-content: space-between; gap: 8px; font-size: 14px; color: #7A6A5C; }
  .code { font-size: 32px; font-weight: 900; letter-spacing: 6px; margin: 6px 0 2px; font-variant-numeric: tabular-nums; }
  .empty { text-align: center; color: #7A6A5C; padding: 32px 0; }
  .badge { display: inline-block; background: #FFC2D1; border-radius: 8px; padding: 1px 8px; font-weight: 800; color: #2B2118; }
</style>
</head>
<body>
<main>
  <h1>📱 Local SMS inbox</h1>
  <p class="note"><span class="badge">Local development only</span> These codes came from your local Supabase stack. No real SMS was sent.
  Codes stay in this inbox's memory for 10 minutes.</p>
  <div id="list"><p class="empty">Waiting for codes… Request one in Pocky at http://localhost:5173.</p></div>
</main>
<script>
  const list = document.getElementById('list');
  const ago = (ms) => { const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? s + ' s ago' : Math.floor(s / 60) + ' min ago'; };
  async function refresh() {
    try {
      const res = await fetch('/messages', { cache: 'no-store' });
      const items = await res.json();
      if (!items.length) return;
      list.replaceChildren(...items.map((m) => {
        const card = document.createElement('div'); card.className = 'card';
        const row = document.createElement('div'); row.className = 'row';
        const to = document.createElement('span'); to.textContent = 'To ' + m.phone;
        const when = document.createElement('span'); when.textContent = ago(m.receivedAt);
        row.append(to, when);
        const code = document.createElement('div'); code.className = 'code'; code.textContent = m.otp;
        const text = document.createElement('div'); text.className = 'row';
        text.textContent = 'Your Pocky code is ' + m.otp + '. It expires in 5 minutes.';
        card.append(row, code, text);
        return card;
      }));
    } catch { /* inbox stopped */ }
  }
  refresh(); setInterval(refresh, 2000);
</script>
</body>
</html>`

const server = createServer(async (req, res) => {
  // Only answer requests addressed to this machine by name/IP (blocks DNS-rebinding pages).
  const host = String(req.headers.host ?? '')
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}` && host !== `host.docker.internal:${PORT}`) {
    res.writeHead(403).end()
    return
  }

  if (req.method === 'POST' && req.url === '/send-sms') {
    const body = await readBody(req)
    if (!verifySignature(req.headers, body)) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad signature' }))
      return
    }
    let payload
    try {
      payload = JSON.parse(body)
    } catch {
      res.writeHead(400).end()
      return
    }
    const otp = payload?.sms?.otp
    // Phone changes go to the *new* number; sign-in codes to the account's number.
    const destination = payload?.sms?.phone || payload?.user?.phone_change || payload?.user?.new_phone || payload?.user?.phone
    if (typeof otp !== 'string' || typeof destination !== 'string' || !destination) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unexpected payload' }))
      return
    }
    const phone = `+${destination.replace(/\D/g, '')}`
    prune()
    messages.push({ phone, otp, receivedAt: Date.now() })
    console.log(`${new Date().toLocaleTimeString()}  code received for ${mask(phone)} → open http://127.0.0.1:${PORT}`)
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    return
  }

  if (req.method === 'GET' && req.url === '/messages') {
    prune()
    res
      .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify([...messages].reverse()))
    return
  }

  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
      })
      .end(PAGE)
    return
  }

  res.writeHead(404).end()
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${PORT} is already in use: another SMS inbox, or the automated tests' SMS sink, is running. Stop it and try again.`,
    )
  } else {
    console.error(err.message)
  }
  process.exit(1)
})

// Loopback only. Docker Desktop forwards host.docker.internal (used by the local stack) to it.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Pocky local SMS inbox: http://127.0.0.1:${PORT}`)
  console.log('Codes from the local Supabase stack appear there (never here). Ctrl+C to stop.')
})
