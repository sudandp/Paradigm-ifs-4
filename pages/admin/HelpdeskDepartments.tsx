import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Trash2, Crown, UserPlus } from 'lucide-react';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import { api } from '../../services/api';
import type { HelpdeskDepartment, User } from '../../types';
import {
  DEPARTMENTS,
  getDepartmentMembers,
  upsertDepartmentMember,
  removeDepartmentMember,
  getCategoryMap,
  setCategoryDepartment,
  type DepartmentMember,
} from '../../services/helpdeskService';

const CATEGORIES = ['Software Developer', 'HR Query', 'Finance / Accounts', 'Travel Reimbursement', 'Admin', 'Operational', 'Other'];

/**
 * Helpdesk rosters: who works each department's tickets, who the lead is (receives escalations),
 * and which ticket category goes to which department. New tickets go to the active member with
 * the fewest open tickets.
 */
const HelpdeskDepartments: React.FC = () => {
  const [members, setMembers] = useState<DepartmentMember[]>([]);
  const [categoryMap, setCategoryMap] = useState<Record<string, HelpdeskDepartment>>({});
  const [users, setUsers] = useState<User[]>([]);
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, c] = await Promise.all([getDepartmentMembers(), getCategoryMap()]);
      setMembers(m);
      setCategoryMap(c);
    } catch (e: any) {
      setToast({ message: e.message || 'Could not load helpdesk settings', type: 'error' });
    }
  }, []);

  useEffect(() => {
    load();
    api.getUsers({ fetchAll: true }).then((u: User[]) => setUsers(Array.isArray(u) ? u : [])).catch(() => setUsers([]));
  }, [load]);

  const sortedUsers = useMemo(() => [...users].sort((a, b) => (a.name || '').localeCompare(b.name || '')), [users]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    try {
      await fn();
      setToast({ message: ok, type: 'success' });
      await load();
    } catch (e: any) {
      setToast({ message: e.message || 'Action failed', type: 'error' });
    }
  };

  return (
    <div className="p-4 md:p-6">
      <AdminPageHeader title="Helpdesk Departments" />

      <div className="grid gap-4 lg:grid-cols-2">
        {DEPARTMENTS.map(dept => {
          const list = members.filter(m => m.department === dept.id);
          return (
            <section key={dept.id} className="rounded-xl border border-border bg-card p-4">
              <h3 className="mb-3 font-semibold text-primary-text">{dept.name}</h3>
              {list.length === 0 && <p className="mb-3 text-sm text-muted">No members — tickets stay unassigned.</p>}
              <ul className="mb-3 divide-y divide-border">
                {list.map(m => (
                  <li key={m.userId} className="flex items-center gap-2 py-2 text-sm">
                    <span className={`flex-1 ${m.active ? 'text-primary-text' : 'text-muted line-through'}`}>
                      {m.name} <span className="text-xs text-muted">{m.role}</span>
                    </span>
                    <label className="flex items-center gap-1 text-xs text-muted" title="Inactive members are skipped by routing">
                      <input
                        type="checkbox"
                        checked={m.active}
                        onChange={e => act(() => upsertDepartmentMember({ department: dept.id, userId: m.userId, isLead: m.isLead, active: e.target.checked }), 'Saved')}
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      title={m.isLead ? 'Lead (receives escalations)' : 'Make lead'}
                      className={`rounded p-1 ${m.isLead ? 'text-amber-500' : 'text-muted hover:text-amber-500'}`}
                      onClick={() => act(() => upsertDepartmentMember({ department: dept.id, userId: m.userId, isLead: !m.isLead, active: m.active }), 'Saved')}
                    >
                      <Crown className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Remove"
                      className="rounded p-1 text-muted hover:text-rose-600"
                      onClick={() => act(() => removeDepartmentMember(dept.id, m.userId), 'Removed')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <select
                  value={adding[dept.id] ?? ''}
                  onChange={e => setAdding(a => ({ ...a, [dept.id]: e.target.value }))}
                  className="form-input flex-1 !py-1.5 !text-sm"
                  aria-label={`Add member to ${dept.name}`}
                >
                  <option value="">Add a member…</option>
                  {sortedUsers.filter(u => !list.some(m => m.userId === u.id)).map(u => (
                    <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                  ))}
                </select>
                <Button
                  disabled={!adding[dept.id]}
                  onClick={() => act(async () => {
                    await upsertDepartmentMember({ department: dept.id, userId: adding[dept.id] });
                    setAdding(a => ({ ...a, [dept.id]: '' }));
                  }, 'Member added')}
                >
                  <UserPlus className="mr-1 h-4 w-4" />Add
                </Button>
              </div>
            </section>
          );
        })}
      </div>

      <section className="mt-6 rounded-xl border border-border bg-card p-4">
        <h3 className="mb-3 font-semibold text-primary-text">Category routing</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {CATEGORIES.map(cat => (
            <label key={cat} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-primary-text">{cat}</span>
              <select
                value={categoryMap[cat] ?? 'admin_ops'}
                onChange={e => act(() => setCategoryDepartment(cat, e.target.value as HelpdeskDepartment), `${cat} routed`)}
                className="form-input !w-auto !py-1 !text-sm"
              >
                {DEPARTMENTS.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          ))}
        </div>
      </section>

      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
    </div>
  );
};

export default HelpdeskDepartments;
