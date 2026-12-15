/**
 * Reports → Late Comers (/reports/late-comers).
 *
 * A late comer is judged exactly like the late-arrival gate does (utils/lateArrivalGate.ts):
 * office staff (and admin roles, which may skip the gate) whose first punch-in of an IST day is
 * after the gate's cutoff time (Attendance Rules → Late arrival gate, e.g. 10:00). Management /
 * exempt roles are not included. If head-office locations are configured, only staff assigned to
 * one of them are included, the same as the gate.
 *
 * Each late day is joined with the gate's own record (late_arrival_requests): how the person got
 * in (email request, permission, leave, skip, offline) and its review status. Days the gate
 * recorded without a punch-in (e.g. leave taken instead) are listed too.
 *
 * Who sees what is decided by the database (RLS): HR/admin/management see everyone, reporting
 * managers see their team.
 */
import React from 'react';
import { format, startOfMonth, endOfMonth, startOfWeek, subMonths, eachDayOfInterval, parseISO } from 'date-fns';
import { Clock, Download, Search, Users, CalendarDays, AlertTriangle, Loader2, Pencil, Trash2, Sparkles } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import { lateArrivalApi } from '../../services/lateArrival.api';
import { useAuthStore } from '../../store/authStore';
import { api } from '../../services/api';
import { supabase } from '../../services/supabase';
import {
  resolveLateArrivalGateConfig, classifyLateArrivalRole, hhmmToMinutes, minutesToHHmm,
  formatLateDuration, nowInIST, LateArrivalRoleClass,
} from '../../utils/lateArrivalGate';
import { saveAsHybrid } from '../../utils/fileDownloader';
import { ProfilePlaceholder } from '../../components/ui/ProfilePlaceholder';

type Preset = 'today' | 'week' | 'month' | 'last_month' | 'custom';
type Handled = 'all' | 'none' | 'applied' | 'email' | 'permission' | 'leave' | 'skip' | 'offline';

interface GateRecord {
  id: string;
  leave_request_id: string | null;
  review_note: string | null;
  user_id: string;
  request_date: string;
  late_minutes: number;
  method: string;
  reason: string | null;
  status: string;
}

interface LateRow {
  key: string;
  userId: string;
  name: string;
  employeeCode: string;
  photoUrl: string | null;
  role: string;
  department: string;
  manager: string;
  date: string;              // YYYY-MM-DD (IST)
  firstIn: string | null;    // HH:mm (IST), null = no punch-in that day
  lateMinutes: number;       // after the cutoff
  location: string;
  method: string | null;     // how the gate let them in
  requestStatus: string | null;
  gate: GateRecord | null;   // the late-arrival record itself (for edit / delete / re-run)
  reason: string;
  leave: LeaveMatch | null;  // Permission / leave / WFH / correction applied for that day
}

/** A leave request that explains (or partly explains) the late arrival. */
interface LeaveMatch {
  type: string;              // Permission, Earned, WFH, Correction…
  status: string;            // pending_manager_approval, approved, correction_made…
  from: string | null;       // Permission window start (HH:mm)
  to: string | null;         // Permission window end (HH:mm)
  /** Permission only: does the window cover the cutoff → first punch-in? */
  coverage: 'full' | 'partial' | 'none' | null;
  uncoveredMinutes: number;
  halfDay: boolean;
  reason: string;
  /** Who has to act on it next (pending), or who approved it. */
  approver: Person | null;
  autoApproved: boolean;
}

interface Person { id: string | null; name: string; photoUrl: string | null }

const IGNORED_LEAVE_STATUS = new Set(['rejected', 'withdrawn', 'cancelled', 'canceled']);
const leaveStatusLabel = (st: string) =>
  st === 'approved' || st === 'correction_made' || st === 'approved_by_reporting' || st === 'approved_by_admin' ? 'approved'
    : st.startsWith('pending') ? 'pending' : st.replace(/_/g, ' ');
const toMins = (t: any): number | null => (typeof t === 'string' && /^\d{1,2}:\d{2}/.test(t) ? hhmmToMinutes(t.slice(0, 5).padStart(5, '0')) : null);

const METHOD_LABEL: Record<string, string> = {
  email: 'Late request (email)',
  permission: 'Permission',
  leave: 'Leave',
  skip: 'Skipped (admin)',
  offline: 'Punched in offline',
};

const todayIST = () => nowInIST().dateStr;

/** Late day is accounted for: the gate recorded how they got in, or a leave request covers it. */
const isExplained = (r: LateRow) => !!r.method || (!!r.leave && r.leave.coverage !== 'none');

