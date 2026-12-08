import { useDialog } from '../../hooks/useDialog';
import React, { useEffect, useMemo, useState } from 'react';
import hotToast from 'react-hot-toast';
import { Camera, Loader2, Save, X } from 'lucide-react';
import { COMPANY_IDS, idCardService, type IdCardEdit, type IdCardJob } from '@/services/idCardService';
import { buildIdCardData, renderIdCard, type PrintAdjustments } from '@/utils/idCardRenderer';

/**
 * Edit everything printed on an ID card, with a live preview.
 * Name / designation / blood group / phone / emergency contact / DOJ / photo
 * are saved on the employee's onboarding record; Emp ID is the EPFO number;
 * the site name is a card-only override.
 */
const BLOOD = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const input = 'w-full px-3 py-2 rounded-xl border border-slate-200 text-sm dark:bg-[#092c19] dark:border-[#134426] dark:text-white';
const lbl = 'block text-xs font-semibold text-slate-500 mb-1';

const toIsoDate = (v?: string | null) => {
  if (!v) return '';
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(v);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
};

/** Empty job used when creating a manual card */
const blankJob = (): IdCardJob => ({
  id: 'new', submissionId: '', status: 'due', dueDate: '', companyId: null, copies: 1, hasImages: false,
  queuedAt: null, printingStartedAt: null, printedAt: null, printedBy: null, agentMessage: null,
  confirmedAt: null, confirmedByName: null, confirmNote: null, reprintCount: 0, reprintReason: null, history: [],
  createdAt: '', employeeId: null, enrollmentDate: null, personal: {}, organization: {}, organizationName: '',
  enrolledById: null, enrolledByName: null, epfoEmpNo: null, epfoMemberId: null, isManual: true,
});

