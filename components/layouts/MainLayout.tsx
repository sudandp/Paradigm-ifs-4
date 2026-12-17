import { useDialog } from '../../hooks/useDialog';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Outlet, NavLink, Navigate, useLocation } from 'react-router-dom';
import { Bell, ChevronsLeft, ChevronsRight, ChevronDown, ChevronUp, ChevronRight, ShieldCheck, ClipboardCheck, Map as MapIcon, ClipboardList, User, Briefcase, ListTodo, Building, Users, Shirt, Settings, GitBranch, Calendar, CalendarCheck2, ShieldHalf, FileDigit, GitPullRequest, Home, BriefcaseBusiness, UserPlus, UserCheck, IndianRupee, PackagePlus, LifeBuoy, MapPin, ArrowLeft, Navigation, Cpu, FileText, Smartphone, Baby, Grid3X3, LayoutDashboard, Target, Ticket, Wrench, FileSignature, Wallet, LineChart, History, CheckCircle2, Calculator, Badge, HeartPulse, Archive, CalendarDays, BarChart, BarChart3, Mail, UserX, LayoutTemplate, FileSpreadsheet, Sun, Phone, Car, Zap, Camera, Activity, QrCode, Layers, Network, Database, Sparkles, BookOpen, Bot, ShieldAlert, HelpCircle, Sliders, CloudRain, Lock } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import FloatingChatbotWidget from '../assist/FloatingChatbotWidget';
import { useAuthStore } from '../../store/authStore';
import { usePermissionsStore } from '../../store/permissionsStore';
import { useIsReportingManager } from '../../hooks/useIsReportingManager';
import Logo from '../ui/Logo';
import type { Permission } from '../../types';
import Button from '../ui/Button';
import { useUiSettingsStore } from '../../store/uiSettingsStore';
import { useNotificationStore } from '../../store/notificationStore';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useDevice } from '../../hooks/useDevice';
import { isAdmin } from '../../utils/auth';
import Header from './Header';
import { PageFooter } from '../ui/PageFooter';
import { OfflineStatusBanner } from '../offline/OfflineStatusBanner';
import { NotificationPanel } from '../notifications/NotificationPanel';
import BreakTrackingMonitor from '../attendance/BreakTrackingMonitor';
import { useSettingsStore } from '../../store/settingsStore';
import { PingAlarmOverlay } from '../notifications/PingAlarmOverlay';
import ReferralModal from '../modals/ReferralModal';
import { SpotlightTutorialOverlay } from '../tutorial/SpotlightTutorialOverlay';
import { InteractiveTutorialSimulator } from '../tutorial/InteractiveTutorialSimulator';
import { useImpersonationStore } from '../../store/impersonationStore';
import { isAttendanceExemptRole } from '../../utils/attendanceCalculations';
import { APP_VERSION } from '../../src/config/appVersion';
import { preloadRoute, preloadCategoryRoutes } from '../../utils/modulePreload';
import { DualTierSidebar } from '../navigation/DualTierSidebar';

export interface NavLinkConfig {
    to: string;
    label: string;
    icon: React.ElementType;
    permission: Permission;
    category?: string;
}

type SidebarNavLink = NavLinkConfig & { locked?: boolean };

