/**
 * Sync the ACTIVE SITES list (Ops / HR / Accounts incharge workbook) into Supabase.
 *
 *   node scripts/sync_active_sites_from_sheet.mjs "<path to .xlsx>"           -> dry run (no writes)
 *   node scripts/sync_active_sites_from_sheet.mjs "<path to .xlsx>" --apply   -> write changes
 *
 * What it does
 *   - Every site in the sheet is ACTIVE:
 *       * missing sites are created (entities + organizations + site_responsibility_matrix)
 *       * matrix incharges / billing company / cycle / take-over date are updated from the sheet
 *         (incharge changes are appended to change_log, like the admin UI does)
 *       * onboarding incharges: Southwall staff -> Bhaskar, Paradigm (PIFS/PPFMS) staff -> Chandana
 *   - Every other site is set INACTIVE (entities.is_active = false, matrix.is_active = false).
 *     Nothing is deleted, so employees and past submissions stay linked.
 *
 * Requires migration 20261201170000_site_active_status_and_onboarding_incharge.sql.
 */
import { createClient } from '@supabase/supabase-js';
import ExcelJS from 'exceljs';
import fs from 'fs';

const [, , xlsxPath, flag] = process.argv;
const APPLY = flag === '--apply';
if (!xlsxPath) {
  console.error('Usage: node scripts/sync_active_sites_from_sheet.mjs "<file.xlsx>" [--apply]');
  process.exit(1);
}

const env = fs.readFileSync('.env.local', 'utf8');
const getEnv = (k) => (env.match(new RegExp(`${k}\\s*=\\s*"?([^"\\n\\r]+)"?`)) || [])[1]?.trim();
const supabase = createClient(getEnv('VITE_SUPABASE_URL'), getEnv('SUPABASE_SERVICE_ROLE_KEY'));

const EFFECTIVE_FROM = '2026-12-01';
const PIFS_BLR_COMPANY_ID = 'comp_1774006215885';

// Sheet short name -> exact users.name (confirmed by the user)
const PEOPLE = {
  ops: {
    ISAAC: 'Isaac Roy', HARISH: 'Harish H P', VENKAT: 'Venkatachalam', SANDEEP: 'Sandeep B',
    KESHAV: 'Keshav Murthy', PRADEEP: 'Pradeepp Gangaiah', STANY: 'Stany  D Souza', ANKUR: 'Ankur',
  },
  hr: { CHENNAMMA: 'Chennamma', POOJA: 'Poojashree S', KAVYA: 'Kavya M' },
  accounts: { ARPITA: 'Arpitha Nairy', SINCHANA: 'Sinchana KM', RUTHVIK: 'Ruthvik Reddy', KAVYA: 'Kavya M' },
  onboardingParadigm: 'Chandana R',
  onboardingSouthwall: 'Bhaskar A',
};

// Display names stored in *_name columns (same spelling the app's normalizers produce)
const DISPLAY = {
  'Isaac Roy': 'Isaac Roy', 'Harish H P': 'Harish H P', Venkatachalam: 'Venkatachalam', 'Sandeep B': 'Sandeep B',
  'Keshav Murthy': 'Keshav Setlur', 'Pradeepp Gangaiah': 'Pradeepp Gangaiah', 'Stany  D Souza': 'Stany D Souza',
  Ankur: 'Ankur', Chennamma: 'Chennamma', 'Poojashree S': 'Poojashree S', 'Kavya M': 'Kavya M',
  'Arpitha Nairy': 'Arpitha Nair', 'Sinchana KM': 'Sinchana KM', 'Ruthvik Reddy': 'Ruthvik Reddy',
  'Chandana R': 'Chandana R', 'Bhaskar A': 'Baskar A',
};

const norm = (s) => String(s ?? '').toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9]/g, '');
const slugify = (s) => String(s).toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 55);

function normalizeCompany(raw) {
  const u = String(raw).toUpperCase();
  const pifs = u.includes('PIFS');
  const ppfms = u.includes('PPFMS');
  const sw = /SWLLP|\bSW\b|SOUTHWALL/.test(u);
  if (pifs && ppfms) return 'PIFS & PPFMS';
  if (pifs && sw) return 'PIFS & SWLLP';
  if (ppfms && sw) return 'PPFMS & SWLLP';
  if (pifs) return 'PIFS';
  if (ppfms) return 'PPFMS';
  if (sw) return 'SWLLP';
  return String(raw).trim();
}

/** Returns YYYY-MM-DD only when the sheet has a full date; year-only / blank -> null (keep existing). */
function parseDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/); // first date in "08/11/2017 & ..." / "11.8.2022"
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

