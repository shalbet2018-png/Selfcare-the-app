// Safaricom calls this when a client finishes (or cancels) an M-Pesa prompt.
// Anyone on the internet can reach this address, so a "paid" report is only believed after asking
// Safaricom directly about that same prompt. Always answers "accepted" so Safaricom does not retry.
import { mpesaConfig, serverClient, settle, stkQuery } from '../_shared/mpesa.ts';

const ACCEPTED = () => new Response(JSON.stringify({ ResultCode: 0, ResultDesc: 'Accepted' }), {
  headers: { 'Content-Type': 'application/json' },
});

type Item = { Name: string; Value?: string | number };

Deno.serve(async (req) => {
  if (req.method !== 'POST') return ACCEPTED();
  const body = await req.json().catch(() => null);
  const cb = body?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) return ACCEPTED();

  const db = serverClient();
  const { data: p } = await db.from('payments').select('id, booking_id, amount, status')
    .eq('checkout_request_id', String(cb.CheckoutRequestID)).maybeSingle();
  if (!p || p.status !== 'pending') return ACCEPTED();

  const code = String(cb.ResultCode);
  const desc = String(cb.ResultDesc ?? '');
  if (code !== '0') {
    await settle(db, p, code, desc, null);
    return ACCEPTED();
  }

  const items: Item[] = cb.CallbackMetadata?.Item ?? [];
  const value = (name: string) => items.find((i) => i.Name === name)?.Value;
  if (Number(value('Amount')) !== p.amount) return ACCEPTED();

  // Confirm with Safaricom before believing it.
  const c = mpesaConfig();
  const confirmed = c.ready ? await stkQuery(c, String(cb.CheckoutRequestID)).catch(() => null) : null;
  if (confirmed?.code === '0') {
    const receipt = value('MpesaReceiptNumber');
    await settle(db, p, '0', desc, receipt != null ? String(receipt) : null);
  }
  return ACCEPTED();
});
