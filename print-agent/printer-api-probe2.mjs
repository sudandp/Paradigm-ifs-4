#!/usr/bin/env node
/**
 * Step 2: shows HOW the printer dashboard calls its API (method, body, login)
 * and tries the read-only calls. Does not change anything on the printer
 * (only status / info / conditions / sensors are requested).
 *
 *   node printer-api-probe2.mjs > api2.txt
 *   node printer-api-probe2.mjs 192.168.51.189 admin <password> > api2.txt   (if login is needed)
 *
 * Send api2.txt to the developer.
 */
import https from 'node:https';

const host = process.argv[2] || '192.168.51.189';
const user = process.argv[3] || '';
const pass = process.argv[4] || '';
const base = `https://${host}`;
const agent = new https.Agent({ rejectUnauthorized: false });
let cookie = '';

const req = (method, path, body, headers = {}) => new Promise(resolve => {
  const data = body == null ? null : Buffer.from(body);
  const r = https.request(`${base}${path}`, {
    method, agent, timeout: 10000,
    headers: {
      Accept: 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data ? { 'Content-Length': data.length } : {}),
      ...headers,
    },
  }, res => {
    const sc = res.headers['set-cookie'];
    if (sc) cookie = [cookie, ...sc.map(c => c.split(';')[0])].filter(Boolean).join('; ');
    let out = '';
    res.setEncoding('utf8');
    res.on('data', d => { if (out.length < 5_000_000) out += d; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: out }));
  });
  r.on('timeout', () => r.destroy(new Error('timeout')));
  r.on('error', e => resolve({ status: 0, type: '', body: '', error: e.message }));
  if (data) r.write(data);
  r.end();
});

const isHtml = r => /<html/i.test(r.body.slice(0, 200));
const show = (label, r) => {
  console.log(`\n--- ${label} -> ${r.status} ${r.type}${r.error ? ' ' + r.error : ''}`);
  console.log(isHtml(r) ? '(dashboard HTML page — not an API answer)' : r.body.slice(0, 1500));
};

const main = async () => {
  const html = (await req('GET', '/')).body;
  const js = [...html.matchAll(/src=["']([^"']+\.js[^"']*)["']/g)].map(m => m[1]);
  let code = '';
  for (const s of js) code += (await req('GET', s.startsWith('/') ? s : `/${s}`)).body + '\n';
  console.log(`Bundle size: ${code.length}`);

  // 1. every .php path in the code
  const php = [...new Set([...code.matchAll(/["'`]([^"'`\s]{0,80}\.php[^"'`\s]{0,60})["'`]/g)].map(m => m[1]))].sort();
  console.log(`\n=== All .php paths (${php.length}) ===`);
  php.forEach(p => console.log(p));

  // 2. code around the calls we care about (shows method / body / headers / login)
  const marks = ['printerStatus.php', 'printerInfo.php', 'printerConditions.php', 'printerSensors.php', 'login', 'Authorization', 'withCredentials', 'axios.create', 'baseURL'];
  console.log('\n=== Code around API calls ===');
  for (const m of marks) {
    let i = -1, n = 0;
    while ((i = code.indexOf(m, i + 1)) >= 0 && n < (m.endsWith('.php') ? 3 : 2)) {
      console.log(`\n[${m} #${++n}] ...${code.slice(Math.max(0, i - 450), i + 450).replace(/\s+/g, ' ')}...`);
    }
  }

  // 3. optional login (only if user/password given)
  if (user) {
    for (const path of php.filter(p => /login|auth|user/i.test(p)).slice(0, 4)) {
      show(`POST ${path} (json login)`, await req('POST', path.startsWith('/') ? path : `/${path}`,
        JSON.stringify({ userId: user, password: pass, username: user }), { 'Content-Type': 'application/json' }));
    }
  }

  // 4. try the read-only endpoints in common ways
  console.log('\n=== Read-only attempts ===');
  for (const p of ['/printer/printerStatus.php', '/printer/printerInfo.php', '/printer/printerConditions.php', '/printer/printerSensors.php']) {
    show(`POST ${p} (empty)`, await req('POST', p, ''));
    show(`POST ${p} (json {})`, await req('POST', p, '{}', { 'Content-Type': 'application/json' }));
    show(`POST ${p} (form)`, await req('POST', p, '', { 'Content-Type': 'application/x-www-form-urlencoded' }));
  }
};

main().catch(e => { console.error(e); process.exit(1); });
