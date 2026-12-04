import { can } from '../perms.js';
import { audit } from '../audit.js';
import { json, fail, clean } from '../http.js';
import { nowIso } from '../db.js';
import { allowedEndpoint, publicKey, notifyStaff } from '../push.js';
import { getSetting } from '../settings.js';

export async function key(x) {
  if (!can(x.staff, 'cases.view')) return fail(403, 'Not allowed.');
  try { return json({ ok: true, key: await publicKey(x.env), enabled: (await getSetting(x.env, 'push_new_case')) === 'true' }); }
  catch (e) { return fail(503, 'Phone alerts need the encryption key to be set up first.'); }
}

export async function subscribe(x) {
  if (!can(x.staff, 'cases.view')) return fail(403, 'Not allowed.');
  const sub = x.body.subscription || {};
  if (!allowedEndpoint(x.env, sub.endpoint)) return fail(400, 'That device cannot receive alerts.');
  const keys = sub.keys || {};
  const agent = String(x.request.headers.get('User-Agent') || '').slice(0, 160);
  const have = await x.env.DB.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).first();
  if (have) await x.env.DB.prepare('UPDATE push_subscriptions SET staff_id = ?, p256dh = ?, auth = ?, agent = ?, fails = 0 WHERE id = ?').bind(x.staff.id, clean(keys.p256dh, 200) || null, clean(keys.auth, 100) || null, agent, have.id).run();
  else {
    const mine = (await x.env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE staff_id = ?').bind(x.staff.id).first()).n;
    if (mine >= 8) return fail(400, 'You already have alerts on 8 devices. Turn one off first.');
    await x.env.DB.prepare('INSERT INTO push_subscriptions (id, staff_id, endpoint, p256dh, auth, agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), x.staff.id, sub.endpoint, clean(keys.p256dh, 200) || null, clean(keys.auth, 100) || null, agent, nowIso()).run();
  }
  await audit(x.env, x.staff.email, 'staff', x.staff.id, 'alerts_on', 'Turned on phone alerts for a device');
  return json({ ok: true });
}

export async function unsubscribe(x) {
  await x.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND staff_id = ?').bind(String(x.body.endpoint || ''), x.staff.id).run();
  await audit(x.env, x.staff.email, 'staff', x.staff.id, 'alerts_off', 'Turned off phone alerts for a device');
  return json({ ok: true });
}

// What the phone shows when an alert arrives: only counts, never names. Called by the phone's own app.
export async function summary(x) {
  if (!can(x.staff, 'cases.view')) return fail(403, 'Not allowed.');
  const n = (await x.env.DB.prepare("SELECT COUNT(*) AS c FROM requests WHERE status = 'new'").first()).c;
  const e = (await x.env.DB.prepare("SELECT COUNT(*) AS c FROM requests WHERE status = 'safety_escalation'").first()).c;
  return json({ ok: true, new: n, emergencies: e });
}

export async function test(x) {
  if (!can(x.staff, 'cases.view')) return fail(403, 'Not allowed.');
  const r = await notifyStaff(x.env, { onlyStaffId: x.staff.id, force: true });
  return json({ ok: true, sent: r.sent });
}
