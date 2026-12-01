#!/usr/bin/env node
/**
 * Finds the web API used by the printer's own dashboard
 * (https://<printer>/printerdashboard), so the print agent can read the real
 * card counter and ribbon level. Read-only: it only downloads pages.
 *
 *   node printer-api-probe.mjs                 (uses 192.168.51.189)
 *   node printer-api-probe.mjs 192.168.51.189
 *
 * Send the output to the developer.
 */
import https from 'node:https';

const host = process.argv[2] || '192.168.51.189';
const base = `https://${host}`;
const agent = new https.Agent({ rejectUnauthorized: false }); // printer uses a self-signed certificate

const get = (path) => new Promise((resolve) => {
  const url = path.startsWith('http') ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  const req = https.get(url, { agent, timeout: 8000, headers: { Accept: '*/*' } }, res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', d => { if (body.length < 3_000_000) body += d; });
    res.on('end', () => resolve({ url, status: res.statusCode, type: res.headers['content-type'] || '', body }));
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', e => resolve({ url, status: 0, type: '', body: '', error: e.message }));
});

const main = async () => {
  console.log(`Printer: ${base}\n`);
  const pages = ['/', '/printerdashboard'];
  const scripts = new Set();
  for (const p of pages) {
    const r = await get(p);
    console.log(`GET ${p} -> ${r.status} ${r.type}${r.error ? ' ' + r.error : ''}`);
    for (const m of r.body.matchAll(/src=["']([^"']+\.js[^"']*)["']/g)) scripts.add(m[1]);
  }

  const paths = new Set();
  const pattern = /["'`](\/?(?:api|rest|cgi-bin|cgi|v1|v2|ws|services?|printer|supplies|supply|status|counters?|device|ribbon|config)[A-Za-z0-9_\-/.?=&{}$]{1,100})["'`]/gi;
  for (const s of scripts) {
    const r = await get(s);
    console.log(`JS  ${s} -> ${r.status} (${r.body.length} bytes)`);
    for (const m of r.body.matchAll(pattern)) paths.add(m[1]);
  }

  console.log(`\n=== Paths found in the dashboard code (${paths.size}) ===`);
  [...paths].sort().forEach(p => console.log(p));

  // Try the most likely read-only endpoints and show a short sample of each answer
  const guesses = [...paths].filter(p => /suppl|status|counter|device|ribbon|summary|info/i.test(p) && !/[{}$]/.test(p)).slice(0, 25);
  if (guesses.length) {
    console.log('\n=== Sample responses ===');
    for (const g of guesses) {
      const r = await get(g.startsWith('/') ? g : `/${g}`);
      console.log(`\n--- GET ${g} -> ${r.status} ${r.type}`);
      console.log(r.body.slice(0, 600).replace(/\s+/g, ' '));
    }
  }
};

main().catch(e => { console.error(e); process.exit(1); });
