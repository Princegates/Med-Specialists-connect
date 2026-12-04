import { ensureSchema } from '../../_lib/schema.js';
import { getSetting } from '../../_lib/settings.js';
import { encrypt, decrypt } from '../../_lib/crypto.js';
import { audit } from '../../_lib/audit.js';
import { nowIso } from '../../_lib/db.js';
import { json, fail, readJson, clean } from '../../_lib/http.js';
import {
  hashPassword, verifyPassword, passwordProblem, startSession, sessionStaff, endSession, endAllSessions, clearCookie, safeEqual, sha256,
  newTotpSecret, verifyTotp, otpauthUri, newRecoveryCodes, mfaRequiredFor, hasSecondStep
} from '../../_lib/auth.js';
import { b64u, rpIdOf, verifyRegistration, verifyAssertion } from '../../_lib/webauthn.js';
import { meInfo } from '../../_lib/admin/staff.js';

// Sign-in for the staff console. Wrong email and wrong password give the same answer, and an account locks for
// 15 minutes after 5 wrong tries, so passwords cannot be guessed by trying again and again.
const MAX_TRIES = 5, LOCK_MINUTES = 15;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function setupNeeded(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS c FROM staff WHERE role = 'superadmin' AND active = 1 AND password_hash IS NOT NULL").first();
  return r.c === 0;
}
const withCookie = (cookie, data, status = 200) => json(data, status, { 'Set-Cookie': cookie });

async function enter(env, request, staff, extra = {}) {
  const s = await startSession(env, staff, request);
  await env.DB.prepare('UPDATE staff SET failed_logins = 0, locked_until = NULL, last_seen = ? WHERE id = ?').bind(nowIso(), staff.id).run();
  const fresh = await env.DB.prepare('SELECT *, (SELECT COUNT(*) FROM passkeys WHERE staff_id = staff.id) AS passkey_count FROM staff WHERE id = ?').bind(staff.id).first();
  return withCookie(s.cookie, { ok: true, me: meInfo(fresh, await mfaRequiredFor(env, fresh)), ...extra });
}

async function consumeRecovery(env, staff, code) {
  let list = []; try { list = JSON.parse(staff.recovery_codes || '[]'); } catch (e) { list = []; }
  const h = await sha256(String(code || '').trim().toLowerCase());
  const i = list.findIndex((x) => safeEqual(x, h));
  if (i < 0) return false;
  list.splice(i, 1);
  await env.DB.prepare('UPDATE staff SET recovery_codes = ? WHERE id = ?').bind(JSON.stringify(list), staff.id).run();
  return true;
}


// ---- passkeys: a challenge is made, kept for five minutes, and can be used once.
async function newChallenge(env, staffId, kind) {
  const id = b64u.enc(crypto.getRandomValues(new Uint8Array(18))), challenge = b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').bind(nowIso()).run();
  await env.DB.prepare('INSERT INTO webauthn_challenges (id, challenge, staff_id, kind, expires_at) VALUES (?, ?, ?, ?, ?)').bind(id, challenge, staffId, kind, new Date(Date.now() + 5 * 60000).toISOString()).run();
  return { id, challenge };
}
async function takeChallenge(env, id, staffId, kind) {
  const row = await env.DB.prepare('SELECT * FROM webauthn_challenges WHERE id = ?').bind(String(id || '')).first();
  if (!row) return null;
  await env.DB.prepare('DELETE FROM webauthn_challenges WHERE id = ?').bind(row.id).run();
  return row.staff_id === staffId && row.kind === kind && row.expires_at > nowIso() ? row.challenge : null;
}
async function passkeyLoginOptions(env, request, staff) {
  const keys = (await env.DB.prepare('SELECT id FROM passkeys WHERE staff_id = ?').bind(staff.id).all()).results;
  if (!keys.length) return null;
  const c = await newChallenge(env, staff.id, 'login');
  return { challengeId: c.id, publicKey: { challenge: c.challenge, rpId: rpIdOf(request.url), timeout: 120000, userVerification: 'required', allowCredentials: keys.map((k) => ({ type: 'public-key', id: k.id })) } };
}

