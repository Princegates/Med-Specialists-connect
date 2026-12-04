// Set-up and oversight screens: services and prices, settings (email, payments), staff, audit log.
(function () {
  var C = window.C, el = C.el;

  // ============ Services and prices
  // Permanent deletion of a service that has never been requested (owner and super administrator only).
  function confirmDelete(s) {
    var open = document.querySelector('dialog[open]'); if (open) open.close();
    C.dialog({ title: 'Delete ' + s.label + '?', submit: 'Delete permanently',
      intro: 'This cannot be undone. Visitors will no longer see this service on the website. A service that already has cases cannot be deleted; hide it instead by unticking \u201cOffered on the website\u201d.',
      body: el('p', { class: 'c-note', text: s.label }),
      onSubmit: function () { return C.api('services/' + encodeURIComponent(s.value) + '/delete', {}).then(function () { C.say('Deleted.'); return C.api('meta').then(function (m) { C.meta = m; C.render(); }); }); } });
  }

  function serviceDialog(s) {
    var isNew = !s; s = s || { billing: 'fixed', lines: [], active: true };
    var f = { value: C.input('text', s.value || '', { required: true, maxlength: 80, disabled: !isNew }), label: C.input('text', s.label || '', { required: true, maxlength: 120 }),
      billing: C.select([['fixed', 'Fixed fee: invoice issued at once'], ['quote', 'Quote: staff issue the invoice after agreeing the price'], ['none', 'No charge']], s.billing) };
    var editor = C.lineEditor(s.lines), active = C.check('Offered on the website', s.active);
    var priceBox = el('div', {}, el('p', { class: 'c-hint', text: 'For a fixed fee, list the lines the client will be invoiced for. Show the provider charge and our coordination fee separately.' }), editor);
    function sync() { priceBox.hidden = f.billing.value === 'none'; } f.billing.addEventListener('change', sync); sync();
    C.dialog({ title: isNew ? 'Add a service' : 'Edit ' + s.label, body: el('div', {}, isNew ? C.field('Short key (as stored with each request)', f.value, 'Letters, numbers, spaces and hyphens. Cannot be changed later.') : null, C.field('Name shown to clients', f.label), C.field('How it is billed', f.billing), priceBox, active.box, (!isNew && C.can('services.delete')) ? el('div', { class: 'c-actions left' }, el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Delete this service', on: { click: function () { confirmDelete(s); } } })) : null),
      onSubmit: function () {
        var body = { label: f.label.value, billing: f.billing.value, lines: f.billing.value === 'none' ? [] : editor.read(), active: active.input.checked };
        if (isNew) body.value = f.value.value;
        return C.api(isNew ? 'services' : 'services/' + encodeURIComponent(s.value) + '/update', body).then(function () { C.say('Saved.'); return C.api('meta').then(function (m) { C.meta = m; C.render(); }); });
      } });
  }
  C.route('services', 'Services and prices', 'services.view', function () {
    return C.api('services').then(function (r) {
      var total = function (s) { return s.lines.reduce(function (t, l) { return t + l.amount; }, 0); };
      var v = el('div', {}, C.h('Services and prices', 1),
        el('p', { class: 'c-note', text: 'These are the services visitors can choose on the website and what each costs. Prices stay as placeholders until you turn on "Prices are confirmed" under Settings, Billing and prices.' }),
        C.table(['Service', 'Billing', 'Price', 'On the website', ''], r.services.map(function (s) {
          return [s.label, C.label(s.billing === 'fixed' ? 'fixed fee' : s.billing === 'quote' ? 'quote' : 'no charge'), s.billing === 'fixed' ? C.money(total(s)) : '', s.active ? C.tag('Shown', 'good') : C.tag('Hidden', 'warn'),
            C.can('services.edit') ? el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Edit', on: { click: function () { serviceDialog(s); } } }) : ''];
        })));
      if (C.can('services.edit')) v.append(el('button', { class: 'btn btn-small', type: 'button', text: 'Add a service', on: { click: function () { serviceDialog(null); } } }));
      return v;
    });
  });

  // ============ Settings
  C.route('settings', 'Settings', 'settings.view', function () {
    return C.api('settings').then(function (d) {
      var tab = (location.hash.split('?tab=')[1]) || d.groups[0].id, canEdit = C.can('settings.edit');
      var v = el('div', {}, C.h('Settings', 1));
      if (!d.encryptionKeySet) v.append(el('p', { class: 'c-alert', role: 'alert', text: 'The encryption key is missing, so API keys cannot be saved yet. In Cloudflare add a secret called SETTINGS_ENC_KEY (at least 24 random characters), redeploy, then come back.' }));
      v.append(el('div', { class: 'c-tabs', role: 'tablist' }, d.groups.map(function (g) {
        return el('a', { href: '#/settings?tab=' + g.id, role: 'tab', 'aria-selected': String(g.id === tab), text: g.label });
      })));
      var inputs = {}, clears = {};
      var form = el('form', { class: 'c-form' });
      d.settings.filter(function (s) { return s.group === tab; }).forEach(function (s) {
        var inp, hint = s.help || '';
        if (s.type === 'bool') { var ck = C.check(s.label, s.value === 'true'); ck.input.disabled = !canEdit || !!s.readonly; inputs[s.key] = ck.input; form.append(ck.box); if (hint) form.append(el('p', { class: 'c-hint', text: hint })); return; }
        if (s.type === 'select') inp = C.select(s.options.map(function (o) { return [o, (s.labels && s.labels[o]) || C.label(o)]; }), s.value || s.default);
        else if (s.type === 'textarea') inp = C.textarea(s.value, { maxlength: 600 });
        else if (s.type === 'secret') { inp = C.input('password', '', { autocomplete: 'off', placeholder: s.set ? 'Saved. Type a new one to replace it.' : 'Not saved yet' }); hint = (s.set ? 'A key is saved and cannot be shown again. ' : '') + hint; }
        else inp = C.input(s.type === 'email' ? 'email' : 'text', s.value);
        inp.disabled = !canEdit; inputs[s.key] = inp;
        var fieldNode = C.field(s.label, inp, hint); form.append(fieldNode);
        if (s.type === 'secret' && s.set && canEdit) { var cl = C.check('Remove the saved key', false); clears[s.key] = cl.input; form.append(cl.box); }
      });
      if (canEdit) form.append(el('button', { class: 'btn btn-small', type: 'submit', text: 'Save settings' }));
      form.addEventListener('submit', function (e) {
        e.preventDefault(); var values = {}, clear = [];
        Object.keys(inputs).forEach(function (k) {
          var i = inputs[k], def = d.settings.filter(function (s) { return s.key === k; })[0];
          if (def.readonly) return;
          if (def.type === 'bool') { if (String(i.checked) !== (def.value || 'false')) values[k] = String(i.checked); }
          else if (def.type === 'secret') { if (i.value) values[k] = i.value; if (clears[k] && clears[k].checked) clear.push(k); }
          else if (i.value !== (def.value || '')) values[k] = i.value;
        });
        if (!Object.keys(values).length && !clear.length) { C.say('Nothing changed.'); return; }
        function save(extra) { return C.api('settings', Object.assign({ values: values, clear: clear }, extra || {})).then(function () { C.say('Settings saved.'); C.render(); }); }
        var before = (d.settings.filter(function (x) { return x.key === 'mfa_policy'; })[0] || {}).value || 'privileged';
        var lowering = values.mfa_policy && values.mfa_policy !== before && (values.mfa_policy === 'off' || (values.mfa_policy === 'privileged' && before === 'everyone'));
        if (lowering) {
          var pw = C.input('password', '', { autocomplete: 'current-password', required: true });
          C.dialog({ title: 'Lower the sign-in protection?', submit: 'Confirm and save', intro: 'Without an authenticator-app code, anyone who learns a staff password could see patient information. Enter your own password to confirm. The change is recorded in the audit log.', body: C.field('Your password', pw), onSubmit: function () { return save({ password: pw.value }); } });
          return;
        }
        save().catch(C.fail);
      });
      v.append(form);

      if (tab === 'security') {
        v.append(C.section('Where things stand', el('p', { class: 'c-note', text: 'Each person sets up their own authenticator app the first time they sign in after it becomes required. You can reset one person\'s app under Staff if they lose their phone.' }),
          el('p', {}, C.link('Open Staff', '#/staff'), ' · ', C.link('See sign-ins in the audit log', '#/audit'))));
      }
      if (tab === 'email' && canEdit) {
        var to = C.input('email', C.me.email);
        v.append(C.section('Check that email works', el('p', { class: 'c-note', text: 'Save your settings first, then send a test message.' }), C.field('Send the test to', to),
          el('button', { class: 'btn btn-small', type: 'button', text: 'Send a test email', on: { click: function () { C.api('settings/test-email', { to: to.value }).then(function (r) { C.say('Test email sent to ' + r.to + '.'); C.render(); }).catch(C.fail); } } })));
        v.append(C.section('Recent emails', C.table(['When', 'Kind', 'To', 'Result'], d.emailLog.map(function (m) { return [C.dateTime(m.at), m.kind || '', m.recipient || '', m.ok ? C.tag('Sent', 'good') : C.tag('Failed: ' + (m.error || ''), 'warn')]; }), 'No emails sent yet.')));
      }
      if (tab === 'sms' && canEdit) {
        var smsTo = C.input('tel', '', { placeholder: 'A mobile number, for example 0244123456', inputmode: 'tel', autocomplete: 'off' });
        v.append(C.section('Set up Hubtel', el('ol', { class: 'c-steps' },
          el('li', { text: 'In your Hubtel dashboard open Developers, then API keys, and create or copy your Client ID and Client Secret.' }),
          el('li', { text: 'Ask Hubtel to approve a sender name (up to 11 letters or numbers, for example MEDsConnect).' }),
          el('li', { text: 'Choose Hubtel above, enter the three details, and save.' }),
          el('li', { text: 'Send yourself a test text below. When it arrives, clinic patients get their payment link by text automatically.' }))));
        v.append(C.section('Check that text messages work', el('p', { class: 'c-note', text: 'Save your settings first, then send a test text. This sends one real message and uses one Hubtel credit.' }), C.field('Send the test to', smsTo),
          el('button', { class: 'btn btn-small', type: 'button', text: 'Send a test text', on: { click: function () { C.api('settings/test-sms', { to: smsTo.value }).then(function () { C.say('Test text sent.'); C.render(); }).catch(C.fail); } } })));
        v.append(C.section('Recent text messages', C.table(['When', 'Kind', 'To', 'Result'], (d.smsLog || []).map(function (m) { return [C.dateTime(m.at), m.kind || '', m.recipient || '', m.ok ? C.tag('Sent', 'good') : C.tag('Failed: ' + (m.error || ''), 'warn')]; }), 'No text messages sent yet.')));
      }
      if (tab === 'payments') {
        v.append(C.section('Set up Paystack', el('ol', { class: 'c-steps' },
          el('li', { text: 'In your Paystack dashboard open Settings, then API Keys and Webhooks.' }),
          el('li', {}, 'Set the webhook URL to ', el('code', { text: d.webhookUrl }), ' ', el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Copy', on: { click: function () { navigator.clipboard && navigator.clipboard.writeText(d.webhookUrl).then(function () { C.say('Copied.'); }); } } })),
          el('li', { text: 'Paste your secret key above (start with the test key), save, and press the test button.' })),
          canEdit ? el('button', { class: 'btn btn-small', type: 'button', text: 'Test the Paystack connection', on: { click: function () { C.api('settings/test-payments', {}).then(function (r) { C.say('Paystack accepted the key (' + r.mode + ' mode).'); C.render(); }).catch(C.fail); } } }) : null));
      }
      return v;
    });
  });

  // ============ My account: password and two-step sign-in
  function authPost(path, body) {
    return fetch('/api/auth/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok || j.ok === false) throw new Error(j.error || 'Something went wrong.'); return j; }); });
  }
  C.route('account', 'My account', null, function () {
    var me = C.me, v = el('div', {}, C.h('My account', 1), el('p', { class: 'c-note', text: me.name + ' · ' + me.email + ' · ' + me.roleLabel }));
    if (me.mustChange) v.append(el('p', { class: 'c-alert', role: 'alert', text: 'Please choose your own password now. The one you were given was only for your first sign-in.' }));
    else if (me.mfaRequired && !me.mfaEnabled) v.append(el('p', { class: 'c-alert', role: 'alert', text: 'Your role needs a second step. Set up an authenticator app or a passkey below to continue.' }));

    var cur = C.input('password', '', { autocomplete: 'current-password', required: true }), nxt = C.input('password', '', { autocomplete: 'new-password', required: true }), again = C.input('password', '', { autocomplete: 'new-password', required: true });
    v.append(C.section('Change password', el('form', { class: 'c-form', on: { submit: function (e) {
      e.preventDefault(); if (nxt.value !== again.value) { C.say('The two new passwords are different.', true); return; }
      authPost('password', { current: cur.value, next: nxt.value }).then(function () { C.say('Password changed.'); return C.api('me').then(function (r) { C.me = r.me; location.reload(); }); }).catch(C.fail);
    } } }, C.field('Current password', cur), C.field('New password', nxt, 'At least 10 characters, with letters and a number or symbol.'), C.field('New password again', again), el('button', { class: 'btn btn-small', type: 'submit', text: 'Change password' }))));

    var box = C.section('Two-step sign-in (authenticator app)');
    function showCodes(codes) {
      box.replaceChildren(el('h2', { text: 'Two-step sign-in (authenticator app)' }), el('p', { class: 'c-alert', text: 'Authenticator app is on. Save these recovery codes now. They are shown only once. Each works one time if you lose your phone.' }),
        el('ul', { class: 'c-codes' }, codes.map(function (c) { return el('li', {}, el('code', { text: c })); })),
        el('button', { class: 'btn btn-small', type: 'button', text: 'I have saved them', on: { click: function () { C.api('me').then(function (r) { C.me = r.me; location.hash = '#/dashboard'; location.reload(); }); } } }));
    }
    if (me.totpEnabled) {
      box.append(el('p', {}, C.tag('On', 'good'), ' You will be asked for a code from your phone each time you sign in.'));
      if (!me.mfaRequired || me.passkeyCount > 0) {
        var pw = C.input('password', '', { autocomplete: 'current-password' });
        box.append(C.field('Password (to turn it off)', pw), el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Turn off', on: { click: function () { authPost('mfa/disable', { password: pw.value }).then(function () { C.say('Turned off.'); location.reload(); }).catch(C.fail); } } }));
      } else box.append(el('p', { class: 'c-hint', text: 'Your role must use this, so it cannot be turned off. If you lose your phone, use a recovery code, or ask the owner to reset it.' }));
    } else {
      box.append(el('p', { class: 'c-note', text: 'Install an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or Authy). It makes a new 6-digit code every 30 seconds.' }),
        el('button', { class: 'btn btn-small', type: 'button', text: 'Set up the authenticator app', on: { click: function () {
          authPost('mfa/begin').then(function (r) {
            var code = C.input('text', '', { inputmode: 'numeric', maxlength: 7, autocomplete: 'one-time-code', required: true });
            box.replaceChildren(el('h2', { text: 'Two-step sign-in (authenticator app)' }), el('ol', { class: 'c-steps' },
              el('li', { text: 'In the app choose Add account, then Enter a setup key.' }),
              el('li', {}, 'Account: ', el('strong', { text: me.email }), '. Key: ', el('code', { class: 'c-key', text: r.secret.replace(/(.{4})/g, '$1 ').trim() })),
              el('li', {}, 'Or on a phone, tap this link: ', el('a', { href: r.uri, text: 'open in my authenticator app' })),
              el('li', { text: 'Type the 6-digit code the app shows.' })),
              el('form', { class: 'c-form', on: { submit: function (e) { e.preventDefault(); authPost('mfa/confirm', { code: code.value }).then(function (res) { showCodes(res.recoveryCodes); }).catch(C.fail); } } }, C.field('Code from the app', code), el('button', { class: 'btn btn-small', type: 'submit', text: 'Turn on' })));
          }).catch(C.fail);
        } } }));
    }
    v.append(box);

    // Phone or passkey: face, fingerprint or screen lock on a phone, or a code scanned with the phone's camera.
    var b64 = {
      enc: function (buf) { var b = new Uint8Array(buf), t = ''; for (var i = 0; i < b.length; i++) t += String.fromCharCode(b[i]); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
      dec: function (str) { var t = String(str).replace(/-/g, '+').replace(/_/g, '/'); t += '==='.slice((t.length + 3) % 4); var bin = atob(t), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out.buffer; }
    };
    var pk = C.section('Phone or passkey sign-in');
    function drawKeys() {
      authPost('passkey/list').then(function (r) {
        pk.replaceChildren(el('h2', { text: 'Phone or passkey sign-in' }));
        if (!window.PublicKeyCredential) { pk.append(el('p', { class: 'c-note', text: 'This browser cannot use passkeys. Try a recent version of Chrome, Edge, Safari or Firefox.' })); return; }
        pk.append(el('p', { class: 'c-note', text: 'Sign in with your phone: confirm with your face, fingerprint or screen lock. On a computer, your browser offers a code to scan with the phone\u2019s camera. Nothing about your face or fingerprint ever leaves your phone.' }));
        if (r.passkeys.length) {
          pk.append(el('ul', { class: 'c-list' }, r.passkeys.map(function (k) {
            var pw = C.input('password', '', { autocomplete: 'current-password', 'aria-label': 'Password to remove ' + k.name });
            return el('li', {}, el('strong', { text: k.name }), ' \u00b7 added ' + C.dateTime(k.created_at) + (k.last_used ? ' \u00b7 last used ' + C.dateTime(k.last_used) : ''), ' ', pw,
              el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Remove', on: { click: function () { authPost('passkey/remove', { id: k.id, password: pw.value }).then(function () { C.say('Passkey removed.'); return C.api('me').then(function (m) { C.me = m.me; location.reload(); }); }).catch(C.fail); } } }));
          })));
        }
        var nm = C.input('text', '', { maxlength: 60, placeholder: 'For example: My iPhone' });
        pk.append(C.field('Name for this phone or device', nm), el('button', { class: 'btn btn-small', type: 'button', text: 'Add a phone or passkey', on: { click: function () {
          authPost('passkey/begin').then(function (o) {
            var p = o.publicKey;
            return navigator.credentials.create({ publicKey: { challenge: b64.dec(p.challenge), rp: p.rp, user: { id: b64.dec(p.user.id), name: p.user.name, displayName: p.user.displayName }, pubKeyCredParams: p.pubKeyCredParams, timeout: p.timeout,
              attestation: p.attestation, authenticatorSelection: p.authenticatorSelection, excludeCredentials: (p.excludeCredentials || []).map(function (c) { return { type: c.type, id: b64.dec(c.id) }; }) } }).then(function (cred) {
              return authPost('passkey/finish', { challengeId: o.challengeId, name: nm.value, credential: { id: cred.id, response: { clientDataJSON: b64.enc(cred.response.clientDataJSON), attestationObject: b64.enc(cred.response.attestationObject) } } });
            });
          }).then(function () { C.say('Passkey added.'); return C.api('me').then(function (m) { C.me = m.me; location.reload(); }); })
            .catch(function (e) { C.say(e && e.name === 'NotAllowedError' ? 'That was cancelled or timed out. Please try again.' : (e.message || 'Could not add the passkey.'), true); });
        } } }));
      }).catch(C.fail);
    }
    drawKeys();
    v.append(pk);

    // Alerts on this phone or computer when a new case arrives. The alert never contains names or health details.
    if (C.can('cases.view')) {
      var al = C.section('Alerts on this device');
      var drawAlerts = function () {
        al.replaceChildren(el('h2', { text: 'Alerts on this device' }));
        var ios = /iPhone|iPad|iPod/.test(navigator.userAgent), installed = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
        if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
          al.append(el('p', { class: 'c-note', text: ios && !installed ? 'On iPhone, first add the console to your Home Screen: tap Share, then Add to Home Screen, and open it from there. Then come back here.' : 'This browser cannot show alerts. Try a recent Chrome, Edge, Safari or Firefox, or install the console as an app.' }));
          return;
        }
        al.append(el('p', { class: 'c-note', text: 'Get an alert on this device when a new case arrives, even when the console is closed. The alert only says that a case is waiting. It never shows a name or health details.' }));
        navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription().then(function (sub) { return [reg, sub]; }); }).then(function (r) {
          var reg = r[0], sub = r[1];
          if (sub) {
            al.append(el('p', {}, C.tag('On', 'good'), ' This device will be alerted.'),
              el('div', { class: 'c-actions left' },
                el('button', { class: 'btn btn-small', type: 'button', text: 'Send a test alert', on: { click: function () { C.api('push/test', {}).then(function (x) { C.say(x.sent ? 'Test alert sent.' : 'Nothing was sent. Check that alerts are allowed for this site.', !x.sent); }).catch(C.fail); } } }),
                el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Turn off on this device', on: { click: function () { var ep = sub.endpoint; sub.unsubscribe().then(function () { return C.api('push/unsubscribe', { endpoint: ep }); }).then(function () { C.say('Alerts turned off on this device.'); drawAlerts(); }).catch(C.fail); } } })));
            return;
          }
          if (Notification.permission === 'denied') { al.append(el('p', { class: 'c-alert', role: 'alert', text: 'Alerts are blocked for this site in your browser settings. Allow notifications for this site, then come back.' })); return; }
          al.append(el('button', { class: 'btn btn-small', type: 'button', text: 'Turn on alerts on this device', on: { click: function () {
            Notification.requestPermission().then(function (perm) {
              if (perm !== 'granted') { C.say('Alerts were not allowed.', true); return; }
              return C.api('push/key').then(function (k) {
                return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64.dec(k.key) });
              }).then(function (s2) { return C.api('push/subscribe', { subscription: s2.toJSON() }); }).then(function () { C.say('Alerts are on for this device.'); drawAlerts(); });
            }).catch(function (e) { C.say((e && e.message) || 'Could not turn on alerts.', true); });
          } } }));
        }).catch(function () { al.append(el('p', { class: 'c-note', text: 'Alerts are not ready yet. Reload the page and try again.' })); });
      };
      drawAlerts(); v.append(al);
    }
    return v;
  });

  // ============ Staff
  C.route('staff', 'Staff', 'staff.edit', function () {
    return C.api('staff').then(function (r) {
      var roleOptions = Object.keys(r.roles).filter(function (k) { return C.me.role === 'superadmin' || ['superadmin', 'owner'].indexOf(k) < 0; }).map(function (k) { return [k, r.roles[k]]; });
      function tempDialog(name, pw) {
        C.dialog({ title: 'One-time password for ' + name, submit: 'Done', body: el('div', {}, el('p', { class: 'c-note', text: 'Shown only once. They must choose a new password when they sign in.' }), el('p', {}, el('code', { class: 'c-key', text: pw })), el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Copy', on: { click: function () { navigator.clipboard && navigator.clipboard.writeText(pw).then(function () { C.say('Copied.'); }); } } })), onSubmit: function () { return Promise.resolve(); } });
      }
      function staffDialog(s) {
        var isNew = !s; s = s || { role: 'coordinator', active: 1 };
        var tools = isNew ? null : el('div', { class: 'c-actions left' },
          el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Reset password', on: { click: function () { C.api('staff/' + s.id + '/update', { reset_password: true }).then(function (res) { tempDialog(s.name, res.tempPassword); }).catch(C.fail); } } }),
          s.mfa_on ? el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Reset authenticator and passkeys', on: { click: function () { C.api('staff/' + s.id + '/update', { reset_mfa: true }).then(function () { C.say('Authenticator and passkeys reset. They set them up again at next sign-in.'); C.render(); }).catch(C.fail); } } }) : null);
        var f = { name: C.input('text', s.name || '', { required: true }), email: C.input('email', s.email || '', { required: true, disabled: !isNew }), role: C.select(roleOptions, s.role) }, act = C.check('Can sign in', !!s.active);
        C.dialog({ title: isNew ? 'Add a staff member' : 'Edit ' + s.name, intro: isNew ? 'You will be shown a one-time password. Give it to them in person or by phone. They choose their own when they first sign in.' : '',
          body: el('div', {}, C.field('Name', f.name), C.field('Email', f.email), C.field('Role', f.role), isNew ? null : act.box, tools),
          onSubmit: function () { return (isNew ? C.api('staff', { name: f.name.value, email: f.email.value, role: f.role.value }) : C.api('staff/' + s.id + '/update', { name: f.name.value, role: f.role.value, active: act.input.checked })).then(function (res) { if (res.tempPassword) tempDialog(f.name.value, res.tempPassword); else C.say('Saved.'); C.render(); }); } });
      }
      return el('div', {}, C.h('Staff', 1), el('p', { class: 'c-note', text: 'Each role sees only what it needs. Coordinators see health details; finance sees money; administrators see settings.' }),
        C.table(['Name', 'Email', 'Role', 'Last seen', 'Two-step', 'Status', ''], r.staff.map(function (s) {
          return [s.name, s.email, r.roles[s.role] || s.role, s.last_seen ? C.dateTime(s.last_seen) : 'Never', s.mfa_on ? C.tag('On', 'good') : C.tag('Off'), s.active ? C.tag('Active', 'good') : C.tag('Switched off', 'warn'), el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Edit', on: { click: function () { staffDialog(s); } } })];
        })), el('button', { class: 'btn btn-small', type: 'button', text: 'Add a staff member', on: { click: function () { staffDialog(null); } } }));
    });
  });

  // ============ Audit log
  C.route('audit', 'Activity log', 'audit.view', function () {
    var f = { entity: '', actor: '', action: '', from: '', to: '', q: '' }, body = el('div'), more = el('div'), result = el('p', { class: 'c-note', role: 'status' }), oldest = 0, count = 0, tbody = null;
    var selEntity = C.select([['', 'Everything'], ['case', 'Cases'], ['client', 'Clients'], ['provider', 'Providers'], ['invoice', 'Invoices'], ['settings', 'Settings'], ['staff', 'Staff and sign-ins'], ['service', 'Services'], ['audit', 'The log itself']], '', { on: { change: function () { f.entity = this.value; load(true); } } });
    var selActor = C.select([['', 'Anyone']], '', { on: { change: function () { f.actor = this.value; load(true); } } });
    var selAction = C.select([['', 'Any action']], '', { on: { change: function () { f.action = this.value; load(true); } } });
    var from = C.input('date', '', { on: { change: function () { f.from = this.value; load(true); } } }), to = C.input('date', '', { on: { change: function () { f.to = this.value; load(true); } } });
    var search = C.input('search', '', { placeholder: 'Words, case reference or email', on: { input: function () { clearTimeout(search.t); var me = this; search.t = setTimeout(function () { f.q = me.value; load(true); }, 350); } } });
    function fill(sel, first, values) { var keep = sel.value; sel.replaceChildren(el('option', { value: '', text: first })); values.forEach(function (v) { sel.append(el('option', { value: v, text: sel === selAction ? C.label(v) : v })); }); sel.value = keep; }
    function rowOf(e) { var tr = el('tr', {}, [C.dateTime(e.at), e.actor || 'system', C.label(e.entity) + ' · ' + C.label(e.action), e.detail || ''].map(function (c) { return el('td', {}, c); })); return tr; }
    function load(fresh) {
      var q = Object.assign({ limit: 100 }, f); if (!fresh && oldest) q.before = oldest;
      return C.api('audit?' + C.qs(q)).then(function (r) {
        if (fresh) {
          count = 0; oldest = 0; body.replaceChildren();
          if (r.actors) { fill(selActor, 'Anyone', r.actors); fill(selAction, 'Any action', r.actions); }
          if (!r.events.length) { body.append(el('p', { class: 'c-note', text: 'Nothing recorded for these filters.' })); more.replaceChildren(); return; }
          tbody = el('tbody');
          body.append(el('div', { class: 'c-tablewrap' }, el('table', { class: 'c-table' }, el('thead', {}, el('tr', {}, ['When', 'Who', 'What', 'Detail'].map(function (h) { return el('th', { scope: 'col', text: h }); }))), tbody)));
        }
        r.events.forEach(function (e) { tbody.append(rowOf(e)); oldest = e.id; count++; });
        more.replaceChildren(r.more ? el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Show older entries', on: { click: function () { load(false); } } }) : el('p', { class: 'c-note', text: count + ' entries shown.' }));
      }).catch(C.fail);
    }
    var exportLink = C.can('audit.export') ? el('a', { class: 'btn btn-ghost btn-small', href: '#', text: 'Download as a spreadsheet (CSV)', on: { click: function (e) { e.preventDefault(); location.href = '/api/admin/audit/export?' + C.qs(f); } } }) : null;
    var checkBtn = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Check the log is intact', on: { click: function () {
      C.api('audit/verify').then(function (r) { result.textContent = r.ok ? 'The log is intact (' + r.checked + ' protected entries checked).' : 'Warning: ' + r.reason + ' (entry ' + r.brokenAt + ').'; result.className = r.ok ? 'c-note' : 'c-error'; }).catch(C.fail);
    } } });
    var v = el('div', {}, C.h('Activity log', 1), el('p', { class: 'c-note', text: 'Everything done in the system: sign-ins (with where from), who opened or changed a record, payments, settings and staff changes. Entries are chained together, so an entry that was removed or edited afterwards is detected.' }),
      el('div', { class: 'c-filters' }, C.field('Area', selEntity), C.field('Who', selActor), C.field('Action', selAction), C.field('From', from), C.field('To', to), C.field('Search', search)),
      el('div', { class: 'c-actions left' }, checkBtn, exportLink), result, body, more);

    // Who is signed in right now (owner and super administrator).
    if (C.can('sessions.manage')) {
      var live = el('div');
      var drawLive = function () {
        C.api('sessions').then(function (r) {
          live.replaceChildren(C.table(['Person', 'Signed in', 'Last active', 'From', ''], r.sessions.map(function (x) {
            var mine = x.id === r.current;
            return [el('div', {}, x.name, el('div', { class: 'c-sub', text: x.email })), C.dateTime(x.created_at), C.dateTime(x.last_seen), (x.ip || '') + (x.agent ? ' · ' + String(x.agent).slice(0, 60) : ''),
              mine ? C.tag('This device', 'good') : el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Sign out', on: { click: function () { C.api('sessions/' + x.id + '/end', {}).then(function () { C.say('Signed out.'); drawLive(); load(true); }).catch(C.fail); } } })];
          }), 'Nobody is signed in.'));
        }).catch(C.fail);
      };
      v.append(el('h2', { text: 'Signed in now' }), live); drawLive();
    }
    load(true); return v;
  });
})();
