import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { Icon } from '@/components/icon';
import { LoadingView, NotFoundView } from '@/components/not-found';
import { Screen } from '@/components/screen';
import { SignInPrompt } from '@/components/sign-in-prompt';
import { StatusTag } from '@/components/status';
import { Back, Btn, Glass, Lines, T } from '@/components/ui';
import { isActive, mpesaPay, PAY_LABEL, STATUS_LABEL, stepsFor, useMyBookings, whenText } from '@/lib/bookings';
import { ARRIVED_CANCEL_FEE, money, PAYMENT_METHODS, SERVICE_FEE_LABEL } from '@/lib/config';
import { useConfirm, useToast } from '@/lib/feedback';
import { useLayout } from '@/lib/layout';
import { friendly } from '@/lib/supabase';
import { C, veil } from '@/lib/theme';

export default function BookingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookings = useMyBookings();
  const toast = useToast();
  const confirmAsync = useConfirm();
  const { wide } = useLayout();
  const [paying, setPaying] = useState(false);
  if (bookings.needsSignIn) {
    return <SignInPrompt next={`/booking/${id}`} title="Your booking" theme="spa" body="Sign in with your email to see this booking." />;
  }
  if (bookings.loading) return <LoadingView />;
  const b = bookings.list.find((x) => x.id === id);
  if (!b) return <NotFoundView />;

  const steps = stepsFor(b);
  const at = steps.indexOf(b.status);
  const active = isActive(b.status);
  const lateCancel = b.status === 'arrived';
  const cancelled = b.status === 'cancelled';
  const declined = cancelled && b.cancelledBy === 'provider';

  const cancel = async () => {
    const fee = lateCancel ? ARRIVED_CANCEL_FEE : 0;
    const refund = b.payStatus === 'paid' ? ` What you paid comes back to your M-Pesa${fee ? ', less the fee' : ''}.` : '';
    const ok = await confirmAsync('Cancel booking?', (fee ? `Your provider has arrived, so cancelling costs ${money(fee)}.` : 'This is free until your provider arrives.') + refund, 'Cancel booking');
    if (!ok) return;
    try {
      await bookings.cancel(b, fee);
      toast('Booking cancelled');
    } catch (e) {
      toast(friendly(e));
    }
  };

  const payLive = bookings.live && b.pay === 'mpesa';
  const canPay = payLive && !cancelled && b.status !== 'requested' && (b.payStatus === 'unpaid' || b.payStatus === 'failed');
  const pay = async (check: boolean) => {
    setPaying(true);
    try {
      const r = await mpesaPay(b.id, check);
      if (check) toast(r.payStatus === 'paid' ? 'Payment received' : r.payStatus === 'pending' ? 'Not paid yet. Enter your PIN on the M-Pesa prompt.' : r.note || 'Payment did not go through');
      else toast('Check your phone for the M-Pesa prompt');
      await bookings.reload();
    } catch (e) {
      toast(friendly(e));
    } finally {
      setPaying(false);
    }
  };
  const payText = !payLive ? `Paying with ${PAYMENT_METHODS.find((m) => m.id === b.pay)?.label}`
    : cancelled ? (b.refundDue ? `${money(b.refundDue)} will be refunded to your M-Pesa.` : b.payStatus === 'paid' ? 'Paid by M-Pesa.' : 'Nothing was charged.')
    : b.status === 'requested' ? `You pay by M-Pesa once ${b.providerName} accepts.`
    : b.payStatus === 'paid' ? `Paid ${money(b.paidAmount ?? b.total)} by M-Pesa${b.receipt ? ` · receipt ${b.receipt}` : ''}`
    : b.payStatus === 'pending' ? 'Check your phone: enter your M-Pesa PIN on the prompt to pay.'
    : b.payStatus === 'failed' ? `${PAY_LABEL.failed}${b.payNote ? `: ${b.payNote}` : '.'}`
    : `${PAY_LABEL.unpaid}.`;

  return (
    <Screen theme="spa">
      <Back href="/bookings" label="Bookings" />
      <View style={{ gap: 4 }}>
        <T v="h1">{b.serviceName}</T>
        <T muted>{b.providerName} · {whenText(b)}</T>
      </View>

      <View style={{ flexDirection: wide ? 'row' : 'column', gap: 22, alignItems: 'flex-start' }}>
        <View style={{ flex: wide ? 1 : undefined, alignSelf: 'stretch', gap: 18 }}>
          {b.mode === 'home' && !cancelled && (
            <Glass style={{ minHeight: 200, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16 }}>
              <Icon name="pin" size={28} color={C.muted} />
              <T v="small" muted style={{ textAlign: 'center' }}>Live map: your provider’s route to {b.address || 'you'}</T>
            </Glass>
          )}
          {cancelled ? (
            <View style={{ gap: 8 }}>
              <StatusTag status="cancelled" />
              {declined ? <T muted>{b.providerName} could not take this booking. {b.payStatus === 'paid' ? 'What you paid is refunded to your M-Pesa.' : 'You have not been charged.'}</T> : null}
            </View>
          ) : (
            <View accessibilityLabel={`Progress: ${STATUS_LABEL[b.status]}`}>
              {steps.map((s, i) => {
                const done = i < at;
                const now = i === at;
                return (
                  <View key={s} style={{ flexDirection: 'row', gap: 14, minHeight: 40 }}>
                    <View style={{ alignItems: 'center', width: 16 }}>
                      <View style={{
                        width: 14, height: 14, borderRadius: 7, marginTop: 4, borderWidth: 2,
                        borderColor: done || now ? C.gold : veil(0.28), backgroundColor: done ? C.gold : C.pearl,
                      }} />
                      {i < steps.length - 1 && <View style={{ flex: 1, width: 2, backgroundColor: done ? C.gold : veil(0.14), marginTop: 2 }} />}
                    </View>
                    <T v={now ? 'strong' : 'body'} muted={!done && !now}>{STATUS_LABEL[s]}</T>
                  </View>
                );
              })}
            </View>
          )}
          {active && bookings.live && b.status === 'requested' ? (
            <T v="small" muted>{b.providerName} has been sent your request. This page updates as soon as they reply.</T>
          ) : null}
          {active && bookings.demoAdvance ? (
            <View style={{ borderWidth: 1, borderStyle: 'dashed', borderColor: veil(0.28), borderRadius: 16, padding: 14, gap: 10 }}>
              <T v="small" muted>Demo control: in the live app, the provider’s actions move this along.</T>
              <Btn small kind="ghost" label="Next status" onPress={() => bookings.demoAdvance?.(b)} />
            </View>
          ) : null}
        </View>

        <Glass style={{ width: wide ? 360 : undefined, alignSelf: wide ? 'flex-start' : 'stretch', padding: 22, gap: 12 }}>
          <Lines rows={[
            { label: 'Service', value: money(b.price) },
            ...(b.travel ? [{ label: 'Travel fee', value: money(b.travel) }] : []),
            { label: SERVICE_FEE_LABEL, value: money(b.fee) },
            ...(b.cancelFee ? [{ label: 'Inconvenience fee', value: money(b.cancelFee) }] : []),
            { label: cancelled ? (bookings.live ? 'Cancellation fee' : 'Charged') : 'Total', value: money(cancelled ? b.cancelFee ?? 0 : b.total), total: true },
          ]} />
          <T v="small" muted>{payText}</T>
          {canPay ? <Btn block label={paying ? 'Sending…' : 'Pay with M-Pesa'} disabled={paying} onPress={() => pay(false)} /> : null}
          {payLive && !cancelled && b.payStatus === 'pending'
            ? <Btn block kind="outline" label={paying ? 'Checking…' : 'I have paid: check'} disabled={paying} onPress={() => pay(true)} /> : null}
          {active && (
            <>
              <Btn block kind="outline" label="Cancel booking" onPress={cancel} />
              <T v="small" muted>{lateCancel ? `Your provider has arrived, so cancelling now costs ${money(ARRIVED_CANCEL_FEE)}.` : 'Free to cancel until your provider arrives.'}</T>
            </>
          )}
          {b.status === 'done' && <Btn block label="Book again" href={{ pathname: '/provider/[id]', params: { id: b.providerId } }} />}
        </Glass>
      </View>
    </Screen>
  );
}
