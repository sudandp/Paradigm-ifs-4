#!/usr/bin/env node
/**
 * Step 3: log in to the printer's web API like the dashboard does, then read
 * status / info / conditions / sensors (read-only).
 *
 *   node printer-api-probe3.mjs 192.168.51.189 admin YOUR_PASSWORD > api3.txt
 *
 * The password is only sent to the printer; it is not written to the output.
 * Send api3.txt to the developer.
 */
import https from 'node:https';

const host = process.argv[2] || '192.168.51.189';
const user = process.argv[3] || '';
const pass = process.argv[4] || '';
const origin = `https://${host}`;
const agent = new https.Agent({ rejectUnauthorized: false });
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

const request = (method, url, body, headers = {}) => new Promise(resolve => {
  const data = body == null ? null : Buffer.from(body);
  const r = https.request(url, {
    method, agent, timeout: 15000,
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(jar.size ? { Cookie: cookieHeader() } : {}),
      ...(data ? { 'Content-Length': data.length } : {}),
      ...headers,
    },
  }, res => {
    for (const c of res.headers['set-cookie'] || []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    let out = '';
    res.setEncoding('utf8');
    res.on('data', d => { if (out.length < 6_000_000) out += d; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: out }));
  });
  r.on('timeout', () => r.destroy(new Error('timeout')));
  r.on('error', e => resolve({ status: 0, type: '', body: '', error: e.message }));
  if (data) r.write(data);
  r.end();
});

const isHtml = r => /<html/i.test(r.body.slice(0, 300));
const show = (label, r, max = 4000) => {
  console.log(`\n--- ${label} -> ${r.status} ${r.type}${r.error ? ' ' + r.error : ''}`);
  console.log(isHtml(r) ? '(dashboard HTML page — not an API answer)' : r.body.slice(0, max));
};

const main = async () => {
  const html = (await request('GET', `${origin}/`)).body;
  const scripts = [...html.matchAll(/src=["']([^"']+\.js[^"']*)["']/g)].map(m => m[1]);
  let code = '';
  for (const s of scripts) code += (await request('GET', s.startsWith('http') ? s : `${origin}${s.startsWith('/') ? '' : '/'}${s}`)).body;

  // 1. where apiUrl comes from, and the helper that adds headers (CSRF token)
  console.log('=== apiUrl definitions ===');
  const apiDefs = [...code.matchAll(/apiUrl\s*:\s*([^,}]{1,160})/g)].map(m => m[1]);
  [...new Set(apiDefs)].slice(0, 10).forEach(d => console.log('apiUrl:', d));
  console.log('\n=== Code around CSRF-TOKEN ===');
  let i = -1, n = 0;
  while ((i = code.indexOf('CSRF-TOKEN', i + 1)) >= 0 && n < 6) {
    console.log(`\n[#${++n}] ...${code.slice(Math.max(0, i - 400), i + 400).replace(/\s+/g, ' ')}...`);
  }

  // candidate API prefixes
  const literal = apiDefs.map(d => (d.match(/^["'`]([^"'`]*)["'`]/) || [])[1]).filter(x => x !== undefined);
  const prefixes = [...new Set([...literal.map(p => (p.startsWith('http') ? p : `${origin}${p}`)), `${origin}/api`, `${origin}/cgi-bin`, `${origin}:8443`, origin])];
  console.log('\nTrying API prefixes:', prefixes.join('  '));

  if (!user) {
    console.log('\nNo user/password given — run: node printer-api-probe3.mjs <ip> <user> <password> > api3.txt');
    return;
  }

  for (const api of prefixes) {
    jar.clear();
    const login = await request('POST', `${api}/users/authenticate.php`, JSON.stringify({ userId: user, password: pass }),
      { 'Content-Type': 'application/json' });
    show(`LOGIN ${api}/users/authenticate.php`, { ...login, body: login.body.replace(new RegExp(pass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '***') }, 800);
    console.log('Cookies received:', [...jar.keys()].join(', ') || '(none)');
    if (isHtml(login) || login.status === 0 || login.status === 404) continue;

    const token = jar.get('CSRF-TOKEN') || jar.get('csrf-token') || '';
    const auth = token ? { 'CSRF-TOKEN': token, 'X-CSRF-TOKEN': token, 'X-CSRF-Token': token } : {};
    for (const p of ['/printer/printerInfo.php', '/printer/printerStatus.php', '/printer/printerConditions.php', '/printer/printerSensors.php']) {
      show(`GET ${api}${p}`, await request('GET', `${api}${p}`, null, auth));
    }
    return;
  }
  console.log('\nNo prefix accepted the login — send this file to the developer.');
};

main().catch(e => { console.error(e); process.exit(1); });
