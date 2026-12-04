// Phone alerts (Web Push) for new cases. Alerts carry NO patient information: the push message is empty, and the
// phone's own app then shows a generic line such as "2 new cases waiting". That keeps health details out of the
// push services (Google, Apple, Mozilla, Microsoft). Sending follows the standard VAPID signing (RFC 8292).
import { encrypt, decrypt } from './crypto.js';
import { forgetSettings, getSetting } from './settings.js';
import { can } from './perms.js';
import { nowIso } from './db.js';
import { b64u } from './webauthn.js';

const enc = new TextEncoder();
const KEY_ROW = 'vapid_private';

// The only places a subscription may point to: the real push services of the main browsers (plus one test address
// that only exists when PUSH_TEST_ORIGIN is set). Without this, a signed-in person could make the server call any address.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /^updates-autopush\.(stage\.)?mozaws\.net$/];
export function allowedEndpoint(env, endpoint) {
  let u; try { u = new URL(String(endpoint || '')); } catch (e) { return false; }
  if (env.PUSH_TEST_ORIGIN && u.origin === env.PUSH_TEST_ORIGIN) return true;
  return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((re) => re.test(u.hostname)) && String(endpoint).length <= 1000;
}

// The site's own sending key, made the first time it is needed. The private half is stored encrypted.
async function loadKey(env) {
  let row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY_ROW).first();
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value, secret, updated_at, updated_by) VALUES (?, ?, 1, ?, ?)').bind(KEY_ROW, await encrypt(env, JSON.stringify(jwk)), nowIso(), 'system').run();
    forgetSettings();
    row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY_ROW).first();
  }
  const jwk = JSON.parse(await decrypt(env, row.value));
  const raw = new Uint8Array(65); raw[0] = 4; raw.set(b64u.dec(jwk.x), 1); raw.set(b64u.dec(jwk.y), 33);
  return { jwk, publicKey: b64u.enc(raw) };
}
export async function publicKey(env) { return (await loadKey(env)).publicKey; }

async function sign(env, endpoint, k) {
  const key = await crypto.subtle.importKey('jwk', k.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u.enc(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const site = (await getSetting(env, 'business_email')) || 'info@medspecialistconnect.com';
  const body = b64u.enc(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:' + site })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body)));
  return `${head}.${body}.${b64u.enc(sig)}`;
}

// Sends one empty push. Returns 'ok', 'gone' (the phone no longer wants alerts) or 'failed'.
async function sendOne(env, k, sub, urgent) {
  if (!allowedEndpoint(env, sub.endpoint)) return 'gone';
  try {
    const res = await fetch(sub.endpoint, { method: 'POST', headers: { TTL: urgent ? '3600' : '1800', Urgency: urgent ? 'high' : 'normal', Topic: 'new-case', Authorization: `vapid t=${await sign(env, sub.endpoint, k)}, k=${k.publicKey}` } });
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.ok ? 'ok' : 'failed';
  } catch (e) { return 'failed'; }
}

// Alerts the staff who opted in on a device and who are allowed to see cases. `onlyStaffId` is for the test button.
export async function notifyStaff(env, { urgent = false, onlyStaffId = null, force = false } = {}) {
  if (!force && (await getSetting(env, 'push_new_case')) !== 'true') return { sent: 0 };
  const { results } = await env.DB.prepare('SELECT p.id, p.endpoint, s.role FROM push_subscriptions p JOIN staff s ON s.id = p.staff_id WHERE s.active = 1' + (onlyStaffId ? ' AND p.staff_id = ?' : '')).bind(...(onlyStaffId ? [onlyStaffId] : [])).all();
  const targets = results.filter((r) => can({ role: r.role }, 'cases.view')).slice(0, 100);
  if (!targets.length) return { sent: 0 };
  const k = await loadKey(env);
  let sent = 0;
  await Promise.all(targets.map(async (t) => {
    const r = await sendOne(env, k, t, urgent);
    if (r === 'ok') { sent++; await env.DB.prepare('UPDATE push_subscriptions SET last_ok = ?, fails = 0 WHERE id = ?').bind(nowIso(), t.id).run(); }
    else if (r === 'gone') await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(t.id).run();
    else await env.DB.prepare('UPDATE push_subscriptions SET fails = fails + 1 WHERE id = ?').bind(t.id).run();
  }));
  await env.DB.prepare('DELETE FROM push_subscriptions WHERE fails >= 20').run();
  return { sent };
}
