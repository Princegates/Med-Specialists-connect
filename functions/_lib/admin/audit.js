import { can } from '../perms.js';
import { json, fail } from '../http.js';
import { verifyChain, audit } from '../audit.js';

export async function verify(x) {
  if (!can(x.staff, 'audit.view')) return fail(403, 'Not allowed.');
  return json({ ok: true, ...(await verifyChain(x.env)) });
}

// The filters shared by the list and the CSV export.
function filters(q) {
  const where = [], args = [];
  const add = (sql, v) => { where.push(sql); args.push(v); };
  if (q.get('entity')) add('entity = ?', q.get('entity'));
  if (q.get('actor')) add('actor = ?', q.get('actor'));
  if (q.get('action')) add('action = ?', q.get('action'));
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('from') || '')) add('at >= ?', q.get('from'));
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('to') || '')) add('at <= ?', q.get('to') + 'T23:59:59.999Z');
  const text = String(q.get('q') || '').trim().slice(0, 80);
  if (text) { const like = '%' + text.replace(/[\\%_]/g, (c) => '\\' + c) + '%'; where.push("(detail LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\' OR actor LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
  return { where, args };
}

export async function list(x) {
  if (!can(x.staff, 'audit.view')) return fail(403, 'Not allowed.');
  const q = x.url.searchParams, f = filters(q);
  const limit = Math.min(Number(q.get('limit')) || 100, 200);
  const before = Number(q.get('before')) || 0;
  if (before) { f.where.push('id < ?'); f.args.push(before); }
  const { results } = await x.env.DB.prepare(`SELECT id, at, actor, entity, entity_id, action, detail FROM activity ${f.where.length ? 'WHERE ' + f.where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).bind(...f.args, limit + 1).all();
  const more = results.length > limit;
  const out = { ok: true, events: results.slice(0, limit), more };
  if (!before) { // the choices for the filter boxes
    out.actors = (await x.env.DB.prepare('SELECT DISTINCT actor FROM activity WHERE actor IS NOT NULL ORDER BY actor').all()).results.map((r) => r.actor);
    out.actions = (await x.env.DB.prepare('SELECT DISTINCT action FROM activity ORDER BY action').all()).results.map((r) => r.action);
  }
  return json(out);
}

const csvCell = (v) => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };

// The same view as a spreadsheet file (owner and super administrator only). The export itself is logged.
export async function exportCsv(x) {
  if (!can(x.staff, 'audit.export')) return fail(403, 'Not allowed.');
  const f = filters(x.url.searchParams);
  const { results } = await x.env.DB.prepare(`SELECT at, actor, entity, entity_id, action, detail FROM activity ${f.where.length ? 'WHERE ' + f.where.join(' AND ') : ''} ORDER BY id DESC LIMIT 5000`).bind(...f.args).all();
  await audit(x.env, x.staff.email, 'audit', null, 'exported', `Activity log exported (${results.length} rows)`);
  const rows = [['When (UTC)', 'Who', 'Area', 'Record', 'Action', 'Detail'], ...results.map((r) => [r.at, r.actor || 'system', r.entity, r.entity_id || '', r.action, r.detail || ''])];
  return new Response('\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="activity-log.csv"', 'Cache-Control': 'no-store' } });
}

// Who is signed in right now, and from where. Owner and super administrator can end a session.
export async function sessions(x) {
  if (!can(x.staff, 'sessions.manage')) return fail(403, 'Not allowed.');
  const { results } = await x.env.DB.prepare("SELECT x.id, s.name, s.email, s.role, x.created_at, x.last_seen, x.expires_at, x.ip, x.agent FROM sessions x JOIN staff s ON s.id = x.staff_id WHERE x.expires_at > ? ORDER BY x.last_seen DESC LIMIT 100").bind(new Date().toISOString()).all();
  return json({ ok: true, sessions: results, current: x.staff.session_id });
}
export async function endSessionById(x, id) {
  if (!can(x.staff, 'sessions.manage')) return fail(403, 'Not allowed.');
  const s = await x.env.DB.prepare('SELECT x.id, s.email FROM sessions x JOIN staff s ON s.id = x.staff_id WHERE x.id = ?').bind(id).first();
  if (!s) return fail(404, 'That session has already ended.');
  await x.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
  await audit(x.env, x.staff.email, 'staff', null, 'session_ended', `Ended a session of ${s.email}`);
  return json({ ok: true });
}
