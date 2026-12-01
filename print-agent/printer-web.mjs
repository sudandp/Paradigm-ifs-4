/**
 * Reads the Entrust Sigma printer's own web API (the one behind
 * https://<printer>/printerdashboard): exact card counters, ribbon/supplies,
 * printer state and active error conditions. Read-only.
 *
 *   POST /api/users/authenticate.php  {userId, password}  -> cookies "token" (15 min) + "CSRF-TOKEN"
 *   GET  /api/printer/printerStatus.php      counters, conditions, supplies, jobs
 *   GET  /api/printer/printerConditions.php  state (Idle/Busy/...), job queue state, conditions
 *   Header on every call: X-CSRF-TOKEN: <CSRF-TOKEN cookie>
 */
import https from 'node:https';

export class PrinterWeb {
  constructor({ host, user, password }) {
    this.api = `https://${host}/api`;
    this.user = user;
    this.password = password;
    this.agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true }); // self-signed certificate
    this.jar = new Map();
  }

  request(method, path, body) {
    return new Promise(resolve => {
      const data = body == null ? null : Buffer.from(JSON.stringify(body));
      const headers = { Accept: 'application/json, text/plain, */*' };
      if (this.jar.size) headers.Cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (this.jar.get('CSRF-TOKEN')) headers['X-CSRF-TOKEN'] = this.jar.get('CSRF-TOKEN');
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      const r = https.request(`${this.api}${path}`, { method, agent: this.agent, timeout: 15000, headers }, res => {
        for (const c of res.headers['set-cookie'] || []) {
          const kv = c.split(';')[0];
          const i = kv.indexOf('=');
          this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
        }
        let out = '';
        res.setEncoding('utf8');
        res.on('data', d => { if (out.length < 8_000_000) out += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: out }));
      });
      r.on('timeout', () => r.destroy(new Error('timeout')));
      r.on('error', e => resolve({ status: 0, body: '', error: e.message }));
      if (data) r.write(data);
      r.end();
    });
  }

  async login() {
    this.jar.clear();
    const r = await this.request('POST', '/users/authenticate.php', { userId: this.user, password: this.password });
    if (r.status !== 200) throw new Error(r.error || `printer login failed (HTTP ${r.status})`);
  }

  /** GET JSON, logging in first / again when the 15-minute session has expired. */
  async get(path) {
    if (!this.jar.has('token')) await this.login();
    let r = await this.request('GET', path);
    if (r.status === 401) { await this.login(); r = await this.request('GET', path); }
    if (r.status !== 200) throw new Error(r.error || `printer API ${path} HTTP ${r.status}`);
    try { return JSON.parse(r.body); } catch { throw new Error(`printer API ${path}: not JSON`); }
  }

  /** One snapshot for the app. */
  async read() {
    const status = await this.get('/printer/printerStatus.php');
    const cond = await this.get('/printer/printerConditions.php').catch(() => ({}));

    const c = Object.fromEntries((status.counters || []).map(x => [x.name, x.value]));
    const counters = {
      goodCards: c.GoodCards ?? null,                     // = "Cards Printed" on the printer dashboard
      cardsPicked: c.CardsPickedInputHopper1 ?? null,
      cardsPickedException: c.CardsPickedInputHopperException ?? null,
      jobsSucceeded: c.PrintJobsSucceeded ?? null,
      jobsFailed: c.PrintJobsFailed ?? null,
      lostCards: c.LostCards ?? null,
      sinceCleaning: c.CardsPickedSinceCleaningCard ?? null,
      cleaningRuns: c.CleaningCardsRun ?? null,
      printHeadCycles: c.PrintHeadCycles ?? null,
    };

    // Active problems = conditions not resolved, above "Notice"
    const conditions = [...(cond.conditions || []), ...(status.conditions || [])];
    const seen = new Set();
    const active = conditions
      .filter(x => x && x.state !== 'Resolved' && x.severity !== 'Notice' && x.code)
      .filter(x => { const k = `${x.code}-${x.jobId}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map(x => ({ code: x.code, hex: `0x${Number(x.code).toString(16).toUpperCase().padStart(8, '0')}`, severity: x.severity, module: x.module, state: x.state }));

    const supplies = status.supplies ?? cond.supplies ?? null;
    return {
      at: new Date().toISOString(),
      state: cond.state || status.state || null,          // Idle / Busy / ...
      queue: cond.jobQueueStates || status.jobQueueStates || null,
      power: cond.powerStates || status.powerStates || null,
      counters,
      active,
      supplies,
      ribbon: ribbonFromSupplies(supplies),
    };
  }
}

/**
 * Pull the ribbon level out of the "supplies" section. The exact field names
 * vary by firmware, so look for a percentage / remaining value on the entry
 * whose type mentions the ribbon.
 */
export const ribbonFromSupplies = (supplies) => {
  if (!supplies) return null;
  const list = Array.isArray(supplies) ? supplies : (supplies.supply || supplies.supplies || Object.values(supplies));
  const items = (Array.isArray(list) ? list : [list]).filter(x => x && typeof x === 'object');
  // Sigma DSE: { module: "Printer-Ribbon", installed, percentRemain, partNumber, lotCode, serialNumber, ... }
  const rib = items.find(x => /ribbon/i.test(String(x.module || x.supplyType || x.name || '')));
  if (!rib) return null;
  if (rib.installed === false) return { installed: false, percent: 0, partNumber: null, lotCode: null, serialNumber: null };
  const pct = Number(rib.percentRemain ?? rib.percentRemaining ?? rib.supplyLevel ?? rib.level);
  return {
    installed: true,
    percent: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null,
    partNumber: rib.partNumber ? String(rib.partNumber) : null,
    lotCode: rib.lotCode || null,
    serialNumber: rib.serialNumber || null,
  };
};
