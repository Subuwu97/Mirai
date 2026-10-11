// Text messages for verification codes. Providers: Twilio, a generic webhook (any SMS gateway,
// e.g. an Android phone running an SMS-gateway app), or "log" for testing.
import { config } from './config.js';

export const smsEnabled = () => ['twilio', 'webhook', 'log'].includes(config.smsProvider);

/** Normalizes user input to E.164 (+15551234567). Returns null if it doesn't look like a phone number. */
export function normalizePhone(input) {
  let s = String(input || '').replace(/[\s().-]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!s.startsWith('+')) s = config.smsDefaultCountry + s.replace(/^0+/, '');
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : null;
}

export function maskPhone(p) {
  if (!p) return '';
  return `${p.slice(0, p.length - 10 > 0 ? p.length - 10 : 2)} ••• ••• ${p.slice(-4, -2)} ${p.slice(-2)}`.replace(/\s+/g, ' ');
}

export async function sendSms(to, body) {
  const p = config.smsProvider;
  if (p === 'log') { console.log(`\n[sms] (SMS_PROVIDER=log) To: ${to}\n  ${body}\n`); return true; }
  try {
    if (p === 'twilio') {
      const { sid, token, from } = config.twilio;
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: to, From: from, Body: body }),
      });
      if (!r.ok) throw new Error(`Twilio ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return true;
    }
    if (p === 'webhook') {
      const r = await fetch(config.smsWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(config.smsWebhookToken ? { authorization: `Bearer ${config.smsWebhookToken}` } : {}) },
        body: JSON.stringify({ to, message: body }),
      });
      if (!r.ok) throw new Error(`SMS webhook ${r.status}`);
      return true;
    }
  } catch (e) {
    console.error('[sms] send failed:', e.message);
  }
  return false;
}
