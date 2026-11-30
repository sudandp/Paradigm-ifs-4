import React, { useEffect, useState } from 'react';
import { AlertTriangle, PencilLine, RotateCcw, UserX, UserCheck } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import type { ExistingOnboardingMatch } from '../../types';

export type DuplicateResolution =
  | { action: 'update'; match: ExistingOnboardingMatch }
  | { action: 'rejoin'; match: ExistingOnboardingMatch }
  | { action: 'different_person' }
  | { action: 'cancel' };

interface DuplicateEmployeeModalProps {
  isOpen: boolean;
  matches: ExistingOnboardingMatch[];
  isBusy?: boolean;
  onResolve: (resolution: DuplicateResolution) => void;
}

const STATUS_STYLES: Record<string, { label: string; className: string }> = {
  verified: { label: 'Onboarded (Verified)', className: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  pending: { label: 'Pending verification', className: 'bg-amber-100 text-amber-800 border-amber-200' },
  rejected: { label: 'Rejected – changes requested', className: 'bg-rose-100 text-rose-800 border-rose-200' },
  draft: { label: 'Incomplete draft', className: 'bg-slate-100 text-slate-700 border-slate-200' },
};

const MATCH_LABEL: Record<ExistingOnboardingMatch['matchedOn'][number], string> = {
  aadhaar: 'Aadhaar',
  pan: 'PAN',
  mobile: 'Mobile',
};

const formatDate = (value: string | null) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString('en-GB');
};

/** A match only on mobile number may be a family member sharing a phone. */
const isStrongMatch = (m: ExistingOnboardingMatch) =>
  m.matchedOn.includes('aadhaar') || m.matchedOn.includes('pan');

const DuplicateEmployeeModal: React.FC<DuplicateEmployeeModalProps> = ({ isOpen, matches, isBusy = false, onResolve }) => {
  const [selectedId, setSelectedId] = useState<string | null>(matches[0]?.id ?? null);

  useEffect(() => {
    if (isOpen) setSelectedId(matches[0]?.id ?? null);
  }, [isOpen, matches]);

  const selected = matches.find(m => m.id === selectedId) || matches[0];
  if (!selected) return null;

  const allWeak = matches.every(m => !isStrongMatch(m));

  const footer = (
    <div className="flex flex-col-reverse sm:flex-row sm:justify-between gap-2">
      <Button variant="secondary" onClick={() => onResolve({ action: 'cancel' })} disabled={isBusy}>
        <UserX className="w-4 h-4 mr-1.5" /> Cancel enrollment
      </Button>
      <div className="flex flex-col sm:flex-row gap-2">
        {allWeak && (
          <Button variant="outline" onClick={() => onResolve({ action: 'different_person' })} disabled={isBusy}>
            <UserCheck className="w-4 h-4 mr-1.5" /> Different person, continue
          </Button>
        )}
        {!allWeak && (
          <Button variant="outline" onClick={() => onResolve({ action: 'rejoin', match: selected })} disabled={isBusy}>
            <RotateCcw className="w-4 h-4 mr-1.5" /> Re-onboard (new enrollment)
          </Button>
        )}
        <Button variant="primary" onClick={() => onResolve({ action: 'update', match: selected })} isLoading={isBusy}>
          <PencilLine className="w-4 h-4 mr-1.5" /> Update existing record
        </Button>
      </div>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => !isBusy && onResolve({ action: 'cancel' })}
      title="Employee already exists"
      maxWidth="md:max-w-2xl"
      footer={footer}
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
          <p className="text-sm">
            {allWeak
              ? 'An earlier onboarding uses the same mobile number. Check whether this is the same person.'
              : 'This person has already been onboarded before. Choose how you want to continue. Nothing new will be saved if you cancel.'}
          </p>
        </div>

        <div className="space-y-2" role="radiogroup" aria-label="Existing records">
          {matches.map(m => {
            const status = STATUS_STYLES[m.status] || STATUS_STYLES.draft;
            const isSelected = m.id === selected.id;
            return (
              <label
                key={m.id}
                className={`block p-3 rounded-xl border cursor-pointer transition-colors ${
                  isSelected ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-border hover:bg-page'
                }`}
              >
                <div className="flex items-start gap-3">
                  {matches.length > 1 && (
                    <input
                      type="radio"
                      name="existing-onboarding"
                      className="mt-1"
                      checked={isSelected}
                      onChange={() => setSelectedId(m.id)}
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-primary-text">{m.name}</span>
                      {m.employeeId && <span className="text-xs text-muted">{m.employeeId}</span>}
                      <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${status.className}`}>
                        {status.label}
                      </span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-muted">
                      <span>Site: <span className="text-primary-text">{m.organizationName || '—'}</span></span>
                      <span>Designation: <span className="text-primary-text">{m.designation || '—'}</span></span>
                      <span>Joining date: <span className="text-primary-text">{formatDate(m.joiningDate)}</span></span>
                      <span>Last updated: <span className="text-primary-text">{formatDate(m.updatedAt)}</span></span>
                    </div>
                    <div className="mt-1.5 text-[11px] text-muted">
                      Matched on:{' '}
                      {m.matchedOn.map(k => (
                        <span key={k} className="inline-block mr-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                          {MATCH_LABEL[k]}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        <ul className="text-xs text-muted space-y-1 list-disc pl-5">
          <li><strong className="text-primary-text">Update existing record</strong>: opens the earlier record for editing. The details entered here are discarded.</li>
          <li><strong className="text-primary-text">Re-onboard</strong>: continues as a new enrollment with a new employee ID, linked to the earlier record.</li>
          <li><strong className="text-primary-text">Cancel enrollment</strong>: discards this enrollment. No draft is saved.</li>
        </ul>
      </div>
    </Modal>
  );
};

export default DuplicateEmployeeModal;
