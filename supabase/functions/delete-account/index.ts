/**
 * POST /functions/v1/delete-account: deletes the signed-in person's account (Phase 12).
 *
 * The body is { confirm: "DELETE" }. Refused while they're still in a group (409, with the groups);
 * otherwise their receipt photos are removed and the account deleted. See
 * ../_shared/delete-account.ts for the steps.
 *
 * Responses: 200 { deleted, photos_removed } · 4xx/5xx { error: { code, message, groups? } }.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleDeleteAccount, listAll, type BlockingGroup } from '../_shared/delete-account.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// The session is verified with the Auth server (not just decoded): signed-out or expired sessions
// are refused.
async function authenticate(req: Request): Promise<string | null> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await admin.auth.getUser(token)
  return error || !data.user ? null : data.user.id
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json(405, { error: { code: 'method_not_allowed', message: 'Use POST.' } })
  try {
    const userId = await authenticate(req)
    const body = await req.json().catch(() => null)
    const result = await handleDeleteAccount(userId, body, {
      blockers: async (id) => {
        const { data, error } = await admin.rpc('account_deletion_blockers_for', { p_user: id })
        if (error) throw error
        return ((data as { groups?: BlockingGroup[] } | null)?.groups ?? []) as BlockingGroup[]
      },
      listPhotos: (id) =>
        listAll(async (prefix, offset) => {
          const { data, error } = await admin.storage.from('receipts').list(prefix, { limit: 1000, offset })
          if (error) throw error
          return (data ?? []).map((e) => ({ name: e.name, id: e.id ?? null }))
        }, id),
      removePhotos: async (paths) => {
        const { error } = await admin.storage.from('receipts').remove(paths)
        if (error) throw error
      },
      deleteUser: async (id) => {
        const { error } = await admin.auth.admin.deleteUser(id)
        if (error) throw error
      },
    })
    return json(result.status, result.body)
  } catch (e) {
    console.error('delete-account failed', e)
    return json(500, { error: { code: 'server_error', message: 'Your account couldn’t be deleted just now. Please try again.' } })
  }
})