async function readSheet() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (r) => rows.push(r.values.slice(1).map((v) => (v && typeof v === 'object' && !(v instanceof Date) ? v.text ?? v.result ?? '' : v))));
  const headerIdx = rows.findIndex((r) => r.some((c) => String(c).trim().toLowerCase() === 'client name'));
  if (headerIdx < 0) throw new Error('Header row with "Client Name" not found');
  const h = rows[headerIdx].map((c) => String(c).trim().toLowerCase());
  const col = (name) => h.findIndex((c) => c.startsWith(name));
  const C = { name: col('client name'), date: col('site take'), cycle: col('billing cycle'), company: col('company'), ops: col('ops'), hr: col('hr'), acc: col('accounts') };
  return rows.slice(headerIdx + 1)
    .filter((r) => String(r[C.name] ?? '').trim())
    .map((r) => ({
      name: String(r[C.name]).trim(),
      takeover: parseDate(r[C.date]),
      cycle: String(r[C.cycle] ?? '').trim(),
      company: normalizeCompany(r[C.company]),
      ops: String(r[C.ops] ?? '').trim().toUpperCase(),
      hr: String(r[C.hr] ?? '').trim().toUpperCase(),
      acc: String(r[C.acc] ?? '').trim().toUpperCase(),
    }));
}

async function fetchAll(table, cols) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(cols).range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

