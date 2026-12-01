#!/usr/bin/env node
/**
 * Step 4: log in (POST /api/users/authenticate.php), then read the printer
 * the way the dashboard does: cookies + a single "X-CSRF-TOKEN" header.
 * Tries a few token variants and prints the full answers. Read-only.
 *
 *   node printer-api-probe4.mjs 192.168.51.189 admin YOUR_PASSWORD > api4.txt
 */
import https from 'node:https';

const host = process.argv[2] || '192.168.51.189';
const user = process.argv[3] || '';
const pass = process.argv[4] || '';
const api = `https://${host}/api`;
const agent = new https.Agent({ rejectUnauthorized: false });
const jar = new Map();
const attrs = new Map();

const request = (method, url, body, headers = {}) => new Promise(resolve => {
  const data = body == null ? null : Buffer.from(body);
  const h = { Accept: 'application/json, text/plain, */*', ...headers };
  if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  if (data) h['Content-Length'] = data.length;
  const r = https.request(url, { method, agent, timeout: 15000, headers: h }, res => {
    for (const c of res.headers['set-cookie'] || []) {
      const parts = c.split(';');
      const kv = parts[0];
      const i = kv.indexOf('=');
      const name = kv.slice(0, i).trim();
      jar.set(name, kv.slice(i + 1).trim());
      attrs.set(name, parts.slice(1).map(s => s.trim()).join('; '));
    }
    let out = '';
    res.setEncoding('utf8');
    res.on('data', d => { if (out.length < 2_000_000) out += d; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: out }));
  });
  r.on('timeout', () => r.destroy(new Error('timeout')));
  r.on('error', e => resolve({ status: 0, type: '', body: '', error: e.message }));
  if (data) r.write(data);
  r.end();
});

const login = async () => {
  jar.clear();
  const r = await request('POST', `${api}/users/authenticate.php`, JSON.stringify({ userId: user, password: pass }),
    { 'Content-Type': 'application/json' });
  return r.status === 200;
};

const main = async () => {
  if (!user) { console.log('Usage: node printer-api-probe4.mjs <ip> <user> <password> > api4.txt'); return; }
  if (!(await login())) { console.log('Login failed'); return; }
  console.log('Login OK. Cookies:', [...jar.keys()].join(', '));
  for (const [k, a] of attrs) console.log(`  ${k}: length ${jar.get(k).length}; attributes: ${a}`);

  const raw = jar.get('CSRF-TOKEN') || '';
  const variants = [
    ['X-CSRF-TOKEN raw', { 'X-CSRF-TOKEN': raw }],
    ['X-CSRF-TOKEN decoded', { 'X-CSRF-TOKEN': decodeURIComponent(raw) }],
    ['X-CSRF-TOKEN unquoted', { 'X-CSRF-TOKEN': decodeURIComponent(raw).replace(/^"|"$/g, '') }],
    ['Bearer token cookie', { 'X-CSRF-TOKEN': decodeURIComponent(raw), Authorization: `Bearer ${decodeURIComponent(jar.get('token') || '')}` }],
  ];

  let ok = null;
  for (const [name, headers] of variants) {
    const r = await request('GET', `${api}/printer/printerStatus.php`, null, headers);
    console.log(`\n[${name}] printerStatus -> ${r.status} ${r.body.slice(0, 150)}`);
    if (r.status === 200) { ok = headers; break; }
    await login(); // fresh session for the next variant
  }

  if (!ok) { console.log('\nNo variant worked — send this file to the developer.'); return; }

  for (const p of ['printerInfo', 'printerStatus', 'printerConditions', 'printerSensors']) {
    const r = await request('GET', `${api}/printer/${p}.php`, null, ok);
    console.log(`\n=== ${p} -> ${r.status} ${r.type}\n${r.body.slice(0, 12000)}`);
  }
};

main().catch(e => { console.error(e); process.exit(1); });
