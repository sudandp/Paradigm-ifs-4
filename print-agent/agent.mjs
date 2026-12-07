#!/usr/bin/env node
/**
 * Paradigm ID card print agent — runs on the Windows Server that has the
 * Entrust Sigma DSE (PX41) installed with the Entrust XPS Card Printer Driver.
 *
 * Every few seconds it claims queued cards from Supabase (RPC
 * agent_claim_id_card_jobs, authenticated by the agent token), prints the
 * front/back PNGs through print-card.ps1, waits for the Windows spooler to
 * finish the job, and reports printed / failed back (agent_report_id_card_job).
 *
 * Node 18+ (uses built-in fetch). No npm packages needed.
 *   node agent.mjs            run forever
 *   node agent.mjs --test     print a test card (no Supabase) and exit
 *   node agent.mjs --status   show the printer state (ribbon / cards / errors) and exit
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrinterWeb } from './printer-web.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(HERE, 'config.json');
const PS_SCRIPT = path.join(HERE, 'print-card.ps1');
const WORK_DIR = path.join(os.tmpdir(), 'paradigm-id-cards');

const log = (...a) => console.log(new Date().toISOString(), ...a);

const loadConfig = async () => {
  if (!existsSync(CONFIG_PATH)) {
    console.error(`Missing ${CONFIG_PATH}. Copy config.example.json to config.json and fill it in.`);
    process.exit(1);
  }
  const cfg = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  for (const k of ['supabaseUrl', 'supabaseAnonKey', 'agentToken', 'printerName']) {
    if (!cfg[k] || String(cfg[k]).includes('PASTE')) {
      console.error(`config.json: "${k}" is not set`);
      process.exit(1);
    }
  }
  return {
    pollSeconds: 10,
    duplex: true,
    jobTimeoutSeconds: 300,
    ...cfg,
    supabaseUrl: cfg.supabaseUrl.replace(/\/+$/, ''),
  };
};

const rpc = async (cfg, fn, body) => {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: cfg.supabaseAnonKey,
      Authorization: `Bearer ${cfg.supabaseAnonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${fn} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};

/** Run print-card.ps1; resolves with its last output line, rejects with its error text. */
const runPrint = (cfg, args) =>
  new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_SCRIPT,
      '-PrinterName', cfg.printerName,
      '-Front', args.front,
      ...(args.back ? ['-Back', args.back] : []),
      '-DocName', args.docName,
      '-Copies', String(args.copies || 1),
      '-Duplex', cfg.duplex && (args.back || args.front === '__TEST__') ? '1' : '0',
      '-TimeoutSeconds', String(cfg.jobTimeoutSeconds),
      '-OffsetXmm', String(cfg.offsetXmm || 0),
      '-OffsetYmm', String(cfg.offsetYmm || 0),
      '-ScalePercent', String(cfg.scalePercent || 100),
      '-RotateBack', cfg.rotateBack180 ? '1' : '0',
    ], { windowsHide: true });
    let out = '';
    let err = '';
    ps.stdout.on('data', d => { out += d; });
    ps.stderr.on('data', d => { err += d; });
    ps.on('error', reject);
    ps.on('close', code => {
      const last = out.trim().split(/\r?\n/).pop() || '';
      if (code === 0 && last.startsWith('OK')) resolve(last);
      else reject(new Error((err.trim() || last || `print-card.ps1 exited ${code}`).slice(0, 480)));
    });
  });

const STATUS_SCRIPT = path.join(HERE, 'printer-status.ps1');

/**
 * Printer state from Windows (printer-status.ps1), mapped to card-printer terms:
 * toner = ribbon, paper = cards. Returns { ok, code, message, raw }.
 */
const printerInfo = (cfg) =>
  new Promise(resolve => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', STATUS_SCRIPT, '-PrinterName', cfg.printerName], { windowsHide: true });
    let out = '';
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      try { ps.kill(); } catch {}
      done({ ok: false, code: 'unknown', message: 'Printer status check timed out', raw: {} });
    }, 20_000);
    ps.stdout.on('data', d => { out += d; });
    ps.on('error', () => done({ ok: false, code: 'unknown', message: 'Could not read printer status', raw: {} }));
    ps.on('close', () => {
      let raw = {};
      try { raw = JSON.parse(out.trim().split(/\r?\n/).pop() || '{}'); } catch { /* keep {} */ }
      done(mapPrinterState(raw));
    });
  });

