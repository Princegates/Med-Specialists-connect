// Text messages through Hubtel (Ghana). Used to send a clinic patient their payment link. The sender name, the Hubtel
// Client ID and the Client Secret are set in the console (Settings, SMS). Never throws; the outcome is logged
// with the number partly hidden, and no message text is kept.
import { getSetting, getSecret } from './settings.js';
import { nowIso } from './db.js';
import { formatMoney } from './catalogue.js';

const DEFAULT_BASE = 'https://smsc.hubtel.com';

// Ghana numbers in the form Hubtel wants: 233 followed by nine digits. Returns null if it is not a Ghana mobile number.
export function toGhanaNumber(phone) {
  let d = String(phone || '').replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('233') && d.length === 12) return d;
  if (d.startsWith('0') && d.length === 10) return '233' + d.slice(1);
  if (d.length === 9) return '233' + d;
  return null;
}
const mask = (n) => (n ? n.slice(0, 5) + '***' + n.slice(-3) : '');

export async function smsReady(env) {
  return (await getSetting(env, 'sms_provider')) === 'hubtel' && !!(await getSetting(env, 'sms_client_id')) && !!(await getSecret(env, 'sms_client_secret')) && !!(await getSetting(env, 'sms_sender_id'));
}

export async function sendSms(env, { to, content, kind }) {
  const number = toGhanaNumber(to);
  const log = async (ok, error) => {
    try { await env.DB.prepare('INSERT INTO sms_log (at, kind, recipient, ok, error) VALUES (?, ?, ?, ?, ?)').bind(nowIso(), kind || null, mask(number || String(to || '').slice(0, 20)), ok ? 1 : 0, error ? String(error).slice(0, 300) : null).run(); } catch (e) { /* logging never blocks sending */ }
  };
  if (!number) { await log(false, 'Not a Ghana mobile number.'); return { ok: false, error: 'That is not a Ghana mobile number. Use a number like 0244123456.' }; }
  if (!(await smsReady(env))) { await log(false, 'SMS is not set up.'); return { ok: false, error: 'SMS is not set up yet.' }; }
  const id = await getSetting(env, 'sms_client_id'), secret = await getSecret(env, 'sms_client_secret'), from = await getSetting(env, 'sms_sender_id');
  const base = env.SMS_API_BASE || DEFAULT_BASE;
  try {
    const r = await fetch(`${base}/v1/messages/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + btoa(`${id}:${secret}`) },
      body: JSON.stringify({ From: from, To: number, Content: String(content || '').slice(0, 600), RegisteredDelivery: true })
    });
    let j = null; try { j = await r.json(); } catch (e) { /* not JSON */ }
    // Hubtel answers HTTP 200 with status 0 when the message is accepted.
    if (!r.ok || (j && typeof j.status === 'number' && j.status !== 0)) {
      const why = (j && (j.message || j.Message || j.error)) || '';
      await log(false, `HTTP ${r.status} ${why}`);
      return { ok: false, error: `Hubtel refused the message (HTTP ${r.status}). Check the Client ID, the Client Secret and that the sender name is approved by Hubtel.` };
    }
    await log(true);
    return { ok: true, messageId: j && (j.messageId || j.MessageId) || null };
  } catch (e) {
    await log(false, 'Network error');
    return { ok: false, error: 'Could not reach Hubtel.' };
  }
}

// The message a patient gets with their payment link.
export const invoiceText = ({ name, number, total, url }) => `Hello ${name}, thank you for visiting MEDs Specialists Connect. Your invoice ${number} (${formatMoney(total)}) is ready. Pay by Mobile Money, card or bank transfer: ${url}`;
