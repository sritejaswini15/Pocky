/**
 * POST /functions/v1/finalize-settlement-round: finalizes a group's expenses into a settlement round.
 *
 * The body names the group and the snapshot the app showed (its latest journal entry), and whether
 * to settle up now or carry the balances forward (see FinalizeRoundRequest in
 * ../_shared/finalize-round.ts), never the plan: this function reads every balance and works the plan
 * out with the debt simplification, then saves the round in one database call
 * (public.save_settlement_round, which only the server may call).
 *
 * Responses: 200 { id } · 4xx/5xx { error: { code, message } }.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleFinalizeRound, readSnapshot, type RoundApiResult } from '../_shared/finalize-round.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (result: RoundApiResult) =>
  new Response(JSON.stringify(result.body), { status: result.status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ status: 405, body: { error: { code: '22023', message: 'Use POST.' } } })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ status: 400, body: { error: { code: '22023', message: 'Send the request as JSON.' } } })
  }

  try {
    const result = await handleFinalizeRound(body, {
      // The session is verified with the Auth server (not just decoded).
      async authenticate() {
        const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
        if (!token) return null
        const { data, error } = await admin.auth.getUser(token)
        return error || !data.user ? null : data.user.id
      },
      async loadSnapshot(groupId, userId, requestId) {
        const { data, error } = await admin.rpc('get_settlement_snapshot', { p_group_id: groupId, p_user_id: userId, p_request_id: requestId })
        if (error) throw error
        return readSnapshot(data)
      },
      async save(args) {
        const { data, error } = await admin.rpc('save_settlement_round', args)
        if (error) return { ok: false, code: error.code ?? null, message: error.message }
        return { ok: true, id: data as string }
      },
    })
    return json(result)
  } catch (err) {
    console.error('finalize-settlement-round failed', err)
    return json({ status: 500, body: { error: { code: 'internal', message: "We couldn't finalize the group's expenses. Please try again." } } })
  }
})