// All links are defined here, and filtered by role below.
export const allNavLinks: NavLinkConfig[] = [
    // Paradigm Assist AI Knowledge & Operations Suite
    { to: '/assist', label: 'Paradigm Assist', icon: Bot, permission: 'view_paradigm_assist', category: 'Paradigm Assist' },
    { to: '/assist/emergency', label: 'Emergency Hub', icon: ShieldAlert, permission: 'view_paradigm_assist', category: 'Paradigm Assist' },
    { to: '/assist/roster', label: 'Duty Roster', icon: Users, permission: 'view_paradigm_assist', category: 'Paradigm Assist' },
    { to: '/assist/faq', label: 'FAQ & SOPs', icon: HelpCircle, permission: 'view_paradigm_assist', category: 'Paradigm Assist' },
    { to: '/admin/assist', label: 'Admin Suite', icon: Sliders, permission: 'manage_paradigm_assist', category: 'Paradigm Assist' },

    // CRM & Sales
    { to: '/crm', label: 'CRM Pipeline', icon: Target, permission: 'view_crm_pipeline', category: 'CRM & Sales' },
    { to: '/crm/campaigns', label: 'Email Campaigns', icon: Mail, permission: 'view_crm_campaigns', category: 'CRM & Sales' },
    { to: '/crm/checklists', label: 'Checklist Templates', icon: ClipboardCheck, permission: 'view_crm_checklists', category: 'CRM & Sales' },
    { to: '/referral/management', label: 'Referral Management', icon: Users, permission: 'view_referrals', category: 'CRM & Sales' },
    { to: '/hrm/my-referrals', label: 'My Referrals', icon: User, permission: 'view_my_referrals', category: 'CRM & Sales' },

    // HRM Portal
    { to: '/hrm/calls/queue', label: 'HR Call Queue', icon: Phone, permission: 'view_hr_call_queue', category: 'HRM Portal' },
    { to: '/hrm/letters/templates', label: 'Letter Templates', icon: LayoutTemplate, permission: 'view_letter_templates', category: 'HRM Portal' },
    { to: '/hrm/reports', label: 'Reports Dashboard', icon: BarChart3, permission: 'view_reports_dashboard', category: 'HRM Portal' },
    { to: '/hrm/reports?tab=reports', label: 'Download Reports', icon: FileSpreadsheet, permission: 'view_reports_dashboard', category: 'HRM Portal' },
    { to: '/hrm/reports?tab=bonus', label: 'Referral Bonus', icon: Wallet, permission: 'view_reports_dashboard', category: 'HRM Portal' },

    // Dashboards
    { to: '/client/dashboard', label: 'Client Dashboard', icon: BarChart3, permission: 'view_client_dashboard', category: 'Dashboards' },
    { to: '/client/site-attendance', label: 'Site Attendance', icon: ClipboardCheck, permission: 'view_site_attendance', category: 'Dashboards' },
    { to: '/site/dashboard', label: 'Site Dashboard', icon: Home, permission: 'view_site_dashboard', category: 'Dashboards' },
    { to: '/operations/dashboard', label: 'Operations', icon: BriefcaseBusiness, permission: 'view_operations_dashboard', category: 'Dashboards' },
    { to: '/management/dashboard', label: 'Management Dashboard', icon: LayoutDashboard, permission: 'view_management_dashboard', category: 'Dashboards' },

    // Operations Hub (Phase 2)
    { to: '/weather', label: 'Weather Broadcast', icon: CloudRain, permission: 'view_profile', category: 'Operations Hub' },
    { to: '/operations/tickets', label: 'Helpdesk Tickets', icon: Ticket, permission: 'view_helpdesk_tickets', category: 'Operations Hub' },
    { to: '/admin/whatsapp-helpdesk', label: 'WhatsApp Helpdesk Setup', icon: QrCode, permission: 'manage_whatsapp_helpdesk', category: 'Operations Hub' },
    { to: '/operations/maintenance', label: 'Preventive Maintenance', icon: Wrench, permission: 'view_preventive_maintenance', category: 'Operations Hub' },
    { to: '/operations/contracts', label: 'Contract Manager', icon: FileSignature, permission: 'view_contract_manager', category: 'Operations Hub' },
    { to: '/operations/resident-portal', label: 'Resident Experience', icon: Home, permission: 'view_resident_portal', category: 'Operations Hub' },

    // Finance Hub (Phase 3)
    { to: '/finance/profitability', label: 'Profitability', icon: LineChart, permission: 'view_profitability', category: 'Finance Hub' },
    { to: '/finance/payments', label: 'Payment Tracker', icon: Wallet, permission: 'view_payment_tracker', category: 'Finance Hub' },

    // Enterprise Controls (Phase 4)
    { to: '/enterprise/approvals', label: 'Approvals Inbox', icon: CheckCircle2, permission: 'manage_approval_workflow', category: 'Enterprise Controls' },
    { to: '/enterprise/audit-trail', label: 'Audit Trail', icon: History, permission: 'view_audit_trail', category: 'Enterprise Controls' },

    // Attendance Logs
    { to: '/attendance/dashboard', label: 'Attendance', icon: Calendar, permission: 'view_own_attendance', category: 'Attendance Logs' },
    { to: '/finance?tab=attendance', label: 'Tracker', icon: ClipboardList, permission: 'view_attendance_tracker', category: 'Attendance Logs' },

    // Real-time Tracking
    { to: '/hr/field-staff-tracking', label: 'User Activity Tracking', icon: Navigation, permission: 'view_field_staff_tracking', category: 'Real-time Tracking' },

    // Leaves & Rules
    { to: '/hr/leave-management', label: 'Leave Management', icon: CalendarCheck2, permission: 'manage_leave_requests', category: 'Leaves & Rules' },
    { to: '/admin/approval-workflow', label: 'Leave Approval Settings', icon: ClipboardCheck, permission: 'manage_approval_workflow', category: 'Leaves & Rules' },
    { to: '/hr/attendance-settings', label: 'Attendance Rules', icon: ListTodo, permission: 'manage_attendance_rules', category: 'Leaves & Rules' },
    { to: '/hr/third-saturday-policy', label: '3rd Saturday Policy', icon: Calendar, permission: 'manage_attendance_rules', category: 'Leaves & Rules' },
    { to: '/hr/late-arrival-requests', label: 'Late Arrival Requests', icon: ListTodo, permission: 'manage_attendance_rules', category: 'Leaves & Rules' },

    // Employee Onboarding
    { to: '/verification/dashboard', label: 'All Submissions', icon: ClipboardList, permission: 'view_all_submissions', category: 'Employee Onboarding' },
    { to: '/verification/id-cards', label: 'ID Card Printing', icon: Badge, permission: 'view_all_submissions', category: 'Employee Onboarding' },
    { to: '/onboarding/submissions', label: 'My Submissions', icon: UserCheck, permission: 'create_enrollment', category: 'Employee Onboarding' },
    { to: '/onboarding', label: 'New Enrollment', icon: UserPlus, permission: 'create_enrollment', category: 'Employee Onboarding' },
    { to: '/hr/enrollment-rules', label: 'Enrollment Rules', icon: FileDigit, permission: 'manage_enrollment_rules', category: 'Employee Onboarding' },
    { to: '/hr/family-verification', label: 'Family Verification', icon: Baby, permission: 'manage_family_verification', category: 'Employee Onboarding' },

    // Client Management
    { to: '/hr/entity-management?tab=client_structure', label: 'Client Structure', icon: ClipboardList, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=site_configuration', label: 'Site Configuration', icon: Settings, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=costing_resource', label: 'Costing & Resource', icon: Calculator, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=backoffice_heads', label: 'Back Office & ID Series', icon: Users, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=staff_designation', label: 'Staff Designation', icon: Badge, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=gmc_policy', label: 'GMC Policy', icon: HeartPulse, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=asset', label: 'Asset Management', icon: Archive, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=tools_list', label: 'Tools List', icon: Wrench, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=attendance_overview', label: 'Attendance Overview', icon: BarChart, permission: 'view_entity_management', category: 'Client Management' },
    { to: '/hr/entity-management?tab=company_holiday_selection', label: 'Company Holiday Selection', icon: Sun, permission: 'view_entity_management', category: 'Client Management' },

    // Templates Hub
    { to: '/hr/entity-management?tab=templates_hub', label: 'Client Management', icon: FileSpreadsheet, permission: 'view_templates_hub', category: 'Templates Hub' },
    { to: '/hr/entity-management?tab=attendance_bulk', label: 'Attendance Bulk Feed', icon: BarChart, permission: 'view_attendance_bulk_feed', category: 'Templates Hub' },
    { to: '/hr/entity-management?tab=attendance_monthly_bulk', label: 'Monthly Attendance Feed', icon: CalendarDays, permission: 'view_monthly_attendance_feed', category: 'Templates Hub' },

    // Site Management
    { to: '/admin/sites', label: 'Site Management', icon: Building, permission: 'manage_sites', category: 'Site Management' },
    { to: '/admin/site-routing', label: 'Site Responsibility Matrix', icon: Layers, permission: 'manage_sites', category: 'Site Management' },
    { to: '/attendance/locations', label: 'My Locations', icon: MapPin, permission: 'view_my_locations', category: 'Site Management' },
    { to: '/hr/locations', label: 'Geo Locations', icon: MapIcon, permission: 'manage_geo_locations', category: 'Site Management' },

    // Operations & Team
    { to: '/tasks', label: 'Task Manager', icon: ListTodo, permission: 'manage_tasks', category: 'Operations & Team' },
    { to: '/my-team/field-reports', label: 'Field Reports', icon: ClipboardList, permission: 'view_field_reports', category: 'Operations & Team' },
    { to: '/attendance/my-travel', label: 'My Travel', icon: Car, permission: 'view_my_travel', category: 'Operations & Team' },
    { to: '/finance/travel-approvals', label: 'Travel Approvals', icon: Car, permission: 'approve_travel_reimbursement', category: 'Operations & Team' },
    { to: '/my-team', label: 'My Team', icon: Users, permission: 'view_my_team', category: 'Operations & Team' },

    // Uniforms & Kit
    { to: '/uniforms', label: 'Uniform Management', icon: Shirt, permission: 'manage_uniforms', category: 'Uniforms & Kit' },

    // Policies & Compliance
    { to: '/hr/policies-and-insurance', label: 'Policies & Insurance', icon: ShieldHalf, permission: 'manage_policies', category: 'Policies & Compliance' },

    // Finance & Invoicing
    { to: '/billing/summary', label: 'Invoice Summary', icon: IndianRupee, permission: 'view_invoice_summary', category: 'Finance & Invoicing' },

    // Audit & Snag Reports
    { to: '/admin/ht-master-data', label: 'Master Data', icon: Settings, permission: 'view_ht_master_data', category: 'Audit & Snag Reports' },
    { to: '/operations/ppm-calendar', label: 'PPM Calendar', icon: Calendar, permission: 'view_ppm_audits', category: 'Audit & Snag Reports' },
    { to: '/operations/asset-qr-center', label: 'Asset QR Tags', icon: QrCode, permission: 'view_ht_yard_audits', category: 'Audit & Snag Reports' },
    { to: '/operations/ppm-audits', label: 'PPM Audits', icon: ShieldCheck, permission: 'view_ppm_audits', category: 'Audit & Snag Reports' },
    { to: '/operations/ht-yard-audits', label: 'Site Audit', icon: Zap, permission: 'view_ht_yard_audits', category: 'Audit & Snag Reports' },
    { to: '/operations/ht-yard-audit-logs', label: 'Audit Change Log', icon: History, permission: 'view_audit_change_log', category: 'Audit & Snag Reports' },
    { to: '/operations/snag-audit', label: 'Snag Audit', icon: ClipboardCheck, permission: 'view_snag_audit', category: 'Audit & Snag Reports' },
    { to: '/operations/snag-report?tab=site', label: 'Site Audit Report', icon: Zap, permission: 'view_site_audit_report', category: 'Audit & Snag Reports' },
    { to: '/operations/snag-report?tab=snag', label: 'Snag Report', icon: FileSpreadsheet, permission: 'view_snag_report', category: 'Audit & Snag Reports' },
    { to: '/operations/snag-report?tab=ppm', label: 'PPM Audit Report', icon: ShieldCheck, permission: 'view_ppm_audit_report', category: 'Audit & Snag Reports' },

    // Biometric Devices
    { to: '/admin/device-approvals', label: 'Device Approvals', icon: ShieldCheck, permission: 'manage_device_approvals', category: 'Biometric Devices' },
    { to: '/admin/devices', label: 'Biometric Devices', icon: Cpu, permission: 'manage_biometric_devices', category: 'Biometric Devices' },
    { to: '/admin/essl', label: 'eSSL Master Sync', icon: Database, permission: 'manage_biometric_devices', category: 'Biometric Devices' },
    { to: '/admin/device-logs', label: 'Device Logs', icon: FileText, permission: 'manage_biometric_devices', category: 'Biometric Devices' },
    { to: '/admin/kiosks', label: 'Kiosk Monitoring', icon: Smartphone, permission: 'view_kiosk_monitoring', category: 'Biometric Devices' },
    { to: '/settings/devices', label: 'Linked Devices', icon: Smartphone, permission: 'manage_linked_devices', category: 'Biometric Devices' },
    { to: '/admin/cctv-devices', label: 'CCTV Devices', icon: Camera, permission: 'manage_biometric_devices', category: 'Biometric Devices' },
    { to: '/admin/cctv-dashboard', label: 'CCTV Dashboard', icon: Activity, permission: 'manage_biometric_devices', category: 'Biometric Devices' },

    // Gate Attendance
    { to: '/gate/register', label: 'Gate Registration', icon: UserPlus, permission: 'manage_gate_registration', category: 'Gate Attendance' },
    { to: '/gate/logs', label: 'Gate Logs', icon: ClipboardList, permission: 'view_gate_logs', category: 'Gate Attendance' },
    { to: '/gate', label: 'Gate Kiosk', icon: Cpu, permission: 'manage_gate_kiosk', category: 'Gate Attendance' },

    // Security & Roles
    { to: '/admin/roles', label: 'Role Management', icon: ShieldCheck, permission: 'manage_roles_and_permissions', category: 'Security & Roles' },
    { to: '/admin/helpdesk-departments', label: 'Helpdesk Departments', icon: LifeBuoy, permission: 'manage_roles_and_permissions', category: 'Security & Roles' },
    { to: '/admin/users', label: 'User Management', icon: Users, permission: 'manage_users', category: 'Security & Roles' },
    { to: '/admin/site-routing', label: 'Site Routing & Matrix', icon: Layers, permission: 'manage_users', category: 'Security & Roles' },
    { to: '/admin/user-home-details', label: 'User Home Details', icon: Home, permission: 'manage_users', category: 'Security & Roles' },
    { to: '/admin/user-vehicles', label: 'User Vehicles', icon: Car, permission: 'manage_user_vehicles', category: 'Security & Roles' },
    { to: '/admin/modules', label: 'Access Tasks', icon: PackagePlus, permission: 'manage_modules', category: 'Security & Roles' },
    { to: '/admin/workflow-chart', label: '2D Workflow Chart', icon: Network, permission: 'manage_approval_workflow', category: 'Security & Roles' },

    // System Config
    { to: '/developer/api', label: 'API Settings', icon: Settings, permission: 'view_developer_settings', category: 'System Config' },
    { to: '/developer/voip', label: 'VoIP Configuration', icon: Phone, permission: 'view_voip_configuration', category: 'System Config' },
    { to: '/notifications', label: 'Notification Management', icon: Bell, permission: 'view_notification_management', category: 'System Config' },
    { to: '/billing/cost-analysis', label: 'Verification Costing', icon: ClipboardCheck, permission: 'view_verification_costing', category: 'System Config' },

    // Support & Profile
    { to: '/support', label: 'Backend Support', icon: LifeBuoy, permission: 'access_support_desk', category: 'Support & Profile' },
    { to: '/profile', label: 'My Account', icon: User, permission: 'view_profile', category: 'Support & Profile' },
];