const EditCardDialog: React.FC<{
  job?: IdCardJob | null; // null = create a manual card
  adjust?: PrintAdjustments | null;
  onClose: () => void;
  onSaved: () => void;
}> = ({ job: jobProp, adjust, onClose, onSaved }) => {
  const dialogRef = useDialog(true, onClose);
  const creating = !jobProp;
  const job = useMemo(() => jobProp || blankJob(), [jobProp]);
  const p = job.personal || {};
  const o = job.organization || {};
  const siteDefault = job.cardOverrides?.site || job.organizationName || o.organizationName || '';
  const [f, setF] = useState<IdCardEdit>({
    firstName: p.firstName || '',
    middleName: p.middleName || '',
    lastName: p.lastName || '',
    designation: o.designation || '',
    bloodGroup: p.bloodGroup || '',
    mobile: p.mobile || p.phone || '',
    emergencyContactName: p.emergencyContactName || '',
    emergencyContactNumber: p.emergencyContactNumber || '',
    joiningDate: toIsoDate(o.joiningDate || o.dateOfJoining || job.enrollmentDate),
    empId: job.epfoEmpNo || '',
    site: siteDefault,
    company: 'paradigm',
  });
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const photoPreview = useMemo(() => (photoFile ? URL.createObjectURL(photoFile) : null), [photoFile]);
  const [preview, setPreview] = useState<{ front: string; back: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof IdCardEdit>(k: K, v: IdCardEdit[K]) => setF(x => ({ ...x, [k]: v }));

  // Live card preview with the edited values
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const data = await buildIdCardData({
          ...job,
          epfoEmpNo: f.empId.trim() || null,
          cardOverrides: { site: f.site },
          personal: {
            ...p, firstName: f.firstName, middleName: f.middleName, lastName: f.lastName, bloodGroup: f.bloodGroup,
            mobile: f.mobile, emergencyContactName: f.emergencyContactName, emergencyContactNumber: f.emergencyContactNumber,
          },
          organization: creating
            ? { designation: f.designation, joiningDate: f.joiningDate, companyId: COMPANY_IDS[f.company || 'paradigm'].id, companyName: COMPANY_IDS[f.company || 'paradigm'].name }
            : { ...o, designation: f.designation, joiningDate: f.joiningDate },
          organizationName: creating ? f.site : job.organizationName,
        });
        if (photoPreview) data.photoUrl = photoPreview;
        const r = await renderIdCard(data, adjust);
        if (!cancelled) setPreview(r);
      } catch { /* preview only */ }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [f, photoPreview]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { if (photoPreview) URL.revokeObjectURL(photoPreview); }, [photoPreview]);

  const save = async () => {
    if (!f.firstName.trim()) { hotToast.error('First name is required'); return; }
    if (creating && !photoFile) {
      if (!window.confirm('No photo added — the card will show initials instead. Create anyway?')) return;
    }
    setSaving(true);
    try {
      const photo = photoFile ? await idCardService.uploadPhoto(job.submissionId || 'manual', photoFile) : null;
      if (creating) {
        await idCardService.createManual(f, photo);
        hotToast.success('ID card created — it is in Due to print');
      } else {
        await idCardService.updateDetails(job, f, photo);
        hotToast.success(job.status === 'printed' || job.status === 'confirmed'
          ? 'Saved — use Reprint to print the corrected card'
          : 'Card details saved');
      }
      onSaved();
      onClose();
    } catch (e: any) {
      hotToast.error(/create_manual_id_card|update_id_card_details/.test(e.message || '')
        ? 'Run migrations 20261201120000 and 20261201130000 in Supabase first' : e.message);
    } finally {
      setSaving(false);
    }
  };

  const field = (k: keyof IdCardEdit, label: string, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block">
      <span className={lbl}>{label}</span>
      <input className={input} value={(f[k] as string) || ''} onChange={e => set(k, e.target.value as any)} {...extra} />
    </label>
  );

  return (
    <div ref={dialogRef} className="fixed inset-0 z-[1000] bg-black/50 flex items-center justify-center p-3" onClick={onClose}>
      <div className="bg-white dark:bg-[#041b0f] rounded-2xl shadow-xl w-full max-w-4xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-[#134426]">
          <h3 className="font-bold text-slate-900 dark:text-white">
            {creating ? 'Create ID card (staff not onboarded in the app)' : `Edit card details — ${[f.firstName, f.lastName].filter(Boolean).join(' ') || 'Employee'}`}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#134426]"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 overflow-y-auto grid lg:grid-cols-[1fr_auto] gap-6">
          <div className="space-y-4">
            {creating && (
              <div className="flex flex-wrap items-center gap-3">
                <span className={lbl + ' mb-0'}>Company *</span>
                {(['paradigm', 'southwall'] as const).map(c => (
                  <label key={c} className={`px-3 py-1.5 rounded-xl border text-sm font-semibold cursor-pointer ${f.company === c ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-600 dark:border-[#134426] dark:text-slate-300'}`}>
                    <input type="radio" className="hidden" checked={f.company === c} onChange={() => set('company', c)} />
                    {c === 'paradigm' ? 'Paradigm' : 'SouthWall Security'}
                  </label>
                ))}
              </div>
            )}
            <div className="grid sm:grid-cols-3 gap-3">
              {field('firstName', 'First name *')}
              {field('middleName', 'Middle name')}
              {field('lastName', 'Last name')}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              {field('designation', 'Designation')}
              <label className="block">
                <span className={lbl}>Blood group</span>
                <select className={input} value={f.bloodGroup} onChange={e => set('bloodGroup', e.target.value)}>
                  {BLOOD.map(b => <option key={b} value={b}>{b || '—'}</option>)}
                </select>
              </label>
              {field('mobile', 'Phone', { inputMode: 'tel' })}
              {field('joiningDate', 'Date of joining', { type: 'date' })}
              {field('emergencyContactName', 'Emergency contact name')}
              {field('emergencyContactNumber', 'Emergency contact number', { inputMode: 'tel' })}
              {field('empId', 'Emp ID (EPFO / Saral)', { placeholder: 'e.g. 3826 — empty = Ref No' })}
              {field('site', creating ? 'Site' : 'Site name on card')}
            </div>

            <div className="flex items-center gap-3">
              <label className="px-3.5 py-2 rounded-xl border border-slate-200 text-sm font-bold flex items-center gap-1.5 cursor-pointer hover:bg-slate-50 dark:border-[#134426] dark:text-white">
                <Camera className="w-4 h-4" /> {photoFile ? 'Change photo' : 'Replace photo'}
                <input type="file" accept="image/*" className="hidden" onChange={e => { const fl = e.target.files?.[0]; if (fl) setPhotoFile(fl); e.target.value = ''; }} />
              </label>
              {photoFile && (
                <span className="text-xs text-slate-500">{photoFile.name} <button className="text-red-600 ml-1" onClick={() => setPhotoFile(null)}>remove</button></span>
              )}
            </div>

            <p className="text-xs text-slate-500">
              {creating || job.isManual
                ? 'For staff onboarded on paper (manual data sheet). These details are kept with the ID card only — they are not added to onboarding.'
                : "Name, designation, blood group, phone, emergency contact, date of joining and photo are corrected on the employee's onboarding record (dashboard and forms update too). The site name is changed on this card only."}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 self-start">
            {(['front', 'back'] as const).map(side => (
              <figure key={side} className="m-0 text-center">
                {preview
                  ? <img src={preview[side]} alt={side} className="block w-[160px] h-auto rounded-lg shadow border border-slate-200" style={{ aspectRatio: '638 / 1011' }} />
                  : <div className="w-[160px] rounded-lg bg-slate-100 flex items-center justify-center" style={{ aspectRatio: '638 / 1011' }}><Loader2 className="w-5 h-5 animate-spin text-emerald-600" /></div>}
                <figcaption className="text-xs text-slate-500 mt-1 capitalize">{side}</figcaption>
              </figure>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-100 dark:border-[#134426]">
          <button onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-bold dark:border-[#134426] dark:text-white">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center gap-1.5">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} {creating ? 'Create card' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default EditCardDialog;