/** Plain-text description of the matching leave request (table + Excel). */
function leaveText(l: LeaveMatch): string {
  const st = leaveStatusLabel(l.status);
  if (l.type === 'Permission') {
    const win = l.from && l.to ? ` ${l.from}–${l.to}` : '';
    const cov = l.coverage === 'full' ? 'covers the late time'
      : l.coverage === 'partial' ? `${l.uncoveredMinutes} min not covered`
        : l.coverage === 'none' ? 'different time, late not covered' : '';
    return `Permission${win} · ${st}${cov ? ` · ${cov}` : ''}`;
  }
  return `${l.type}${l.halfDay ? ' (half day)' : ''} · ${st}`;
}

function rangeFor(preset: Preset, custom: { from: string; to: string }): { from: string; to: string } {
  const today = parseISO(todayIST());
  switch (preset) {
    case 'today': return { from: todayIST(), to: todayIST() };
    case 'week': return { from: format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'), to: todayIST() };
    case 'month': return { from: format(startOfMonth(today), 'yyyy-MM-dd'), to: todayIST() };
    case 'last_month': {
      const m = subMonths(today, 1);
      return { from: format(startOfMonth(m), 'yyyy-MM-dd'), to: format(endOfMonth(m), 'yyyy-MM-dd') };
    }
    default: return custom;
  }
}

const roleLabel = (r: string) => (r || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const IN_TYPES = new Set(['punch-in', 'site-in']);

/** Round profile photo (falls back to the app's placeholder avatar). */
const Avatar: React.FC<{ name: string; photoUrl: string | null; seed: string; size?: string }> = ({ name, photoUrl, seed, size = 'h-9 w-9' }) => (
  <div className={`${size} rounded-full overflow-hidden shrink-0 bg-page border border-border`} title={name}>
    <ProfilePlaceholder photoUrl={photoUrl} seed={seed} className="w-full h-full object-cover" />
  </div>
);

const LateComersReport: React.FC = () => {
  const [preset, setPreset] = React.useState<Preset>('month');
  const [custom, setCustom] = React.useState(() => ({ from: format(startOfMonth(parseISO(todayIST())), 'yyyy-MM-dd'), to: todayIST() }));
  const [view, setView] = React.useState<'daily' | 'employee'>('daily');
  const [search, setSearch] = React.useState('');
  const [handled, setHandled] = React.useState<Handled>('all');
  const [rows, setRows] = React.useState<LateRow[]>([]);
  const [cutoff, setCutoff] = React.useState('10:00');
  // First day the gate recorded anything: late punches before it weren't checked by the gate.
  const [gateLiveFrom, setGateLiveFrom] = React.useState<string | null>(null);
  const [gateEnabled, setGateEnabled] = React.useState(true);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const range = rangeFor(preset, custom);

  // Edit / delete / re-run on late-arrival records (server re-checks the role).
  const role = String(useAuthStore((st) => st.user?.role) || '').toLowerCase();
  const canManage = ['admin', 'super_admin', 'superadmin', 'developer', 'hr', 'hr_ops', 'management'].includes(role) || role.includes('director');
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [editing, setEditing] = React.useState<{ row: LateRow; status: string; lateMinutes: string; reason: string; note: string; method: string } | null>(null);
  const [deleting, setDeleting] = React.useState<LateRow | null>(null);

  const load = React.useCallback(async () => {
    if (!range.from || !range.to || range.from > range.to) return;
    setLoading(true);
    setError(null);
    try {
      const { data: settingsRow } = await supabase.from('settings').select('attendance_settings').eq('id', 'singleton').single();
      const attendanceSettings = (settingsRow as any)?.attendance_settings || {};
      const cfg = resolveLateArrivalGateConfig(attendanceSettings);
      setCutoff(cfg.cutoffTime);
      setGateEnabled(cfg.enabled);
      const { data: firstGate } = await supabase.from('late_arrival_requests').select('request_date').order('request_date').limit(1);
      setGateLiveFrom((firstGate as any)?.[0]?.request_date || null);
      const cutoffMins = hhmmToMinutes(cfg.cutoffTime);

      const startIso = new Date(`${range.from}T00:00:00+05:30`).toISOString();
      const endIso = new Date(`${range.to}T23:59:59.999+05:30`).toISOString();

      const [users, events, gateRes, headOfficeRes, leaveRes] = await Promise.all([
        api.getUsersWithManagers(),
        api.getAllAttendanceEvents(startIso, endIso),
        supabase.from('late_arrival_requests')
          .select('id, leave_request_id, review_note, user_id, request_date, late_minutes, method, reason, status')
          .gte('request_date', range.from).lte('request_date', range.to),
        cfg.headOfficeLocationIds.length
          ? supabase.from('user_locations').select('user_id').in('location_id', cfg.headOfficeLocationIds)
          : Promise.resolve({ data: null, error: null } as any),
        supabase.from('leave_requests')
          .select('user_id, leave_type, status, day_option, start_date, end_date, reason, correction_details, current_approver_id, approval_history')
          .lte('start_date', range.to).gte('end_date', range.from),
      ]);
      if (gateRes.error) throw gateRes.error;
      if (leaveRes.error) throw leaveRes.error;

      const headOffice: Set<string> | null = headOfficeRes?.data ? new Set((headOfficeRes.data as any[]).map((r) => r.user_id)) : null;
      const classOf = new Map<string, LateArrivalRoleClass>();
      const userById = new Map<string, any>();
      // Everyone (incl. managers / admins not in the report) so approvers can be shown.
      const anyUser = new Map<string, any>((users as any[]).map((u) => [u.id, u]));
      const person = (id: string | null | undefined, fallbackName?: string): Person | null => {
        const u = id ? anyUser.get(id) : null;
        if (!u && !fallbackName) return null;
        return { id: id || null, name: u?.name || fallbackName || 'Unknown', photoUrl: u?.photoUrl || null };
      };
      for (const u of users as any[]) {
        if (u.status === 'left' || u.leftDate) continue;
        const cls = classifyLateArrivalRole(u.role || u.roleId, attendanceSettings, cfg);
        if (cls === 'exempt') continue;
        if (headOffice && !headOffice.has(u.id)) continue;
        classOf.set(u.id, cls);
        userById.set(u.id, u);
      }

      // First punch-in per person per IST day. Real punches win over manual entries: an approved
      // Permission adds a manual punch-in at the start of its window (e.g. 10:00 for a late
      // arrival), which would otherwise hide how late the person actually came in.
      const firstReal = new Map<string, { mins: number; location: string }>();
      const firstManual = new Map<string, { mins: number; location: string }>();
      for (const e of events as any[]) {
        if (!IN_TYPES.has(e.type) || !userById.has(e.userId)) continue;
        const { dateStr, minutes } = nowInIST(new Date(e.timestamp));
        if (dateStr < range.from || dateStr > range.to) continue;
        const k = `${e.userId}|${dateStr}`;
        const target = e.isManual ? firstManual : firstReal;
        const cur = target.get(k);
        if (!cur || minutes < cur.mins) target.set(k, { mins: minutes, location: e.locationName || '' });
      }
      const firstIn = new Map(firstManual);
      for (const [k, v] of firstReal) firstIn.set(k, v);

      const gateByKey = new Map<string, GateRecord>();
      for (const g of (gateRes.data || []) as GateRecord[]) gateByKey.set(`${g.user_id}|${g.request_date}`, g);

      // Leave requests per person (not rejected / withdrawn), to match against each late day.
      const leavesByUser = new Map<string, any[]>();
      for (const l of (leaveRes.data || []) as any[]) {
        if (IGNORED_LEAVE_STATUS.has(String(l.status || '').toLowerCase())) continue;
        if (!userById.has(l.user_id)) continue;
        const list = leavesByUser.get(l.user_id) || [];
        list.push(l);
        leavesByUser.set(l.user_id, list);
      }

      /** Best leave request explaining a late arrival on `date` (first punch-in at `inMins`). */
      const matchLeave = (userId: string, date: string, inMins: number | null): LeaveMatch | null => {
        const candidates = (leavesByUser.get(userId) || []).filter((l) => l.start_date <= date && l.end_date >= date);
        if (!candidates.length) return null;
        const toMatch = (l: any): LeaveMatch => {
          const d = l.correction_details || {};
          const isPermission = String(l.leave_type).toLowerCase() === 'permission';
          const from = isPermission ? toMins(d.punch_in ?? d.punchIn) : null;
          const to = isPermission ? toMins(d.punch_out ?? d.punchOut) : null;
          let coverage: LeaveMatch['coverage'] = null;
          let uncovered = 0;
          if (isPermission && from !== null && to !== null && inMins !== null) {
            // Late span to explain: cutoff → first punch-in. Covered part = overlap with the window.
            const overlap = Math.max(0, Math.min(to, inMins) - Math.max(from, cutoffMins));
            const lateSpan = Math.max(0, inMins - cutoffMins);
            uncovered = Math.max(0, lateSpan - overlap);
            coverage = uncovered <= 5 ? 'full' : overlap > 0 ? 'partial' : 'none'; // 5-min tolerance
          }
          const status = String(l.status || '');
          const history: any[] = Array.isArray(l.approval_history) ? l.approval_history : [];
          const lastApproval = [...history].reverse().find((h) => String(h?.status || '').startsWith('approved') || h?.status === 'correction_made');
          const lastApproverName = lastApproval?.approver_name || lastApproval?.approverName;
          const autoApproved = !!d.auto_approved || lastApproverName === 'Paradigm AI';
          let approver: Person | null = null;
          if (status.startsWith('pending')) {
            // Waiting on the current approver; fall back to the reporting manager.
            approver = person(l.current_approver_id) || person(anyUser.get(l.user_id)?.reportingManagerId);
          } else if (lastApproval) {
            approver = autoApproved ? { id: null, name: 'Paradigm AI', photoUrl: null }
              : person(lastApproval.approver_id || lastApproval.approverId, lastApproverName);
          }
          return {
            approver,
            autoApproved,
            type: l.leave_type || 'Leave',
            status,
            from: from !== null ? minutesToHHmm(from) : null,
            to: to !== null ? minutesToHHmm(to) : null,
            coverage,
            uncoveredMinutes: uncovered,
            halfDay: l.day_option === 'half',
            reason: l.reason || '',
          };
        };
        const ranked = candidates.map(toMatch).sort((a, b) => {
          const score = (m: LeaveMatch) => (m.coverage === 'full' ? 0 : m.type !== 'Permission' && m.type !== 'Correction' ? 1 : m.coverage === 'partial' ? 2 : 3)
            + (leaveStatusLabel(m.status) === 'approved' ? 0 : 0.5);
          return score(a) - score(b);
        });
        return ranked[0];
      };

      const build = (userId: string, date: string, punch: { mins: number; location: string } | undefined, gate: GateRecord | undefined): LateRow => {
        const u = userById.get(userId) || {};
        const leave = matchLeave(userId, date, punch ? punch.mins : null);
        return {
          key: `${userId}|${date}`,
          userId,
          name: u.name || 'Unknown',
          employeeCode: u.employeeCode || u.employeeId || '',
          photoUrl: u.photoUrl || null,
          role: roleLabel(u.role || u.roleId || ''),
          department: u.department || '',
          manager: u.managerName || '',
          date,
          firstIn: punch ? minutesToHHmm(punch.mins) : null,
          lateMinutes: punch ? Math.max(0, punch.mins - cutoffMins) : (gate?.late_minutes || 0),
          location: punch?.location || '',
          method: gate?.method || null,
          requestStatus: gate?.status || null,
          gate: gate || null,
          reason: gate?.reason || leave?.reason || '',
          leave,
        };
      };

      const out: LateRow[] = [];
      const seen = new Set<string>();
      for (const [k, punch] of firstIn) {
        if (punch.mins <= cutoffMins) continue;
        const [userId, date] = k.split('|');
        out.push(build(userId, date, punch, gateByKey.get(k)));
        seen.add(k);
      }
      // Gate records with no late punch-in that day (e.g. took leave instead, or punched in early later corrected).
      for (const [k, g] of gateByKey) {
        if (seen.has(k) || !userById.has(g.user_id)) continue;
        const punch = firstIn.get(k);
        if (punch && punch.mins <= cutoffMins) continue; // was on time after all
        out.push(build(g.user_id, g.request_date, punch, g));
      }
      out.sort((a, b) => (a.date === b.date ? b.lateMinutes - a.lateMinutes : b.date.localeCompare(a.date)));
      setRows(out);
    } catch (e: any) {
      console.error('[LateComersReport] load failed', e);
      setError(e?.message || 'Could not load the report.');
    } finally {
      setLoading(false);
    }
  }, [range.from, range.to]);

  React.useEffect(() => { load(); }, [load]);

  const runAction = async (id: string, fn: () => Promise<string>) => {
    setBusyId(id);
    setNotice(null);
    try {
      setNotice({ tone: 'ok', text: await fn() });
      await load();
    } catch (e: any) {
      setNotice({ tone: 'err', text: e?.message || 'Something went wrong.' });
    } finally {
      setBusyId(null);
    }
  };

  const retrigger = (r: LateRow) => r.gate && runAction(r.gate.id, async () => {
    const res = await lateArrivalApi.retrigger(r.gate!.id);
    if (res.punchError) throw new Error(`${r.name}: permission approved, but its punches were not added (${res.punchError}).`);
    return res.alreadyApproved
      ? `${r.name}: the permission was already approved; record marked approved.`
      : `${r.name}: permission auto-approved by Paradigm AI${res.addedPunches ? ', permission punches added' : ''}.`;
  });

  /** No record yet (the gate never saw this late day): apply the rule now. */
  const applyRule = (r: LateRow) => runAction(r.key, async () => {
    const res = await lateArrivalApi.applyRule(r.userId, r.date);
    if (res.punchError) throw new Error(`${r.name}: permission auto-approved, but its punches were not added (${res.punchError}).`);
    return `${r.name}: ${formatLateDuration(res.lateMinutes)} of permission (${res.from}–${res.to}) auto-approved by Paradigm AI.`;
  });

  const saveEdit = () => {
    if (!editing) return;
    const { row, status, lateMinutes, reason, note, method } = editing;
    const mins = Number(lateMinutes);
    if (!Number.isFinite(mins) || mins < 0) { setNotice({ tone: 'err', text: 'Late minutes must be a number.' }); return; }
    if (!row.gate) {
      runAction(row.key, async () => {
        await lateArrivalApi.create({ user_id: row.userId, request_date: row.date, method: method as any, status: status as any, late_minutes: Math.round(mins), reason: reason.trim() || null, review_note: note.trim() || null });
        setEditing(null);
        return `${row.name}: record added.`;
      });
      return;
    }
    runAction(row.gate!.id, async () => {
      await lateArrivalApi.edit(row.gate!.id, { status: status as any, late_minutes: Math.round(mins), reason: reason.trim() || null, review_note: note.trim() || null });
      setEditing(null);
      return `${row.name}: record updated.`;
    });
  };

  const confirmDelete = () => {
    const row = deleting;
    if (!row?.gate) return;
    runAction(row.gate.id, async () => {
      const res = await lateArrivalApi.remove(row.gate!.id);
      setDeleting(null);
      const extra = [res.withdrawnLeave && 'permission request withdrawn', res.removedPunches && `${res.removedPunches} permission punches removed`].filter(Boolean).join(', ');
      return `${row.name}: record deleted${extra ? ` (${extra})` : ''}.`;
    });
  };

  /** Re-run applies to a gate permission whose record or request isn't approved yet. */
  const canRetrigger = (r: LateRow) => r.gate?.method === 'permission' && !!r.gate.leave_request_id
    && (r.gate.status !== 'approved' || (!!r.leave && r.leave.type === 'Permission' && leaveStatusLabel(r.leave.status) !== 'approved'));

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (q && !`${r.name} ${r.employeeCode} ${r.role} ${r.department} ${r.manager}`.toLowerCase().includes(q)) return false;
      if (handled === 'all') return true;
      if (handled === 'none') return !isExplained(r);
      if (handled === 'applied') return !!r.leave;
      return r.method === handled;
    });
  }, [rows, search, handled]);

  const byEmployee = React.useMemo(() => {
    const map = new Map<string, { userId: string; name: string; photoUrl: string | null; employeeCode: string; role: string; department: string; manager: string; days: number; total: number; worst: number; noRequest: number }>();
    for (const r of filtered) {
      const e = map.get(r.userId) || { userId: r.userId, name: r.name, photoUrl: r.photoUrl, employeeCode: r.employeeCode, role: r.role, department: r.department, manager: r.manager, days: 0, total: 0, worst: 0, noRequest: 0 };
      e.days += 1;
      e.total += r.lateMinutes;
      e.worst = Math.max(e.worst, r.lateMinutes);
      if (!isExplained(r) && r.firstIn) e.noRequest += 1;
      map.set(r.userId, e);
    }
    return [...map.values()].sort((a, b) => b.days - a.days || b.total - a.total);
  }, [filtered]);

  const workingDays = React.useMemo(() => {
    try { return eachDayOfInterval({ start: parseISO(range.from), end: parseISO(range.to) }).length; } catch { return 0; }
  }, [range.from, range.to]);

  const stats = {
    lateDays: filtered.length,
    people: byEmployee.length,
    avg: filtered.length ? Math.round(filtered.reduce((s, r) => s + r.lateMinutes, 0) / filtered.length) : 0,
    noRequest: filtered.filter((r) => !isExplained(r) && r.firstIn).length,
  };

  const exportExcel = async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const title = `Late comers ${range.from} to ${range.to} (cutoff ${cutoff})`;

    const daily = wb.addWorksheet('Daily');
    daily.addRow([title]).font = { bold: true, size: 13 };
    daily.addRow([]);
    const dh = daily.addRow(['Date', 'Employee', 'Code', 'Role', 'Department', 'Reporting manager', 'First punch-in', 'Late by (min)', 'Location', 'Got in by (gate)', 'Gate status', 'Permission / leave applied', 'Approver', 'Reason']);
    dh.font = { bold: true };
    for (const r of filtered) {
      daily.addRow([r.date, r.name, r.employeeCode, r.role, r.department, r.manager, r.firstIn || 'No punch-in', r.lateMinutes, r.location, r.method ? METHOD_LABEL[r.method] || r.method : !r.firstIn ? 'Did not punch in' : !gateEnabled ? 'Gate off' : (!gateLiveFrom || r.date < gateLiveFrom) ? 'Before the rule was live' : 'Not stopped by gate', r.requestStatus || '', r.leave ? leaveText(r.leave) : '', r.leave?.approver ? `${leaveStatusLabel(r.leave.status) === 'pending' ? 'Waiting on' : 'Approved by'} ${r.leave.approver.name}` : '', r.reason]);
    }
    daily.columns.forEach((c, i) => { c.width = [12, 26, 12, 20, 18, 22, 14, 13, 24, 22, 13, 40, 26, 40][i] || 14; });

    const emp = wb.addWorksheet('By employee');
    emp.addRow([title]).font = { bold: true, size: 13 };
    emp.addRow([]);
    const eh = emp.addRow(['Employee', 'Code', 'Role', 'Department', 'Reporting manager', 'Late days', 'Total late (min)', 'Average late (min)', 'Worst (min)', 'Late without request']);
    eh.font = { bold: true };
    for (const e of byEmployee) {
      emp.addRow([e.name, e.employeeCode, e.role, e.department, e.manager, e.days, e.total, Math.round(e.total / e.days), e.worst, e.noRequest]);
    }
    emp.columns.forEach((c, i) => { c.width = [26, 12, 20, 18, 22, 11, 15, 17, 12, 19][i] || 14; });

    const buf = await wb.xlsx.writeBuffer();
    saveAsHybrid(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Late_Comers_${range.from}_to_${range.to}.xlsx`);
  };

  const pill = (text: string, tone: 'red' | 'amber' | 'green' | 'muted', title?: string) => (
    <span title={title} className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
      tone === 'red' ? 'bg-red-500/10 text-red-600' : tone === 'amber' ? 'bg-amber-500/10 text-amber-600'
        : tone === 'green' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-gray-500/10 text-muted'}`}>{text}</span>
  );

  /** How the late-arrival gate let them in (its own record), or why there is no record. */
  const gotInBy = (r: LateRow) => {
    if (r.method) {
      const st = r.requestStatus;
      const label = r.method === 'permission' ? 'Permission (from gate)' : r.method === 'leave' ? 'Leave (from gate)' : METHOD_LABEL[r.method] || r.method;
      return pill(`${label}${st && st !== 'approved' ? ` · ${st}` : ''}`, st === 'pending' ? 'amber' : st === 'rejected' ? 'red' : 'green');
    }
    if (!r.firstIn) return <span className="text-xs text-muted">Did not punch in</span>;
    if (!gateEnabled) return pill('Gate off', 'muted');
    if (!gateLiveFrom || r.date < gateLiveFrom) return pill('Before the rule was live', 'muted', `The rule's first record is ${gateLiveFrom || 'not there yet'}`);
    return pill('Not stopped by gate', 'red', 'Punched in late without unlocking: an app version without the gate, or the database guard was not active');
  };

  /** Permission / leave / WFH / correction applied for that day, and whether it covers the late time. */
  const appliedFor = (r: LateRow) => {
    if (!r.leave) return isExplained(r) || !r.firstIn ? <span className="text-xs text-muted">—</span> : pill('No request', 'red');
    const l = r.leave;
    const approved = leaveStatusLabel(l.status) === 'approved';
    const tone = l.coverage === 'none' ? 'red' : l.coverage === 'partial' ? 'amber' : approved ? 'green' : 'amber';
    const st = leaveStatusLabel(l.status);
    return (
      <div className="space-y-1.5">
        {pill(leaveText(l), tone)}
        {l.approver && (st === 'pending' || st === 'approved') && (
          <div className="flex items-center gap-1.5 text-xs text-muted">
            {l.autoApproved
              ? <span className="h-5 w-5 rounded-full bg-accent/15 text-accent grid place-items-center text-[9px] font-bold shrink-0">AI</span>
              : <Avatar name={l.approver.name} photoUrl={l.approver.photoUrl} seed={l.approver.id || l.approver.name} size="h-5 w-5" />}
            <span>{st === 'pending' ? 'Waiting on' : 'Approved by'} <span className="font-semibold text-primary-text">{l.approver.name}</span></span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full p-4 md:p-6 space-y-5">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-primary-text flex items-center gap-2">
            <Clock className="h-6 w-6 text-accent" aria-hidden="true" /> Late Comers
          </h1>
          <p className="text-sm text-muted mt-1">
            Office staff whose first punch-in was after <strong className="text-primary-text">{cutoff}</strong> (late-arrival cutoff), and how each late arrival was handled.
          </p>
        </div>
        <button
          type="button"
          onClick={exportExcel}
          disabled={!filtered.length}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          <Download className="h-4 w-4" aria-hidden="true" /> Export Excel
        </button>
      </div>

      {!gateEnabled && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          The late-arrival gate is switched off, so nobody was asked for a reason. The report still lists punch-ins after {cutoff}.
        </div>
      )}

      <div className="bg-card rounded-xl border border-border p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Date range">
          {([['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom']] as [Preset, string][]).map(([p, label]) => (
            <button
              key={p}
              type="button"
              onClick={() => setPreset(p)}
              aria-pressed={preset === p}
              className={`rounded-full px-3 py-1.5 text-sm font-medium border ${preset === p ? 'bg-accent text-white border-accent' : 'border-border text-primary-text'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {preset === 'custom' && (
            <>
              <label className="text-xs text-muted">From
                <input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-primary-text" />
              </label>
              <label className="text-xs text-muted">To
                <input type="date" value={custom.to} min={custom.from} max={todayIST()} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-primary-text" />
              </label>
            </>
          )}
          <label className="text-xs text-muted">Search
            <div className="relative mt-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" aria-hidden="true" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, code, role, manager"
                className="w-full rounded-lg border border-border bg-page pl-9 pr-3 py-2 text-sm text-primary-text" />
            </div>
          </label>
          <label className="text-xs text-muted">How handled
            <select value={handled} onChange={(e) => setHandled(e.target.value as Handled)}
              className="mt-1 w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-primary-text">
              <option value="all">All</option>
              <option value="none">No request</option>
              <option value="applied">Permission / leave applied</option>
              <option value="email">Late request (email)</option>
              <option value="permission">Permission (from gate)</option>
              <option value="leave">Leave (from gate)</option>
              <option value="skip">Skipped (admin)</option>
              <option value="offline">Punched in offline</option>
            </select>
          </label>
        </div>
        <p className="text-xs text-muted">{range.from} to {range.to} · {workingDays} day{workingDays === 1 ? '' : 's'}</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { icon: CalendarDays, label: 'Late days', value: stats.lateDays },
          { icon: Users, label: 'People', value: stats.people },
          { icon: Clock, label: 'Average late', value: formatLateDuration(stats.avg) },
          { icon: AlertTriangle, label: 'Late without request', value: stats.noRequest },
        ].map(({ icon: Icon, label, value }) => (
          <div key={label} className="bg-card rounded-xl border border-border p-4 shadow-sm">
            <div className="flex items-center gap-2 text-xs text-muted"><Icon className="h-4 w-4" aria-hidden="true" />{label}</div>
            <div className="mt-1 text-2xl font-bold text-primary-text">{value}</div>
          </div>
        ))}
      </div>

      <div className="flex gap-2" role="tablist">
        {([['daily', 'Daily'], ['employee', 'By employee']] as const).map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold ${view === v ? 'bg-accent text-white' : 'bg-card border border-border text-primary-text'}`}>
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div role="status" className={`flex items-start justify-between gap-3 rounded-lg px-4 py-3 text-sm ${notice.tone === 'ok' ? 'bg-emerald-500/10 text-emerald-700' : 'bg-red-500/10 text-red-600'}`}>
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs underline shrink-0">Dismiss</button>
        </div>
      )}

      <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-muted"><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading…</div>
        ) : error ? (
          <div className="p-6 text-sm text-red-600">{error} <button type="button" onClick={load} className="underline ml-1">Try again</button></div>
        ) : !filtered.length ? (
          <div className="p-10 text-center text-sm text-muted">No late arrivals in this period.</div>
        ) : view === 'daily' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-page text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">First punch-in</th>
                  <th className="px-4 py-3">Late by</th>
                  <th className="px-4 py-3">Got in by</th>
                  <th className="px-4 py-3">Permission / leave applied</th>
                  <th className="px-4 py-3">Reason</th>
                  {canManage && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((r) => (
                  <tr key={r.key} className="align-top">
                    <td className="px-4 py-3 whitespace-nowrap text-primary-text">{format(parseISO(r.date), 'dd MMM yyyy')}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={r.name} photoUrl={r.photoUrl} seed={r.userId} />
                        <div className="min-w-0">
                          <div className="font-semibold text-primary-text">{r.name}</div>
                          <div className="text-xs text-muted">{[r.role, r.department].filter(Boolean).join(' · ')}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="text-primary-text">{r.firstIn || 'No punch-in'}</div>
                      {r.location && <div className="text-xs text-muted max-w-xs truncate" title={r.location}>{r.location}</div>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap font-semibold text-red-600">{formatLateDuration(r.lateMinutes)}</td>
                    <td className="px-4 py-3">{gotInBy(r)}</td>
                    <td className="px-4 py-3">{appliedFor(r)}</td>
                    <td className="px-4 py-3 text-xs text-muted max-w-xs">{r.reason || '—'}</td>
                    {canManage && (
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {r.gate ? (
                          busyId === r.gate.id ? <Loader2 className="inline h-4 w-4 animate-spin text-muted" aria-label="Working" /> : (
                            <div className="inline-flex items-center gap-1">
                              {canRetrigger(r) && (
                                <button type="button" onClick={() => retrigger(r)} title="Re-run auto-approval (Paradigm AI)"
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10">
                                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Re-trigger
                                </button>
                              )}
                              <button type="button" title="Edit record" aria-label={`Edit ${r.name}'s late-arrival record`}
                                onClick={() => setEditing({ row: r, method: r.gate!.method, status: r.gate!.status, lateMinutes: String(r.gate!.late_minutes ?? r.lateMinutes), reason: r.gate!.reason || '', note: r.gate!.review_note || '' })}
                                className="rounded-md p-1.5 text-muted hover:bg-page hover:text-primary-text">
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                              </button>
                              <button type="button" title="Delete record" aria-label={`Delete ${r.name}'s late-arrival record`}
                                onClick={() => setDeleting(r)}
                                className="rounded-md p-1.5 text-muted hover:bg-red-500/10 hover:text-red-600">
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </div>
                          )
                        ) : r.firstIn ? (
                          busyId === r.key ? <Loader2 className="inline h-4 w-4 animate-spin text-muted" aria-label="Working" /> : (
                            <div className="inline-flex items-center gap-1">
                              <button type="button" onClick={() => applyRule(r)} title="Apply the rule now: auto-approve a permission if the monthly hours cover it"
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10">
                                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Re-trigger
                              </button>
                              <button type="button" title="Add a record" aria-label={`Add a late-arrival record for ${r.name}`}
                                onClick={() => setEditing({ row: r, status: 'approved', lateMinutes: String(r.lateMinutes), reason: '', note: '', method: 'email' })}
                                className="rounded-md p-1.5 text-muted hover:bg-page hover:text-primary-text">
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </div>
                          )
                        ) : <span className="text-xs text-muted">—</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-page text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Reporting manager</th>
                  <th className="px-4 py-3 text-right">Late days</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Average</th>
                  <th className="px-4 py-3 text-right">Worst</th>
                  <th className="px-4 py-3 text-right">Without request</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {byEmployee.map((e) => (
                  <tr key={e.userId}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={e.name} photoUrl={e.photoUrl} seed={e.userId} />
                        <div className="min-w-0">
                          <div className="font-semibold text-primary-text">{e.name}</div>
                          <div className="text-xs text-muted">{[e.role, e.department].filter(Boolean).join(' · ')}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-primary-text">{e.manager || '—'}</td>
                    <td className="px-4 py-3 text-right font-semibold text-primary-text">{e.days}</td>
                    <td className="px-4 py-3 text-right text-primary-text">{formatLateDuration(e.total)}</td>
                    <td className="px-4 py-3 text-right text-primary-text">{formatLateDuration(Math.round(e.total / e.days))}</td>
                    <td className="px-4 py-3 text-right text-red-600">{formatLateDuration(e.worst)}</td>
                    <td className={`px-4 py-3 text-right font-semibold ${e.noRequest ? 'text-red-600' : 'text-muted'}`}>{e.noRequest}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        onConfirm={saveEdit}
        title={editing ? `${editing.row.gate ? 'Edit' : 'Add'} late arrival · ${editing.row.name}, ${format(parseISO(editing.row.date), 'dd MMM')}` : 'Edit late arrival'}
        confirmButtonText="Save"
        confirmButtonVariant="primary"
        isLoading={!!editing && busyId === (editing.row.gate?.id || editing.row.key)}
      >
        {editing && (
          <div className="space-y-3 text-sm">
            {editing.row.gate ? (
              <p className="text-xs text-muted">Got in by: {METHOD_LABEL[editing.row.gate.method] || editing.row.gate.method}</p>
            ) : (
              <label className="block">
                <span className="text-xs text-muted">How they got in (no record yet: the gate didn't see this day)</span>
                <select value={editing.method} onChange={(e) => setEditing({ ...editing, method: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-primary-text">
                  <option value="email">Late request (email)</option>
                  <option value="skip">Excused by admin</option>
                  <option value="leave">Leave</option>
                  <option value="offline">Punched in offline</option>
                </select>
              </label>
            )}
            <label className="block">
              <span className="text-xs text-muted">Status</span>
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}
                className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-primary-text">
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-muted">Late by (minutes)</span>
              <input type="number" min={0} max={1440} value={editing.lateMinutes} onChange={(e) => setEditing({ ...editing, lateMinutes: e.target.value })}
                className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-primary-text" />
            </label>
            <label className="block">
              <span className="text-xs text-muted">Reason</span>
              <textarea rows={3} value={editing.reason} onChange={(e) => setEditing({ ...editing, reason: e.target.value })}
                className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-primary-text" />
            </label>
            <label className="block">
              <span className="text-xs text-muted">Review note</span>
              <input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-primary-text" />
            </label>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        title="Delete late-arrival record?"
        confirmButtonText="Delete"
        confirmButtonVariant="danger"
        isLoading={!!deleting?.gate && busyId === deleting.gate.id}
      >
        {deleting && (
          <div className="space-y-2 text-sm text-primary-text">
            <p>{deleting.name}, {format(parseISO(deleting.date), 'dd MMM yyyy')}: {deleting.gate?.method ? METHOD_LABEL[deleting.gate.method] || deleting.gate.method : ''}.</p>
            {deleting.gate?.method === 'permission' && (
              <p className="text-muted">Its Permission request is withdrawn and the permission punches it added are removed. The person's own punches stay.</p>
            )}
            {deleting.date === todayIST() && !deleting.firstIn && (
              <p className="text-muted">They haven't punched in today, so the late-arrival screen will show for them again.</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default LateComersReport;
