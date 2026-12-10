/**
 * POST /functions/v1/create-group-expense: adds an expense to a group, or corrects one (Phase 8).
 *
 * The body is the expense as entered (see CreateExpenseRequest in ../_shared/create-expense.ts),
 * never the shares: this function works those out with the same expense splitting engine the app
 * uses for its preview (../_shared/expense-engine.ts), then saves everything in one database call
 * (public.save_group_expense, which only the server may call).
 *
 * A body with expenseId, baseVersion and changeNote corrects that expense instead: a new version of it
 * (public.revise_group_expense), which everyone in it answers afresh.
 *
 * Responses: 200 { id } (a correction: { id, version, status }) · 4xx/5xx { error: { code, message, issues? } }.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleCreateExpense, type ApiResult } from '../_shared/create-expense.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (result: ApiResult) =>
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
    return json({ status: 400, body: { error: { code: '22023', message: 'Send the expense as JSON.' } } })
  }

  try {
    const result = await handleCreateExpense(body, {
      // The session is verified with the Auth server (not just decoded): signed-out or expired
      // sessions are refused.
      async authenticate() {
        const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
        if (!token) return null
        const { data, error } = await admin.auth.getUser(token)
        return error || !data.user ? null : data.user.id
      },
      async loadGroup(groupId) {
        const [group, members] = await Promise.all([
          admin.from('groups').select('status').eq('id', groupId).maybeSingle(),
          admin.from('group_members').select('id, user_id, status').eq('group_id', groupId).in('status', ['active', 'pending']),
        ])
        if (group.error) throw group.error
        if (members.error) throw members.error
        if (!group.data) return null
        return {
          status: group.data.status as 'active' | 'archived',
          members: members.data.map((m) => ({ id: m.id as string, userId: m.user_id as string | null, status: m.status as 'active' | 'pending' })),
        }
      },
      async save(args) {
        const { data, error } = await admin.rpc('save_group_expense', args)
        if (error) return { ok: false, code: error.code ?? null, message: error.message }
        return { ok: true, id: data as string }
      },
      async revise(args) {
        const { data, error } = await admin.rpc('revise_group_expense', args)
        if (error) return { ok: false, code: error.code ?? null, message: error.message }
        const result = data as { id: string; version: number; status: string }
        return { ok: true, id: result.id, version: result.version, status: result.status }
      },
    })
    return json(result)
  } catch (err) {
    console.error('create-group-expense failed', err)
    return json({ status: 500, body: { error: { code: 'internal', message: "We couldn't save the expense. Please try again." } } })
  }
})
