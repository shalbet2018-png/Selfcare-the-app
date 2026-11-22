// Sends the M-Pesa payment prompt for a booking to the client's phone, or checks how the last one ended.
// Called from the app with the person's own sign-in token, by the business when it accepts the
// booking, or by the client to pay or retry. Body: { booking: "<id>", check?: true }.
import { CORS, mpesaConfig, mpesaPhone, reply, serverClient, settle, stkPush, stkQuery } from '../_shared/mpesa.ts';

const PAYABLE = ['confirmed', 'on-the-way', 'arrived', 'done'];
const RESEND_AFTER_MS = 90_000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return reply(401, { error: 'Sign in first.' });
  const db = serverClient();
  const { data: who, error: whoError } = await db.auth.getUser(token);
  if (whoError || !who.user) return reply(401, { error: 'Sign in again, then try once more.' });
  const uid = who.user.id;

  const input = await req.json().catch(() => ({}));
  const bookingId = typeof input.booking === 'string' ? input.booking : '';
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) return reply(400, { error: 'Which booking?' });

  const { data: b } = await db.from('bookings')
    .select('id, client_id, provider_id, status, pay_method, pay_status, total, booking_contacts(client_phone), providers(owner_id)')
    .eq('id', bookingId).maybeSingle();
  const contact = Array.isArray(b?.booking_contacts) ? b?.booking_contacts[0] : b?.booking_contacts;
  const provider = Array.isArray(b?.providers) ? b?.providers[0] : b?.providers;
  if (!b || (b.client_id !== uid && provider?.owner_id !== uid)) return reply(404, { error: 'Booking not found.' });

  const c = mpesaConfig();
  if (!c.ready) return reply(503, { error: 'M-Pesa is not set up yet.' });

  const { data: last } = await db.from('payments').select('id, booking_id, amount, status, checkout_request_id, created_at')
    .eq('booking_id', b.id).order('created_at', { ascending: false }).limit(1).maybeSingle();

  // How did the last prompt end? (Used when Safaricom's own report is slow to arrive.)
  if (input.check) {
    if (last?.status === 'pending' && last.checkout_request_id) {
      const result = await stkQuery(c, last.checkout_request_id).catch(() => null);
      if (result) await settle(db, last, result.code, result.desc, null);
    }
    const { data: now } = await db.from('bookings').select('pay_status, pay_note').eq('id', b.id).single();
    return reply(200, { payStatus: now?.pay_status, note: now?.pay_note });
  }

  if (b.pay_method !== 'mpesa') return reply(409, { error: 'This booking is not paid with M-Pesa.' });
  if (b.pay_status === 'paid') return reply(409, { error: 'This booking is already paid.' });
  if (!PAYABLE.includes(b.status)) {
    return reply(409, { error: b.status === 'requested' ? 'Payment is taken once the business accepts.' : 'This booking was cancelled.' });
  }
  if (last?.status === 'pending' && Date.now() - new Date(last.created_at).getTime() < RESEND_AFTER_MS) {
    return reply(409, { error: 'An M-Pesa prompt was just sent. Check the phone, or try again in a minute.' });
  }
  const phone = mpesaPhone(contact?.client_phone ?? '');
  if (!phone) return reply(400, { error: 'The phone number on this booking is not an M-Pesa number.' });

  const amount = c.sandbox ? 1 : b.total;
  let sent;
  try {
    sent = await stkPush(c, phone, amount, `SC${b.id.slice(0, 8).toUpperCase()}`, `${Deno.env.get('SUPABASE_URL')}/functions/v1/mpesa-callback`);
  } catch (e) {
    await db.from('bookings').update({ pay_status: 'failed', pay_note: 'The M-Pesa prompt could not be sent.' }).eq('id', b.id).neq('pay_status', 'paid');
    return reply(502, { error: e instanceof Error ? e.message : 'The M-Pesa prompt could not be sent.' });
  }

  const { error: saveError } = await db.from('payments').insert({
    booking_id: b.id, checkout_request_id: sent.checkoutRequestId, merchant_request_id: sent.merchantRequestId,
    phone, amount, sandbox: c.sandbox,
  });
  if (saveError) return reply(500, { error: 'The prompt was sent but could not be saved. Contact support before paying again.' });
  await db.from('bookings').update({ pay_status: 'pending', pay_note: null }).eq('id', b.id);
  return reply(200, { sent: true, sandbox: c.sandbox });
});
