/**
 * Back-office helpdesk departments: rosters and the category → department map.
 * Routing itself happens in the database (trigger route_support_ticket).
 */
import { supabase } from './supabase';
import type { HelpdeskDepartment } from '../types';

export const DEPARTMENTS: { id: HelpdeskDepartment; name: string }[] = [
  { id: 'it', name: 'IT / Software' },
  { id: 'hr', name: 'HR' },
  { id: 'finance', name: 'Finance / Accounts' },
  { id: 'admin_ops', name: 'Admin / Operations' },
];

export interface DepartmentMember {
  department: HelpdeskDepartment;
  userId: string;
  name: string;
  role: string | null;
  isLead: boolean;
  active: boolean;
}

export async function getDepartmentMembers(department?: HelpdeskDepartment | null): Promise<DepartmentMember[]> {
  let q = supabase
    .from('helpdesk_department_members')
    .select('department, user_id, is_lead, active, users:user_id(name, role_id)')
    .order('is_lead', { ascending: false });
  if (department) q = q.eq('department', department);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    department: r.department,
    userId: r.user_id,
    name: r.users?.name ?? 'Unknown',
    role: r.users?.role_id ?? null,
    isLead: r.is_lead,
    active: r.active,
  }));
}

export async function upsertDepartmentMember(m: { department: HelpdeskDepartment; userId: string; isLead?: boolean; active?: boolean }) {
  const { error } = await supabase.from('helpdesk_department_members').upsert(
    { department: m.department, user_id: m.userId, is_lead: m.isLead ?? false, active: m.active ?? true },
    { onConflict: 'department,user_id' }
  );
  if (error) throw new Error(error.message);
}

export async function removeDepartmentMember(department: HelpdeskDepartment, userId: string) {
  const { error } = await supabase
    .from('helpdesk_department_members')
    .delete()
    .eq('department', department)
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function getCategoryMap(): Promise<Record<string, HelpdeskDepartment>> {
  const { data, error } = await supabase.from('helpdesk_category_map').select('category, department');
  if (error) throw new Error(error.message);
  return Object.fromEntries((data ?? []).map((r: any) => [r.category, r.department]));
}

export async function setCategoryDepartment(category: string, department: HelpdeskDepartment) {
  const { error } = await supabase
    .from('helpdesk_category_map')
    .upsert({ category, department }, { onConflict: 'category' });
  if (error) throw new Error(error.message);
}