// "from 41.66.1.2 (Chrome on Windows)" for the activity log, so a sign-in from an unexpected place stands out.
function whereFrom(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown address', ua = String(request.headers.get('User-Agent') || '');
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'an unknown device';
  return `from ${ip} (${browser} on ${os})`;
}

async function login(env, request, b) {
  const email = clean(b.email, 120).toLowerCase(), password = String(b.password || '').slice(0, 200);
  const bad = () => fail(401, 'Wrong email or password. If you have tried several times, wait 15 minutes and try again, or ask the owner to reset your password.');
  if (!EMAIL.test(email) || !password) return bad();
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE email = ?').bind(email).first();
  // A locked account answers exactly like a wrong password, so the page does not reveal which emails exist.
  if (staff && staff.locked_until && staff.locked_until > nowIso()) { await verifyPassword(password, null); return bad(); }
  const good = await verifyPassword(password, staff && staff.password_hash);
  const fail1 = async () => {
    if (staff) {
      const n = (staff.failed_logins || 0) + 1;
      await env.DB.prepare('UPDATE staff SET failed_logins = ?, locked_until = ? WHERE id = ?').bind(n >= MAX_TRIES ? 0 : n, n >= MAX_TRIES ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null, staff.id).run();
      await audit(env, email, 'staff', staff.id, n >= MAX_TRIES ? 'locked' : 'login_failed', (n >= MAX_TRIES ? 'Locked after too many wrong tries ' : 'Wrong password or code ') + whereFrom(request));
    }
    return bad();
  };
  if (!good || !staff || !staff.active) return fail1();
  const keyCount = (await env.DB.prepare('SELECT COUNT(*) AS c FROM passkeys WHERE staff_id = ?').bind(staff.id).first()).c;
  if (staff.totp_enabled || keyCount > 0) {
    if (!b.code && !b.recovery && !b.passkey) return json({ ok: true, mfa: true, totp: !!staff.totp_enabled, passkey: await passkeyLoginOptions(env, request, staff) });
    let pass = false;
    if (b.passkey) {
      try {
        const cred = b.passkey.credential || {}, url = new URL(request.url);
        const challenge = await takeChallenge(env, b.passkey.challengeId, staff.id, 'login');
        const key = await env.DB.prepare('SELECT * FROM passkeys WHERE id = ? AND staff_id = ?').bind(String(cred.id || ''), staff.id).first();
        if (challenge && key) {
          const count = await verifyAssertion({ credential: cred, challenge, origin: url.origin, rpId: rpIdOf(request.url), publicKey: key.public_key, signCount: key.sign_count });
          await env.DB.prepare('UPDATE passkeys SET sign_count = ?, last_used = ? WHERE id = ?').bind(count, nowIso(), key.id).run();
          pass = true;
        }
      } catch (e) { pass = false; }
    } else if (b.recovery) pass = await consumeRecovery(env, staff, b.recovery);
    else {
      // A code works once: the same six digits cannot be used again within their 30 seconds.
      try { const step = await verifyTotp(await decrypt(env, staff.totp_secret), b.code); if (step && step > (staff.totp_last || 0)) { pass = true; await env.DB.prepare('UPDATE staff SET totp_last = ? WHERE id = ?').bind(step, staff.id).run(); } } catch (e) { pass = false; }
    }
    if (!pass) return fail1();
  }
  await audit(env, email, 'staff', staff.id, 'login', (b.recovery ? 'Signed in with a recovery code ' : b.passkey ? 'Signed in with a passkey ' : 'Signed in ') + whereFrom(request));
  return enter(env, request, staff);
}

