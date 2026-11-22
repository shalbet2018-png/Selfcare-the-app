// Talking to Safaricom's Daraja API (M-Pesa), shared by mpesa-pay and mpesa-callback.
//
// Settings (Supabase dashboard -> Edge Functions -> Secrets):
//   MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET  from the app on developer.safaricom.co.ke (required)
//   MPESA_ENV          'sandbox' (default) or 'production'
//   MPESA_SHORTCODE    Paybill or store number. Sandbox default: Safaricom's test Paybill 174379
//   MPESA_PASSKEY      Lipa na M-Pesa Online passkey. Sandbox default: Safaricom's published test passkey
//   MPESA_TILL         Till number, only when paying into a Till (Buy Goods) instead of a Paybill
// In the sandbox every prompt asks for KES 1, whatever the booking costs, so testing costs nothing real.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const SANDBOX_SHORTCODE = '174379';
const SANDBOX_PASSKEY = 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

/** A database client with the project's secret key (bypasses row rules). */
export function serverClient(): SupabaseClient {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  const key = keys ? (JSON.parse(keys).default as string) : Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  return createClient(Deno.env.get('SUPABASE_URL')!, key, { auth: { persistSession: false } });
}

export function mpesaConfig() {
  const sandbox = (Deno.env.get('MPESA_ENV') ?? 'sandbox') !== 'production';
  const shortcode = Deno.env.get('MPESA_SHORTCODE') ?? (sandbox ? SANDBOX_SHORTCODE : '');
  const passkey = Deno.env.get('MPESA_PASSKEY') ?? (sandbox ? SANDBOX_PASSKEY : '');
  const till = Deno.env.get('MPESA_TILL') ?? '';
  return {
    sandbox,
    base: sandbox ? 'https://sandbox.safaricom.co.ke' : 'https://api.safaricom.co.ke',
    key: Deno.env.get('MPESA_CONSUMER_KEY') ?? '',
    secret: Deno.env.get('MPESA_CONSUMER_SECRET') ?? '',
    shortcode,
    passkey,
    type: till ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    partyB: till || shortcode,
    ready: !!(Deno.env.get('MPESA_CONSUMER_KEY') && Deno.env.get('MPESA_CONSUMER_SECRET') && shortcode && passkey),
  };
}
type Config = ReturnType<typeof mpesaConfig>;

/** 07XX…, 01XX…, +2547XX… or 7XX… to 2547XX… / 2541XX…; null if it isn't a Kenyan mobile number. */
export function mpesaPhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('0')) d = `254${d.slice(1)}`;
  else if (d.length === 9) d = `254${d}`;
  return /^254[17]\d{8}$/.test(d) ? d : null;
}

/** Nairobi time as YYYYMMDDHHmmss, which Daraja uses for the password. */
function timestamp() {
  const t = new Date(Date.now() + 3 * 3600_000).toISOString();
  return t.slice(0, 19).replace(/\D/g, '');
}

function password(c: Config, ts: string) {
  return btoa(`${c.shortcode}${c.passkey}${ts}`);
}

async function accessToken(c: Config): Promise<string> {
  const res = await fetch(`${c.base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${btoa(`${c.key}:${c.secret}`)}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`M-Pesa sign-in failed (${res.status}). Check MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET.`);
  return body.access_token as string;
}

export type StkSent = { checkoutRequestId: string; merchantRequestId: string };

/** Sends the payment prompt to a phone. */
export async function stkPush(c: Config, phone: string, amount: number, reference: string, callbackUrl: string): Promise<StkSent> {
  const ts = timestamp();
  const res = await fetch(`${c.base}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken(c)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: c.shortcode, Password: password(c, ts), Timestamp: ts,
      TransactionType: c.type, Amount: amount, PartyA: phone, PartyB: c.partyB, PhoneNumber: phone,
      CallBackURL: callbackUrl, AccountReference: reference.slice(0, 12), TransactionDesc: 'Selfcare',
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ResponseCode !== '0') {
    throw new Error(body.errorMessage || body.ResponseDescription || `M-Pesa did not accept the request (${res.status}).`);
  }
  return { checkoutRequestId: body.CheckoutRequestID, merchantRequestId: body.MerchantRequestID };
}

/** Asks Safaricom how a prompt ended. null while the client still has the prompt open. */
export async function stkQuery(c: Config, checkoutRequestId: string): Promise<{ code: string; desc: string } | null> {
  const ts = timestamp();
  const res = await fetch(`${c.base}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken(c)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: c.shortcode, Password: password(c, ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId }),
  });
  const body = await res.json().catch(() => ({}));
  if (body.ResultCode != null) return { code: String(body.ResultCode), desc: String(body.ResultDesc ?? '') };
  return null; // e.g. "The transaction is being processed"
}

/** Plain words for the usual M-Pesa results. */
export function resultText(code: string, desc: string) {
  switch (code) {
    case '1032': return 'The M-Pesa prompt was cancelled.';
    case '1037': return 'The M-Pesa prompt timed out before the PIN was entered.';
    case '1': return 'There was not enough money in M-Pesa.';
    case '2001': return 'The M-Pesa PIN was wrong.';
    default: return desc || 'M-Pesa could not complete the payment.';
  }
}

type PaymentRow = { id: string; booking_id: string; amount: number; status: string };

/** Records how a prompt ended, on the payment and on its booking. */
export async function settle(db: SupabaseClient, p: PaymentRow, code: string, desc: string, receipt: string | null) {
  const paid = code === '0';
  await db.from('payments').update({
    status: paid ? 'paid' : 'failed', result_code: code, result_desc: desc, receipt, updated_at: new Date().toISOString(),
  }).eq('id', p.id).eq('status', 'pending');

  if (paid) {
    await db.from('bookings').update({ pay_status: 'paid', paid_amount: p.amount, mpesa_receipt: receipt, pay_note: null })
      .eq('id', p.booking_id);
  } else {
    // An older prompt failing must not undo a newer one that worked or is still open.
    const { data: latest } = await db.from('payments').select('id').eq('booking_id', p.booking_id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (latest?.id === p.id) {
      await db.from('bookings').update({ pay_status: 'failed', pay_note: resultText(code, desc) })
        .eq('id', p.booking_id).neq('pay_status', 'paid');
    }
  }
}
