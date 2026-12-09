// End-to-end test of: position + ATS checklist → public apply with resume → HR/admin alert →
// HR call → screening → ATS verify → feedback rounds (hold / selected / not selected) →
// shortlisted → auto offer letter draft (placeholders filled) → issue → send offer email.
// Also: job-board source tracking, employee referral links, ALTCHA/consent/honeypot, email duplicates,
// the stage-move feedback guard, interview scheduling (.ics), outcome emails and the retention cron (dry run).
//
// Needs the local API (npm run dev:api or tsx watch src/server.ts) on :3000 and, in .env.local:
//   HRM_E2E_HR_EMAIL (an admin user), HRM_E2E_CANDIDATE_EMAIL (receives real test emails),
//   HRM_E2E_CANDIDATE_MOBILE, INTERNAL_API_KEY (skips the robot check), CRON_SECRET.
// Run from the project root:  node scripts/hrm-ats-e2e.mjs     Clean up:  CONFIRM=1 node scripts/hrm-ats-cleanup.mjs
// Stops BEFORE the candidate accepts the offer / onboarding verify.
import { createClient } from '@supabase/supabase-js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local', quiet: true });

const API = 'http://localhost:3000';
const URL_ = process.env.VITE_SUPABASE_URL;
const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const anon = createClient(URL_, process.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`Missing ${k} in .env.local`); process.exit(1); } return v; };
const HR_EMAIL = need('HRM_E2E_HR_EMAIL');
const CAND_EMAIL = need('HRM_E2E_CANDIDATE_EMAIL').toLowerCase();
const INTERNAL_KEY = need('INTERNAL_API_KEY');
const CRON_SECRET = need('CRON_SECRET');
const plus = (tag) => CAND_EMAIL.replace('@', `+${tag}@`);
const A = { name: 'Sudan Test', mobile: need('HRM_E2E_CANDIDATE_MOBILE'), email: CAND_EMAIL, location: 'Bangalore', currentRole: 'Assistant Facility Manager' };
const B = { name: 'Sudan Test Reject', mobile: '9000000001', email: plus('reject'), location: 'Bangalore', currentRole: 'Facility Executive' };
const C = { name: 'Sudan Test Referral', mobile: '9000000002', email: plus('referral'), location: 'Bangalore', currentRole: 'Facility Supervisor' };
const MAILBOX = CAND_EMAIL.split('@')[0];

