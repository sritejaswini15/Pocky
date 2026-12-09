/**
 * POST /functions/v1/split-receipt: saves a confirmed receipt, split item by item, as a group expense.
 *
 * The body says who had which item and how fees are divided (see SplitReceiptRequest in
 * ../_shared/split-receipt.ts), never an amount: this function reads the receipt as stored and
 * divides it with the same bill splitter the app uses for its preview (../_shared/bill-split.ts),
 * then saves everything in one database call (public.save_receipt_split, which only the server may
 * call).
 *
 * Responses: 200 { id } · 4xx/5xx { error: { code, message, issues? } }.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { handleSplitReceipt, type SplitApiResult } from '../_shared/split-receipt.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (result: SplitApiResult) =>
  new Response(JSON.stringify(result.body), { status: result.status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

const number = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ status: 405, body: { error: { code: '22023', message: 'Use POST.' } } })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return json({ status: 400, body: { error: { code: '22023', message: 'Send the split as JSON.' } } })
  }

  try {
    const result = await handleSplitReceipt(body, {
      // The session is verified with the Auth server (not just decoded): signed-out or expired
      // sessions are refused.
      async authenticate() {
        const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
        if (!token) return null
        const { data, error } = await admin.auth.getUser(token)
        return error || !data.user ? null : data.user.id
      },
      async loadReceipt(receiptId) {
        const [receipt, items, charges] = await Promise.all([
          admin.from('receipts').select('user_id, status, currency, total_minor, round_off_minor').eq('id', receiptId).maybeSingle(),
          admin.from('receipt_items').select('id, position, name, quantity, line_total_minor').eq('receipt_id', receiptId),
          admin.from('receipt_charges').select('id, position, kind, label, amount_minor, included').eq('receipt_id', receiptId),
        ])
        if (receipt.error) throw receipt.error
        if (items.error) throw items.error
        if (charges.error) throw charges.error
        if (!receipt.data) return null
        return {
          userId: receipt.data.user_id as string,
          status: receipt.data.status as 'review' | 'confirmed',
          currency: receipt.data.currency as string | null,
          totalMinor: number(receipt.data.total_minor),
          roundOffMinor: number(receipt.data.round_off_minor),
          items: items.data.map((i) => ({
            id: i.id as string,
            position: i.position as number,
            name: i.name as string,
            quantity: number(i.quantity),
            lineTotalMinor: number(i.line_total_minor),
          })),
          charges: charges.data.map((c) => ({
            id: c.id as string,
            position: c.position as number,
            kind: c.kind,
            label: c.label as string,
            amountMinor: number(c.amount_minor),
            included: c.included as boolean,
          })),
        }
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
        const { data, error } = await admin.rpc('save_receipt_split', args)
        if (error) return { ok: false, code: error.code ?? null, message: error.message }
        return { ok: true, id: data as string }
      },
    })
    return json(result)
  } catch (err) {
    console.error('split-receipt failed', err)
    return json({ status: 500, body: { error: { code: 'internal', message: "We couldn't save the expense. Please try again." } } })
  }
})
