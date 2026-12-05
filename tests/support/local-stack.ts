/** TEST-ONLY: connection details of the local Supabase stack started with `npm run db:start`. */
import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export type LocalStack = {
  apiUrl: string
  publishableKey: string
  secretKey: string
  dbUrl: string
  sinkSecret: string
}

export function readDotEnv(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m?.[1]) out[m[1]] = m[2] ?? ''
  }
  return out
}

let cached: LocalStack | null = null

/** supabase/.env, which the Supabase CLI reads to configure the local stack. */
export function readSupabaseEnv(projectRoot = resolve(import.meta.dirname, '..', '..')): Record<string, string> {
  return readDotEnv(resolve(projectRoot, 'supabase', '.env'))
}

export function readLocalStack(projectRoot = resolve(import.meta.dirname, '..', '..')): LocalStack {
  if (cached) return cached
  let raw: string
  try {
    raw = execSync('npx supabase status -o json', { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    throw new Error('The local Supabase stack is not running. Start it with `npm run db:start`.')
  }
  const status = JSON.parse(raw.slice(raw.indexOf('{'))) as Record<string, string>
  const env = readSupabaseEnv(projectRoot)
  const stack = {
    apiUrl: status.API_URL ?? '',
    publishableKey: status.PUBLISHABLE_KEY || status.ANON_KEY || '',
    secretKey: status.SECRET_KEY || status.SERVICE_ROLE_KEY || '',
    dbUrl: status.DB_URL ?? '',
    sinkSecret: env.POCKY_LOCAL_SMS_SINK_SECRET ?? '',
  }
  for (const [k, v] of Object.entries(stack)) {
    if (!v) throw new Error(`Local stack detail "${k}" is missing (is the stack running? is supabase/.env filled in?)`)
  }
  cached = stack
  return stack
}

/** A random Indian mobile number in E.164. Codes only ever go to the local in-memory sink. */
export function randomIndianMobile(): string {
  return `+9170${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`
}