let pass = 0, fail = 0;
const results = [];
const check = (label, ok, info = '') => {
  ok ? pass++ : fail++;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${info ? `  — ${info}` : ''}`);
  console.log(`${ok ? '✅' : '❌'} ${label}${info ? `  — ${info}` : ''}`);
};
const step = (t) => console.log(`\n── ${t}`);

// Public apply calls send the internal key (skips the ALTCHA proof-of-work); pass robot=false to test without it.
async function call(method, path, body, token, { robot = true, headers = {} } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(robot && path.startsWith('/api/hrm/public/apply') ? { 'x-internal-api-key': INTERNAL_KEY } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function hrToken() {
  // Session for the HR/admin account without sending any email (admin generateLink does not send).
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: HR_EMAIL });
  if (error) throw error;
  const { data: s, error: vErr } = await anon.auth.verifyOtp({ token_hash: data.properties.hashed_token, type: 'magiclink' });
  if (vErr) throw vErr;
  return { token: s.session.access_token, userId: s.user.id };
}

async function makeResumePdf(c) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const lines = [
    [bold, 18, `${c.name}  [TEST RESUME]`],
    [font, 11, `${c.email}  |  +91 ${c.mobile}  |  ${c.location}`],
    [bold, 13, 'Objective'],
    [font, 11, 'Facility Manager role managing multi-tower commercial and residential sites.'],
    [bold, 13, 'Experience (6 years)'],
    [font, 11, '2021–present  Assistant Facility Manager, Tech Park, Bangalore'],
    [font, 11, '  • MEP operations: HVAC, DG sets, STP/WTP, lifts, electrical panels'],
    [font, 11, '  • Vendor and AMC management for 14 service contracts'],
    [font, 11, '  • Fire & life safety audits, mock drills, statutory compliance'],
    [font, 11, '2019–2021  Facility Executive, Residential Society (600 units)'],
    [bold, 13, 'Education'],
    [font, 11, 'Diploma in Electrical Engineering, 2018'],
    [bold, 13, 'Languages'],
    [font, 11, 'English, Kannada, Hindi'],
  ];
  let y = 790;
  for (const [f, size, text] of lines) { page.drawText(text, { x: 50, y, size, font: f }); y -= size + 10; }
  return Buffer.from(await doc.save());
}

async function uploadResume(c) {
  const pdf = await makeResumePdf(c);
  const r = await call('POST', '/api/hrm/public/apply/resume-upload-url', {
    fileName: `${c.name.replace(/\s+/g, '_')}_Resume.pdf`, contentType: 'application/pdf', size: pdf.length,
  });
  if (r.status !== 200) throw new Error(`upload-url ${r.status}: ${JSON.stringify(r.json)}`);
  const { error } = await anon.storage.from('candidate-resumes').uploadToSignedUrl(r.json.path, r.json.token, pdf, { contentType: 'application/pdf' });
  if (error) throw error;
  return r.json.path;
}

const candidateByMobile = async (mobile) =>
  (await admin.from('candidate_referrals').select('*').eq('candidate_mobile', mobile)).data || [];
const stages = async (id) =>
  ((await admin.from('hrm_candidate_stages').select('stage, reason, changed_at').eq('candidate_id', id).order('changed_at')).data || []).map(s => s.stage);

// ════════════════════════════════════════════════════════════════════════════
step('0. Preconditions');
const { data: pre } = await admin.from('candidate_referrals').select('id').in('candidate_mobile', [A.mobile, B.mobile, C.mobile]);
check('No leftover records for the test mobiles', !pre?.length, pre?.length ? `found ${pre.length} — run scripts/hrm-ats-cleanup.mjs first` : '');
if (pre?.length) process.exit(1);
const { token: HR, userId: HR_ID } = await hrToken();
check('HR session for admin account', !!HR);
const since = new Date().toISOString();

step('1. HR creates the [TEST] Facility Manager position with an ATS checklist');
const pos = await call('POST', '/api/hrm/positions', {
  title: '[TEST] Facility Manager', location: 'Bangalore', isTest: true, isActive: true, minScorePct: 60,
  department: 'Facility Operations', reportingManager: 'Regional Operations Manager',
  description: 'Run day-to-day facility operations for a multi-tower site: MEP, vendors, safety and a team of 20+.',
  requirements: [
    { label: 'Diploma / degree in Engineering or Facility Management', points: 15, mandatory: true },
    { label: '5+ years in facility management', points: 25, mandatory: true },
    { label: 'MEP systems knowledge (HVAC, DG, STP/WTP, lifts)', points: 20, mandatory: false },
    { label: 'Vendor and AMC management', points: 10, mandatory: false },
    { label: 'Has managed a team of 20+ staff', points: 10, mandatory: false },
    { label: 'Fire & life safety compliance', points: 10, mandatory: false },
    { label: 'Excel / CAFM software', points: 5, mandatory: false },
    { label: 'Speaks Kannada, Hindi and English', points: 5, mandatory: false },
  ],
}, HR);
check('Position created', pos.status === 201, `status ${pos.status} ${pos.status !== 201 ? JSON.stringify(pos.json) : ''}`);
const position = pos.json.position;
const reqId = (label) => position.requirements.find(r => r.label.startsWith(label)).id;
check('Checklist totals 100 points', position.requirements.reduce((s, r) => s + r.points, 0) === 100);

const pub = await call('GET', '/api/hrm/public/positions');
check('Test position hidden from public list', !pub.json.positions.some(p => p.id === position.id));
const direct = await call('GET', `/api/hrm/public/positions/${position.id}`);
check('Test position reachable by direct apply link', direct.status === 200);
check('Points not exposed to applicants', direct.json.position.requirements.every(r => r.points === undefined));

step('2a. Robot check, consent and honeypot');
const ch = await call('GET', '/api/hrm/public/apply/challenge');
check('ALTCHA challenge issued', ch.status === 200 && !!ch.json?.signature && !!ch.json?.parameters, `status ${ch.status}`);
const noRobot = await call('POST', '/api/hrm/public/apply/resume-upload-url', { fileName: 'x.pdf', contentType: 'application/pdf', size: 1000 }, undefined, { robot: false });
check('Upload URL refused without ALTCHA', noRobot.status === 400 && noRobot.json?.code === 'altcha_missing', JSON.stringify(noRobot.json));
const wrongKey = await call('POST', '/api/hrm/public/apply/resume-upload-url', { fileName: 'x.pdf', contentType: 'application/pdf', size: 1000 }, undefined, { robot: false, headers: { 'x-internal-api-key': 'wrong' } });
check('Wrong internal key does not skip ALTCHA', wrongKey.status === 400, `status ${wrongKey.status}`);

step('2. Candidate A applies via Naukri (resume + ticks 6 of 8 requirements)');
const resumeA = await uploadResume(A);
check('Resume uploaded to private bucket', resumeA.startsWith('applications/'));
const claimedA = ['Diploma', '5+ years', 'MEP', 'Vendor', 'Fire', 'Speaks'].map(reqId);
const baseA = { positionId: position.id, ...A, resumePath: resumeA, claimedRequirementIds: claimedA, src: 'naukri' };
const noConsent = await call('POST', '/api/hrm/public/apply', baseA);
check('Apply refused without consent', noConsent.status === 400, JSON.stringify(noConsent.json));
const noAltcha = await call('POST', '/api/hrm/public/apply', { ...baseA, consent: true }, undefined, { robot: false });
check('Apply refused without ALTCHA', noAltcha.status === 400 && noAltcha.json?.code === 'altcha_missing');
const honey = await call('POST', '/api/hrm/public/apply', { ...baseA, consent: true, homepage: 'http://spam.example' });
check('Honeypot: fake success, nothing stored', honey.status === 201 && (await candidateByMobile(A.mobile)).length === 0);
const applyA = await call('POST', '/api/hrm/public/apply', {
  ...baseA, consent: true,
  atsScorePct: 100, isTest: false, // ignored by the server — proves the client can't set them
});
check('Application accepted', applyA.status === 201, JSON.stringify(applyA.json));
const [candA] = await candidateByMobile(A.mobile);
check('Candidate created at stage new', candA?.current_stage === 'new');
check('Server-computed ATS = 85% (85/100)', Number(candA.ats_score_pct) === 85 && candA.ats_points === 85, `${candA.ats_score_pct}% ${candA.ats_points}/${candA.ats_total_points}`);
check('Marked as test record (from position)', candA.is_test === true);
check('Assigned to the HR test user', candA.assigned_hr_id === HR_ID);
check('Source channel = naukri, self-applied', candA.source_channel === 'naukri' && !candA.created_by, `${candA.source_channel} created_by=${candA.created_by}`);
check('Consent recorded', !!candA.consent_at && !!candA.consent_version, candA.consent_version);

const { data: notes } = await admin.from('notifications').select('user_id, message, link_to').gte('created_at', since).ilike('message', '%Sudan Test%');
check('Alert sent to admin only (test mode)', (notes || []).length === 1 && notes[0].user_id === HR_ID, (notes || []).map(n => n.message).join(' | '));
check('Alert names the channel', /via Naukri/i.test(notes?.[0]?.message || ''));

step('3. Duplicate application (same mobile, +91 format)');
const resumeA2 = await uploadResume(A);
const dup = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...A, mobile: `+91 ${A.mobile}`, resumePath: resumeA2, claimedRequirementIds: [], consent: true });
check('Duplicate detected, no new record', dup.json?.duplicate === true && (await candidateByMobile(A.mobile)).length === 1);
check('Duplicate did not change stage (bug 4)', (await candidateByMobile(A.mobile))[0].current_stage === 'new');
await admin.storage.from('candidate-resumes').remove([resumeA2]);
const resumeA3 = await uploadResume(A);
const dupMail = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...A, mobile: '9000000003', email: A.email.toUpperCase(), resumePath: resumeA3, claimedRequirementIds: [], consent: true });
check('Duplicate by email (different mobile, other case)', dupMail.json?.duplicate === true && (await candidateByMobile('9000000003')).length === 0, JSON.stringify(dupMail.json));
await admin.storage.from('candidate-resumes').remove([resumeA3]);

step('4. Validation');
const bad = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...A, mobile: '12345', resumePath: resumeA, claimedRequirementIds: [], consent: true });
check('Invalid mobile rejected', bad.status === 400);
const reuse = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...B, resumePath: resumeA, claimedRequirementIds: [], consent: true });
check("Can't reuse another applicant's resume", reuse.status === 409);

step('5. HR calls candidate A (reached) and fills screening');
const callLog = await call('POST', '/api/hrm/calls', { candidateId: candA.id, calledAt: new Date().toISOString(), outcome: 'reached', notes: '[TEST] Spoke to candidate, interested, available in 30 days' }, HR);
check('Call logged', callLog.status < 300, `status ${callLog.status}`);
check('Stage → contacted', (await candidateByMobile(A.mobile))[0].current_stage === 'contacted');
const scr = await call('POST', `/api/hrm/screening/${candA.id}`, { currentCtc: 38000, expectedCtc: 45000, noticePeriodDays: 30, interestLevel: 'high', notes: '[TEST]' }, HR);
check('Screening saved', scr.status < 300, `status ${scr.status} ${scr.status >= 300 ? JSON.stringify(scr.json) : ''}`);

step('6. HR verifies the ATS checklist (fire safety not proven → untick)');
const ver = await call('PUT', `/api/hrm/candidates/${candA.id}/ats`, { metRequirementIds: claimedA.filter(id => id !== reqId('Fire')) }, HR);
check('Verified score = 75%', ver.json?.score?.pct === 75, JSON.stringify(ver.json?.score && { pct: ver.json.score.pct, pts: ver.json.score.points }));
const ats = await call('GET', `/api/hrm/candidates/${candA.id}/ats`, undefined, HR);
check('ATS view: resume link + verifier', !!ats.json.resumeUrl && !!ats.json.score.verifiedBy, ats.json.score.verifiedBy);
check('Candidate-ticked flag kept for unticked item', ats.json.score.detail.find(d => d.id === reqId('Fire')).claimed === true);

step('7. Feedback rounds for candidate A');
const early = await call('PUT', `/api/hrm/candidates/${candA.id}/feedback/2`, { outcome: 'selected' }, HR);
check('Round 2 blocked before round 1 is selected', early.status === 409);
const noNotes = await call('PUT', `/api/hrm/candidates/${candA.id}/feedback/1`, { outcome: 'hold' }, HR);
check('Hold without notes rejected', noNotes.status === 400);
const hold = await call('PUT', `/api/hrm/candidates/${candA.id}/feedback/1`, { outcome: 'hold', rating: 3, notes: '[TEST] Wants to confirm notice period with current employer' }, HR);
const stageAfterHold = (await candidateByMobile(A.mobile))[0].current_stage;
check('Round 1 = Hold: saved, stage unchanged', hold.status === 200 && hold.json.moved.length === 0, `stage ${stageAfterHold}`);
const r1 = await call('PUT', `/api/hrm/candidates/${candA.id}/feedback/1`, { outcome: 'selected', rating: 4, notes: '[TEST] Confirmed 30-day notice, good communication' }, HR);
check('Round 1 = Selected (updates same entry)', r1.status === 200, `moved: ${JSON.stringify(r1.json.moved)}`);

step('7b. Interview scheduling (.ics to candidate + interviewer)');
const slot = new Date(Date.now() + 3 * 864e5); slot.setUTCHours(5, 0, 0, 0); // 10:30 IST
const badIv = await call('POST', `/api/hrm/candidates/${candA.id}/interviews`, { scheduledAt: slot.toISOString(), mode: 'video', location: 'not-a-link', interviewerUserId: HR_ID }, HR);
check('Video interview needs an https link', badIv.status === 400);
const iv = await call('POST', `/api/hrm/candidates/${candA.id}/interviews`, {
  scheduledAt: slot.toISOString(), durationMins: 45, mode: 'video', location: 'https://meet.google.com/test-e2e-link',
  interviewerUserId: HR_ID, notes: '[TEST] Technical round',
}, HR);
check('Interview scheduled', iv.status === 201 && iv.json?.interview?.status === 'scheduled', `emailed ${JSON.stringify(iv.json?.emailed)}`);
check('Invite emailed to candidate', iv.json?.emailed?.candidate === true);
const ivDup = await call('POST', `/api/hrm/candidates/${candA.id}/interviews`, { scheduledAt: slot.toISOString(), mode: 'phone', interviewerUserId: HR_ID }, HR);
check('Second open interview refused', ivDup.status === 409, ivDup.json?.code);
const slot2 = new Date(slot.getTime() + 864e5);
const resch = await call('PUT', `/api/hrm/interviews/${iv.json?.interview?.id}`, { action: 'reschedule', scheduledAt: slot2.toISOString(), reason: '[TEST] interviewer clash' }, HR);
check('Interview rescheduled (ics sequence bumped)', resch.status === 200 && resch.json?.interview?.sequence > (iv.json?.interview?.sequence ?? 0), JSON.stringify(resch.json?.interview && { seq: resch.json.interview.sequence, at: resch.json.interview.scheduledAt }));
const ivList = await call('GET', `/api/hrm/candidates/${candA.id}/interviews`, undefined, HR);
check('Interview list + interviewer picker', ivList.json?.interviews?.length === 1 && ivList.json?.interviewers?.some(u => u.id === HR_ID));
const done = await call('PUT', `/api/hrm/interviews/${iv.json?.interview?.id}`, { action: 'complete' }, HR);
check('Interview marked completed', done.json?.interview?.status === 'completed', done.json?.interview?.status);

const r2 = await call('PUT', `/api/hrm/candidates/${candA.id}/feedback/2`, { outcome: 'selected', rating: 5, notes: '[TEST] Strong MEP knowledge, handled vendor scenario well' }, HR);
check('Round 2 = Selected → interview → shortlisted', JSON.stringify(r2.json?.moved) === '["interview","shortlisted"]', JSON.stringify(r2.json));
const fb = await admin.from('hrm_candidate_feedback').select('round, outcome').eq('candidate_id', candA.id).order('round');
check('Exactly 2 feedback entries', fb.data.length === 2 && fb.data.map(f => f.outcome).join() === 'selected,selected');
const histA = await stages(candA.id);
check('Stage history includes shortlisted (bug 1)', histA.includes('shortlisted'), histA.join(' → '));

step('8. Offer letter draft auto-created with real values');
const { data: offers } = await admin.from('hrm_letters').select('*').eq('candidate_id', candA.id).eq('letter_type', 'offer');
const offer = offers?.[0];
check('One offer letter draft', offers?.length === 1 && offer.status === 'draft', offer?.ref_number);
const html = offer?.template_snapshot || '';
check('No unfilled {{placeholders}}', !/\{\{\s*\w+\s*\}\}/.test(html), (html.match(/\{\{\s*\w+\s*\}\}/g) || []).slice(0, 4).join(' '));
check('Candidate name filled', html.includes('Sudan Test'));
check('Probation = 90 days, not the 30-day notice period (bug 2)', offer?.variables_used?.probation_days === '90', `probation_days=${offer?.variables_used?.probation_days}`);
check('CTC 45,000/month → 540,000/year', offer?.variables_used?.ctc_monthly === '45000.00' && offer?.variables_used?.ctc_annual === '540000.00',
  `${offer?.variables_used?.ctc_monthly} / ${offer?.variables_used?.ctc_annual}`);

const v = offer?.variables_used || {};
const in30 = new Date(Date.now() + 30 * 864e5).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
check('Joining date = today + 30-day notice (not today)', v.joining_date === in30, v.joining_date);
check('Location from position (Bangalore)', v.location === 'Bangalore', v.location);
check('Department + reporting manager from position', v.department === 'Facility Operations' && v.reporting_manager === 'Regional Operations Manager', `${v.department} / ${v.reporting_manager}`);
check('Signature designation is not a role id', v.hr_designation && v.hr_designation !== 'admin', v.hr_designation);
check('Company name = Paradigm Services', v.company_name === 'Paradigm Services' && html.includes('Paradigm Services') && !html.includes('Paradigm Office'));
check('Registered address on letter', html.includes('Kodihalli') && html.includes('560008'));
check('Ref number from counter (OL/YYYY/NNNN)', /^OL\/\d{4}\/\d{4}$/.test(offer?.ref_number || ''), offer?.ref_number);
check('Unambiguous date format', /^\d{2} [A-Z][a-z]{2} \d{4}$/.test(v.issue_date), v.issue_date);

step('9. HR issues the offer letter and sends the offer link (emails the test candidate)');
const issued = await call('PATCH', `/api/hrm/letters/${offer.id}/issue`, {}, HR);
check('Offer letter issued', issued.status === 200, `status ${issued.status} ${issued.status !== 200 ? JSON.stringify(issued.json) : ''}`);
const { data: offerRow } = await admin.from('hrm_letters').select('pdf_path').eq('id', offer.id).single();
check('PDF stored in private bucket (not public/letters)', offerRow.pdf_path?.startsWith('hrm-letters/'), offerRow.pdf_path);
check('API returns a signed PDF URL', /^https:\/\/.+token=/.test(issued.json?.pdfPath || ''), (issued.json?.pdfPath || '').slice(0, 60));
const pdfRes = await fetch(issued.json?.pdfPath);
check('Signed PDF downloads', pdfRes.ok && (await pdfRes.arrayBuffer()).byteLength > 1000);
const sent = await call('POST', `/api/hrm/candidates/${candA.id}/send-offer`, { letterId: offer.id }, HR);
check('Offer link sent', sent.status < 300 && !!sent.json?.link, `emailSent=${sent.json?.emailSent}`);
const candAfter = (await candidateByMobile(A.mobile))[0];
check('Onboarding status = offer_pending', candAfter.onboarding_status === 'offer_pending', candAfter.onboarding_status);
check('Sending the offer moves stage → offer', candAfter.current_stage === 'offer', candAfter.current_stage);

step('10. Candidate B: applies, round 1 = Not Selected → rejected');
const resumeB = await uploadResume(B);
const applyB = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...B, resumePath: resumeB, claimedRequirementIds: [reqId('MEP'), reqId('Vendor')], consent: true, src: 'not-a-channel', ref: 'forged.ref' });
const [candB] = await candidateByMobile(B.mobile);
check('B applied: ATS 30% with 2 mandatory missing', applyB.status === 201 && Number(candB.ats_score_pct) === 30 && candB.ats_mandatory_missing === 2,
  `${candB?.ats_score_pct}% missing=${candB?.ats_mandatory_missing}`);
const rB = await call('PUT', `/api/hrm/candidates/${candB.id}/feedback/1`, { outcome: 'not_selected', rating: 2, notes: '[TEST] Only 2 years experience, no engineering qualification' }, HR);
check('Round 1 = Not Selected → contacted → rejected', JSON.stringify(rB.json?.moved) === '["contacted","rejected"]', JSON.stringify(rB.json));
const after = await call('PUT', `/api/hrm/candidates/${candB.id}/feedback/1`, { outcome: 'selected' }, HR);
check('Feedback locked after rejection', after.status === 409);
check('Unknown src → other; forged ref ignored', candB.source_channel === 'other' && !candB.created_by, `${candB.source_channel} created_by=${candB.created_by}`);

step('10b. Candidate C applies through an employee referral link');
const link = await call('GET', '/api/hrm/referral-link', undefined, HR);
check('Employee gets a signed referral link', link.status === 200 && /^[\w-]+\.[\w-]{16}$/.test(link.json?.ref || ''), link.json?.applyUrlBase);
const pubRef = await call('GET', `/api/hrm/public/positions/${position.id}?ref=${encodeURIComponent(link.json?.ref)}`);
const pubList = await call('GET', `/api/hrm/public/positions?ref=${encodeURIComponent(link.json?.ref)}`);
const shownName = pubRef.json?.referrer?.firstName || pubList.json?.referrer?.firstName;
check('Apply page shows "Referred by <first name>" only', !!shownName && !/\s/.test(shownName), shownName);
const sinceC = new Date().toISOString();
const resumeC = await uploadResume(C);
const applyC = await call('POST', '/api/hrm/public/apply', { positionId: position.id, ...C, resumePath: resumeC, claimedRequirementIds: [reqId('Diploma'), reqId('5+ years')], consent: true, src: 'whatsapp', ref: link.json?.ref });
const [candC] = await candidateByMobile(C.mobile);
check('Referral application accepted', applyC.status === 201, JSON.stringify(applyC.json));
check('Referrer captured: created_by = employee', candC?.created_by === HR_ID);
check('Referrer name + employee flag + source', !!candC?.referrer_name && candC.referrer_name !== 'Self-applied' && candC.is_paradigm_employee === true && candC.source_channel === 'employee_referral',
  `${candC?.referrer_name} / ${candC?.source_channel}`);
const { data: refNotes } = await admin.from('notifications').select('message').eq('user_id', HR_ID).gte('created_at', sinceC).ilike('message', '%referral link%');
check('Referring employee notified', (refNotes || []).length >= 1, refNotes?.[0]?.message);

step('10c. Feedback guard on manual stage moves (candidate C)');
for (const s of ['contacted', 'screened']) await call('PATCH', `/api/hrm/candidates/${candC.id}/stage`, { stage: s, reason: '[TEST]' }, HR);
const g = await call('PATCH', `/api/hrm/candidates/${candC.id}/stage`, { stage: 'interview', reason: '[TEST] no feedback yet' }, HR);
check('screened → interview without round 1 = 409 feedback_required', g.status === 409 && g.json?.code === 'feedback_required', JSON.stringify(g.json));
const ov = await call('PATCH', `/api/hrm/candidates/${candC.id}/stage`, { stage: 'interview', reason: '[TEST] Override: referred by senior manager', overrideFeedback: true }, HR);
check('Admin override with reason allowed', ov.status < 300, `status ${ov.status} ${JSON.stringify(ov.json)}`);
const { data: ovFeed } = await admin.from('hrm_activity_feed').select('payload').eq('candidate_id', candC.id).eq('type', 'stage_changed').order('created_at', { ascending: false }).limit(1);
check('Override recorded in activity feed', ovFeed?.[0]?.payload?.feedback_override === true, JSON.stringify(ovFeed?.[0]?.payload));
const g2 = await call('PATCH', `/api/hrm/candidates/${candC.id}/stage`, { stage: 'shortlisted', reason: '[TEST] no interview feedback' }, HR);
check('interview → shortlisted without round 2 = 409 feedback_required', g2.status === 409 && g2.json?.code === 'feedback_required' && g2.json?.requiredRound === 2, JSON.stringify(g2.json));

step('10d. Retention cron (dry run only)');
const noAuth = await call('GET', '/api/hrm/cron/retention?dryRun=1');
check('Cron refuses without secret', noAuth.status === 401);
const dry = await call('GET', '/api/hrm/cron/retention?dryRun=1', undefined, undefined, { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
check('Cron dry run works', dry.status === 200 && dry.json?.dryRun === true, JSON.stringify(dry.json && { days: dry.json.retentionDays, eligible: dry.json.eligible, complete: dry.json.complete }));
check('Fresh rejection (B) not eligible for purge', !(dry.json?.candidates || []).some(c => c.id === candB.id));
check('Dry run purged nothing', !(await admin.from('candidate_referrals').select('personal_data_purged_at').eq('id', candB.id).single()).data.personal_data_purged_at);

step('11. Queue shows the ATS score');
const q = await call('GET', '/api/hrm/queue?includeOnboarding=1&status=mine', undefined, HR);
const rowA = (q.json?.data || q.json?.candidates || q.json || []).find?.(c => c.id === candA.id);
check('Queue row carries atsScorePct', rowA ? Number(rowA.atsScorePct) === 75 : false, rowA ? `ATS ${rowA.atsScorePct}%` : `queue shape: ${Object.keys(q.json || {}).join(',')}`);

step('12. Emails');
await new Promise(r => setTimeout(r, 12000));
const { data: mails } = await admin.from('email_logs').select('recipient_email, subject, status').gte('created_at', since).ilike('recipient_email', `${MAILBOX}%`);
const subj = (mails || []).map(m => `${m.status}: ${m.recipient_email} | ${m.subject}`);
console.log(subj.join('\n'));
check('No separate "Issued Offer Letter" email (one email per offer)', !(mails || []).some(m => /Issued Offer Letter/i.test(m.subject)));
check('Offer email sent', (mails || []).some(m => /Your offer from Paradigm Services/.test(m.subject) && m.status === 'sent'));
const has = (re) => (mails || []).some(m => re.test(m.subject) && m.recipient_email === CAND_EMAIL);
check('Hold email ("under review")', has(/under review/i));
check('Round 1 selected email ("shortlisted for an interview")', has(/shortlisted for an interview/i));
check('Interview scheduled + rescheduled emails', has(/^Interview scheduled/) && has(/^Interview rescheduled/));
check('Round 2 selected email ("cleared the interview")', has(/cleared the interview/i));
check('All emails say Paradigm Services', (mails || []).every(m => !/Paradigm Office/.test(m.subject)));
check('All emails sent OK', (mails || []).length >= 4 && (mails || []).every(m => m.status === 'sent'), `${(mails || []).length} emails`);

console.log(`\n════ ${pass} passed, ${fail} failed ════`);
console.log(JSON.stringify({ positionId: position.id, candidateA: candA.id, candidateB: candB.id, candidateC: candC?.id, offerLink: sent.json?.link ? '(sent by email)' : null }));
await anon.auth.signOut();
process.exit(fail ? 1 : 0);
