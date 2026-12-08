/**
 * POST /functions/v1/record-expense-refund: records money back on an approved group expense.
 *
 * The body says how much came back, who got it and who it is for (see RecordRefundRequest in
 * ../_shared/record-refund.ts), never each person's part: this function works those out with the
 * expense splitting engine (splitRefund, through planRefund), then saves and posts the refund in one
 * database call (public.save_expense_refund, which only the server may call).
 *
 * Responses: 200 { id } · 4xx/5xx { error: { code, message } }.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleRecordRefund, type RefundApiResult } from '../_shared/record-refund.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (result: RefundApiResult) =>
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
    return json({ status: 400, body: { error: { code: '22023', message: 'Send the refund as JSON.' } } })
  }

  try {
    const result = await handleRecordRefund(body, {
      // The session is verified with the Auth server (not just decoded).
      async authenticate() {
        const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
        if (!token) return null
        const { data, error } = await admin.auth.getUser(token)
        return error || !data.user ? null : data.user.id
      },
      async loadExpense(groupId, expenseId) {
        const [group, members, expense, participants, refunded] = await Promise.all([
          admin.from('groups').select('status').eq('id', groupId).maybeSingle(),
          admin.from('group_members').select('id, user_id, status').eq('group_id', groupId).in('status', ['active', 'pending']),
          admin.from('expenses').select('status').eq('id', expenseId).eq('group_id', groupId).maybeSingle(),
          admin.from('expense_participants').select('member_id, share_paise').eq('expense_id', expenseId).eq('group_id', groupId).order('position'),
          admin.from('expense_refund_shares').select('member_id, amount_paise').eq('expense_id', expenseId).eq('group_id', groupId),
        ])
        for (const r of [group, members, expense, participants, refunded]) if (r.error) throw r.error
        if (!group.data) return null
        return {
          groupStatus: group.data.status as 'active' | 'archived',
          members: (members.data ?? []).map((m) => ({ id: m.id as string, userId: m.user_id as string | null, status: m.status as 'active' | 'pending' })),
          expense: expense.data
            ? {
                status: expense.data.status as 'approved' | 'pending',
                participants: (participants.data ?? []).map((p) => ({ memberId: p.member_id as string, sharePaise: Number(p.share_paise) })),
                refunded: (refunded.data ?? []).map((r) => ({ memberId: r.member_id as string, amountPaise: Number(r.amount_paise) })),
              }
            : null,
        }
      },
      async save(args) {
        const { data, error } = await admin.rpc('save_expense_refund', args)
        if (error) return { ok: false, code: error.code ?? null, message: error.message }
        return { ok: true, id: data as string }
      },
    })
    return json(result)
  } catch (err) {
    console.error('record-expense-refund failed', err)
    return json({ status: 500, body: { error: { code: 'internal', message: "We couldn't record the refund. Please try again." } } })
  }
})