async function setup(env, request, b) {
  if (!(await setupNeeded(env))) return fail(409, 'The platform is already set up. Please sign in.');
  const code = String(env.SETUP_CODE || '');
  if (code.length < 12) return fail(503, 'Set-up is locked until a SETUP_CODE of at least 12 characters is added in Cloudflare (Settings, Variables and Secrets), then redeploy.');
  if (!safeEqual(String(b.code || ''), code)) { await audit(env, 'setup', 'staff', null, 'setup_failed', 'Wrong set-up code'); return fail(403, 'That set-up code is not right.'); }
  const email = clean(b.email, 120).toLowerCase(), name = clean(b.name, 100);
  if (!EMAIL.test(email)) return fail(400, 'Please enter a valid email address.');
  if (!name) return fail(400, 'Please enter your name.');
  const problem = passwordProblem(b.password, email, name);
  if (problem) return fail(400, problem);
  const hash = await hashPassword(String(b.password));
  const existing = await env.DB.prepare('SELECT id FROM staff WHERE email = ?').bind(email).first();
  let id = existing && existing.id;
  if (id) await env.DB.prepare("UPDATE staff SET name = ?, role = 'superadmin', active = 1, password_hash = ?, must_change = 0, password_changed_at = ? WHERE id = ?").bind(name, hash, nowIso(), id).run();
  else {
    id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO staff (id, email, name, role, active, created_at, password_hash, must_change, password_changed_at) VALUES (?, ?, ?, 'superadmin', 1, ?, ?, 0, ?)").bind(id, email, name, nowIso(), hash, nowIso()).run();
  }
  await audit(env, email, 'staff', id, 'created', 'Super administrator created at set-up');
  return enter(env, request, await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(id).first());
}

