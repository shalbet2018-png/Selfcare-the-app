-- Selfcare backend, step 3: M-Pesa payments. Run after schema.sql and bookings.sql.
--
-- How to use: Supabase dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
-- Safe to run again after edits.
--
-- How paying works:
--   * When the business accepts an M-Pesa booking, the app asks the mpesa-pay server function to
--     send an M-Pesa prompt (STK push) to the client's phone. The client can also retry from the app.
--   * Safaricom reports the result to the mpesa-callback server function, which double-checks it
--     with Safaricom before marking the booking paid.
--   * Only those server functions write payment details. Nobody can mark a booking paid from the app.
--   * If a paid booking is cancelled, refund_due shows what to send back by hand: everything, less
--     the late cancellation fee if there was one. Businesses are paid by hand for now.

alter table public.bookings add column if not exists pay_status text not null default 'unpaid';
alter table public.bookings add column if not exists paid_amount integer not null default 0;
alter table public.bookings add column if not exists mpesa_receipt text;
alter table public.bookings add column if not exists pay_note text;
alter table public.bookings add column if not exists refund_due integer not null default 0;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_pay_status_valid') then
    alter table public.bookings add constraint bookings_pay_status_valid
      check (pay_status in ('unpaid', 'pending', 'paid', 'failed'));
  end if;
end;
$$;

-- Every prompt sent to a phone, and what Safaricom said about it.
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  checkout_request_id text unique,
  merchant_request_id text,
  phone text not null,
  amount integer not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  result_code text,
  result_desc text,
  receipt text,
  sandbox boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_booking_idx on public.payments (booking_id, created_at desc);

-- A cancelled booking that was paid: work out what to refund.
create or replace function private.booking_refund()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'cancelled' and new.pay_status = 'paid' then
    new.refund_due := greatest(0, new.paid_amount - new.cancel_fee);
  else
    new.refund_due := 0;
  end if;
  return new;
end;
$$;
drop trigger if exists booking_refund on public.bookings;
create trigger booking_refund before update of status, pay_status, paid_amount, cancel_fee on public.bookings
  for each row execute function private.booking_refund();

-- The server functions update bookings, which runs the trigger above.
grant usage on schema private to service_role;
grant execute on function private.booking_refund() to service_role;

-- Who may do what: payment rows are for admins to read; only server functions write anything.
revoke all on public.payments from anon, authenticated;
grant select on public.payments to authenticated;
grant select, insert, update, delete on public.payments to service_role;
alter table public.payments enable row level security;
drop policy if exists "admins see payments" on public.payments;
create policy "admins see payments" on public.payments for select to authenticated
  using (private.is_admin());
