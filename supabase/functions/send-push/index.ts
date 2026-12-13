/**
 * POST /functions/v1/send-push: delivers pending push notifications (Phase 12).
 *
 * Called by the database only (private.dispatch_push, through pg_net, right after a notification
 * is recorded, and every 5 minutes for anything still pending), with the project's service role key
 * as the bearer token: anyone else is refused. The body is { ids?: uuid[] } (none: whatever is
 * pending). The work is in ../_shared/push.ts.
 *
 * Needs the secret FIREBASE_SERVICE_ACCOUNT (the Firebase project's service account JSON:
 * `npx supabase secrets set FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)"`). Without it,
 * notifications are marked skipped and stay in the app's list.
 *
 * Responses: 200 { claimed, sent, failed, skipped, retry, configured } · 401 · 400 · 500.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleSendPush, parseSendPushBody, sameSecret, type PushOutcome, type PushTarget } from '../_shared/push.ts'

const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: { code: 'method_not_allowed', message: 'Use POST.' } })
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!bearer || !sameSecret(bearer, serviceKey)) return json(401, { error: { code: 'unauthorized', message: 'Only the database sends push notifications.' } })

  const ids = parseSendPushBody(await req.json().catch(() => null))
  if (ids === 'invalid') return json(400, { error: { code: 'invalid_request', message: 'Send { ids: [up to 500 notification ids] }.' } })

  try {
    const result = await handleSendPush(ids, {
      claim: async (wanted) => {
        const { data, error } = await admin.rpc('claim_push_notifications', { p_ids: wanted, p_limit: 100 })
        if (error) throw error
        return (data ?? []) as PushTarget[]
      },
      finish: async (results: { id: string; status: PushOutcome }[], deadTokens: string[]) => {
        const { error } = await admin.rpc('finish_push_notifications', { p_results: results, p_dead_tokens: deadTokens })
        if (error) throw error
      },
      serviceAccount: Deno.env.get('FIREBASE_SERVICE_ACCOUNT') ?? null,
      fetch,
    })
    return json(200, result)
  } catch (e) {
    console.error('send-push failed', e)
    return json(500, { error: { code: 'server_error', message: 'Push notifications could not be sent just now.' } })
  }
})