const main = async () => {
  const sheet = await readSheet();
  const [entities, matrix, users] = await Promise.all([
    fetchAll('entities', '*'), // '*' so the dry run also works before the is_active migration
    fetchAll('site_responsibility_matrix', '*'),
    fetchAll('users', 'id,name'),
  ]);

  // Resolve people -> user ids
  const userByName = new Map(users.map((u) => [String(u.name).trim().toLowerCase(), u]));
  const person = (fullName) => {
    const u = userByName.get(fullName.trim().toLowerCase());
    if (!u) throw new Error(`User not found: "${fullName}"`);
    return { id: u.id, name: DISPLAY[fullName] || fullName };
  };
  const pick = (group, key, site) => {
    const full = PEOPLE[group][key];
    if (!full) throw new Error(`Unknown ${group} incharge "${key}" for site "${site}"`);
    return person(full);
  };
  const onbParadigm = person(PEOPLE.onboardingParadigm);
  const onbSouthwall = person(PEOPLE.onboardingSouthwall);

  const entByName = new Map(entities.map((e) => [norm(e.name), e]));
  const matByOrg = new Map(matrix.filter((m) => m.organization_id).map((m) => [m.organization_id, m]));
  const matByName = new Map(matrix.map((m) => [norm(m.site_name), m]));

  const plan = { create: [], update: [], unchanged: [], deactivateEntities: [], deactivateMatrix: [] };
  const activeEntityIds = new Set();
  const activeMatrixIds = new Set();

  for (const row of sheet) {
    const ops = pick('ops', row.ops, row.name);
    const hr = pick('hr', row.hr, row.name);
    const acc = pick('accounts', row.acc, row.name);
    const fields = {
      ops_manager_id: ops.id, ops_manager_name: ops.name,
      hr_incharge_id: hr.id, hr_incharge_name: hr.name,
      accounts_incharge_id: acc.id, accounts_incharge_name: acc.name,
      onboarding_incharge_paradigm_id: onbParadigm.id, onboarding_incharge_paradigm_name: onbParadigm.name,
      onboarding_incharge_southwall_id: onbSouthwall.id, onboarding_incharge_southwall_name: onbSouthwall.name,
      billing_company: row.company,
      billing_cycle: row.cycle,
      is_active: true,
    };

    let ent = entByName.get(norm(row.name));
    if (!ent) {
      const slug = slugify(row.name);
      plan.create.push({ row, slug, fields });
      continue;
    }
    activeEntityIds.add(ent.id);
    const m = (ent.organization_id && matByOrg.get(ent.organization_id)) || matByName.get(norm(row.name));
    if (!m) {
      plan.create.push({ row, slug: ent.organization_id || ent.id.replace(/^ent_/, ''), fields, existingEntity: ent });
      continue;
    }
    activeMatrixIds.add(m.id);
    if (row.takeover) fields.takeover_date = row.takeover;

    const changes = {};
    for (const [k, v] of Object.entries(fields)) {
      if ((m[k] ?? null) !== (v ?? null)) changes[k] = v;
    }
    if (Object.keys(changes).length) plan.update.push({ row, m, changes });
    else plan.unchanged.push(row.name);
  }
  plan.deactivateEntities = entities.filter((e) => !activeEntityIds.has(e.id) && e.is_active !== false);
  plan.deactivateMatrix = matrix.filter((m) => !activeMatrixIds.has(m.id) && m.is_active !== false);

  // ── Report ──
  console.log(`Sheet: ${sheet.length} active sites | DB: ${entities.length} entities, ${matrix.length} matrix rows`);
  console.log(`\nCREATE (${plan.create.length})`);
  plan.create.forEach((c) => console.log(`  + ${c.row.name}  [${c.fields.billing_company}, ${c.fields.ops_manager_name}/${c.fields.hr_incharge_name}/${c.fields.accounts_incharge_name}]${c.existingEntity ? ' (entity exists, matrix row only)' : ''}`));
  console.log(`\nUPDATE (${plan.update.length})`);
  plan.update.forEach((u) => {
    const show = Object.entries(u.changes)
      .filter(([k]) => !k.endsWith('_id') && !k.startsWith('onboarding'))
      .map(([k, v]) => `${k.replace(/_name$/, '')}: ${u.m[k] ?? '∅'} -> ${v}`);
    console.log(`  ~ ${u.row.name}${show.length ? ': ' + show.join('; ') : ' (ids / onboarding incharges only)'}`);
  });
  console.log(`\nUNCHANGED: ${plan.unchanged.length}`);
  console.log(`\nDEACTIVATE entities (${plan.deactivateEntities.length}): ${plan.deactivateEntities.map((e) => e.name).join(' | ')}`);
  console.log(`\nDEACTIVATE matrix rows (${plan.deactivateMatrix.length})`);

  if (!APPLY) {
    console.log('\nDry run only. Re-run with --apply to write these changes.');
    return;
  }

  // ── Apply ──
  const now = new Date().toISOString();
  for (const c of plan.create) {
    const orgId = c.slug;
    const entId = c.existingEntity?.id || `ent_${orgId}`;
    if (!c.existingEntity) {
      const { error: e1 } = await supabase.from('entities').insert({
        id: entId, name: c.row.name, organization_id: orgId, company_id: PIFS_BLR_COMPANY_ID,
        location: 'Bangalore', site_takeover_date: c.row.takeover, is_active: true,
      });
      if (e1) throw new Error(`entity ${c.row.name}: ${e1.message}`);
    }
    const { error: e2 } = await supabase.from('organizations').upsert(
      { id: orgId, short_name: c.row.name, full_name: c.row.name, address: '', updated_at: now }, { onConflict: 'id' });
    if (e2) throw new Error(`organization ${c.row.name}: ${e2.message}`);
    const { error: e3 } = await supabase.from('site_responsibility_matrix').upsert({
      ...c.fields, site_name: c.row.name, organization_id: orgId, takeover_date: c.row.takeover,
      billing_legal_name: c.row.name, effective_from: EFFECTIVE_FROM, updated_at: now,
    }, { onConflict: 'site_name' });
    if (e3) throw new Error(`matrix ${c.row.name}: ${e3.message}`);
    console.log(`created ${c.row.name}`);
  }

  for (const u of plan.update) {
    const patch = { ...u.changes, updated_at: now };
    // Only a real handover is logged, not "ISAAC" -> "Isaac Roy" spelling clean-ups
    const root = (s) => String(s ?? '').trim().split(/[\s/&]+/)[0].toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5);
    const inchargeChanged = ['ops_manager_name', 'hr_incharge_name', 'accounts_incharge_name']
      .some((k) => k in u.changes && root(u.m[k]) !== root(u.changes[k]));
    if (inchargeChanged) {
      let log = u.m.change_log;
      if (typeof log === 'string') { try { log = JSON.parse(log); } catch { log = []; } }
      log = Array.isArray(log) ? log : [];
      log.push({
        changedAt: now, effectiveFrom: EFFECTIVE_FROM, changedBy: 'Active sites sheet 30.11.26',
        previousOpsManager: u.m.ops_manager_name, previousHrIncharge: u.m.hr_incharge_name, previousAccountsIncharge: u.m.accounts_incharge_name,
        newOpsManager: patch.ops_manager_name ?? u.m.ops_manager_name, newHrIncharge: patch.hr_incharge_name ?? u.m.hr_incharge_name,
        newAccountsIncharge: patch.accounts_incharge_name ?? u.m.accounts_incharge_name,
      });
      patch.change_log = JSON.stringify(log);
      patch.effective_from = EFFECTIVE_FROM;
    }
    const { error } = await supabase.from('site_responsibility_matrix').update(patch).eq('id', u.m.id);
    if (error) throw new Error(`update ${u.row.name}: ${error.message}`);
  }
  console.log(`updated ${plan.update.length} matrix rows`);

  // Make sure active sheet entities are flagged active (e.g. previously hidden)
  if (activeEntityIds.size) {
    const { error } = await supabase.from('entities').update({ is_active: true }).in('id', [...activeEntityIds]);
    if (error) throw new Error(`activate entities: ${error.message}`);
  }
  if (plan.deactivateEntities.length) {
    const { error } = await supabase.from('entities').update({ is_active: false }).in('id', plan.deactivateEntities.map((e) => e.id));
    if (error) throw new Error(`deactivate entities: ${error.message}`);
  }
  if (plan.deactivateMatrix.length) {
    const { error } = await supabase.from('site_responsibility_matrix').update({ is_active: false, updated_at: now }).in('id', plan.deactivateMatrix.map((m) => m.id));
    if (error) throw new Error(`deactivate matrix: ${error.message}`);
  }
  console.log(`deactivated ${plan.deactivateEntities.length} entities, ${plan.deactivateMatrix.length} matrix rows`);
  console.log('Done.');
};

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