const CATEGORY_ICONS: Record<string, any> = {
    'CRM & Sales': Target,
    'HRM Portal': Briefcase,
    'Dashboards': Home,
    'Attendance Logs': Calendar,
    'Real-time Tracking': Navigation,
    'Leaves & Rules': GitPullRequest,
    'Employee Onboarding': UserPlus,
    'Client Management': Briefcase,
    'Templates': LayoutTemplate,
    'Site Management': Building,
    'Operations & Team': ListTodo,
    'Uniforms & Kit': Shirt,
    'Policies & Compliance': ShieldHalf,
    'Finance & Invoicing': IndianRupee,
    'Audit & Snag Reports': ClipboardCheck,
    'Biometric Devices': Smartphone,
    'Gate Attendance': ShieldCheck,
    'Security & Roles': ShieldCheck,
    'System Config': Settings,
    'Support & Profile': LifeBuoy,
};

const EXECUTIVE_CATEGORY_ORDER = [
    'Dashboards',
    'Enterprise Controls',
    'Finance & Invoicing',
    'CRM & Sales',
    'Operations & Team',
    'Leaves & Rules',
    'Employee Onboarding',
    'Client Management',
    'Site Management',
    'Security & Roles',
    'Attendance Logs',
    'Real-time Tracking',
    'Audit & Snag Reports',
    'Biometric Devices',
    'Gate Attendance',
    'System Config',
    'Support & Profile'
];


