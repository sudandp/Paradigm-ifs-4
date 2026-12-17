import React from 'react';
import { format, parseISO } from 'date-fns';
import type { FieldDaySummary } from '../../services/fieldDayService';

export const fmtMinutes = (m: number): string => {
  const sign = m < 0 ? '−' : '';
  const a = Math.abs(Math.round(m));
  return `${sign}${Math.floor(a / 60)}h ${String(a % 60).padStart(2, '0')}m`;
};

const fmtTime = (iso: string | null) => (iso ? format(parseISO(iso), 'hh:mm a') : '—');

const FLAG_LABELS: Record<string, string> = {
  day_not_ended: 'Day not ended',
  no_site_visit: 'No site visit',
  day_started_away_from_home: 'Started away from home',
  day_ended_away_from_home: 'Ended away from home',
  missing_site_out: 'Missing Site Out',
  gps_gap_filled: 'GPS gap filled',
  no_vehicle_type: 'No vehicle set',
};

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  rejected: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200',
  paid: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
};

interface Props {
  days: FieldDaySummary[];
  showUser?: boolean;
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  onToggleAll?: () => void;
  rowActions?: (d: FieldDaySummary) => React.ReactNode;
}

/** T1 / T2 / W1 / adjustment / km / ₹ per day, for My Travel and Travel Approvals. */
const FieldDayTable: React.FC<Props> = ({ days, showUser, selected, onToggle, onToggleAll, rowActions }) => {
  if (days.length === 0) {
    return <p className="text-sm text-muted py-8 text-center">No field days in this period.</p>;
  }
  const selectable = !!selected && !!onToggle;
  const allSelected = selectable && days.every(d => selected!.has(d.id));

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="min-w-full text-sm">
        <thead className="bg-page text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            {selectable && (
              <th className="px-3 py-2">
                <input type="checkbox" checked={allSelected} onChange={onToggleAll} aria-label="Select all" />
              </th>
            )}
            {showUser && <th className="px-3 py-2">Employee</th>}
            <th className="px-3 py-2">Date</th>
            <th className="px-3 py-2">Home out → Site in</th>
            <th className="px-3 py-2">Site out → Home in</th>
            <th className="px-3 py-2 text-right">T1</th>
            <th className="px-3 py-2 text-right">T2</th>
            <th className="px-3 py-2 text-right">W1</th>
            <th className="px-3 py-2 text-right" title="Travel counted as work, up to the daily allowance">Travel credit</th>
            <th className="px-3 py-2 text-right">Worked</th>
            <th className="px-3 py-2 text-right">Km</th>
            <th className="px-3 py-2 text-right">₹</th>
            <th className="px-3 py-2">Status</th>
            {rowActions && <th className="px-3 py-2" />}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {days.map(d => {
            const km = d.approvedKm ?? d.totalKm;
            return (
              <tr key={d.id} className="align-top">
                {selectable && (
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={selected!.has(d.id)} onChange={() => onToggle!(d.id)} aria-label="Select day" />
                  </td>
                )}
                {showUser && <td className="px-3 py-2 font-medium text-primary-text">{d.userName ?? d.userId.slice(0, 8)}</td>}
                <td className="px-3 py-2 whitespace-nowrap">{format(parseISO(d.workDate), 'dd MMM, EEE')}</td>
                <td className="px-3 py-2 whitespace-nowrap">{fmtTime(d.homeOutAt)} → {fmtTime(d.firstSiteIn)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{fmtTime(d.lastSiteOut)} → {fmtTime(d.homeInAt)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtMinutes(d.t1Minutes)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtMinutes(d.t2Minutes)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{fmtMinutes(d.w1Minutes)}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${d.adjustmentMinutes < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                  {d.adjustmentMinutes >= 0 ? '+' : ''}{fmtMinutes(d.adjustmentMinutes)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtMinutes(d.finalWorkedMinutes)}</td>
                <td className="px-3 py-2 text-right tabular-nums" title={`Home→site ${d.kmHomeToSite} · between sites ${d.kmSiteToSite} · site→home ${d.kmSiteToHome}`}>
                  {km.toFixed(1)}
                  {d.approvedKm != null && <span className="block text-[10px] text-muted">GPS {d.totalKm.toFixed(1)}</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{d.amount.toFixed(2)}</td>
                <td className="px-3 py-2">
                  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[d.status] ?? ''}`}>{d.status}</span>
                  {d.flags.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {d.flags.map(f => (
                        <span key={f} className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-muted">{FLAG_LABELS[f] ?? f}</span>
                      ))}
                    </div>
                  )}
                  {d.reviewNote && <p className="mt-1 text-[11px] text-muted">“{d.reviewNote}”</p>}
                </td>
                {rowActions && <td className="px-3 py-2 whitespace-nowrap">{rowActions(d)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default FieldDayTable;