// Win32_Printer.DetectedErrorState
const DETECTED = {
  3: ['cards_low', 'Cards running low in the hopper'],
  4: ['no_cards', 'No cards — load cards in the input hopper'],
  5: ['ribbon_low', 'Ribbon running low'],
  6: ['ribbon_out', 'Ribbon out — replace the ribbon'],
  7: ['cover_open', 'Printer cover is open'],
  8: ['card_jam', 'Card jam — open the printer and remove the card'],
  9: ['offline', 'Printer is offline'],
  10: ['service', 'Printer needs attention (service requested)'],
  11: ['output_full', 'Output hopper is full — remove printed cards'],
};
// Get-Printer PrinterStatus flags, most serious first
const FLAGS = [
  [/NoToner/i, 'ribbon_out', 'Ribbon out — replace the ribbon'],
  [/PaperOut/i, 'no_cards', 'No cards — load cards in the input hopper'],
  [/PaperJam/i, 'card_jam', 'Card jam — open the printer and remove the card'],
  [/DoorOpen/i, 'cover_open', 'Printer cover is open'],
  [/Offline|NotAvailable/i, 'offline', 'Printer is offline — check power and USB/network cable'],
  [/UserIntervention/i, 'attention', 'Printer needs attention — check the printer display'],
  [/OutputBinFull/i, 'output_full', 'Output hopper is full — remove printed cards'],
  [/TonerLow/i, 'ribbon_low', 'Ribbon running low'],
  [/PaperProblem|Error/i, 'error', 'Printer error — check the printer display'],
];

const mapPrinterState = (raw) => {
  if (!raw || raw.found === false) return { ok: false, code: 'not_found', message: 'Printer not found on the server — check printerName in config.json', raw };
  const status = String(raw.status || '');
  for (const [re, code, message] of FLAGS) if (re.test(status)) return { ok: code === 'ribbon_low', code, message, raw };
  const det = DETECTED[raw.detected];
  if (det) return { ok: det[0] === 'ribbon_low' || det[0] === 'cards_low', code: det[0], message: det[1], raw };
  if (raw.workOffline) return { ok: false, code: 'offline', message: 'Printer is set to "Use printer offline"', raw };
  if ((raw.jobErrors || []).length) return { ok: false, code: 'job_error', message: `Print job stuck: ${raw.jobErrors[0]} — check the printer`, raw };
  return { ok: true, code: 'ok', message: 'Ready', raw };
};

