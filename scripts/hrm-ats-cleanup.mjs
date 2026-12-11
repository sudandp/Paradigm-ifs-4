// Removes everything the ATS end-to-end test created (records flagged is_test, the [TEST] position,
// their resumes, letters, onboarding drafts and the test alerts). Dry run by default.
// Run from the project root:  node scripts/hrm-ats-cleanup.mjs            (dry run)
//                             CONFIRM=1 node scripts/hrm-ats-cleanup.mjs  (delete)
// Interviews, feedback, calls, stages, feed and invites go by ON DELETE CASCADE with the candidate.
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local', quiet: true });

const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const confirm = process.env.CONFIRM === '1';

const { data: cands } = await sb.from('candidate_referrals')
  .select('id, candidate_name, candidate_mobile, resume_path, onboarding_submission_id').eq('is_test', true);
const { data: positions } = await sb.from('hrm_positions').select('id, title').eq('is_test', true);
const ids = (cands || []).map(c => c.id);
const { data: letters } = ids.length ? await sb.from('hrm_letters').select('id, ref_number, pdf_path').in('candidate_id', ids) : { data: [] };
const { data: notes } = await sb.from('notifications').select('id').contains('metadata', { isTest: true });
const linkNotes = ids.length
  ? (await sb.from('notifications').select('id').in('link_to', ids.map(id => `/hrm/candidate/${id}`))).data || []
  : [];
// Referral-link and interview notifications carry the candidate id in metadata.
const metaNotes = [];
for (const id of ids) metaNotes.push(...((await sb.from('notifications').select('id').contains('metadata', { candidateId: id })).data || []));
const noteIds = [...new Set([...(notes || []), ...linkNotes, ...metaNotes].map(n => n.id))];
// Private letter PDFs (hrm-letters bucket; pdf_path is stored as "hrm-letters/<object path>").
const letterPdfs = (letters || []).map(l => l.pdf_path).filter(p => p?.startsWith('hrm-letters/')).map(p => p.slice('hrm-letters/'.length));
const subs = (cands || []).map(c => c.onboarding_submission_id).filter(Boolean);

// Resume files: those on the records plus any orphaned uploads under applications/ for these records' folders.
const resumes = (cands || []).map(c => c.resume_path).filter(Boolean);
// Orphans: uploaded but never attached to any candidate (failed/duplicate test submissions).
const { data: folders } = await sb.storage.from('candidate-resumes').list('applications', { limit: 1000 });
const { data: attached } = await sb.from('candidate_referrals').select('resume_path').not('resume_path', 'is', null);
const attachedSet = new Set((attached || []).map(a => a.resume_path));
for (const f of folders || []) {
  const { data: files } = await sb.storage.from('candidate-resumes').list(`applications/${f.name}`);
  for (const file of files || []) {
    const p = `applications/${f.name}/${file.name}`;
    if (!attachedSet.has(p) && !resumes.includes(p)) resumes.push(p);
  }
}

console.log(`Test candidates (${ids.length}):`, (cands || []).map(c => `${c.candidate_name} ${c.candidate_mobile}`));
console.log(`Test positions (${(positions || []).length}):`, (positions || []).map(p => p.title));
console.log(`Letters: ${(letters || []).length} (${letterPdfs.length} PDFs), notifications: ${noteIds.length}, onboarding drafts: ${subs.length}, resumes: ${resumes.length}`);
if (!confirm) { console.log('\nDry run. Re-run with CONFIRM=1 to delete.'); process.exit(0); }

const must = (label, r) => { if (r.error) { console.error(`✗ ${label}:`, r.error.message); process.exitCode = 1; } else console.log(`✓ ${label}`); };
if (resumes.length) must('resumes', await sb.storage.from('candidate-resumes').remove(resumes));
if (letterPdfs.length) must('letter PDFs', await sb.storage.from('hrm-letters').remove(letterPdfs));
if (letters?.length) {
  must('letters', await sb.from('hrm_letters').delete().in('id', letters.map(l => l.id)));
  for (const l of letters) {   // PDFs generated locally by the issue endpoint
    const f = path.resolve('public/letters', `${l.ref_number.replace(/[/\\]/g, '_')}.pdf`);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}
if (noteIds.length) must('notifications', await sb.from('notifications').delete().in('id', noteIds));
if (subs.length) must('onboarding drafts', await sb.from('onboarding_submissions').delete().in('id', subs));
if (ids.length) must('candidates (+ calls, stages, feedback, feed, invites via cascade)', await sb.from('candidate_referrals').delete().in('id', ids));
if (positions?.length) must('positions (+ requirements)', await sb.from('hrm_positions').delete().in('id', positions.map(p => p.id)));

process.exit(process.exitCode ?? 0);
