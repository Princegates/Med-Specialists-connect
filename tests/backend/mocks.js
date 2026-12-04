// Mock Paystack (port 9001) and mock Cloudflare Access key service (port 9002) for local tests.
const http = require('http'), crypto = require('crypto'), fs = require('fs');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
fs.writeFileSync(__dirname + '/keys.json', JSON.stringify({ privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
const inits = {}; const succeeded = new Set();
const body = (req) => new Promise((res) => { let d = ''; req.on('data', (c) => d += c); req.on('end', () => res(d)); });
http.createServer(async (req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'POST' && req.url === '/transaction/initialize') {
    if (!['Bearer sk_test_local_secret', 'Bearer sk_test_good'].includes(req.headers.authorization)) return send(401, { status: false });
    const b = JSON.parse(await body(req)); inits[b.reference] = b;
    return send(200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/mock-' + b.reference, reference: b.reference } });
  }
  if (req.method === 'POST' && req.url.startsWith('/mock/succeed/')) { succeeded.add(decodeURIComponent(req.url.split('/').pop())); return send(200, { ok: true }); }
  if (req.method === 'GET' && req.url.startsWith('/transaction/verify/')) {
    const ref = decodeURIComponent(req.url.split('/').pop()); const i = inits[ref];
    if (!i) return send(404, { status: false });
    return send(200, { status: true, data: { status: succeeded.has(ref) ? 'success' : 'abandoned', amount: i.amount, currency: i.currency, reference: ref, channel: 'mobile_money', metadata: i.metadata } });
  }
  if (req.method === 'GET' && req.url === '/balance') return req.headers.authorization === 'Bearer sk_test_good' || req.headers.authorization === 'Bearer sk_test_local_secret' ? send(200, { status: true, data: [] }) : send(401, { status: false });
  if (req.method === 'GET' && req.url === '/mock/inits') return send(200, inits);
  send(404, {});
}).listen(9001, '127.0.0.1');
http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ keys: [jwk] })); }).listen(9002, '127.0.0.1');
// Mock email services (Resend, Brevo, SendGrid) on port 9003. Records every message; a key containing 'bad' is refused.
const emails = [], pushes = [], texts = [];
http.createServer(async (req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/mock/emails') return send(200, emails);
  if (req.method === 'POST' && req.url === '/mock/reset') { emails.length = 0; pushes.length = 0; texts.length = 0; return send(200, { ok: true }); }
  // Mock Hubtel: records each text message. A Client Secret containing 'bad' is refused (401), as Hubtel does for wrong keys.
  if (req.method === 'GET' && req.url === '/mock/sms') return send(200, texts);
  if (req.method === 'POST' && req.url === '/v1/messages/send') {
    const auth = req.headers.authorization || '', b = JSON.parse((await body(req)) || '{}');
    const cred = Buffer.from(auth.replace('Basic ', ''), 'base64').toString();
    if (!auth.startsWith('Basic ') || cred.includes('bad')) return send(401, { message: 'Unauthorized' });
    texts.push({ cred, body: b });
    return send(200, { rate: 1, messageId: 'mock-' + texts.length, status: 0, networkId: '62002' });
  }
  // Mock push service: records every push it receives. A path containing 'gone' answers 410, as a real service does for a dead subscription.
  if (req.method === 'GET' && req.url === '/mock/pushes') return send(200, pushes);
  if (req.method === 'POST' && req.url.startsWith('/push/')) { await body(req); pushes.push({ path: req.url, headers: req.headers }); res.writeHead(req.url.includes('gone') ? 410 : 201); return res.end(); }
  const provider = req.url === '/emails' ? 'resend' : req.url === '/v3/smtp/email' ? 'brevo' : req.url === '/v3/mail/send' ? 'sendgrid' : null;
  if (!provider) return send(404, {});
  const key = provider === 'brevo' ? req.headers['api-key'] : (req.headers.authorization || '').replace('Bearer ', '');
  const b = JSON.parse(await body(req));
  if (!key || key.includes('bad')) return send(401, { message: 'invalid key' });
  emails.push({ provider, key, body: b });
  send(200, { id: 'mock' });
}).listen(9003, '127.0.0.1');
console.log('mocks up');