const SidebarContent: React.FC<{ isCollapsed: boolean, onLinkClick?: () => void, onExpand?: () => void, hideHeader?: boolean, mode?: 'light' | 'dark', isMobile?: boolean }> = React.memo(({ isCollapsed, onLinkClick, onExpand, hideHeader = false, mode = 'light', isMobile = false }) => {
    const { user } = useAuthStore();
    const { permissions } = usePermissionsStore();
    const { isManager: isReportingManager } = useIsReportingManager();

    const location = useLocation();
    const userPermissions = useMemo(() => {
        if (!user || !permissions) return [];
        const roleId = user.roleId?.toLowerCase() || '';
        const roleName = user.role?.toLowerCase() || '';
        const roleNameUnderscore = roleName.replace(/\s+/g, '_');
        const roleNameHyphen = roleName.replace(/\s+/g, '-');
        const directPerms = (user as any).permissions || [];

        const found = permissions[user.roleId] || 
               permissions[roleId] || 
               permissions[user.role] || 
               permissions[roleName] || 
               permissions[roleNameUnderscore] || 
               permissions[roleNameHyphen] || 
               [];

        return [...new Set([...found, ...directPerms])];
    }, [user, permissions]);

    const availableNavLinks = useMemo(() => {
        if (!user) return [];
        const roleLower = (user.role || '').toLowerCase();
        const roleIdLower = (user.roleId || '').toLowerCase();
        const isDirector = roleLower.includes('director') || roleIdLower.includes('director');

        return allNavLinks
            .filter(link => {
                if (link.category === 'Enterprise Controls' && !isAdmin(user.role)) {
                    return false;
                }
                if (isDirector && (link.category === 'Finance & Invoicing' || link.category === 'Finance Hub' || link.permission === 'view_verification_costing')) {
                    return false;
                }
                // My Team is for reporting managers only, not individual contributors.
                if (link.permission === 'view_my_team' && !isAdmin(user.role) && !isReportingManager) {
                    return false;
                }
                return isAdmin(user.role) || userPermissions.includes(link.permission);
            })
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [user, userPermissions, isReportingManager]);

    const groupedLinks = useMemo(() => {
        const groups: Record<string, SidebarNavLink[]> = {};
        if (!user) return groups;

        const roleLower = (user.role || '').toLowerCase();
        const roleIdLower = (user.roleId || '').toLowerCase();
        const isDirector = roleLower.includes('director') || roleIdLower.includes('director');
        
        // Use allNavLinks to maintain logical order within categories
        // Every module is listed for every user; anything they can't open is shown
        // locked (with a lock icon) instead of being hidden.
        allNavLinks.forEach(link => {
            const policyRestricted =
                (link.category === 'Enterprise Controls' && !isAdmin(user.role)) ||
                (isDirector && (link.category === 'Finance & Invoicing' || link.category === 'Finance Hub' || link.permission === 'view_verification_costing'));
            const managerOnlyRestricted =
                link.permission === 'view_my_team' && !isAdmin(user.role) && !isReportingManager;
            const locked = policyRestricted || managerOnlyRestricted || !(isAdmin(user.role) || userPermissions.includes(link.permission));
            const cat = link.category || 'Other';
            if (!groups[cat]) groups[cat] = [];
            groups[cat].push({ ...link, locked });
        });

        const isExecutive = isAttendanceExemptRole(user?.role);
        const sortedGroups: Record<string, SidebarNavLink[]> = {};
        const availableKeys = Object.keys(groups);

        if (isExecutive) {
            // Prioritize executive categories for Director/C-Suite leadership
            const orderedKeys = [
                ...EXECUTIVE_CATEGORY_ORDER.filter(k => availableKeys.includes(k)),
                ...availableKeys.filter(k => !EXECUTIVE_CATEGORY_ORDER.includes(k)).sort()
            ];
            orderedKeys.forEach(key => {
                sortedGroups[key] = groups[key];
            });
        } else {
            // Sort categories alphabetically A-Z for standard staff
            availableKeys.sort().forEach(key => {
                sortedGroups[key] = groups[key];
            });
        }
        
        // Sections the user can use come first; fully locked sections go to the bottom.
        const accessible = Object.keys(sortedGroups).filter(k => sortedGroups[k].some(l => !l.locked));
        const fullyLocked = Object.keys(sortedGroups).filter(k => sortedGroups[k].every(l => l.locked));
        const ordered: Record<string, SidebarNavLink[]> = {};
        [...accessible, ...fullyLocked].forEach(k => { ordered[k] = sortedGroups[k]; });
        return ordered;
    }, [user, userPermissions, isReportingManager]);

    const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({});

    // Auto-expand the category containing the active link
    useEffect(() => {
        const currentPath = location.pathname + location.search;
        const activeLink = allNavLinks.find(link => {
            if (link.to.includes('?')) {
                return link.to === currentPath;
            }
            return link.to === location.pathname;
        });
        if (activeLink?.category) {
            setExpandedCategories(prev => ({
                ...prev,
                [activeLink.category!]: true
            }));
        }
    }, [location.pathname]);

    const toggleCategory = (category: string) => {
        setExpandedCategories(prev => {
            const isOpening = !prev[category];
            if (isOpening) {
                // Accordion behavior: close others when opening
                return { [category]: true };
            } else {
                return { ...prev, [category]: false };
            }
        });
    };

    const toggleAllCategories = () => {
        const anyOpen = Object.values(expandedCategories).some(v => v);
        if (anyOpen) {
            setExpandedCategories({});
        } else {
            const allOpen: Record<string, boolean> = {};
            Object.keys(groupedLinks).forEach(cat => allOpen[cat] = true);
            setExpandedCategories(allOpen);
        }
    };

    const handleLinkClick = useCallback((e: React.MouseEvent) => {
        // Log the click for debugging
        console.log('[Sidebar] Link clicked');

        // If collapsed, we still want to expand it for visual feedback
        if (isCollapsed && onExpand) {
            onExpand();
        }

        // On mobile, we also want to close the sidebar overlay after a link is clicked
        if (onLinkClick) {
            onLinkClick();
        }
    }, [isCollapsed, onExpand, onLinkClick]);

    const effectiveCompany = user?.societyName || user?.organizationName || '';
    const isSouthWall = effectiveCompany.toLowerCase().includes('south wall') || 
                        effectiveCompany.toLowerCase().includes('southwall') || 
                        effectiveCompany.toLowerCase().includes('south-wall');

    return (
        <div className="flex flex-col h-full">
            {hideHeader && isCollapsed && (
                <div className="p-3 border-b border-[#1f3d2b] bg-[#041b0f] flex justify-center h-12 items-center transition-all duration-300 flex-shrink-0">
                    <button onClick={() => window.location.href = '/#/profile'} className="btn-icon inline-flex items-center justify-center p-2 rounded-md text-white hover:bg-white/10 focus:outline-none" aria-label="Go to profile page">
                        <span className="sr-only">Go to profile</span>
                        <ArrowLeft className="block h-5 w-5" />
                    </button>
                </div>
            )}
            {hideHeader && !isCollapsed && (
                <div className="p-3 border-b border-gray-100 bg-white flex justify-center h-12 items-center transition-all duration-300 flex-shrink-0">
                    {/* Empty header - just background color */}
                </div>
            )}
            {!hideHeader && (
                <div className={`py-1 px-3 border-b flex items-center justify-between h-12 transition-all duration-300 flex-shrink-0 ${mode === 'dark' ? 'bg-[#041b0f] border-[#1f3d2b]' : 'bg-white border-gray-200'}`}>
                    <div className="flex items-center justify-center flex-1">
                        {isCollapsed ? (
                            <div className="h-10 w-10 flex items-center justify-center rounded-xl bg-accent/5 transition-all duration-300" title={isSouthWall ? "South Wall Services" : "Paradigm Services"}>
                                <Logo 
                                    localPath={isSouthWall ? "/southwall-favicon.png" : "/favicon.ico"}
                                    className={isSouthWall ? "h-10 w-10 rounded-lg object-cover" : "h-8 w-8 object-contain"} 
                                    variant={mode === 'dark' ? 'white' : 'original'} 
                                />
                            </div>
                        ) : (
                            <div className="w-full flex justify-center items-center">
                                <Logo 
                                    className="h-10 md:h-11 w-auto max-w-full" 
                                    variant={mode === 'dark' ? 'white' : 'original'} 
                                />
                            </div>
                        )}
                    </div>
                    {!isCollapsed && (
                        <button 
                            onClick={toggleAllCategories}
                            className={`p-1.5 rounded-md transition-colors ${
                                mode === 'light' 
                                    ? 'text-gray-400 hover:bg-gray-100 hover:text-gray-600' 
                                    : 'text-white/40 hover:bg-white/10 hover:text-white/70'
                            }`}
                            title={Object.values(expandedCategories).some(v => v) ? "Collapse All" : "Expand All"}
                        >
                            {Object.values(expandedCategories).some(v => v) ? <ChevronsRight className="w-4 h-4 rotate-90" /> : <GitBranch className="w-4 h-4" />}
                        </button>
                    )}
                </div>
            )}
            
            <nav className="flex-1 px-3 py-2 space-y-1 overflow-y-auto custom-scrollbar bg-white">
                {isCollapsed ? (
                    // Collapsed mode: Category representative icons (only 10)
                    Object.entries(groupedLinks).map(([category, links]) => {
                        const Icon = CATEGORY_ICONS[category] || Grid3X3;
                        const isCategoryActive = links.some(link => {
                            const currentFull = location.pathname + location.search;
                            return link.to === currentFull || (link.to === location.pathname && !location.search);
                        });
                        
                        return (
                            <button
                                key={category}
                                onMouseEnter={() => preloadCategoryRoutes(links.filter(l => !l.locked))}
                                onClick={() => {
                                    setExpandedCategories(prev => ({ ...prev, [category]: true }));
                                    preloadCategoryRoutes(links.filter(l => !l.locked));
                                    if (onExpand) onExpand();
                                }}
                                className={`group flex items-center justify-center w-full px-3 py-3 rounded-lg text-sm font-medium transition-all duration-200 ease-in-out mb-2 ${
                                    isCategoryActive
                                        ? mode === 'light'
                                            ? 'bg-[#006b3f] text-white font-semibold shadow-sm'
                                            : 'bg-white/10 text-white font-semibold'
                                        : mode === 'light'
                                            ? 'text-gray-500 hover:bg-gray-100/60 hover:text-gray-900'
                                            : 'text-white/80 hover:bg-white/10 hover:text-white'
                                }`}
                                title={links.every(l => l.locked) ? `${category} (locked)` : category}
                            >
                                <span className={`relative inline-flex ${links.every(l => l.locked) ? 'opacity-40' : ''}`}>
                                {links.every(l => l.locked) && <Lock className="absolute -right-1.5 -bottom-1.5 h-3 w-3 text-gray-500 bg-white rounded-full" />}
                                <Icon
                                    className={`h-5 w-5 flex-shrink-0 transition-all duration-200 ${
                                        isCategoryActive
                                            ? mode === 'light' ? 'text-white' : 'text-white'
                                            : mode === 'light'
                                                ? 'text-gray-500/80 group-hover:text-gray-500'
                                                : 'text-white/60 group-hover:text-white/90'
                                    }`}
                                />
                                </span>
                            </button>
                        );
                    })
                ) : (
                    // Expanded mode: Continuous list with subtle category headers (Image 2 style)
                    Object.entries(groupedLinks).map(([category, links], groupIdx) => {
                        const isExpanded = expandedCategories[category] ?? false;
                        const CategoryIcon = CATEGORY_ICONS[category] || Grid3X3;

                        const isCategoryActive = links.some(link => {
                            const currentFull = location.pathname + location.search;
                            return link.to === currentFull || (link.to === location.pathname && !location.search);
                        });

                        const categoryLocked = links.every(l => l.locked);

                        return (
                            <div key={category} className={`${groupIdx > 0 ? 'mt-4 pt-4 border-t border-gray-50' : ''}`}>
                                <button 
                                    onMouseEnter={() => preloadCategoryRoutes(links.filter(l => !l.locked))}
                                    onClick={() => {
                                        toggleCategory(category);
                                        preloadCategoryRoutes(links.filter(l => !l.locked));
                                    }}
                                    title={categoryLocked ? `${category} — you don't have access to this module` : undefined}
                                    className={`w-full text-left px-3 py-2 mb-1 flex items-center justify-between group cursor-pointer focus:outline-none rounded-lg transition-all duration-200 ${
                                        categoryLocked
                                            ? isExpanded ? 'bg-gray-100 text-gray-500' : 'hover:bg-gray-50 text-gray-500'
                                            : isExpanded || isCategoryActive
                                                ? 'bg-[#006b3f] text-white shadow-md'
                                                : 'hover:bg-gray-50 text-gray-500'
                                    }`}
                                >
                                    <div className="flex items-center gap-2">
                                        <CategoryIcon className={`h-4 w-4 transition-colors ${
                                            categoryLocked
                                                ? 'text-gray-300'
                                                : isExpanded || isCategoryActive 
                                                    ? 'text-white' 
                                                    : 'text-gray-500 group-hover:text-gray-700'
                                        }`} />
                                        <span className={`text-sm font-semibold capitalize tracking-tight transition-colors ${
                                            categoryLocked
                                                ? 'text-gray-500'
                                                : isExpanded || isCategoryActive 
                                                    ? 'text-white' 
                                                    : 'text-gray-700 group-hover:text-gray-900'
                                        }`}>
                                            {category}
                                        </span>
                                    </div>
                                    {categoryLocked ? (
                                        <Lock className="h-3.5 w-3.5 text-gray-500" aria-label="Locked" />
                                    ) : (
                                        <ChevronRight 
                                            className={`h-3 w-3 transition-transform duration-200 ${
                                                isExpanded 
                                                    ? 'rotate-90 text-white' 
                                                    : 'text-gray-300 group-hover:text-gray-400'
                                            }`} 
                                        />
                                    )}
                                </button>
                                
                                <AnimatePresence initial={false}>
                                    {isExpanded && (
                                        <motion.div 
                                            initial={{ height: 0, opacity: 0 }}
                                            animate={{ height: "auto", opacity: 1 }}
                                            exit={{ height: 0, opacity: 0 }}
                                            transition={{ duration: 0.2, ease: "easeInOut" }}
                                            className="overflow-hidden space-y-1 bg-slate-50/80 rounded-b-xl -mt-1 pt-3 pb-2"
                                        >
                                            {links.map((link) => {
                                                // Determine active state manually to support ?tab= query params
                                                const linkHasQuery = link.to.includes('?');
                                                const [linkPath, linkSearch] = link.to.split('?');
                                                const currentSearch = location.search.replace('?', '');
                                                const isLinkActive = linkHasQuery
                                                    ? location.pathname === linkPath && currentSearch === linkSearch
                                                    : location.pathname === link.to && !location.search;

                                                if (link.locked) {
                                                    return (
                                                        <div
                                                            key={link.to}
                                                            aria-disabled="true"
                                                            title={`${link.label} — you don't have access to this module`}
                                                            className={`flex items-center pr-3 py-2.5 mx-2 rounded-xl text-sm font-medium pl-11 cursor-not-allowed select-none ${mode === 'light' ? 'text-slate-500' : 'text-white/40'}`}
                                                        >
                                                            <link.icon className={`h-4 w-4 flex-shrink-0 mr-3 ${mode === 'light' ? 'text-slate-300' : 'text-white/30'}`} />
                                                            <span className="truncate flex-1">{link.label}</span>
                                                            <Lock className={`h-3.5 w-3.5 flex-shrink-0 ml-2 ${mode === 'light' ? 'text-slate-500' : 'text-white/40'}`} />
                                                        </div>
                                                    );
                                                }

                                                return (
                                                    <NavLink
                                                        key={link.to}
                                                        to={link.to}
                                                        onClick={handleLinkClick}
                                                        onMouseEnter={() => preloadRoute(link.to)}
                                                        onTouchStart={() => preloadRoute(link.to)}
                                                        className={
                                                            `group flex items-center pr-3 py-2.5 mx-2 rounded-xl text-sm font-medium transition-all duration-200 ease-in-out pl-11 ${mode === 'light'
                                                                ? isLinkActive
                                                                    ? 'bg-white text-[#006b3f] font-bold shadow-sm border border-slate-100'
                                                                    : 'text-slate-600 hover:bg-white/60 hover:text-[#006b3f] hover:shadow-sm'
                                                                : isLinkActive
                                                                    ? 'bg-white/10 text-white font-semibold'
                                                                    : 'text-white/70 hover:bg-white/5 hover:text-white'
                                                            }`
                                                        }
                                                        title={link.label}
                                                    >
                                                        <link.icon
                                                            className={`h-4 w-4 flex-shrink-0 transition-all duration-200 mr-3 ${mode === 'light'
                                                                ? isLinkActive ? 'text-[#006b3f]' : 'text-slate-500 group-hover:text-[#006b3f]'
                                                                : isLinkActive ? 'text-white' : 'text-white/50 group-hover:text-white/80'
                                                            }`}
                                                        />
                                                        <span className="truncate">{link.label}</span>
                                                    </NavLink>
                                                );
                                            })}
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        );
                    })
                )}
            </nav>
        </div>
    );
});


const MainLayout: React.FC = () => {
    const { user } = useAuthStore();
    const { fetchNotifications, isPanelOpen, setIsPanelOpen } = useNotificationStore();
    const { permissions } = usePermissionsStore();
    const { autoScrollOnHover, sidebarStyle } = useUiSettingsStore();
    const { isImpersonating } = useImpersonationStore();
    const location = useLocation();
    const { isMobile, isTablet, isDesktop } = useDevice();
    const settingsStore = useSettingsStore();
    const appVersion = APP_VERSION || settingsStore.apiSettings.appVersion || '20.3.0';

    const mainContentRef = useRef<HTMLDivElement>(null);
    const pageScrollIntervalRef = useRef<number | null>(null);

    // Sidebar state: isSidebarExpanded (UI width), isSidebarLocked (Manual lock)
    const [isSidebarExpanded, setIsSidebarExpanded] = useState(isDesktop);
    // Android back / Escape close the mobile nav drawer and the notification panel.
    useDialog(isMobile && !isSidebarExpanded, () => setIsSidebarExpanded(true));
    useDialog(isPanelOpen, () => setIsPanelOpen(false));
    const [isSidebarLocked, setIsSidebarLocked] = useState(isDesktop);
    const [scrollPosition, setScrollPosition] = useState(0);
    const [showScrollButtons, setShowScrollButtons] = useState(false);
    const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    // Sync state when device type changes
    useEffect(() => {
        setIsSidebarExpanded(isDesktop);
        setIsSidebarLocked(isDesktop);
    }, [isDesktop]);

    const handleMouseEnter = useCallback(() => {
        if (isMobile || isSidebarLocked) return;
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = setTimeout(() => {
            setIsSidebarExpanded(true);
        }, 50);
    }, [isMobile, isSidebarLocked]);

    const handleMouseLeave = useCallback(() => {
        if (isMobile || isSidebarLocked) return;
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        setIsSidebarExpanded(false);
    }, [isMobile, isSidebarLocked]);

    const toggleSidebarLock = useCallback(() => {
        const nextLocked = !isSidebarLocked;
        setIsSidebarLocked(nextLocked);
        setIsSidebarExpanded(nextLocked);
    }, [isSidebarLocked]);

    const stopPageScrolling = useCallback(() => {
        if (pageScrollIntervalRef.current !== null) {
            clearInterval(pageScrollIntervalRef.current);
            pageScrollIntervalRef.current = null;
        }
    }, []);

    const startPageScrolling = useCallback((direction: 'up' | 'down') => {
        stopPageScrolling();
        const mainEl = mainContentRef.current;
        if (!mainEl) return;

        const scroll = () => {
            mainEl.scrollBy({ top: direction === 'up' ? -window.innerHeight * 0.8 : window.innerHeight * 0.8, behavior: 'smooth' });
        };
        scroll(); // immediate scroll
        pageScrollIntervalRef.current = window.setInterval(scroll, 300);
    }, [stopPageScrolling]);

    useEffect(() => {
        const handleScroll = () => {
            const mainEl = mainContentRef.current;
            if (mainEl) {
                setShowScrollButtons(mainEl.scrollHeight > mainEl.clientHeight);
                setScrollPosition(mainEl.scrollTop);
            }
        };

        const mainEl = mainContentRef.current;
        mainEl?.addEventListener('scroll', handleScroll, { passive: true });
        window.addEventListener('resize', handleScroll);

        handleScroll();

        return () => {
            mainEl?.removeEventListener('scroll', handleScroll);
            window.removeEventListener('resize', handleScroll);
            stopPageScrolling();
        };
    }, [stopPageScrolling]);

    useEffect(() => {
        if (user) {
            fetchNotifications();
            const unsubscribe = useNotificationStore.getState().subscribeToNotifications();
            return () => unsubscribe();
        }
    }, [user, fetchNotifications]);

    // Auto Punch-Out Timer Effect
    useEffect(() => {
        const checkAutoPunchOut = (isImmediate = false) => {
            const { pendingAutoPunchOut, isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn, executeAutoPunchOut, setPendingAutoPunchOut } = useAuthStore.getState();
            if (!pendingAutoPunchOut) return;

            const now = Date.now();
            // Stale guard: If the timer expired more than 15 minutes ago,
            // the user was offline/inactive during the countdown. Discard it rather than abruptly punching them out!
            if (now - pendingAutoPunchOut.executeAt > 15 * 60 * 1000) {
                console.warn('[AutoPunchOut] Stale auto punch-out timer detected (>15m past executeAt). Discarding to protect active session.');
                setPendingAutoPunchOut(null);
                return;
            }

            if (now >= pendingAutoPunchOut.executeAt) {
                const isUserCheckedInAtAll = isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn;
                if (isUserCheckedInAtAll) {
                    console.log(`[AutoPunchOut] ${isImmediate ? 'Immediate check: ' : ''}Timer expired — executing auto punch-out`);
                    executeAutoPunchOut();
                } else {
                    setPendingAutoPunchOut(null);
                }
            }
        };

        const intervalId = setInterval(() => checkAutoPunchOut(false), 30000); // Check every 30 seconds

        // Also check immediately on mount (for page refresh recovery)
        checkAutoPunchOut(true);

        return () => clearInterval(intervalId);
    }, []);

    const isPublicReferralPath = location.pathname.startsWith('/referral/employee') || location.pathname.startsWith('/referral/business');

    if (!user && !isPublicReferralPath) {
        return <Navigate to="/auth/login" replace />;
    }

    return (
        <div className={`flex overflow-hidden ${isImpersonating ? 'h-[calc(100vh-40px)] mt-[40px]' : 'h-screen'} ${isMobile ? 'bg-[#041b0f]' : 'bg-page'}`}>

            {isMobile && !isSidebarExpanded && (
                <div
                    className="fixed inset-0 bg-black/50 z-[45] transition-opacity duration-300"
                    onClick={() => setIsSidebarExpanded(true)}
                />
            )}

            {(isMobile || isTablet) && isPanelOpen && (
                <div
                    className="fixed inset-0 bg-black/50 z-[95] transition-opacity duration-300"
                    onClick={() => setIsPanelOpen(false)}
                />
            )}

            {/* ── ENTERPRISE DUAL-TIER NAVIGATION (Site, Operations, HR, Finance, Settings with Accordion Sub-Folders) ── */}
            {isMobile ? (
                <aside 
                    onMouseEnter={handleMouseEnter}
                    onMouseLeave={handleMouseLeave}
                    className={`flex flex-col flex-shrink-0 transition-[width] duration-300 cubic-bezier(0.4,0,0.2,1) will-change-[width] ${!isSidebarExpanded ? 'w-[56px]' : 'w-[243px]'} bg-[#041b0f] fixed left-0 ${isImpersonating ? 'top-[40px]' : 'top-0'} bottom-0 z-50`}
                >
                    <div className="flex-1 overflow-y-auto overflow-x-hidden">
                        <SidebarContent
                            isCollapsed={!isSidebarExpanded}
                            mode="dark"
                            onLinkClick={() => !isSidebarLocked && setIsSidebarExpanded(false)}
                            onExpand={() => {
                                setIsSidebarExpanded(true);
                                setIsSidebarLocked(true);
                            }}
                            hideHeader={true}
                            isMobile={true}
                        />
                    </div>
                </aside>
            ) : (
                sidebarStyle === 'classic' ? (
                <aside 
                    onMouseEnter={handleMouseEnter}
                    onMouseLeave={handleMouseLeave}
                    className={`flex flex-col flex-shrink-0 transition-[width] duration-300 cubic-bezier(0.4,0,0.2,1) will-change-[width] ${isTablet ? (!isSidebarExpanded ? 'w-[56px]' : 'w-[210px]') : (!isSidebarExpanded ? 'w-[56px]' : 'w-[227px]')} bg-white border-r border-gray-200/60 z-40`}
                >
                    <div className="flex-1 overflow-y-auto overflow-x-hidden">
                        <SidebarContent
                            isCollapsed={!isSidebarExpanded}
                            mode="light"
                            onLinkClick={() => !isSidebarLocked && setIsSidebarExpanded(false)}
                            onExpand={() => {
                                setIsSidebarExpanded(true);
                                setIsSidebarLocked(true);
                            }}
                            hideHeader={false}
                            isMobile={false}
                        />
                    </div>
                    <div className="flex-shrink-0 px-2 py-4 mt-auto flex flex-col items-center gap-2 border-t border-border">
                        {isSidebarExpanded && (
                            <div className="flex flex-col items-center gap-1">
                                <div className="text-[11px] font-medium tracking-wider uppercase opacity-40 transition-all duration-300 animate-fade-in text-primary-text">
                                    v{appVersion}
                                </div>
                            </div>
                        )}
                        <button
                            onClick={toggleSidebarLock}
                            className={`w-full flex items-center justify-center p-2 rounded-xl transition-all duration-200 text-muted hover:bg-page active:scale-95 ${isSidebarLocked ? 'bg-page/50 sm:bg-transparent' : ''}`}
                            title={!isSidebarLocked ? 'Lock sidebar' : 'Unlock sidebar'}
                        >
                            {!isSidebarExpanded ? (
                                <div className="flex flex-col items-center gap-1.5 font-bold">
                                    <ChevronsRight className="h-5 w-5" />
                                    <span className="text-[11px] tracking-tighter uppercase opacity-30">v{appVersion}</span>
                                </div>
                            ) : (
                                <ChevronsLeft className={`h-5 w-5 transition-transform duration-300 ${!isSidebarLocked ? 'opacity-50' : 'opacity-100'}`} />
                            )}
                        </button>
                    </div>
                </aside>
            ) : (
                <DualTierSidebar />
            )
            )}

            <div className={`flex-1 flex flex-col h-full overflow-hidden ${isMobile ? 'bg-[#041b0f]' : 'bg-gray-50/50'} ${isMobile && !isSidebarExpanded ? 'ml-[56px]' : ''}`}>
                <Header />
                <OfflineStatusBanner variant="bar" />
                <BreakTrackingMonitor />

                <main ref={mainContentRef} className={`flex-1 overflow-y-auto ${isMobile ? 'bg-[#041b0f]' : 'bg-page desktop-scaled'} relative flex flex-col`}>
                    <div className={`w-full flex-grow flex flex-col ${isTablet ? 'p-1 pb-6' : 'p-3 pb-6'}`}>
                        <Outlet />
                    </div>
                    <PageFooter className="w-full flex-shrink-0" />
                </main>
            </div>

            <PingAlarmOverlay />

            {isDesktop && isPanelOpen && (
                <>
                    <div
                        className="fixed inset-0 bg-black/50 z-[95] transition-opacity duration-300"
                        onClick={() => setIsPanelOpen(false)}
                    />
                    <aside className={`fixed ${isImpersonating ? 'top-[40px] bottom-0' : 'inset-y-0'} right-0 z-[100] w-[420px] flex-shrink-0 bg-white shadow-2xl animate-slide-in-right`}>
                        <NotificationPanel isOpen={isPanelOpen} onClose={() => setIsPanelOpen(false)} isMobile={false} />
                    </aside>
                </>
            )}

            {(isMobile || isTablet) && isPanelOpen && (
                <div className={`fixed ${isImpersonating ? 'top-[40px] bottom-0' : 'inset-y-0'} right-0 z-[100] animate-slide-in-right ${isMobile ? 'w-full' : 'w-[400px]'}`}>
                    <NotificationPanel isOpen={isPanelOpen} onClose={() => setIsPanelOpen(false)} isMobile={isMobile} />
                </div>
            )}
            
            {showScrollButtons && !isMobile && (
                <div className="fixed top-1/2 -translate-y-1/2 right-3.5 z-40 flex flex-col gap-2 no-print opacity-75 hover:opacity-100 transition-opacity">
                    <Button
                        variant="secondary"
                        size="sm"
                        className="!rounded-full !p-2 shadow-lg"
                        onMouseEnter={autoScrollOnHover ? () => startPageScrolling('up') : undefined}
                        onMouseLeave={stopPageScrolling}
                        onMouseDown={() => startPageScrolling('up')}
                        onMouseUp={stopPageScrolling}
                        onTouchStart={() => startPageScrolling('up')}
                        onTouchEnd={stopPageScrolling}
                        disabled={scrollPosition <= 0}
                        aria-label="Scroll Up"
                    >
                        <ChevronUp className="h-5 w-5" />
                    </Button>
                    <Button
                        variant="secondary"
                        size="sm"
                        className="!rounded-full !p-2 shadow-lg"
                        onMouseEnter={autoScrollOnHover ? () => startPageScrolling('down') : undefined}
                        onMouseLeave={stopPageScrolling}
                        onMouseDown={() => startPageScrolling('down')}
                        onMouseUp={stopPageScrolling}
                        onTouchStart={() => startPageScrolling('down')}
                        onTouchEnd={stopPageScrolling}
                        disabled={mainContentRef.current ? Math.ceil(mainContentRef.current.clientHeight + scrollPosition) >= mainContentRef.current.scrollHeight : false}
                        aria-label="Scroll Down"
                    >
                        <ChevronDown className="h-5 w-5" />
                    </Button>
                </div>
            )}

            {/* Paradigm Assist 3D Floating Robot Companion */}
            {location.pathname !== '/assist' && <FloatingChatbotWidget />}

            <ReferralModal />
            <SpotlightTutorialOverlay />
            <InteractiveTutorialSimulator />
        </div>
    );
};

export default MainLayout;
