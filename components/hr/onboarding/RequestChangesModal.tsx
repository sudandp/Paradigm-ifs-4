import React, { useEffect, useState } from 'react';
import Modal from '../../ui/Modal';
import { Plus, Trash2 } from 'lucide-react';

export const ONBOARDING_STEP_KEYS = [
  'personal',
  'address',
  'organization',
  'family',
  'education',
  'bank',
  'uan',
  'esi',
  'gmc',
  'uniforms',
  'documents',
  'policies',
] as const;

export type OnboardingStepKey = typeof ONBOARDING_STEP_KEYS[number];

export const ONBOARDING_STEP_LABELS: Record<OnboardingStepKey, string> = {
  personal: 'Personal Details',
  address: 'Address',
  organization: 'Organization',
  family: 'Family',
  education: 'Education',
  bank: 'Bank Details',
  uan: 'UAN / PF',
  esi: 'ESI',
  gmc: 'GMC / Insurance',
  uniforms: 'Uniforms',
  documents: 'Documents',
  policies: 'Policies',
};

export interface ChangeRequestRow {
  stepKey: OnboardingStepKey;
  fieldKey?: string;
  comment: string;
}

interface RequestChangesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (comments: ChangeRequestRow[]) => Promise<void> | void;
  submitting?: boolean;
}

interface DraftRow {
  key: number;
  stepKey: OnboardingStepKey;
  fieldKey: string;
  comment: string;
}

let rowSeq = 0;
const newRow = (stepKey: OnboardingStepKey = 'personal'): DraftRow => ({ key: ++rowSeq, stepKey, fieldKey: '', comment: '' });

const RequestChangesModal: React.FC<RequestChangesModalProps> = ({ isOpen, onClose, onSubmit, submitting }) => {
  const [rows, setRows] = useState<DraftRow[]>([newRow()]);
  const [error, setError] = useState<string>('');

  useEffect(() => {
    if (isOpen) {
      setRows([newRow()]);
      setError('');
    }
  }, [isOpen]);

  const updateRow = (key: number, patch: Partial<DraftRow>) => {
    setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));
  };

  const handleConfirm = async () => {
    const cleaned = rows
      .map(r => ({ stepKey: r.stepKey, fieldKey: r.fieldKey.trim() || undefined, comment: r.comment.trim() }))
      .filter(r => r.comment.length > 0);
    if (cleaned.length === 0) {
      setError('Add at least one comment describing what the candidate must fix.');
      return;
    }
    if (cleaned.length !== rows.length) {
      setError('Every row needs a comment. Remove empty rows or fill them in.');
      return;
    }
    setError('');
    await onSubmit(cleaned);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={handleConfirm}
      title="Request Changes from Candidate"
      confirmButtonVariant="primary"
      confirmButtonText="Send Change Request"
      isConfirming={submitting}
      maxWidth="md:max-w-2xl"
    >
      <div className="space-y-4">
        <p className="text-xs text-muted">
          The candidate will be emailed and see these comments as a corrections banner on the relevant steps. Their link
          is re-opened so they can fix and resubmit.
        </p>

        {rows.map((row, idx) => (
          <div key={row.key} className="p-4 rounded-2xl border border-border bg-page/40 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-widest text-muted">Change #{idx + 1}</span>
              {rows.length > 1 && (
                <button
                  type="button"
                  onClick={() => setRows(prev => prev.filter(r => r.key !== row.key))}
                  className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 transition-colors"
                  aria-label="Remove row"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest mb-1.5 text-muted">Step</label>
                <select
                  value={row.stepKey}
                  onChange={e => updateRow(row.key, { stepKey: e.target.value as OnboardingStepKey })}
                  className="w-full h-10 px-3 rounded-xl text-sm outline-none bg-white border border-border text-primary-text"
                >
                  {ONBOARDING_STEP_KEYS.map(k => (
                    <option key={k} value={k}>{ONBOARDING_STEP_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest mb-1.5 text-muted">Field (optional)</label>
                <input
                  type="text"
                  value={row.fieldKey}
                  onChange={e => updateRow(row.key, { fieldKey: e.target.value })}
                  placeholder="e.g. accountNumber"
                  className="w-full h-10 px-3 rounded-xl text-sm outline-none bg-white border border-border text-primary-text placeholder:text-muted"
                />
              </div>
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase tracking-widest mb-1.5 text-muted">Comment</label>
              <textarea
                value={row.comment}
                onChange={e => updateRow(row.key, { comment: e.target.value })}
                rows={2}
                placeholder="What needs to be corrected?"
                className="w-full p-3 rounded-xl text-sm outline-none resize-none bg-white border border-border text-primary-text placeholder:text-muted"
              />
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={() => setRows(prev => [...prev, newRow(prev[prev.length - 1]?.stepKey)])}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-white text-emerald-800 border border-emerald-300 hover:bg-emerald-50 active:scale-95 transition-all"
        >
          <Plus className="w-3.5 h-3.5" />
          Add another change
        </button>

        {error && <p className="text-xs font-bold text-red-600">{error}</p>}
      </div>
    </Modal>
  );
};

export default RequestChangesModal;
