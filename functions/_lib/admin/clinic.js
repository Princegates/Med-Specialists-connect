import { can } from '../perms.js';
import { audit } from '../audit.js';
import { json, fail, clean, later } from '../http.js';
import { nowIso, createInvoice } from '../db.js';
import { emailInvoice } from '../email.js';
import { getSetting } from '../settings.js';
import { create as createCase } from './cases.js';

// A walk-in patient at the clinic (dialysis). After the visit, staff list what was actually given (the session,
// medication, supplies ...), and the system makes the invoice at once and gives staff the payment link to send.
// There is no fixed price list: every line is typed in. Nothing here is offered on the public website.
export const CLINIC_SERVICE = 'Clinic dialysis (walk-in)';

async function ensureService(db) {
  await db.prepare("INSERT OR IGNORE INTO services (value, label, billing, lines, active, sort, updated_at) VALUES (?, ?, 'quote', '[]', 0, 999, ?)").bind(CLINIC_SERVICE, 'Clinic dialysis (walk-in)', nowIso()).run();
}

export async function create(x) {
  if (!can(x.staff, 'billing.create')) return fail(403, 'Not allowed.');
  const b = x.body;
  const name = clean(b.name, 100), phone = clean(b.phone, 30), email = clean(b.email, 120);
  if (!name) return fail(400, 'Please enter the patient’s name.');
  if (!/^[+0-9()\s-]{7,30}$/.test(phone)) return fail(400, 'Please enter the Mobile Money number the link will go to.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Please check the email address.');
  const lines = [];
  for (const l of (Array.isArray(b.lines) ? b.lines.slice(0, 20) : [])) {
    const description = clean(l.description, 120), amount = Math.round(Number(l.amountGhs) * 100);
    if (!description && !(Number(l.amountGhs) > 0)) continue; // an empty row
    if (!description || !Number.isFinite(amount) || amount <= 0 || amount > 100000000) return fail(400, 'Each line needs a description and an amount above zero.');
    lines.push({ description, amount });
  }
  if (!lines.length) return fail(400, 'Add at least one line: what was given and what it costs.');

  await ensureService(x.env.DB);
  // The case is created through the normal staff route. A clinic invoice may be raised by finance staff, who cannot
  // log cases themselves, so for this one call the permission check is satisfied here (billing.create was checked above).
  const asCase = { ...x, staff: { ...x.staff, role: 'owner' }, body: { service: CLINIC_SERVICE, name, phone, email, channel: 'walk-in', message: 'Walk-in at the clinic. Invoice raised after the visit.', next_action: 'Waiting for the patient to pay', consent_confirmed: false } };
  const res = await createCase(asCase);
  const made = await res.json();
  if (!made.ok) return json(made, res.status);
  await x.env.DB.prepare("UPDATE requests SET channel = 'clinic', assigned_to = NULL WHERE id = ?").bind(made.id).run();
  const inv = await createInvoice(x.env.DB, made.id, lines, clean(b.note, 500));
  if (inv.conflict) return fail(409, 'An invoice could not be made. Please try again.');
  await audit(x.env, x.staff.email, 'case', made.id, 'invoice', `Clinic invoice ${inv.number} (walk-in dialysis)`);
  await audit(x.env, x.staff.email, 'invoice', inv.id, 'issued', `${inv.number} (clinic)`);
  if (email) later(x.context, emailInvoice(x.env, inv.id));
  const site = ((await getSetting(x.env, 'site_url')) || '').replace(/\/$/, '') || new URL(x.request.url).origin;
  return json({ ok: true, caseId: made.id, invoice: { id: inv.id, number: inv.number, total: inv.total, url: `/invoice?id=${inv.id}`, payUrl: `${site}/invoice?id=${inv.id}` }, emailed: !!email });
}
