import type { PublicConfig } from './env'
import { describeAuthError } from './authErrors'

/** True only in `npm run dev` (never in a production build) against a Supabase stack on this machine. */
export function isLocalDevelopment(config: Pick<PublicConfig, 'supabaseUrl'>, dev: boolean = import.meta.env.DEV): boolean {
  if (!dev) return false
  try {
    const { hostname } = new URL(config.supabaseUrl)
    return hostname === '127.0.0.1' || hostname === 'localhost'
  } catch {
    return false
  }
}

/**
 * The local Supabase stack has no SMS provider, so codes only go out through the local SMS inbox
 * (or to the fixed test numbers). In development, say that plainly instead of a vague failure.
 */
export const LOCAL_SMS_HELP =
  'Local development: this Supabase stack has no SMS provider. Run "npm run sms:inbox" and read the code at http://127.0.0.1:54330, or use a local test number from the README.'

/** User-facing message for a failed "send code" request, with the local-development hint when it applies. */
export function sendCodeErrorMessage(error: unknown, config: Pick<PublicConfig, 'supabaseUrl'>): {
  message: string
  retryAfterSeconds?: number
} {
  const friendly = describeAuthError(error, 'phone')
  const message =
    friendly.kind === 'sms-failed' && isLocalDevelopment(config) ? `${friendly.message} ${LOCAL_SMS_HELP}` : friendly.message
  return { message, retryAfterSeconds: friendly.retryAfterSeconds }
}
