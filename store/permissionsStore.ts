


import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { UserRole, Permission, Role } from '../types';
import { api } from '../services/api';

interface PermissionsState {
  permissions: Record<UserRole, Permission[]>;
  setRolePermissions: (role: UserRole, permissions: Permission[]) => void;
  initRoles: (roles: Role[]) => void;
  addRolePermissionEntry: (role: Role) => void;
  removeRolePermissionEntry: (roleId: string) => void;
  renameRolePermissionEntry: (oldId: string, newId: string) => void;
}

const defaultPermissions: Record<UserRole, Permission[]> = {
  // Unverified users have no permissions - they should be redirected to pending approval page
  unverified: [],
  client: [
    'view_site_attendance'
  ],
  client_panel: [
    'view_site_attendance'
  ],
  admin: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_ht_master_data', 'view_ht_yard_audits', 'view_ppm_audits', 'view_audit_change_log', 'view_snag_audit', 'view_site_audit_report', 'view_snag_report', 'view_ppm_audit_report',
    'view_helpdesk_tickets', 'view_preventive_maintenance', 'view_contract_manager', 'view_resident_portal',
    'view_profitability', 'view_payment_tracker', 'view_audit_trail', 'manage_family_verification',
    'view_attendance_bulk_feed', 'view_monthly_attendance_feed', 'manage_user_vehicles',
    'view_voip_configuration', 'view_notification_management',
    'view_developer_settings', 'view_operations_dashboard', 'view_site_dashboard',
    'create_enrollment', 'manage_roles_and_permissions', 'manage_attendance_rules',
    'view_all_attendance', 'view_own_attendance', 'view_fms_productivity_command_center', 'apply_for_leave', 'manage_leave_requests',
    'manage_approval_workflow', 'download_attendance_report', 'manage_tasks',
    'manage_policies', 'manage_insurance', 'manage_enrollment_rules',
    'manage_uniforms', 'view_invoice_summary', 'view_verification_costing',
    'view_field_staff_tracking', 'manage_modules', 'access_support_desk',
    'view_my_team', 'view_field_reports', 'view_my_travel', 'approve_travel_reimbursement', 'manage_biometric_devices', 'manage_device_approvals', 'view_kiosk_monitoring', 'manage_linked_devices',
    'manage_gate_registration', 'view_gate_logs', 'manage_gate_kiosk',
    'manage_geo_locations', 'view_my_locations', 'view_profile',
    'view_referrals', 'view_candidate_referrals', 'view_business_referrals', 'view_my_referrals',
    'view_client_dashboard',
    'view_site_attendance',
    'view_management_dashboard',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist', 'manage_paradigm_assist',
    'manage_whatsapp_helpdesk'
  ],
  hr: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_ht_master_data', 'view_ht_yard_audits', 'view_ppm_audits', 'view_audit_change_log', 'view_snag_audit', 'view_site_audit_report', 'view_snag_report', 'view_ppm_audit_report',
    'manage_family_verification', 'view_attendance_bulk_feed', 'view_monthly_attendance_feed',
    'manage_attendance_rules', 'view_all_attendance', 'view_own_attendance',
    'apply_for_leave', 'manage_leave_requests', 'download_attendance_report',
    'manage_policies', 'manage_insurance', 'manage_enrollment_rules',
    'manage_uniforms', 'view_invoice_summary', 'view_verification_costing', 'access_support_desk',
    'view_profile', 'view_referrals', 'view_candidate_referrals', 'view_business_referrals', 'view_my_referrals', 'manage_device_approvals', 'manage_gate_registration', 'view_gate_logs', 'manage_gate_kiosk',
    'view_management_dashboard', 'view_site_attendance',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist', 'manage_paradigm_assist'
  ],
  finance: [
    'view_invoice_summary', 'approve_travel_reimbursement',
    'view_verification_costing',
    'view_own_attendance',
    'apply_for_leave',
    'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist'
  ],
  developer: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_ht_master_data', 'view_ht_yard_audits', 'view_ppm_audits', 'view_audit_change_log', 'view_snag_audit', 'view_site_audit_report', 'view_snag_report', 'view_ppm_audit_report',
    'view_helpdesk_tickets', 'view_preventive_maintenance', 'view_contract_manager', 'view_resident_portal',
    'view_profitability', 'view_payment_tracker', 'view_audit_trail', 'manage_family_verification',
    'view_attendance_bulk_feed', 'view_monthly_attendance_feed', 'manage_user_vehicles',
    'view_voip_configuration', 'view_notification_management',
    'view_developer_settings', 'view_operations_dashboard', 'view_site_dashboard',
    'create_enrollment', 'manage_roles_and_permissions', 'manage_attendance_rules',
    'view_all_attendance', 'view_own_attendance', 'view_fms_productivity_command_center', 'apply_for_leave', 'manage_leave_requests',
    'manage_approval_workflow', 'download_attendance_report', 'manage_tasks',
    'manage_policies', 'manage_insurance', 'manage_enrollment_rules',
    'manage_uniforms', 'view_invoice_summary', 'view_verification_costing',
    'view_field_staff_tracking', 'manage_modules', 'access_support_desk',
    'view_my_team', 'view_field_reports', 'view_my_travel', 'approve_travel_reimbursement', 'manage_biometric_devices', 'manage_device_approvals', 'view_kiosk_monitoring', 'manage_linked_devices',
    'manage_gate_registration', 'view_gate_logs', 'manage_gate_kiosk',
    'manage_geo_locations', 'view_my_locations', 'view_profile',
    'view_referrals', 'view_candidate_referrals', 'view_business_referrals', 'view_my_referrals',
    'view_client_dashboard',
    'view_site_attendance',
    'view_management_dashboard',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist', 'manage_paradigm_assist'
  ],
  operation_manager: [
    'view_operations_dashboard', 'view_site_attendance', 'view_ht_yard_audits', 'view_ppm_audits', 'view_audit_change_log', 'view_snag_audit', 'view_site_audit_report', 'view_snag_report', 'view_ppm_audit_report',
    'view_helpdesk_tickets', 'view_preventive_maintenance', 'view_contract_manager', 'view_resident_portal',
    'view_all_attendance', 'view_own_attendance',
    'apply_for_leave', 'manage_leave_requests', 'access_support_desk',
    'view_my_team', 'view_field_reports', 'view_field_staff_tracking', 'view_my_travel', 'approve_travel_reimbursement',
    'manage_geo_locations', 'view_my_locations', 'view_profile',
    'download_attendance_report',
    'view_mobile_nav_home', 'view_mobile_nav_profile',
    'view_paradigm_assist', 'manage_paradigm_assist'
  ],
  site_manager: ['view_site_dashboard', 'view_site_attendance', 'create_enrollment', 'view_my_team', 'view_own_attendance', 'apply_for_leave', 'manage_leave_requests', 'access_support_desk', 'view_profile',
    'view_client_dashboard',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist'
  ],
  field_staff: ['create_enrollment', 'view_own_attendance', 'apply_for_leave', 'access_support_desk', 'view_profile', 'view_my_travel',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile',
    'view_paradigm_assist'
  ],
  management: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_ht_master_data', 'view_ht_yard_audits', 'view_ppm_audits', 'view_audit_change_log', 'view_snag_audit', 'view_site_audit_report', 'view_snag_report', 'view_ppm_audit_report',
    'view_helpdesk_tickets', 'view_preventive_maintenance', 'view_contract_manager', 'view_resident_portal',
    'view_profitability', 'view_payment_tracker', 'view_audit_trail', 'manage_family_verification',
    'view_attendance_bulk_feed', 'view_monthly_attendance_feed', 'manage_user_vehicles',
    'view_voip_configuration', 'view_notification_management',
    'view_developer_settings', 'view_operations_dashboard', 'view_site_dashboard',
    'create_enrollment', 'manage_roles_and_permissions', 'manage_attendance_rules',
    'view_all_attendance', 'view_own_attendance', 'view_fms_productivity_command_center', 'apply_for_leave', 'manage_leave_requests',
    'manage_approval_workflow', 'download_attendance_report', 'manage_tasks',
    'manage_policies', 'manage_insurance', 'manage_enrollment_rules',
    'manage_uniforms', 'view_invoice_summary', 'view_verification_costing',
    'view_field_staff_tracking', 'manage_modules', 'access_support_desk',
    'view_my_team', 'view_field_reports', 'view_my_travel', 'approve_travel_reimbursement', 'manage_biometric_devices', 'manage_device_approvals', 'view_kiosk_monitoring', 'manage_linked_devices',
    'manage_gate_registration', 'view_gate_logs', 'manage_gate_kiosk',
    'manage_geo_locations', 'view_my_locations', 'view_profile',
    'view_referrals', 'view_candidate_referrals', 'view_business_referrals', 'view_my_referrals',
    'view_client_dashboard',
    'view_management_dashboard',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  hr_ops: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_all_attendance', 'view_own_attendance', 'view_attendance_tracker', 'download_attendance_report',
    'create_enrollment', 'manage_enrollment_rules', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  hr_onboarding: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_all_attendance', 'view_own_attendance', 'view_attendance_tracker', 'download_attendance_report',
    'create_enrollment', 'manage_enrollment_rules', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  hr_operations: [
    'view_all_submissions', 'manage_users', 'manage_sites', 'view_entity_management', 'view_templates_hub',
    'view_all_attendance', 'view_own_attendance', 'view_attendance_tracker', 'download_attendance_report',
    'create_enrollment', 'manage_enrollment_rules', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  finance_manager: [
    'approve_travel_reimbursement',
    'view_all_submissions', 'view_entity_management', 'view_templates_hub', 'view_invoice_summary',
    'view_verification_costing', 'view_own_attendance', 'apply_for_leave', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  business_developer: [
    'view_my_travel',
    'view_crm_pipeline', 'view_my_referrals', 'access_support_desk', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
  technician: [
    'create_enrollment', 'view_own_attendance', 'apply_for_leave', 'access_support_desk', 'view_profile',
    'view_mobile_nav_home', 'view_mobile_nav_tasks', 'view_mobile_nav_profile'
  ],
};

export const usePermissionsStore = create(
  persist<PermissionsState>(
    (set, get) => ({
      permissions: defaultPermissions,

      initRoles: (roles) => {
        if (!roles) return;
        const newPermissions = { ...get().permissions };
        let hasChanged = false;

        roles.forEach(role => {
          // If the role object from DB has permissions, merge them with defaults.
          // This ensures that even if DB has empty array, base permissions remain.
          if (role.permissions) {
            // Filter out empty arrays or empty strings
            const validPermissions = Array.isArray(role.permissions) 
                ? role.permissions.filter(p => !!p)
                : [];
            
            // If valid permissions found, use them, but always ensure view_profile is there if it's a valid role
            // This is a safety measure to prevent lockout.
            const basePermissions: Permission[] = ['view_profile', 'view_own_attendance', 'apply_for_leave', 'view_mobile_nav_home', 'view_mobile_nav_profile'];
            const mergedPermissions = [...new Set([...basePermissions, ...validPermissions])];
            const cleanId = role.id.toLowerCase();
            newPermissions[cleanId] = mergedPermissions;
            hasChanged = true;
          } else {
            const cleanId = role.id.toLowerCase();
            if (cleanId !== 'unverified' && !newPermissions[cleanId]) {
              // Fallback to technician permissions for any new/unknown role
              newPermissions[cleanId] = [...(get().permissions['technician'] || defaultPermissions['technician'])];
              hasChanged = true;
            }
          }
        });

        if (hasChanged) {
          set({ permissions: newPermissions });
        }
      },

      addRolePermissionEntry: (role) => {
        set((state) => ({
          permissions: {
            ...state.permissions,
            [role.id]: [],
          },
        }));
      },

      removeRolePermissionEntry: (roleId) => {
        set((state) => {
          const newPermissions = { ...state.permissions };
          delete newPermissions[roleId];
          return { permissions: newPermissions };
        });
      },

      renameRolePermissionEntry: (oldId, newId) => {
        set((state) => {
          const newPermissions = { ...state.permissions };
          if (newPermissions[oldId]) {
            newPermissions[newId] = newPermissions[oldId];
            delete newPermissions[oldId];
          }
          return { permissions: newPermissions };
        });
      },

      setRolePermissions: (role, newPermissions) => {
        set((state) => ({
          permissions: {
            ...state.permissions,
            [role]: newPermissions,
          },
        }));
      },
    }),
    {
      name: 'paradigm_app_permissions_v9',
      storage: createJSONStorage(() => localStorage),
      merge: (persistedState: any, currentState: PermissionsState) => {
        const mergedPermissions = { ...currentState.permissions };
        if (persistedState && typeof persistedState === 'object' && persistedState.permissions) {
          Object.keys(persistedState.permissions).forEach((roleKey) => {
            const role = roleKey as UserRole;
            const persistedPerms = persistedState.permissions[role] || [];
            const defaultPerms = defaultPermissions[role] || [];
            mergedPermissions[role] = [...new Set([...defaultPerms, ...persistedPerms])];
          });
        }
        return {
          ...currentState,
          ...persistedState,
          permissions: mergedPermissions,
        };
      },
    }
  )
);