const printJob = async (cfg, job) => {
  const dir = path.join(WORK_DIR, job.id);
  await mkdir(dir, { recursive: true });
  try {
    const front = path.join(dir, 'front.png');
    await writeFile(front, Buffer.from(job.front_png, 'base64'));
    let back = null;
    if (job.back_png) {
      back = path.join(dir, 'back.png');
      await writeFile(back, Buffer.from(job.back_png, 'base64'));
    }
    return await runPrint(cfg, { front, back, copies: job.copies, docName: `IDCARD-${job.id}` });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
};

/** Printer's own web API (exact counters, ribbon, Entrust error codes) if configured. */
const makeWeb = (cfg) => (cfg.printerWeb?.host && cfg.printerWeb?.user && cfg.printerWeb?.password && !String(cfg.printerWeb.password).includes('PASTE')
  ? new PrinterWeb(cfg.printerWeb) : null);

/** Windows state + printer web data; real printer errors override the Windows guess. */
const fullState = async (cfg, web) => {
  const st = await printerInfo(cfg);
  if (!web) return st;
  try {
    const w = await web.read();
    st.web = { ...w, supplies: undefined }; // supplies raw kept out of the database row
    st.webSupplies = w.supplies ? JSON.stringify(w.supplies).slice(0, 4000) : null;
    if (w.active.length) {
      const e = w.active[0];
      st.ok = false;
      st.code = `printer_${e.hex}`;
      st.message = `Printer error ${e.hex} (${e.severity}${e.module ? `, ${e.module}` : ''}) — see the printer dashboard: Troubleshooting > Error code lookup`;
    } else if (w.ribbon?.percent != null && w.ribbon.percent <= 5) {
      st.ok = false;
      st.code = 'ribbon_out';
      st.message = `Ribbon almost empty (${w.ribbon.percent}%) — replace the ribbon`;
    }
  } catch (e) {
    st.web = { error: e.message, at: new Date().toISOString() };
  }
  return st;
};

const runStatus = async (cfg) => {
  const web = makeWeb(cfg);
  const st = await fullState(cfg, web);
  log(`Printer state: ${st.code} — ${st.message}`);
  log(`Windows reports: ${JSON.stringify(st.raw)}`);
  if (!web) { log('Printer web API not configured (config.json > printerWeb) — counters/ribbon from the printer are not read.'); return; }
  log(`Printer web: ${JSON.stringify({ ...st.web, at: undefined }, null, 2)}`);
  log(`Supplies (raw): ${st.webSupplies || 'none returned'}`);
};

const runTest = async (cfg) => {
  // print-card.ps1 draws a simple test card: verifies driver, card size and feed
  log(`Test print to "${cfg.printerName}"...`);
  log(await runPrint(cfg, { front: '__TEST__', back: null, copies: 1, docName: `IDCARD-TEST-${Date.now()}` }));
};

const main = async () => {
  const cfg = await loadConfig();
  await mkdir(WORK_DIR, { recursive: true });

  if (process.argv.includes('--test')) {
    await runTest(cfg);
    return;
  }
  if (process.argv.includes('--status')) {
    await runStatus(cfg);
    return;
  }

  log(`Paradigm ID card agent on ${os.hostname()} → printer "${cfg.printerName}", polling every ${cfg.pollSeconds}s`);
  const web = makeWeb(cfg);
  log(web ? `Reading printer counters / ribbon from https://${cfg.printerWeb.host}` : 'Printer web API not configured — using Windows status only');
  let info = await printerInfo(cfg);
  if (info.code === 'not_found') log(`WARNING: printer "${cfg.printerName}" not found. Check the name in Control Panel > Devices and Printers.`);
  let infoAt = 0;
  let lastCode = '';
  let backoff = 0;

  // Send the printer state to the app every minute, and at once when it changes
  const reportState = async (force = false) => {
    if (!force && Date.now() - infoAt < 60_000) return;
    info = await fullState(cfg, web);
    infoAt = Date.now();
    if (info.web?.error) log('Printer web API:', info.web.error);
    if (info.code !== lastCode) log(`Printer state: ${info.code} — ${info.message}`);
    lastCode = info.code;
    await rpc(cfg, 'agent_report_printer_state', { p_token: cfg.agentToken, p_state: info })
      .catch(e => { if (!/agent_report_printer_state/.test(e.message)) log('Could not report printer state:', e.message); });
  };

  for (;;) {
    try {
      await reportState();
      const jobs = await rpc(cfg, 'agent_claim_id_card_jobs', {
        p_token: cfg.agentToken,
        p_agent: { machine: os.hostname(), printer: cfg.printerName, printerStatus: info.code, driver: info.raw?.driver, version: '1.1.0' },
        p_limit: 5,
      });
      backoff = 0;
      for (const job of jobs || []) {
        log(`Printing ${job.employee_name} (${job.employee_id || job.id})...`);
        try {
          const msg = await printJob(cfg, job);
          log(`  ✓ ${msg}`);
          await rpc(cfg, 'agent_report_id_card_job', { p_token: cfg.agentToken, p_job_id: job.id, p_ok: true, p_message: msg, p_machine: os.hostname() });
        } catch (e) {
          // Add the printer's own state (ribbon out, no cards, jam...) to the error
          await reportState(true).catch(() => {});
          const reason = info.ok ? e.message : `${info.message} (${e.message})`;
          log(`  ✗ ${reason}`);
          await rpc(cfg, 'agent_report_id_card_job', { p_token: cfg.agentToken, p_job_id: job.id, p_ok: false, p_message: reason, p_machine: os.hostname() })
            .catch(re => log('  could not report failure:', re.message));
        }
      }
    } catch (e) {
      backoff = Math.min(backoff ? backoff * 2 : 15, 300);
      log(`Supabase error: ${e.message} — retrying in ${backoff}s`);
      if (/Invalid print agent token/.test(e.message)) log('The token in config.json does not match. Generate a new one in the app: ID Card Printing > Settings.');
    }
    await new Promise(r => setTimeout(r, (backoff || cfg.pollSeconds) * 1000));
  }
};

main().catch(e => { console.error(e); process.exit(1); });
