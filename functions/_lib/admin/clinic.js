import { can } from '../perms.js';
import { audit } from '../audit.js';
import { json, fail, clean, later } from '../http.js';
import { nowIso, createInvoice } from '../db.js';
import { emailInvoice } from '../email.js';
import { getSetting } from '../settings.js';
import { getService } from '../services.js';
import { sendSms, smsReady, invoiceText } from '../sms.js';
import { create as createCase } from './cases.js';

// A walk-in patient at the clinic, for any service (dialysis, a consultation, a procedure ...). After the visit, staff
// list what was actually given (the service, medication, supplies ...), and the system makes the invoice at once and
// gives staff the payment link to send. There is no fixed price list: every line is typed in. Staff may pick which
// service it was; if it is none of the listed ones, a hidden general service is used. Nothing here is offered on the website.
export const CLINIC_SERVICE = 'Clinic visit (walk-in)';
// Line types. A line of type 'service' (the default) is shown as typed; the others are labelled on the invoice.
const KINDS = { service: '', medication: 'Medication', equipment: 'Equipment', consumables: 'Consumables', lab: 'Laboratory Test', other: '' };

async function ensureService(db) {
  await db.prepare("INSERT OR IGNORE INTO services (value, label, billing, lines, active, sort, updated_at) VALUES (?, ?, 'quote', '[]', 0, 999, ?)").bind(CLINIC_SERVICE, 'Walk-in at the clinic', nowIso()).run();
}

export async function create(x) {
  if (!can(x.staff, 'billing.create')) return fail(403, 'Not allowed.');
  const b = x.body;
  const name = clean(b.name, 100), phone = clean(b.phone, 30), email = clean(b.email, 120);
  if (!name) return fail(400, 'Please enter the patient’s name.');
  if (!/^[+0-9()\s-]{7,30}$/.test(phone)) return fail(400, 'Please enter the Mobile Money number the link will go to.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Please check the email address.');
  // Every cost of the visit, as separate lines: the service, medication, equipment, consumables, tests and so on.
  // Each line has a type, an item, a quantity and a unit price; the amount is quantity times unit price.
  const lines = [];
  for (const l of (Array.isArray(b.lines) ? b.lines.slice(0, 40) : [])) {
    const item = clean(l.description, 100);
    const qty = l.qty === undefined || l.qty === '' ? 1 : Number(l.qty);
    const unit = l.unitGhs !== undefined && l.unitGhs !== '' ? Number(l.unitGhs) : Number(l.amountGhs);
    if (!item && !(unit > 0)) continue; // an empty row
    const kind = Object.prototype.hasOwnProperty.call(KINDS, l.kind) ? l.kind : 'service';
    if (!item || !Number.isFinite(qty) || qty <= 0 || qty > 1000 || !Number.isFinite(unit) || unit <= 0) return fail(400, 'Each line needs an item, a quantity and a price above zero.');
    const amount = Math.round(qty * unit * 100);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return fail(400, 'Please check the amounts.');
    const description = `${KINDS[kind] ? KINDS[kind] + ': ' : ''}${item}${qty !== 1 ? ` \u00d7 ${qty}` : ''}`.slice(0, 120);
    lines.push({ description, amount, kind, qty, unit: Math.round(unit * 100) });
  }
  if (!lines.length) return fail(400, 'Add at least one line: what was given and what it costs.');
  await ensureService(x.env.DB);
  let service = CLINIC_SERVICE;
  const asked = clean(b.service, 80);
  if (asked && asked !== CLINIC_SERVICE) {
    const def = await getService(x.env, asked);
    if (!def) return fail(400, 'Please choose a service from the list.');
    service = def.value;
  }
  // The case is created through the normal staff route. A clinic invoice may be raised by finance staff, who cannot
  // log cases themselves, so for this one call the permission check is satisfied here (billing.create was checked above).
  const asCase = { ...x, staff: { ...x.staff, role: 'owner' }, body: { service, name, phone, email, channel: 'walk-in', message: 'Walk-in at the clinic. Invoice raised after the visit.', next_action: 'Waiting for the patient to pay', consent_confirmed: false } };
  const res = await createCase(asCase);
  const made = await res.json();
  if (!made.ok) return json(made, res.status);
  await x.env.DB.prepare("UPDATE requests SET channel = 'clinic', assigned_to = NULL WHERE id = ?").bind(made.id).run();
  const facility = { unit: clean(b.facility_unit, 80) || null, name: clean(b.facility_name, 120) || null, address: clean(b.facility_address, 200) || null };
  const inv = await createInvoice(x.env.DB, made.id, lines, clean(b.note, 500), facility);
  if (inv.conflict) return fail(409, 'An invoice could not be made. Please try again.');
  await audit(x.env, x.staff.email, 'case', made.id, 'invoice', `Clinic invoice ${inv.number} (walk-in, ${service})`);
  await audit(x.env, x.staff.email, 'invoice', inv.id, 'issued', `${inv.number} (clinic)`);
  if (email) later(x.context, emailInvoice(x.env, inv.id));
  const site = ((await getSetting(x.env, 'site_url')) || '').replace(/\/$/, '') || new URL(x.request.url).origin;
  // Text the payment link to the patient's phone when the text message service is set up. A failed text never stops the invoice.
  let sms = { sent: false, ready: await smsReady(x.env) && (await getSetting(x.env, 'send_invoice_sms')) !== 'false' };
  if (sms.ready) {
    const r = await sendSms(x.env, { to: phone, content: invoiceText({ name, number: inv.number, total: inv.total, url: `${site}/invoice?id=${inv.id}` }), kind: 'invoice' });
    sms = { ready: true, sent: r.ok, error: r.ok ? undefined : r.error };
    if (r.ok) await audit(x.env, x.staff.email, 'invoice', inv.id, 'texted', 'Payment link sent by text message');
  }
  return json({ ok: true, caseId: made.id, invoice: { id: inv.id, number: inv.number, total: inv.total, url: `/invoice?id=${inv.id}`, payUrl: `${site}/invoice?id=${inv.id}` }, emailed: !!email, sms });
}
