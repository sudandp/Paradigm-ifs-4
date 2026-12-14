/** Attendance Rules → Staff Selections: settings for the late-arrival gate (settings.attendance_settings.lateArrivalGate). */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock } from 'lucide-react';
import { api } from '../../services/api';
import { DEFAULT_LATE_ARRIVAL_GATE, LateArrivalGateConfig } from '../../utils/lateArrivalGate';

interface Props {
  value?: Partial<LateArrivalGateConfig>;
  onChange: (next: LateArrivalGateConfig) => void;
}

const inputCls = 'mt-1 w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-primary-text';
const splitRoles = (v: string) => v.split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);

const LateArrivalGateSettings: React.FC<Props> = ({ value, onChange }) => {
  const cfg: LateArrivalGateConfig = { ...DEFAULT_LATE_ARRIVAL_GATE, ...(value || {}) };
  const set = (patch: Partial<LateArrivalGateConfig>) => onChange({ ...cfg, ...patch });
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    api.getLocations().then((rows: any[]) => setLocations((rows || []).map((l) => ({ id: l.id, name: l.name })))).catch(() => setLocations([]));
  }, []);

  return (
    <div className="rounded-xl border border-border p-4 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-primary-text flex items-center"><AlarmClock className="mr-2 h-5 w-5 text-muted" />Late Arrival Gate (Office Staff)</h3>
          <p className="text-sm text-muted mt-1">
            Office staff who open the app after the cutoff without punching in are blocked until they send a late request mail,
            use permission hours, or apply leave. Management staff are never blocked; admins get a Skip option.
          </p>
          <Link to="/hr/late-arrival-requests" className="text-sm text-accent underline mt-1 inline-block">View late arrival requests</Link>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium whitespace-nowrap">
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Enabled
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="block text-sm text-muted">Cutoff time (IST)
          <input type="time" className={inputCls} value={cfg.cutoffTime} onChange={(e) => set({ cutoffTime: e.target.value })} />
        </label>
        <label className="block text-sm text-muted">Request mails allowed until (IST)
          <input type="time" className={inputCls} value={cfg.requestWindowEnd} onChange={(e) => set({ requestWindowEnd: e.target.value })} />
        </label>
        <label className="block text-sm text-muted">Access ends at (IST)
          <input type="time" className={inputCls} value={cfg.accessUntilTime} onChange={(e) => set({ accessUntilTime: e.target.value })} />
        </label>
        <label className="block text-sm text-muted">Late request mails go to
          <input type="email" className={inputCls} value={cfg.latecomersEmail} onChange={(e) => set({ latecomersEmail: e.target.value })} />
        </label>
        <label className="block text-sm text-muted">Minimum reason length (characters)
          <input type="number" min={1} max={500} className={inputCls} value={cfg.minReasonChars} onChange={(e) => set({ minReasonChars: Number(e.target.value) || 1 })} />
        </label>
        <label className="block text-sm text-muted">Late request mails allowed per month
          <input type="number" min={0} max={31} className={inputCls} value={cfg.maxRequestsPerMonth} onChange={(e) => set({ maxRequestsPerMonth: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
        <label className="block text-sm text-muted">Roles with Skip option (comma separated)
          <input className={inputCls} value={cfg.skipRoles.join(', ')} onChange={(e) => set({ skipRoles: splitRoles(e.target.value) })} />
        </label>
        <label className="block text-sm text-muted">Extra roles never blocked (comma separated)
          <input className={inputCls} value={cfg.exemptRoles.join(', ')} placeholder="management, directors and CXOs are always exempt" onChange={(e) => set({ exemptRoles: splitRoles(e.target.value) })} />
        </label>
      </div>

      <div>
        <p className="text-sm text-muted mb-2">Head office locations: staff assigned to any of these are blocked. None selected = all office staff.</p>
        <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto">
          {locations.map((l) => {
            const on = cfg.headOfficeLocationIds.includes(l.id);
            return (
              <button key={l.id} type="button"
                onClick={() => set({ headOfficeLocationIds: on ? cfg.headOfficeLocationIds.filter((x) => x !== l.id) : [...cfg.headOfficeLocationIds, l.id] })}
                className={`px-3 py-1 rounded-full text-xs border ${on ? 'bg-emerald-700 text-white border-emerald-700' : 'border-border text-primary-text'}`}>
                {l.name}
              </button>
            );
          })}
          {!locations.length && <span className="text-xs text-muted">No locations found.</span>}
        </div>
      </div>
      <p className="text-xs text-muted">Late request mails are sent from the SMTP Pool account assigned "Late Arrival Requests" (else the default sender).</p>
    </div>
  );
};

export default LateArrivalGateSettings;