export async function onRequest(context) {
  const { request, env, params } = context;
  if (!env.DB) return fail(503, 'The database is not set up yet.');
  try {
    await ensureSchema(env.DB);
    const url = new URL(request.url), method = request.method;
    const path = (params.path || []).join('/');
    if (method === 'GET' && path === 'state') {
      const me = await sessionStaff(env, request);
      return json({ ok: true, setupNeeded: await setupNeeded(env), signedIn: !!me, name: await getSetting(env, 'business_name') });
    }
    if (method !== 'POST') return fail(404, 'Not found.');
    if (request.headers.get('Origin') !== url.origin) return fail(403, 'Cross-site request refused.');
    let b; try { b = await readJson(request, 4000); } catch (e) { return fail(400, 'Invalid request.'); }

    if (path === 'login') return await login(env, request, b);
    if (path === 'setup') return await setup(env, request, b);
    if (path === 'logout') {
      const me = await sessionStaff(env, request);
      if (me) { await endSession(env, me.session_id); await audit(env, me.email, 'staff', me.id, 'logout', 'Signed out ' + whereFrom(request)); }
      return json({ ok: true }, 200, { 'Set-Cookie': clearCookie });
    }

    // Everything below needs a signed-in person.
    const me = await sessionStaff(env, request);
    if (!me) return fail(401, 'Please sign in.');

    if (path === 'password') {
      if (!(await verifyPassword(String(b.current || ''), me.password_hash))) return fail(403, 'Your current password is not right.');
      const problem = passwordProblem(b.next, me.email, me.name);
      if (problem) return fail(400, problem);
      if (await verifyPassword(String(b.next), me.password_hash)) return fail(400, 'Choose a password you have not used before.');
      await env.DB.prepare('UPDATE staff SET password_hash = ?, must_change = 0, password_changed_at = ? WHERE id = ?').bind(await hashPassword(String(b.next)), nowIso(), me.id).run();
      await endAllSessions(env, me.id, me.session_id);
      await audit(env, me.email, 'staff', me.id, 'password', 'Changed their password');
      return json({ ok: true });
    }

    if (path === 'mfa/begin') {
      if (me.totp_enabled) return fail(409, 'An authenticator app is already set up. Turn it off first to change it.');
      const secret = newTotpSecret();
      await env.DB.prepare('UPDATE staff SET totp_secret = ? WHERE id = ?').bind(await encrypt(env, secret), me.id).run();
      return json({ ok: true, secret, uri: otpauthUri(secret, me.email, 'MEDs Specialists Connect') });
    }
    if (path === 'mfa/confirm') {
      if (me.totp_enabled) return fail(409, 'Already set up.');
      if (!me.totp_secret) return fail(400, 'Start the set-up first.');
      let step = 0; try { step = await verifyTotp(await decrypt(env, me.totp_secret), b.code); } catch (e) { step = 0; }
      if (!step) return fail(400, 'That code is not right. Check the time on your phone and try the newest code.');
      const codes = newRecoveryCodes();
      await env.DB.prepare('UPDATE staff SET totp_enabled = 1, totp_last = ?, recovery_codes = ? WHERE id = ?').bind(step, JSON.stringify(await Promise.all(codes.map((c) => sha256(c)))), me.id).run();
      await audit(env, me.email, 'staff', me.id, 'mfa', 'Authenticator app turned on');
      return json({ ok: true, recoveryCodes: codes });
    }
    if (path === 'mfa/disable') {
      if ((await mfaRequiredFor(env, me)) && !me.passkey_count) return fail(400, 'Your role must use an authenticator app or a passkey, so it cannot be turned off.');
      if (!(await verifyPassword(String(b.password || ''), me.password_hash))) return fail(403, 'Your password is not right.');
      await env.DB.prepare('UPDATE staff SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL WHERE id = ?').bind(me.id).run();
      await audit(env, me.email, 'staff', me.id, 'mfa', 'Authenticator app turned off');
      return json({ ok: true });
    }

    if (path === 'passkey/list') {
      const keys = (await env.DB.prepare('SELECT id, name, created_at, last_used FROM passkeys WHERE staff_id = ? ORDER BY created_at').bind(me.id).all()).results;
      return json({ ok: true, passkeys: keys });
    }
    if (path === 'passkey/begin') {
      const have = (await env.DB.prepare('SELECT id FROM passkeys WHERE staff_id = ?').bind(me.id).all()).results;
      if (have.length >= 8) return fail(400, 'You can have up to 8 passkeys. Remove one first.');
      const c = await newChallenge(env, me.id, 'register');
      return json({ ok: true, challengeId: c.id, publicKey: {
        challenge: c.challenge, rp: { name: 'MEDs Specialists Connect', id: rpIdOf(request.url) },
        user: { id: b64u.enc(new TextEncoder().encode(me.id)), name: me.email, displayName: me.name },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }], timeout: 120000, attestation: 'none',
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: have.map((k) => ({ type: 'public-key', id: k.id }))
      } });
    }
    if (path === 'passkey/finish') {
      const challenge = await takeChallenge(env, b.challengeId, me.id, 'register');
      if (!challenge) return fail(400, 'That took too long. Please start again.');
      let made;
      try { made = await verifyRegistration({ credential: b.credential || {}, challenge, origin: url.origin, rpId: rpIdOf(request.url) }); } catch (e) { return fail(400, 'That passkey could not be verified. Please try again.'); }
      if (await env.DB.prepare('SELECT 1 AS x FROM passkeys WHERE id = ?').bind(made.id).first()) return fail(409, 'That passkey is already registered.');
      await env.DB.prepare('INSERT INTO passkeys (id, staff_id, public_key, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(made.id, me.id, made.publicKey, made.signCount, clean(b.name, 60) || 'My phone', nowIso()).run();
      await audit(env, me.email, 'staff', me.id, 'mfa', 'Passkey added');
      return json({ ok: true });
    }
    if (path === 'passkey/remove') {
      if (!(await verifyPassword(String(b.password || ''), me.password_hash))) return fail(403, 'Your password is not right.');
      const left = (me.passkey_count || 0) - 1;
      if (left <= 0 && !me.totp_enabled && (await mfaRequiredFor(env, me))) return fail(400, 'Your role needs a second step. Add an authenticator app or another passkey first.');
      await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND staff_id = ?').bind(String(b.id || ''), me.id).run();
      await audit(env, me.email, 'staff', me.id, 'mfa', 'Passkey removed');
      return json({ ok: true });
    }
    return fail(404, 'Not found.');
  } catch (e) {
    console.error('auth error', e && e.message);
    return fail(500, 'Something went wrong. Please try again.');
  }
}
