// Trigger Rebuild: 2026-01-08 18:25
// App.tsx
import React, { useEffect, useState, useCallback, useMemo, lazy, Suspense } from 'react';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { secureSet, secureRemove, secureGet } from './utils/secureStorage';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { SocialLogin } from '@capgo/capacitor-social-login';
import { motion, AnimatePresence } from 'framer-motion';
import { Routes, Route, Navigate, useNavigate, useLocation, useParams } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import { useThemeStore } from './store/themeStore';
import { useEnrollmentRulesStore } from './store/enrollmentRulesStore';
import { usePermissionsStore } from './store/permissionsStore';
import { useSettingsStore } from './store/settingsStore';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useDevice } from './hooks/useDevice';
import { closeTopDialog } from './hooks/useDialog';
import { supabase, reconnectSupabaseRealtime, initAuthStateMonitor, ensureSupabaseAuthSession, recoverSupabaseSession } from './services/supabase';
import type { Session } from '@supabase/supabase-js';
import { authService } from './services/authService';
import { GOOGLE_CONFIG, socialLoginGoogleOptions } from './config/authConfig';
// Import the API client under an alias to avoid name collisions.  Renaming
// to `apiService` prevents conflicts with other variables or globals named `api`.
import { api as apiService } from './services/api';
import type { User } from './types';
import { syncEngine } from './services/offline/syncEngine';
import { useOnboardingStore } from './store/onboardingStore';
import { usePWAStore } from './store/pwaStore';
import { useNotificationStore } from './store/notificationStore';
import { useGateStore } from './store/gateStore';
import { KioskPlugin } from './plugins/KioskPlugin';

import { pushNotificationService } from './services/pushNotificationService';
import { routeTrackingService } from './services/routeTrackingService';
// useNetworkStatus hook REMOVED — App.tsx has its own debounced network
// detection logic in the Network Status Tracking useEffect. The hook created
// a duplicate un-debounced Network.addListener that caused rapid re-renders
// on Android, contributing to offline screen flickering.
import { Toaster } from 'react-hot-toast';
import { StatusBar, Style } from '@capacitor/status-bar';
import { useScreenOrientation } from './hooks/useScreenOrientation';
import { LocalNotifications } from '@capacitor/local-notifications';
import { cancelStepBreakReminders, scheduleStepBreakReminders, registerBreakNotificationActions, updateBreakReminderChannelSound } from './utils/permissionUtils';
import PermissionsPrimer from './components/PermissionsPrimer';
import { permissionsNeedingSetup } from './services/devicePermissions';
import BreakAlertModal from './components/attendance/BreakAlertModal';
import ExitWarningModal from './components/ExitWarningModal';
import BirthdayCelebrationModal from './components/birthday/BirthdayCelebrationModal';
import BirthdaySprinklesCanvas from './components/birthday/BirthdaySprinklesCanvas';
import SendBirthdayWishModal from './components/birthday/SendBirthdayWishModal';
import { useBreakAlertStore } from './store/breakAlertStore';


import { AlertTriangle } from 'lucide-react';
import { withTimeout } from './utils/async';
import { lazyWithRetry } from './utils/lazyLoad';
import { initFileAccessTokenAuthSync } from './utils/fileAccessToken';
import { useFileAccessTokenVersion } from './utils/fileUrl';
import { useAppUpdate } from './hooks/useAppUpdate';
import { UpdatePromptModal } from './components/UpdatePromptModal';
import UpdateRequiredBanner, { isVersionOutdated } from './components/UpdateRequiredBanner';
import OfflineScreen from './components/ui/OfflineScreen';
import { APP_VERSION } from './src/config/appVersion';
import { Network } from '@capacitor/network';
import ImpersonationBanner from './components/admin/ImpersonationBanner';
import { useImpersonationStore } from './store/impersonationStore';



// Layouts
import MainLayout, { allNavLinks } from './components/layouts/MainLayout';
import MobileLayout from './components/layouts/MobileLayout';
import AuthLayout from './components/layouts/AuthLayout';
import SecurityWrapper from './components/SecurityWrapper';
import LoadingScreen from './components/ui/LoadingScreen';

// Pages
import Splash from './pages/Splash';
import Login from './pages/auth/Login';

const MobileHome = lazyWithRetry(() => import('./pages/MobileHome'));
const SignUp = lazyWithRetry(() => import('./pages/auth/SignUp'));
const ForgotPassword = lazyWithRetry(() => import('./pages/auth/ForgotPassword'));
const UpdatePassword = lazyWithRetry(() => import('./pages/auth/UpdatePassword'));
const LogoutPage = lazyWithRetry(() => import('./pages/auth/LogoutPage'));
const PendingApproval = lazyWithRetry(() => import('./pages/PendingApproval'));
const BlockedAccessPage = lazyWithRetry(() => import('./components/auth/BlockedAccessPage'));
const Forbidden = lazyWithRetry(() => import('./pages/Forbidden'));
const OnboardingHome = lazyWithRetry(() => import('./pages/OnboardingHome'));
const SelectOrganization = lazyWithRetry(() => import('./pages/onboarding/SelectOrganization'));
const AddEmployee = lazyWithRetry(() => import('./pages/onboarding/AddEmployee'));
const VerificationDashboard = lazyWithRetry(() => import('./pages/verification/VerificationDashboard'));
const IdCardPrinting = lazyWithRetry(() => import('./pages/verification/IdCardPrinting'));
const UserManagement = lazyWithRetry(() => import('./pages/admin/UserManagement'));
const BulkEarnedLeavePage = lazyWithRetry(() => import('./pages/admin/BulkEarnedLeavePage'));
const SiteManagement = lazyWithRetry(() => import('./pages/admin/OrganizationManagement').then(m => ({ default: m.SiteManagement })));
const RoleManagement = lazyWithRetry(() => import('./pages/admin/RoleManagement'));
const ModuleManagement = lazyWithRetry(() => import('./pages/admin/ModuleManagement'));
const ManageDevices = lazyWithRetry(() => import('./pages/admin/ManageDevices'));
const ManageCctvDevices = lazyWithRetry(() => import('./pages/admin/ManageCctvDevices'));
const CctvDashboard = lazyWithRetry(() => import('./pages/admin/CctvDashboard'));
const DeviceApprovals = lazyWithRetry(() => import('./pages/admin/DeviceApprovals'));
const DeviceLogsPage = lazyWithRetry(() => import('./pages/admin/DeviceLogsPage'));
const KioskManagement = lazyWithRetry(() => import('./pages/admin/KioskManagement'));
const EsslAdminPanel = lazyWithRetry(() => import('./pages/admin/EsslAdminPanel'));
const AdvancedNotificationSettings = lazyWithRetry(() => import('./pages/admin/AdvancedNotificationSettings'));
const ApiSettings = lazyWithRetry(() => import('./pages/developer/ApiSettings').then(m => ({ default: m.ApiSettings })));
const VoipSettings = lazyWithRetry(() => import('./pages/developer/VoipSettings'));
const OperationsDashboard = lazyWithRetry(() => import('./pages/operations/OperationsDashboard'));
const PPMDashboard = lazyWithRetry(() => import('./pages/operations/PPMDashboard').then(m => ({ default: m.PPMDashboard })));
const PPMExecution = lazyWithRetry(() => import('./pages/operations/PPMExecution').then(m => ({ default: m.PPMExecution })));
const PPMCalendarPage = lazyWithRetry(() => import('./pages/operations/PPMCalendarPage'));
const AssetQRCenterPage = lazyWithRetry(() => import('./pages/operations/AssetQRCenterPage'));
const HTYardAuditDashboard = lazyWithRetry(() => import('./pages/operations/HTYardAuditDashboard.tsx').then(m => ({ default: m.HTYardAuditDashboard })));
const HTYardAuditLogsPage = lazyWithRetry(() => import('./pages/operations/HTYardAuditLogsPage.tsx').then(m => ({ default: m.HTYardAuditLogsPage })));
const HTMasterDataAdmin = lazyWithRetry(() => import('./pages/admin/HTMasterDataAdmin.tsx').then(m => ({ default: m.HTMasterDataAdmin })));
const TeamActivity = lazyWithRetry(() => import('./pages/operations/TeamActivity'));
const SiteDashboard = lazyWithRetry(() => import('./pages/site/OrganizationDashboard'));
const ClientDashboard = lazyWithRetry(() => import('./pages/client/ClientDashboard'));
const ClientAttendanceDashboard = lazyWithRetry(() => import('./pages/client/ClientAttendanceDashboard'));
const ManagementDashboard = lazyWithRetry(() => import('./pages/management/ManagementDashboard'));
const ProfilePage = lazyWithRetry(() => import('./pages/profile/ProfilePage'));
const SyncReview = lazyWithRetry(() => import('./pages/offline/SyncReview'));
const OfflineDiagnostics = lazyWithRetry(() => import('./pages/settings/OfflineDiagnostics'));
const PermissionsPage = lazyWithRetry(() => import('./pages/settings/PermissionsPage'));
const SyncHealthDashboard = lazyWithRetry(() => import('./pages/admin/SyncHealthDashboard'));
const AttendanceDashboard = lazyWithRetry(() => import('./pages/attendance/AttendanceDashboard'));
const DeviceManagement = lazyWithRetry(() => import('./pages/settings/DeviceManagement'));
const MyLocations = lazyWithRetry(() => import('./pages/attendance/MyLocations'));
const AttendanceActionPage = lazyWithRetry(() => import('./pages/attendance/AttendanceActionPage'));
const RequestUnlockPage = lazyWithRetry(() => import('./pages/attendance/RequestUnlockPage'));
const LateArrivalRequestsPage = lazyWithRetry(() => import('./pages/attendance/LateArrivalRequestsPage'));
const AttendanceSettings = lazyWithRetry(() => import('./pages/hr/AttendanceSettings'));
const ThirdSaturdayPolicyPage = lazyWithRetry(() => import('./pages/hr/ThirdSaturdayPolicyPage'));
const NotificationsControl = lazyWithRetry(() => import('./pages/hr/NotificationsControl'));
const UserVehiclesManagement = lazyWithRetry(() => import('./pages/admin/UserVehiclesManagement'));
const UserHomeDetails = lazyWithRetry(() => import('./pages/admin/UserHomeDetails'));
const SiteResponsibilityMatrix = lazyWithRetry(() => import('./pages/admin/SiteResponsibilityMatrix'));
const LeaveDashboard = lazyWithRetry(() => import('./pages/leaves/LeaveDashboard'));
const ActivityTimelinePage = lazyWithRetry(() => import('./pages/leaves/ActivityTimelinePage'));
const ApplyLeave = lazyWithRetry(() => import('./pages/leaves/ApplyLeave'));
const HolidaySelectionPage = lazyWithRetry(() => import('./pages/leaves/HolidaySelectionPage'));
const LeaveManagement = lazyWithRetry(() => import('./pages/hr/LeaveManagement'));
const FamilyVerification = lazyWithRetry(() => import('./pages/hr/FamilyVerification'));
const ApprovalWorkflow = lazyWithRetry(() => import('./pages/admin/ApprovalWorkflow'));
const WorkflowChartPage = lazyWithRetry(() => import('./pages/admin/WorkflowChartPage'));
const WorkflowChartFullScreen = lazyWithRetry(() => import('./pages/admin/WorkflowChartFullScreen'));
const TaskManagement = lazyWithRetry(() => import('./pages/tasks/TaskManagement'));
const EntityManagement = lazyWithRetry(() => import('./pages/hr/EntityManagement'));
const PoliciesAndInsurance = lazyWithRetry(() => import('./pages/hr/PoliciesAndInsurance'));
const EnrollmentRules = lazyWithRetry(() => import('./pages/hr/EnrollmentRules'));
const OnboardingPdfOutput = lazyWithRetry(() => import('./pages/onboarding/OnboardingPdfOutput'));
const UniformDashboard = lazyWithRetry(() => import('./pages/uniforms/UniformDashboard'));
const CostAnalysis = lazyWithRetry(() => import('./pages/billing/CostAnalysis'));
const InvoiceSummary = lazyWithRetry(() => import('./pages/billing/InvoiceSummary'));
const SiteAttendanceTracker = lazyWithRetry(() => import('./pages/billing/SiteAttendanceTracker'));
const AddSiteAttendanceRecord = lazyWithRetry(() => import('./pages/forms/AddSiteAttendanceRecord'));
const SiteFinanceTracker = lazyWithRetry(() => import('./pages/finance/SiteFinanceTracker'));
const FinanceModule = lazyWithRetry(() => import('./pages/finance/FinanceModule'));
const AddSiteFinanceRecord = lazyWithRetry(() => import('./pages/finance/AddSiteFinanceRecord'));
const FieldStaffTracking = lazyWithRetry(() => import('./pages/hr/FieldStaffTracking'));
const LocationManagement = lazyWithRetry(() => import('./pages/hr/LocationManagement'));
const PreUpload = lazyWithRetry(() => import('./pages/onboarding/PreUpload'));
const MySubmissions = lazyWithRetry(() => import('./pages/onboarding/MySubmissions'));
const MyTasks = lazyWithRetry(() => import('./pages/onboarding/MyTasks'));
const UniformRequests = lazyWithRetry(() => import('./pages/onboarding/UniformRequests'));
const SupportDashboard = lazyWithRetry(() => import('./pages/support/SupportDashboard'));
const TicketDetail = lazyWithRetry(() => import('./pages/support/TicketDetail'));
const Alerts = lazyWithRetry(() => import('./pages/support/Alerts'));
const MyTeam = lazyWithRetry(() => import('./pages/my-team/MyTeamPage'));
const FieldReports = lazyWithRetry(() => import('./pages/my-team/FieldReports'));
const MyTravel = lazyWithRetry(() => import('./pages/attendance/MyTravel'));
const TravelApprovals = lazyWithRetry(() => import('./pages/finance/TravelApprovals'));
const HelpdeskDepartments = lazyWithRetry(() => import('./pages/admin/HelpdeskDepartments'));
const Tasks = lazyWithRetry(() => import('./pages/tasks/TaskManagement'));
const TeamMemberProfile = lazyWithRetry(() => import('./pages/my-team/TeamMemberProfile'));
const ReportingStructure = lazyWithRetry(() => import('./pages/my-team/ReportingStructure'));

// Form Pages
const AddUserPage = lazyWithRetry(() => import('./pages/forms/AddUserPage'));
const AddPolicyPage = lazyWithRetry(() => import('./pages/forms/AddPolicyPage'));
const NewTicketPage = lazyWithRetry(() => import('./pages/forms/NewTicketPage'));
const AddGroupPage = lazyWithRetry(() => import('./pages/forms/AddGroupPage'));
const GrantCompOffPage = lazyWithRetry(() => import('./pages/forms/GrantCompOffPage'));
const AddModulePage = lazyWithRetry(() => import('./pages/forms/AddModulePage'));
const AddRolePage = lazyWithRetry(() => import('./pages/forms/AddRolePage'));
const AddSitePage = lazyWithRetry(() => import('./pages/forms/AddSitePage'));
const QuickAddSitePage = lazyWithRetry(() => import('./pages/forms/QuickAddSitePage'));
const AddTaskPage = lazyWithRetry(() => import('./pages/forms/AddTaskPage'));
const NewUniformRequestPage = lazyWithRetry(() => import('./pages/forms/NewUniformRequestPage'));

// CRM Module
const CrmDashboard = lazyWithRetry(() => import('./pages/crm/CrmDashboard'));
const EmailMarketingDashboard = lazyWithRetry(() => import('./pages/crm/EmailMarketingDashboard'));
const LeadDetail = lazyWithRetry(() => import('./pages/crm/LeadDetail'));
const ChecklistBuilder = lazyWithRetry(() => import('./pages/crm/ChecklistBuilder'));
const SiteSurveyForm = lazyWithRetry(() => import('./pages/crm/SiteSurveyForm'));
const QuotationBuilder = lazyWithRetry(() => import('./pages/crm/QuotationBuilder'));
const BdDailyReport = lazyWithRetry(() => import('./pages/crm/BdDailyReport'));

// Operations Module (Phase 2)
const HelpdeskTickets = lazyWithRetry(() => import('./pages/operations/HelpdeskTickets'));
const MaintenanceScheduler = lazyWithRetry(() => import('./pages/operations/MaintenanceScheduler'));
const ContractManager = lazyWithRetry(() => import('./pages/operations/ContractManager'));
const InventoryManagement = lazyWithRetry(() => import('./pages/operations/InventoryManagement'));
const ResidentOperationsPortal = lazyWithRetry(() => import('./pages/operations/ResidentOperationsPortal'));
const SnagAuditPage = lazyWithRetry(() => import('./pages/operations/SnagAuditPage'));
const SnagReportPage = lazyWithRetry(() => import('./pages/operations/SnagReportPage'));

// Finance Module (Phase 3)
const ProfitabilityDashboard = lazyWithRetry(() => import('./pages/finance/ProfitabilityDashboard'));
const PaymentTracker = lazyWithRetry(() => import('./pages/finance/PaymentTracker'));

// Enterprise Controls (Phase 4)
const ApprovalsInbox = lazyWithRetry(() => import('./pages/enterprise/ApprovalsInbox'));
const AuditTrail = lazyWithRetry(() => import('./pages/enterprise/AuditTrail'));
const LateComersReport = lazyWithRetry(() => import('./pages/reports/LateComersReport'));

// Referral Module
const EmployeeReferralForm = lazyWithRetry(() => import('./pages/referral/EmployeeReferralForm'));
const BusinessReferralForm = lazyWithRetry(() => import('./pages/referral/BusinessReferralForm'));
const ReferralManagement = lazyWithRetry(() => import('./pages/referral/ReferralManagement'));
const HRCallQueue = lazyWithRetry(() => import('./pages/hr/HRCallQueue'));
const CandidateDetailPage = lazyWithRetry(() => import('./pages/hr/CandidateDetailPage'));
const MyReferralsPage = lazyWithRetry(() => import('./pages/referral/MyReferralsPage'));
const TemplateManagerPage = lazyWithRetry(() => import('./pages/hr/TemplateManagerPage'));
const ReportsDashboard = lazyWithRetry(() => import('./pages/hr/ReportsDashboard'));

// Gate Attendance Module
const GateKiosk = lazyWithRetry(() => import('./pages/gate/GateKiosk'));
const KioskProvision = lazyWithRetry(() => import('./pages/gate/KioskProvision'));
const RegisterGateUser = lazyWithRetry(() => import('./pages/gate/RegisterGateUser'));
const GateAttendanceLogs = lazyWithRetry(() => import('./pages/gate/GateAttendanceLogs'));
const CommunityGateKiosk = lazyWithRetry(() => import('./pages/gate/CommunityGateKiosk'));
const ResidentGatePassView = lazyWithRetry(() => import('./components/gate/ResidentGatePassView'));
const SocietyGateAdminDashboard = lazyWithRetry(() => import('./pages/gate/SocietyGateAdminDashboard'));

// Onboarding Form Steps
const PersonalDetails = lazyWithRetry(() => import('./pages/onboarding/PersonalDetails'));
const AddressDetails = lazyWithRetry(() => import('./pages/onboarding/AddressDetails'));
const OrganizationDetails = lazyWithRetry(() => import('./pages/onboarding/OrganizationDetails'));
const FamilyDetails = lazyWithRetry(() => import('./pages/onboarding/FamilyDetails'));
const EducationDetails = lazyWithRetry(() => import('./pages/onboarding/EducationDetails'));
const BankDetails = lazyWithRetry(() => import('./pages/onboarding/BankDetails'));
const UanDetails = lazyWithRetry(() => import('./pages/onboarding/UanDetails'));
const EsiDetails = lazyWithRetry(() => import('./pages/onboarding/EsiDetails'));
const GmcDetails = lazyWithRetry(() => import('./pages/onboarding/GmcDetails'));
const UniformDetails = lazyWithRetry(() => import('./pages/onboarding/UniformDetails'));
const Documents = lazyWithRetry(() => import('./pages/onboarding/Documents'));
const Review = lazyWithRetry(() => import('./pages/onboarding/Review'));
const AadhaarScannerPage = lazyWithRetry(() => import('./pages/onboarding/AadhaarScannerPage'));
const DeboardingInitiate = lazyWithRetry(() => import('./pages/onboarding/DeboardingInitiate'));
const PCCDashboard = lazyWithRetry(() => import('./pages/onboarding/PCCDashboard'));

// Public Forms & Digital Twin Passports
const FormsSelection = lazyWithRetry(() => import('./pages/public/FormsSelection'));
const GMCForm = lazyWithRetry(() => import('./pages/public/GMCForm'));
const HTAssetPublicPassport = lazyWithRetry(() => import('./pages/public/HTAssetPublicPassport'));
const CandidateOffer = lazyWithRetry(() => import('./pages/public/CandidateOffer'));
const JobApply = lazyWithRetry(() => import('./pages/public/JobApply'));
const PositionsPage = lazyWithRetry(() => import('./pages/hr/PositionsPage'));
const CandidateOnboarding = lazyWithRetry(() => import('./pages/public/CandidateOnboarding'));

// Image Viewer
const DocumentViewerPage = lazyWithRetry(() => import('./pages/DocumentViewerPage'));

// Paradigm Assist AI Knowledge Pages
const ParadigmAssistPage = lazyWithRetry(() => import('./pages/assist/ParadigmAssistPage'));
const ParadigmAssistAdminPage = lazyWithRetry(() => import('./pages/admin/ParadigmAssistAdminPage'));
const WhatsAppHelpdeskAdminPage = lazyWithRetry(() => import('./pages/admin/WhatsAppHelpdeskAdminPage'));
const EmergencyHubPage = lazyWithRetry(() => import('./pages/assist/EmergencyHubPage'));
const WeatherBroadcastPage = lazyWithRetry(() => import('./pages/weather/WeatherBroadcastPage'));
const DutyRosterPage = lazyWithRetry(() => import('./pages/assist/DutyRosterPage'));
const AssistFaqPage = lazyWithRetry(() => import('./pages/assist/AssistFaqPage'));

// Onboarding Review Route Redirector (supports direct links from notifications/emails)
const OnboardingReviewRedirect: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/onboarding/add/review?id=${id}`} replace />;
};

// Components
import ProtectedRoute from './components/auth/ProtectedRoute';
import LateArrivalGate from './components/attendance/LateArrivalGate';
import ReportingManagerRoute from './components/auth/ReportingManagerRoute';
import ScrollToTop from './components/ScrollToTop';
import { App as CapacitorApp } from '@capacitor/app';
import { VoipDialer } from './components/hr/VoipDialer';

// Theme Manager
const ThemeManager: React.FC = () => {
  const { _setThemeInternal } = useThemeStore();
  const { isMobile } = useDevice();
  const location = useLocation();
  
  useEffect(() => {
    const body = document.body;
    const html = document.documentElement;
    
    // Automatically apply Dark Bottle Green theme for Android / iOS / Mobile devices
    const isMobileDevice = isMobile || Capacitor.isNativePlatform() || (typeof window !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
    
    // Desktop Web Mode: Strictly enforce clean Light Mode across all ERP pages outside /assist
    if (!isMobileDevice) {
      if (location.pathname !== '/assist') {
        _setThemeInternal('light');
        body.classList.remove('pro-dark-theme');
        html.classList.remove('dark');
        return;
      }
    }

    const newTheme = isMobileDevice ? 'dark' : 'light';

    _setThemeInternal(newTheme as 'light' | 'dark');

    if (newTheme === 'dark') {
      body.classList.add('pro-dark-theme');
      html.classList.add('dark');
    } else {
      body.classList.remove('pro-dark-theme');
      html.classList.remove('dark');
    }
  }, [isMobile, _setThemeInternal, location.pathname]);

  return null;
};

// Global Error Boundary to prevent white screen
class GlobalErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean, error: any }> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: any) {
    return { hasError: true, error };
  }

  componentDidCatch(error: any, errorInfo: any) {
    console.error('[GlobalErrorBoundary] Caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      const errorMsg = this.state.error?.message || 'Unknown Error';
      const isPostgrestError = this.state.error?.code?.startsWith('PGRST') || this.state.error?.status === 400 || this.state.error?.status === 406;

      return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 p-6 text-center">
          <div className="bg-white p-8 rounded-2xl shadow-xl border border-red-100 max-w-md w-full">
            <div className="bg-red-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-6">
              <AlertTriangle className="h-8 w-8 text-red-600" />
            </div>
            <h2 className="text-2xl font-bold text-gray-900 mb-2">Something went wrong</h2>
            <p className="text-gray-600 mb-4 text-sm">
              The application encountered an unexpected error. This often happens if your session has expired or there is a database mismatch.
            </p>
            
            <div className="mb-8 p-3 bg-gray-50 rounded-lg border border-gray-100 text-left">
               <p className="text-[11px] uppercase font-bold text-gray-500 mb-1">Error Details</p>
               <p className="text-xs font-mono text-gray-600 break-words">{errorMsg}</p>
               {isPostgrestError && <p className="text-[11px] text-emerald-600 mt-2 font-medium">Tip: Try clearing your session using the button below.</p>}
            </div>

            <div className="flex flex-col gap-3">
              <button 
                onClick={() => window.location.reload()}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-3 rounded-xl transition-colors shadow-lg shadow-emerald-600/20"
              >
                Reload Application
              </button>
              <button 
                onClick={async () => {
                   console.log('[GlobalErrorBoundary] Performing Hard Reset...');
                   localStorage.clear();
                   sessionStorage.clear();
                   await Preferences.clear();
                   window.location.href = '/auth/login';
                }}
                className="w-full bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 font-bold py-3 rounded-xl transition-colors"
              >
                Reset Session & Logout
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// Helper: keys & ignored routes for last-path storage
// We persist the last visited path in localStorage so it survives
// across browser reloads and tab closures.  This enables the app to
// return the user to the same page after a refresh or PWA relaunch.
const LAST_PATH_KEY = 'app:lastPath';
/** Optional permission setup: date ("Mon Dec 15 2026") on which the user chose "Skip for now". */
const PERMISSION_SETUP_SKIP_KEY = 'app:permissionSetupSkippedOn';
const IGNORED_PATH_PREFIXES = ['/auth', '/splash', '/pending-approval', '/forbidden', '/blocked-access', '/referral/employee', '/referral/business'];

const shouldStorePath = (path: string) => {
  // ignore auth pages, splash, pending, forbidden or catch-all redirects
  // Also ignore the root path '/' to prevent getting stuck on the redirector
  if (path === '/' || path === '/#' || path === '/index.html') return false;
  return !IGNORED_PATH_PREFIXES.some(prefix => path.startsWith(prefix));
};

/**
 * Safe wrapper around localStorage.setItem for the last-path key.
 * On QuotaExceededError it evicts stale app:* keys and retries once
 * rather than crashing the React tree with an unhandled exception.
 */
const safeSetLastPath = (path: string) => {
  try {
    localStorage.setItem(LAST_PATH_KEY, path);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'QuotaExceededError') {
      // Evict all app:* prefixed keys to free space, then retry
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('app:') && k !== LAST_PATH_KEY) keysToRemove.push(k);
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
      try {
        localStorage.setItem(LAST_PATH_KEY, path);
      } catch {
        // Storage completely full — skip silently, non-critical
        console.warn('[App] localStorage quota exceeded — skipping lastPath save.');
      }
    }
  }
};

/**
 * Proactive localStorage health check — runs ONCE at module load.
 * Clears stale Supabase auth cache and large app:* blobs when usage exceeds
 * 80% of the ~5 MB quota, preventing QuotaExceededError mid-session.
 */
(() => {
  try {
    let totalBytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) totalBytes += k.length + (localStorage.getItem(k)?.length ?? 0);
    }
    // ~5 MB quota → 5 * 1024 * 1024 / 2 chars = 2621440 chars (UTF-16)
    const QUOTA_CHARS = 2621440;
    if (totalBytes > QUOTA_CHARS * 0.75) {
      console.warn('[App] localStorage near quota (' + Math.round(totalBytes / 1024) + ' KB) — evicting stale keys.');
      // CRITICAL: NEVER evict auth credentials, session tokens, or secure storage salts!
      const isAuthKey = (key: string) => 
        key.startsWith('sb-') || 
        key.startsWith('supabase.auth.') || 
        key.includes('-auth-token') ||
        key.startsWith('_sec_') ||
        key === '_app_enc_salt_';
      const evictPrefixes = ['app:cache', 'paradigm_cache_', 'paradigm_ppm_', 'paradigm_ht_', 'ht_custom_', 'local_route_points_'];
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && !isAuthKey(k) && evictPrefixes.some(p => k.startsWith(p)) && k !== LAST_PATH_KEY) {
          toRemove.push(k);
        }
      }
      toRemove.forEach(k => {
        try {
          localStorage.removeItem(k);
        } catch (_err) {
          // Ignore removal errors
        }
      });
      console.warn('[App] Evicted ' + toRemove.length + ' stale localStorage keys (auth tokens preserved).');
    }
  } catch {
    // Non-critical — storage may already be locked
  }
})();

const DefaultRouteRedirector: React.FC = () => {
  const user = useAuthStore(state => state.user);
  const permissions = usePermissionsStore(state => state.permissions);

  const userPermissions = useMemo(() => {
    if (!user) return [];
    const roleKey = user.role || (user as any).roleId || 'client_panel';
    const rolePerms = permissions[roleKey] || permissions['client_panel'] || permissions['client'] || [];
    const directPerms = (user as any).permissions || [];
    return Array.from(new Set([...rolePerms, ...directPerms]));
  }, [user, permissions]);

  if (!user) return <Navigate to="/auth/login" replace />;

  // Client roles explicitly route to client dashboards
  const isClientRole = user.role === 'client' || user.role === 'client_panel' || (user as any).roleId === 'client';
  if (isClientRole) {
    if (userPermissions.includes('view_site_attendance')) {
      return <Navigate to="/client/site-attendance" replace />;
    }
    if (userPermissions.includes('view_client_dashboard')) {
      return <Navigate to="/client/dashboard" replace />;
    }
  }

  // Admin, Operations, Reporting Managers, HR route to core operations & management dashboards first
  if (userPermissions.includes('view_operations_dashboard')) {
    return <Navigate to="/operations/dashboard" replace />;
  }
  if (userPermissions.includes('view_management_dashboard')) {
    return <Navigate to="/management/dashboard" replace />;
  }
  if (userPermissions.includes('view_site_dashboard')) {
    return <Navigate to="/site/dashboard" replace />;
  }
  if (userPermissions.includes('view_all_submissions')) {
    return <Navigate to="/verification/dashboard" replace />;
  }
  if (userPermissions.includes('view_profile')) {
    return <Navigate to="/profile" replace />;
  }
  if (userPermissions.includes('view_site_attendance')) {
    return <Navigate to="/client/site-attendance" replace />;
  }

  // Fallback to first available authorized link from allNavLinks
  const firstNav = allNavLinks.find(link => userPermissions.includes(link.permission));
  if (firstNav) {
    return <Navigate to={firstNav.to} replace />;
  }

  return <Navigate to="/profile" replace />;
};

// This wrapper component protects all main application routes
const MainLayoutWrapper: React.FC = () => {
  const user = useAuthStore(state => state.user);
  const isInitialized = useAuthStore(state => state.isInitialized);
  const location = useLocation();
  // IMPORTANT: All hooks must be called before any conditional returns
  const { isMobile } = useDevice();

  if (!isInitialized) {
    // Show branded loading screen instead of null so the screen is never blank white
    return <LoadingScreen message="Initializing session..." fullScreen={true} />;
  }

  const isPublicReferralPath = location.pathname.startsWith('/referral/employee') || location.pathname.startsWith('/referral/business');

  if (!user && !isPublicReferralPath) {
    // Not logged in and not a public path, redirect to login
    // Store the current path before redirecting if it should be remembered.
    if (shouldStorePath(location.pathname + location.search)) {
      safeSetLastPath(location.pathname + location.search);
    }
    return <Navigate to="/auth/login" replace />;
  }
  if (user && user.role === 'unverified') {
    // Logged in but not approved, redirect to pending page
    return <Navigate to="/pending-approval" replace />;
  }

  // Handle Salary Hold / Strike 3 Block
  // If user is on salary hold, they must provide reasoning and agree to terms.
  // We allow them to access the profile page specifically if they've acknowledged (which we check via reason).
  if (user && user.salaryHold) {
    const isAllowedPath = location.pathname === '/blocked-access' || 
                          location.pathname === '/profile' || 
                          location.pathname === '/auth/logout';
                          
    if (!isAllowedPath) {
      // Check if they've already acknowledged/provided reasons (this is a simple heuristic)
      // If the reason starts with 'Acknowledged', they might be in the 'Profile Access' state.
      const hasAcknowledged = user.salaryHoldReason?.startsWith('Acknowledged');
      
      if (!hasAcknowledged || location.pathname !== '/profile') {
         return <Navigate to="/blocked-access" replace />;
      }
    }
  }

  // User is authenticated and verified, show the main layout and its nested routes
  // Use MobileLayout for mobile devices, MainLayout for desktop

  const isHrmsRoute = location.pathname.startsWith('/hrm');

  return (
    <>
      {isMobile ? <MobileLayout /> : <MainLayout />}
      {user && <LateArrivalGate />}
      {user && ['hr_recruitment', 'developer', 'admin', 'super_admin'].includes(user.role) && isHrmsRoute && <VoipDialer />}
    </>
  );
};

const App: React.FC = () => {
  // Private files (onboarding-documents) load through /api/view-file?ft=<token>.
  // Keep the signed-in user's file access token in step with the session, and re-render
  // the tree when it arrives or rotates so every screen rebuilds its image/file URLs.
  useEffect(() => initFileAccessTokenAuthSync(), []);
  useFileAccessTokenVersion();

  const isImpersonating = useImpersonationStore(s => s.isImpersonating);
  const user = useAuthStore(state => state.user);
  const isInitialized = useAuthStore(state => state.isInitialized);
  const setUser = useAuthStore(state => state.setUser);
  const setInitialized = useAuthStore(state => state.setInitialized);
  const resetAttendance = useAuthStore(state => state.resetAttendance);
  const setLoading = useAuthStore(state => state.setLoading);
  const isLoginAnimationPending = useAuthStore(state => state.isLoginAnimationPending);
  const { init: initEnrollmentRules } = useEnrollmentRulesStore();
  const { initRoles } = usePermissionsStore();
  const { initSettings } = useSettingsStore();

  const navigate = useNavigate();
  const location = useLocation();
  const { setDeferredPrompt } = usePWAStore();
  const { isUpdateRequired, updateInfo } = useAppUpdate();
  const [updateDismissed, setUpdateDismissed] = useState(false);
  // useNetworkStatus() removed — was creating a duplicate un-debounced listener
  const [permissionsComplete, setPermissionsComplete] = useState(false);

  // ── Optional permission setup (app and web) ──
  // After sign-in, staff with permissions still to allow see a short, skippable setup screen.
  // It never blocks: "Skip for now" hides it for the rest of the day, and every feature asks
  // for what it needs when it is used (ensurePermission). Never on public pages (candidates,
  // referral links, kiosks) and not for unverified accounts.
  const [permissionSetup, setPermissionSetup] = useState<'idle' | 'show' | 'done'>('idle');
  const isPermissionSetupPath = !/^\/(auth|public|referral|gate|community-gate|resident)(\/|$)/.test(location.pathname);
  useEffect(() => { setPermissionSetup('idle'); }, [user?.id]);
  useEffect(() => {
    if (permissionSetup !== 'idle') return;
    if (!isInitialized || !permissionsComplete || !user || user.role === 'unverified' || !isPermissionSetupPath) return;
    if (localStorage.getItem(PERMISSION_SETUP_SKIP_KEY) === new Date().toDateString()) { setPermissionSetup('done'); return; }
    let cancelled = false;
    permissionsNeedingSetup()
      .then((pending) => { if (!cancelled) setPermissionSetup(pending.length ? 'show' : 'done'); })
      .catch(() => { if (!cancelled) setPermissionSetup('done'); });
    return () => { cancelled = true; };
  }, [isInitialized, permissionsComplete, user, isPermissionSetupPath, permissionSetup]);

  const [isAppOutdated, setIsAppOutdated] = useState(false);
  const [showExitWarning, setShowExitWarning] = useState(false);
  const { triggerAlert: triggerBreakAlert } = useBreakAlertStore();

  const [isCheckingKiosk, setIsCheckingKiosk] = useState(true);
  const [showProvision, setShowProvision] = useState(false);
  const { isKioskMode, setKioskMode: updateKioskMode, setDeviceId, isKioskSkipped, setKioskSkipped } = useGateStore();
  const setIsOffline = useAuthStore(state => state.setIsOffline);
  const isOffline = useAuthStore(state => state.isOffline);

  // Track when the app went to background so we can detect long gaps on resume
  const backgroundedAtRef = React.useRef<number | null>(null);

  // ── IMPERSONATION SESSION PERSISTENCE SYNC ────────────────────────────────
  // Enforce target user in authStore on initial mount if an active impersonation session exists in localStorage
  useEffect(() => {
    try {
      const rawSession = localStorage.getItem('paradigm_impersonation_session');
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed?.isImpersonating && parsed?.targetUser) {
          const current = useAuthStore.getState().user;
          if (!current || current.id !== parsed.targetUser.id) {
            console.log(`[Impersonation] Restoring target user ${parsed.targetUser.name} on page refresh.`);
            useAuthStore.getState().setUser(parsed.targetUser);
          }
        }
      }
    } catch (e) {
      console.warn('[Impersonation] Error syncing stored session on mount:', e);
    }
  }, []);
 
  // Request persistent storage quota if available on mobile / desktop browsers
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(granted => {
        if (granted) {
          console.log('[Storage] Persistent IndexedDB storage quota granted.');
        }
      }).catch(e => {
        console.debug('[Storage] Storage persist request skipped:', e);
      });
    }
  }, []);

  // ── Network Status Tracking ────────────────────────────────────────────────
  useEffect(() => {
    // Separate timers for offline and online transitions to prevent mutual cancellation
    let offlineTimer: ReturnType<typeof setTimeout> | null = null;
    let onlineTimer: ReturnType<typeof setTimeout> | null = null;
    // Cooldown: minimum time between online↔offline state transitions to prevent flicker
    let lastStateChangeTime = 0;
    const STATE_CHANGE_COOLDOWN = 3000; // 3s minimum between transitions
    // Mutex: prevent concurrent network verification from racing
    const isVerifying = false;

    const clearOfflineTimer = () => {
      if (offlineTimer) { clearTimeout(offlineTimer); offlineTimer = null; }
    };
    const clearOnlineTimer = () => {
      if (onlineTimer) { clearTimeout(onlineTimer); onlineTimer = null; }
    };
    const clearTimers = () => {
      clearOfflineTimer();
      clearOnlineTimer();
    };

    const setStableOffline = (offline: boolean, onConfirmedOnline?: () => void | Promise<void>) => {
      const now = Date.now();
      const currentlyOffline = useAuthStore.getState().isOffline;

      // If already in the desired state, skip (no-op prevents redundant re-renders)
      if (offline === currentlyOffline) {
        // Cancel any pending opposite-direction timer since we're stable
        if (offline) clearOnlineTimer(); else clearOfflineTimer();
        return;
      }

      // Enforce cooldown: if we recently changed state, don't flip back too quickly
      if (now - lastStateChangeTime < STATE_CHANGE_COOLDOWN) {
        console.log(`[Network] Ignoring rapid ${offline ? 'offline' : 'online'} transition (cooldown active)`);
        return;
      }

      if (offline) {
        // Cancel any pending online restoration — we're going offline
        clearOnlineTimer();
        // Only start a new offline timer if one isn't already pending
        if (!offlineTimer) {
          console.log('[FLICKER_DEBUG] Starting offlineTimer (2500ms)');
          offlineTimer = setTimeout(() => {
            offlineTimer = null;
            lastStateChangeTime = Date.now();
            console.log('[FLICKER_DEBUG] Calling setIsOffline(true) from timer');
            setIsOffline(true);
            console.log('[Network] State → OFFLINE (debounced)');
          }, 2500); // 2.5s debounce before marking offline
        } else {
          console.log('[FLICKER_DEBUG] offlineTimer already running, ignoring');
        }
      } else {
        // Cancel any pending offline timer — connection seems restored
        clearOfflineTimer();
        // Only start a new online timer if one isn't already pending
        if (!onlineTimer) {
          console.log('[FLICKER_DEBUG] Starting onlineTimer (1500ms)');
          onlineTimer = setTimeout(() => {
            onlineTimer = null;
            lastStateChangeTime = Date.now();
            console.log('[FLICKER_DEBUG] Unfreezing UI: setIsOffline(false)');
            setIsOffline(false);
            console.log('[Network] State → ONLINE (debounced)');
            // Run data sync asynchronously in background without blocking UI
            if (onConfirmedOnline) {
              Promise.resolve(onConfirmedOnline()).catch(syncErr => {
                console.warn('[Network] Background sync warning:', syncErr);
              });
            }
          }, 1500); // 1.5s debounce before restoring online
        } else {
          console.log('[FLICKER_DEBUG] onlineTimer already running, ignoring');
        }
      }
    };

    const syncData = async () => {
      try {
        await withTimeout((async () => {
          const [{ settings: rawSyncSettings, roles, holidays }, recurringHolidays] = await Promise.all([
            apiService.getInitialAppData(),
            apiService.getRecurringHolidays(),
          ]);
          const settings = rawSyncSettings || {};
          if (settings.enrollmentRules) initEnrollmentRules(settings.enrollmentRules);
          if (roles) initRoles(roles);
          if (settings.attendanceSettings && holidays) {
            initSettings({
              holidays: holidays,
              attendanceSettings: settings.attendanceSettings,
              recurringHolidays: recurringHolidays || [],
              apiSettings: settings.apiSettings,
              addressSettings: settings.addressSettings,
              geminiApiSettings: settings.geminiApiSettings,
              kycApiSettings: settings.kycApiSettings,
              esignApiSettings: settings.esignApiSettings,
              offlineOcrSettings: settings.offlineOcrSettings,
              perfiosApiSettings: settings.perfiosApiSettings,
              otpSettings: settings.otpSettings,
              siteManagementSettings: settings.siteManagementSettings,
              notificationSettings: settings.notificationSettings,
              voipSettings: settings.voipSettings,
            });
          }
          await useAuthStore.getState().checkAttendanceStatus(true);
          // Drain offline outbox queue to sync any pending snags / audits to Supabase
          await syncEngine.drain().catch((err) => console.warn('[Network] Outbox sync drain warning:', err));
        })(), 8000, 'SyncData timeout');
        console.log('[Network] Successfully synced all app details after reconnecting.');
      } catch (err) {
        console.warn('[Network] Sync data warning after reconnecting:', err);
      }
    };

    if (Capacitor.isNativePlatform()) {
      // Native Android/iOS: use Capacitor Network plugin + active ping hysteresis
      const verifyInternetAndSetState = (connectedStatus: boolean) => {
        console.log(`[Network] Native network status verified: connected=${connectedStatus}`);
        if (connectedStatus) {
          // Hardware connected — we have network access (Wi-Fi or Cellular)
          // Fail-open: trust Android's native connection and dismiss any offline overlay
          setStableOffline(false, () => { syncData(); });
        } else {
          // Hardware disconnected (Airplane mode or no network link)
          setStableOffline(true);
        }
      };

      const initNetwork = async () => {
        try {
          const status = await Network.getStatus();
          console.log(`[Network] initNetwork status: connected=${status.connected}, type=${status.connectionType}`);
          if (!status.connected) {
            setIsOffline(true);
            lastStateChangeTime = Date.now();
          } else {
            // Connected on Wi-Fi or Cellular — immediately allow access without synthetic ping blocks
            setIsOffline(false);
            lastStateChangeTime = Date.now();
          }
        } catch (err) {
          console.warn('[Network] initNetwork error, failing open:', err);
          setIsOffline(false);
        }
      };
      initNetwork();

      // Listen to Android native connectivity changes (instant, zero polling, zero battery drain)
      let networkChangeDebounce: ReturnType<typeof setTimeout> | null = null;
      const networkListener = Network.addListener('networkStatusChange', status => {
        console.log(`[Network] Native status changed: connected=${status.connected}, type=${status.connectionType}`);
        if (networkChangeDebounce) clearTimeout(networkChangeDebounce);
        networkChangeDebounce = setTimeout(() => {
          networkChangeDebounce = null;
          verifyInternetAndSetState(status.connected);
        }, 500);
      });

      // Handle app resume & background transitions
      const appStateListener = CapacitorApp.addListener('appStateChange', async ({ isActive }) => {
        console.log(`[AppState] appStateChange isActive: ${isActive}`);
        if (!isActive) {
          // Record when we went to background
          backgroundedAtRef.current = Date.now();
        } else {
          const bgDurationMs = backgroundedAtRef.current ? Date.now() - backgroundedAtRef.current : 0;
          const bgMinutes = Math.round(bgDurationMs / 60000);
          const isLongBackground = bgDurationMs > 10 * 60 * 1000; // 10+ minutes
          console.log(`[AppState] App returned to foreground after ${bgMinutes}m. Long gap: ${isLongBackground}`);
          backgroundedAtRef.current = null;

          // ── STEP 1: If long background, force Supabase session refresh FIRST ────
          // After 6+ hours, Android Doze kills the Supabase internal token refresh
          // timer. All subsequent API calls would fail with 401 silently.
          // We do a SINGLE controlled refresh here BEFORE any other API calls start.
          if (isLongBackground) {
            console.log('[AppState] Long background detected — refreshing Supabase session...');
            try {
              const { data: sessionData } = await supabase.auth.getSession();
              if (sessionData?.session) {
                // Session still valid (or auto-refreshed). All good.
                console.log('[AppState] ✅ Session valid after resume.');
              } else {
                // No valid session — try refresh from stored token
                const { secureGet: _secureGet } = await import('./utils/secureStorage');
                const storedToken = await _secureGet('supabase.auth.rememberMe');
                if (storedToken) {
                  const { data: refreshData, error: refreshErr } = await supabase.auth.refreshSession({ refresh_token: storedToken });
                  if (refreshErr) {
                    console.warn('[AppState] Session refresh failed on resume:', refreshErr.message);
                  } else if (refreshData?.session) {
                    console.log('[AppState] ✅ Session refreshed successfully on resume.');
                  }
                }
              }
            } catch (sessionErr) {
              console.warn('[AppState] Session check on resume failed:', sessionErr);
            }

            // ── STEP 2: Reconnect dead Supabase WebSocket (zombie channels) ─────────
            console.log('[AppState] Reconnecting Supabase realtime (clearing zombie sockets)...');
            reconnectSupabaseRealtime();

            // ── STEP 3: Re-subscribe to attendance channels (they died in background) ─
            // Wait 200ms for realtime to reconnect, then re-subscribe
            setTimeout(() => {
              try {
                const authState = useAuthStore.getState();
                if (authState.user) {
                  console.log('[AppState] Re-subscribing attendance channels after long background...');
                  const unsubscribeFn = authState.subscribeToAttendance();
                  // Store the unsubscribe so we don't leak channels
                  // (previous cleanup registered in the user effect handles this)
                }
              } catch (e) {
                console.warn('[AppState] Re-subscribe error:', e);
              }
            }, 300);
          }

          // ── STEP 4: Drain queued offline items to Supabase ──────────────────────
          try {
            const { offlineSyncEngine } = await import('./services/offlineSyncEngine');
            offlineSyncEngine.drainQueue().catch(err => console.warn('[AppState] Offline queue drain err:', err));
          } catch (e) {
            console.warn('[AppState] offlineSyncEngine import error:', e);
          }

          // ── STEP 5: Refresh active attendance session and sync live steps ────────
          // Small delay to let session refresh settle before making API calls
          const apiDelay = isLongBackground ? 400 : 0;
          setTimeout(async () => {
            const authState = useAuthStore.getState();
            if (authState.user) {
              authState.checkAttendanceStatus(true).catch(err => console.warn('[AppState] checkAttendanceStatus err:', err));
              authState.syncRouteTracking().catch(err => console.warn('[AppState] syncRouteTracking err:', err));
              if (authState.isCheckedIn || authState.isFieldCheckedIn || authState.isSiteOtCheckedIn) {
                import('./services/stepCounterService').then(async ({ stepCounterService }) => {
                  const steps = await stepCounterService.getStepCountFromNative();
                  if (steps > 0) {
                    authState.setLiveSteps(steps);
                    authState.syncLiveSteps(steps);
                  }
                }).catch(() => {});
              }
            }
          }, apiDelay);

          // ── STEP 6: Dispatch global resume event so open views refresh immediately
          window.dispatchEvent(new CustomEvent('app-resumed-refresh', { detail: { timestamp: Date.now(), bgMinutes } }));

          // Verify network status on resume
          Network.getStatus().then(status => verifyInternetAndSetState(status.connected));
        }
      });

      // Browser visibility change for PWA and Web View lifecycle
      const handleVisibilityChange = async () => {
        if (document.visibilityState === 'visible') {
          const bgDurationMs = backgroundedAtRef.current ? Date.now() - backgroundedAtRef.current : 0;
          const isLongBackground = bgDurationMs > 10 * 60 * 1000;
          console.log(`[Visibility] App returned to visible. Long gap: ${isLongBackground}`);
          backgroundedAtRef.current = null;

          if (isLongBackground) {
            // Force session refresh after a long gap to prevent stale-token API failures
            try {
              await supabase.auth.getSession();
            } catch (_e) {
              /* non-fatal session refresh error */
            }
            reconnectSupabaseRealtime();
          }

          try {
            const { offlineSyncEngine } = await import('./services/offlineSyncEngine');
            offlineSyncEngine.drainQueue().catch(() => {});
          } catch {
            /* offline drain queue optional */
          }

          const authState = useAuthStore.getState();
          if (authState.user) {
            authState.checkAttendanceStatus(true).catch(() => {});
            authState.syncRouteTracking().catch(() => {});
          }
          window.dispatchEvent(new CustomEvent('app-resumed-refresh', { detail: { timestamp: Date.now() } }));
        } else {
          // Going to background — record timestamp
          backgroundedAtRef.current = Date.now();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      return () => {
        console.log('[FLICKER_DEBUG] Network useEffect UNMOUNTING, clearing timers');
        clearTimers();
        if (networkChangeDebounce) clearTimeout(networkChangeDebounce);
        networkListener.then(h => h.remove());
        appStateListener.then(h => h.remove());
      };
    } else {
      // Web browser: active connectivity check
      // Uses navigator.onLine fast-path + robust threshold to prevent false offline screens
      const isLocalHost = 
        typeof window !== 'undefined' && 
        (window.location.hostname === 'localhost' || 
         window.location.hostname === '127.0.0.1' || 
         window.location.hostname.startsWith('192.168.') ||
         window.location.hostname.endsWith('.local'));

      const PING_INTERVAL_ONLINE = isLocalHost ? 30000 : 20000;
      const PING_INTERVAL_OFFLINE = 5000;
      const CONSECUTIVE_FAILURES_THRESHOLD = isLocalHost ? 8 : 4;

      let pingTimer: ReturnType<typeof setTimeout> | null = null;
      let wasOffline = false;
      let consecutivePingFailures = 0;

      const checkConnectivity = async () => {
        // Fast-path: browser reports no physical network adapter connection
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          consecutivePingFailures = CONSECUTIVE_FAILURES_THRESHOLD;
          wasOffline = true;
          setStableOffline(true);
          console.log('[Network] navigator.onLine=false — marking offline immediately.');
          pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_OFFLINE);
          return;
        }

        // On localhost/dev, as long as the browser has a network connection, fail open
        if (isLocalHost) {
          consecutivePingFailures = 0;
          clearOfflineTimer();
          if (wasOffline) {
            wasOffline = false;
            setStableOffline(false, () => { syncData(); });
          } else {
            setStableOffline(false);
          }
          pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_ONLINE);
          return;
        }

        // Production web: test connectivity using a CORS-safe no-cors fetch
        try {
          const testUrl = window.location.origin ? `${window.location.origin}/version.json` : 'https://www.google.com/generate_204';
          await fetch(`${testUrl}?_=${Date.now()}`, {
            method: 'GET',
            mode: 'no-cors',
            cache: 'no-store',
            signal: AbortSignal.timeout(6000),
          });

          // Successfully reached network — reset failure counter
          consecutivePingFailures = 0;
          clearOfflineTimer();
          if (wasOffline) {
            wasOffline = false;
            setStableOffline(false, () => {
              syncData();
            });
          } else {
            setStableOffline(false);
          }
          pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_ONLINE);
        } catch (err) {
          const isTimeout = err instanceof Error && err.name === 'AbortError';
          // Timeout counts as half a failure — server may just be temporarily slow
          consecutivePingFailures += isTimeout ? 0.5 : 1;

          if (consecutivePingFailures >= CONSECUTIVE_FAILURES_THRESHOLD) {
            wasOffline = true;
            setStableOffline(true);
            console.log(`[Network] Connectivity check failed ${consecutivePingFailures}x — marking offline.`);
          } else {
            console.log(`[Network] Connectivity check retry (${consecutivePingFailures}/${CONSECUTIVE_FAILURES_THRESHOLD})`);
          }
          pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_OFFLINE);
        }
      };

      // Browser offline event: fast-path trigger
      const handleOffline = () => {
        consecutivePingFailures = CONSECUTIVE_FAILURES_THRESHOLD;
        wasOffline = true;
        setStableOffline(true);
        if (pingTimer) clearTimeout(pingTimer);
        pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_OFFLINE);
      };

      // Browser online event: fast-path recovery
      const handleOnline = () => {
        consecutivePingFailures = 0;
        wasOffline = false;
        clearOfflineTimer();
        setStableOffline(false, () => { syncData(); });
        if (pingTimer) clearTimeout(pingTimer);
        pingTimer = setTimeout(checkConnectivity, PING_INTERVAL_ONLINE);
      };

      window.addEventListener('offline', handleOffline);
      window.addEventListener('online', handleOnline);

      // Start the first ping immediately
      checkConnectivity();

      return () => {
        if (offlineTimer) clearTimeout(offlineTimer);
        if (pingTimer) clearTimeout(pingTimer);
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('online', handleOnline);
      };
    }
  }, [setIsOffline, initEnrollmentRules, initRoles, initSettings]);

  // ── Sync Supabase Session to Cookie for /api/view-file proxy ──────────────
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (session) {
        // Set cookie so <img> tags can send the auth token to our Vercel /api/view-file proxy
        // The backend /api/view-file.ts expects either an array or an object with an access_token property
        document.cookie = `sb-access-auth-token=${encodeURIComponent(JSON.stringify({ access_token: session.access_token }))}; path=/; max-age=3600; SameSite=Lax; Secure`;
      } else {
        document.cookie = 'sb-access-auth-token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax; Secure';
      }
    });
    return () => {
      subscription.unsubscribe();
    };
  }, []);

  // ── Kiosk Mode Initialization ──────────────────────────────────────────────
  useEffect(() => {
    const checkKiosk = async () => {
      try {
        if (!Capacitor.isNativePlatform() || isKioskSkipped) {
          setIsCheckingKiosk(false);
          setShowProvision(false);
          return;
        }

        const { active } = await KioskPlugin.isKioskActive();
        updateKioskMode(active);

        if (active) {
          setIsCheckingKiosk(false);
          return;
        }

        const { deviceId } = await KioskPlugin.getDeviceId();
        setDeviceId(deviceId);

        // Check if device exists in Supabase
        const { data, error } = await supabase
          .from('kiosk_devices')
          .select('id')
          .eq('device_id', deviceId)
          .maybeSingle();

        if (!error && !data) {
          // Doesn't exist -> Show provisioning
          setShowProvision(true);
        }
      } catch (e) {
        console.warn('[App] Kiosk check failed', e);
      } finally {
        setIsCheckingKiosk(false);
      }
    };
    checkKiosk();
  }, [updateKioskMode, setDeviceId, isKioskSkipped]);

  // ── Listen for web-side break alert timer events ──────────────────────────
  // permissionUtils.ts dispatches 'break-alert-trigger' via setInterval on web.
  // We catch it here and show the BreakAlertModal (with looping alarm sound).
  useEffect(() => {
    const handleBreakAlertTrigger = (e: Event) => {
      const detail = (e as CustomEvent).detail as { elapsedMinutes: number };
      console.log('[App] break-alert-trigger received, elapsed:', detail?.elapsedMinutes);
      triggerBreakAlert(detail?.elapsedMinutes ?? 0);
    };
    window.addEventListener('break-alert-trigger', handleBreakAlertTrigger);
    return () => window.removeEventListener('break-alert-trigger', handleBreakAlertTrigger);
  }, [triggerBreakAlert]);

  // Lock screen orientation to portrait on native
  useScreenOrientation();

  // Register break notification action buttons on native boot.
  // Must run on every launch — action types don't persist across app restarts.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    registerBreakNotificationActions().catch(e =>
      console.warn('[App] Failed to register break notification actions:', e)
    );
    // Also ensure channel sound matches user preference
    updateBreakReminderChannelSound().catch(e =>
      console.warn('[App] Failed to update break channel sound:', e)
    );
  }, []);

  // Configure StatusBar on native
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    StatusBar.setStyle({ style: Style.Dark }).catch(e => console.warn('[App] StatusBar setStyle failed:', e));
    StatusBar.setBackgroundColor({ color: '#041b0f' }).catch(e => console.warn('[App] StatusBar setBackgroundColor failed:', e));
  }, []);

  // Handle Android hardware back button
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handler = CapacitorApp.addListener('backButton', ({ canGoBack }) => {
      // An open popup/sheet takes the back press first, like a native dialog.
      if (closeTopDialog()) return;
      if (canGoBack) {
        window.history.back();
      } else {
        const { isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn } = useAuthStore.getState();
        if (isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn) {
          // Show custom themed warning modal instead of plain window.confirm()
          setShowExitWarning(true);
        } else {
          CapacitorApp.minimizeApp();
        }
      }
    });
    return () => { handler.then(h => h.remove()); };
  }, []);

  // Check GPS/Location status when app comes to foreground
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handler = CapacitorApp.addListener('appStateChange', async ({ isActive }) => {
      if (isActive) {
        const { isCheckedIn, isFieldCheckedIn, isSiteOtCheckedIn } = useAuthStore.getState();
        if (isCheckedIn || isFieldCheckedIn || isSiteOtCheckedIn) {
          try {
            // Checked in with location turned off: route data is lost. Say so once a day with a
            // way to fix it (Open settings), not a blocking alert on every resume.
            const { getPermissionStatus, isPermissionFlowActive } = await import('./services/devicePermissions');
            // Not on top of the Quick Setup screen (it has its own Location row) and not when this
            // "resume" is just a system permission dialog closing.
            if (isPermissionFlowActive() || document.querySelector('.permissions-primer-page')) return;
            const remindedKey = 'app:locationOffWhileCheckedInRemindedOn';
            const today = new Date().toDateString();
            if ((await getPermissionStatus('location')) !== 'granted' && localStorage.getItem(remindedKey) !== today) {
              localStorage.setItem(remindedKey, today);
              const { ensurePermission } = await import('./components/permissions/PermissionPrompt');
              await ensurePermission('location', {
                reason: 'You are checked in, but location is turned off for Paradigm, so your route for this shift is not being recorded. Missing route data can affect your attendance and salary records.',
                consequence: 'Your route stays unrecorded until location is allowed.',
              });
            }
          } catch (e) {
            console.warn('[App] Failed to check GPS status on resume', e);
          }
        }
      }
    });
    return () => { handler.then(h => h.remove()); };
  }, []);

  // Deep link handling — push notification taps + native URL opens (universal links)
  useEffect(() => {
    // 1. Handle notification tap deep links (dispatched by pushNotificationService)
    const handlePushDeeplink = (e: Event) => {
      const url = (e as CustomEvent).detail?.url;
      if (url) {
        console.log('[App] Push deep link:', url);
        // If it's a full URL, extract the path. If it's a relative path, use as-is.
        const path = url.startsWith('http') ? new URL(url).pathname : url;
        navigate(path, { replace: true });
      }
    };
    window.addEventListener('push-deeplink', handlePushDeeplink);

    // 2. Handle native app URL opens (universal links)
    let appUrlListener: any;
    if (Capacitor.isNativePlatform()) {
      appUrlListener = CapacitorApp.addListener('appUrlOpen', (data) => {
        console.log('[App] App URL opened:', data.url);
        try {
          const url = new URL(data.url);
          const path = url.pathname + url.search;
          if (path && path !== '/') {
            navigate(path, { replace: true });
          }
        } catch (err) {
          console.warn('[App] Failed to parse deep link URL:', err);
        }
      });
    }

    return () => {
      window.removeEventListener('push-deeplink', handlePushDeeplink);
      if (appUrlListener) appUrlListener.then((h: any) => h.remove());
    };
  }, [navigate]);

  // 3. Handle Silent Tracking Pings (Admin triggered "Find")
  useEffect(() => {
    const handleSilentTrackingPing = async (e: any) => {
      const { user } = useAuthStore.getState();
      if (!user) return;
      
      const requestId = e.detail?.requestId;
      console.log(`[App] Received silent tracking ping (${requestId || 'no-id'}), recording position...`);
      try {
        const { routeTrackingService } = await import('./services/routeTrackingService');
        await routeTrackingService.recordPosition(user.id, requestId);
      } catch (err) {
        console.warn('[App] Failed to handle silent tracking ping:', err);
      }
    };

    // 1. Listen for CustomEvent (from pushNotificationService for foreground messages)
    window.addEventListener('silent-tracking-ping', handleSilentTrackingPing);

    // 2. Listen for Service Worker messages (for background web messages)
    const handleSWMessage = (event: MessageEvent) => {
      console.log('[App] Received message from Service Worker:', event.data?.type, event.data?.data);
      if (event.data && event.data.type === 'SILENT_TRACKING_PING') {
        handleSilentTrackingPing({ detail: event.data.data });
      }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSWMessage);
    }

    return () => {
      window.removeEventListener('silent-tracking-ping', handleSilentTrackingPing);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSWMessage);
      }
    };
  }, []);

  // Handle Local Notification Actions (e.g., Break Reminders)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

        // ── FOREGROUND handler ─────────────────────────────────────────────────────
        // When a break reminder notification fires while the app is OPEN on Android/iOS,
        // intercept it and show the same full-screen BreakAlertModal (with looping alarm)
        // that web users see. Cancel the system tray notification so it doesn't double-show.
        const receivedListener = LocalNotifications.addListener('localNotificationReceived', async (notification) => {
            console.log('[App] Local notification received in foreground:', notification.id, notification.channelId);

            if (notification.channelId === 'break_reminders' || notification.channelId === 'insistent_break_alarms') {
                try {
                    await LocalNotifications.cancel({ notifications: [{ id: notification.id }] });
                } catch (err) {
                    console.debug('Failed to cancel notification', err);
                }
                
                const { breakReminderInterval } = useAuthStore.getState();
                const elapsed: number = (notification as any).extra?.elapsedMinutes ?? breakReminderInterval ?? 5;
                console.log('[App] Triggering break alert modal directly (foreground):', elapsed);
                triggerBreakAlert(elapsed);
            }
        });

        // ── CUSTOM NATIVE ALARM handler ────────────────────────────────────────────
        // Catch actions from the Android BreakAlarmReceiver
        const handleNativeAlarmAction = async (e: any) => {
            const data = e.detail;
            if (!data) return;
            
            console.log('[App] Native alarm action received:', data);
            processBreakAction(data.action, data.elapsedMinutes);
        };

        const processBreakAction = async (actionId: string, elapsed: number) => {
            if (actionId === 'RESUME_WORK') {
                const { toggleCheckInStatus } = useAuthStore.getState();
                const { success } = await toggleCheckInStatus('Resumed work via alarm action', null, 'office', undefined, 'break-out');
                if (success) navigate('/profile', { replace: true });
            } else if (actionId === 'CONTINUE_BREAK' || actionId === 'OPEN_MODAL') {
                const { breakReminderInterval } = useAuthStore.getState();
                const elapsedMins = elapsed || breakReminderInterval || 5;
                console.log('[App] Triggering break alert modal directly:', elapsedMins);
                triggerBreakAlert(elapsedMins);
            }
        };

        window.addEventListener('breakAlarmAction', handleNativeAlarmAction);

        // ── BACKGROUND / ACTION handler (For iOS fallback) ─────────────────────────
        // When user taps an action button on the standard LocalNotification tray (iOS)
        const actionListener = LocalNotifications.addListener('localNotificationActionPerformed', async (action) => {
            console.log('[App] Local notification action:', action);
            if (action.actionId === 'RESUME_WORK') {
                processBreakAction('RESUME_WORK', 0);
            } else if (action.actionId === 'CONTINUE_BREAK') {
                processBreakAction('CONTINUE_BREAK', 0);
            }
        });

        return () => {
            window.removeEventListener('breakAlarmAction', handleNativeAlarmAction);
            receivedListener.then(h => h.remove());
      actionListener.then(h => h.remove());
    };
  }, [navigate]);

  // Initialize offline sync service & Native Social Login
  useEffect(() => {

    
    // Initialize Native Google Sign-In
    if (Capacitor.isNativePlatform()) {
      const webClientId = GOOGLE_CONFIG.clientId;

      if (webClientId && !webClientId.includes('your-web-id')) {
        SocialLogin.initialize({
          google: socialLoginGoogleOptions(Capacitor.getPlatform()),
        }).catch(err => console.warn('SocialLogin failed to initialize:', err));
      } else {
        console.warn('Native Google Sign-In: Web Client ID is missing or using placeholder.');
      }
    }
  }, []);

  // Expose API for testing in dev only
  useEffect(() => {
    if (import.meta.env.DEV) {
      (window as any).api = apiService;
    }
    
    // Notify Capgo that the app has successfully loaded
    CapacitorUpdater.notifyAppReady();
  }, []);

  // Initialize Push Notifications when app is initialized
  useEffect(() => {
    if (!isInitialized || !permissionsComplete) return;

    // GUARD: Only initialize push notifications on native mobile platforms
    // to prevent browser console errors and unnecessary overhead.
    if (!Capacitor.isNativePlatform()) return;

    console.log('[App] Initializing Push Notification Service');
    pushNotificationService.init();
    pushNotificationService.listen();
  }, [isInitialized, permissionsComplete]);


    useEffect(() => {
        const handleBeforeInstallPrompt = (e: any) => {
            // Prevent the mini-infobar from appearing on mobile
            e.preventDefault();
            // Stash the event so it can be triggered later.
            console.log('Capture beforeinstallprompt event');
            setDeferredPrompt(e);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        
        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        };
    }, [setDeferredPrompt]);

    // ── Audio Context Unlock ──────────────────────────────────────────────────
    // Most browsers block audio until the user interacts with the page.
    // This effect ensures we resume the AudioContext on the first click.
    useEffect(() => {
        const unlockAudio = async () => {
            console.log('[App] Attempting to unlock audio context...');
            const AudioContextClass = (window as any).AudioContext || (window as any).webkitAudioContext;
            if (AudioContextClass) {
                const tempCtx = new AudioContextClass();
                if (tempCtx.state === 'suspended') {
                    await tempCtx.resume();
                }
                // Play a silent buffer to fully unlock on some mobile browsers
                const buffer = tempCtx.createBuffer(1, 1, 22050);
                const source = tempCtx.createBufferSource();
                source.buffer = buffer;
                source.connect(tempCtx.destination);
                source.start(0);
                
                console.log('[App] Audio context unlocked state:', tempCtx.state);
            }
            window.removeEventListener('click', unlockAudio);
            window.removeEventListener('touchstart', unlockAudio);
        };

        window.addEventListener('click', unlockAudio, { once: true });
        window.addEventListener('touchstart', unlockAudio, { once: true });
    }, []);

  useEffect(() => {
    if (user && shouldStorePath(location.pathname + location.search)) {
      safeSetLastPath(location.pathname + location.search);
    }
  }, [user, location.pathname, location.search]);

  // Initialize notifications, real-time subscription, and foreground refresh when user is available.
  // IMPORTANT: This is a single consolidated effect to prevent duplicate fetchNotifications() calls.
  useEffect(() => {
    if (!user) return;

    console.log('[App] Initializing Notifications for user:', user.id);
    useNotificationStore.getState().fetchNotifications();
    const unsubscribe = useNotificationStore.getState().subscribeToNotifications();
    const authUnsubscribe = useAuthStore.getState().subscribeToAttendance();
    useAuthStore.getState().fetchGeofencingSettings();

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
      if (typeof authUnsubscribe === 'function') authUnsubscribe();
    };
  }, [user]);
  // Dynamic Title & Favicon based on User Company (South Wall vs Paradigm)
  useEffect(() => {
    const userCompany = user?.societyName || user?.organizationName;
    const isExplicitParadigm = Boolean(userCompany?.toLowerCase().includes('paradigm'));

    let isSouthWall = false;
    if (isExplicitParadigm) {
      isSouthWall = false;
    } else if (userCompany) {
      isSouthWall = userCompany.toLowerCase().includes('south wall') || 
                    userCompany.toLowerCase().includes('southwall');
    } else {
      const lastCompany = useAuthStore.getState().lastCompany;
      isSouthWall = Boolean(
        lastCompany?.toLowerCase().includes('south wall') || 
        lastCompany?.toLowerCase().includes('southwall')
      );
    }

    if (isSouthWall) {
      document.title = 'South Wall Employee Portal';
      const favicons = document.querySelectorAll("link[rel*='icon']");
      favicons.forEach(favicon => {
        (favicon as HTMLLinkElement).href = '/southwall-favicon.png';
      });
    } else {
      document.title = 'Paradigm Employee Onboarding';
      const favicons = document.querySelectorAll("link[rel*='icon']");
      favicons.forEach(favicon => {
        (favicon as HTMLLinkElement).href = '/icons/icon-192x192.png';
      });
    }
  }, [user]);

  // Android Native Badge Sync (Capacitor)
  // We sync the total count (Notifications + Approvals) to the app icon badge.
  const totalUnreadCount = useNotificationStore(state => state.totalUnreadCount);
  useEffect(() => {
    // Sync system badge count when total unread count changes
    if (Capacitor.isNativePlatform() && user) {
      useNotificationStore.getState().updateBadgeCount();
    }
  }, [totalUnreadCount, user]);

  // Initialization & Supabase session management
  useEffect(() => {
    // Flag to prevent state updates after unmount
    let isMounted = true;
    initAuthStateMonitor();

    // Timer to force initialization complete after a grace period.
    // If Supabase is unreachable, we still allow the app to render the login page.
    const fallbackTimeout = setTimeout(() => {
      if (isMounted) {
        console.warn('App initialization took >3s. Unblocking UI rendering.');
        setLoading(false);
        setInitialized(true);
      }
    }, 3000); // 3s fallback threshold for fast rendering

    // Helper: restore user session from offline cache / persisted auth store.
    // On mobile (Android/iOS), user sessions must remain active until explicit logout.
    const restoreFromOfflineCache = async () => {
      try {
        const OFFLINE_USER_KEY = 'paradigm:cachedUser';
        const OFFLINE_TS_KEY = 'paradigm:lastOnlineTimestamp';

        // 1. Check if Zustand already restored the user from CapacitorStorage/Preferences
        const existingZustandUser = useAuthStore.getState().user;
        if (existingZustandUser && existingZustandUser.id) {
          console.log('[App] ✅ User session retained from persisted auth store:', existingZustandUser.name);
          setUser(existingZustandUser);
          return;
        }

        let raw = localStorage.getItem(OFFLINE_USER_KEY);
        if (!raw) {
          try {
            const { value: prefUser } = await Preferences.get({ key: OFFLINE_USER_KEY });
            raw = prefUser;
            if (raw) {
              try { localStorage.setItem(OFFLINE_USER_KEY, raw); } catch {}
            }
          } catch {}
        }
        if (!raw) {
          console.log('[App] No offline user cache found. Requiring login.');
          setUser(null);
          resetAttendance();
          return;
        }

        const cachedUser = JSON.parse(raw);
        if (cachedUser && cachedUser.id) {
          console.log('[App] ✅ Restored user from offline cache:', cachedUser.name);
          setUser(cachedUser);
        } else {
          console.log('[App] Offline cache was empty or malformed. Requiring login.');
          setUser(null);
          resetAttendance();
        }
      } catch (offlineErr) {
        console.error('[App] Failed to restore from offline cache:', offlineErr);
        const existingZustandUser = useAuthStore.getState().user;
        if (existingZustandUser && existingZustandUser.id) {
          setUser(existingZustandUser);
        } else {
          setUser(null);
          resetAttendance();
        }
      }
    };

    const initializeApp = async () => {
      setLoading(true);

      try {
        console.log('[Auth Debug] initializeApp starting...');
        let sessionFromOAuth: Session | null = null;
        const fullHash = window.location.hash || '';
        const fullSearch = window.location.search || '';

        // 1. [Implicit OAuth Callback Handler] Parse access_token & refresh_token from URL hash
        if (fullHash.includes('access_token=') || fullHash.includes('refresh_token=')) {
          console.log('[Auth Debug] 🔑 Detected implicit OAuth callback tokens in hash:', fullHash);
          try {
            const tokenQueryIndex = fullHash.indexOf('access_token=');
            if (tokenQueryIndex !== -1) {
              const rawParams = fullHash.substring(tokenQueryIndex);
              const params = new URLSearchParams(rawParams);
              const accessToken = params.get('access_token');
              const refreshToken = params.get('refresh_token');

              if (accessToken && refreshToken) {
                console.log('[Auth Debug] Setting Supabase session from OAuth tokens...');
                const { data: setSessionData, error: setSessionErr } = await supabase.auth.setSession({
                  access_token: accessToken,
                  refresh_token: refreshToken,
                });
                if (setSessionData?.session) {
                  console.log('[Auth Debug] ✅ Session established successfully via OAuth tokens!', setSessionData.session.user.email);
                  sessionFromOAuth = setSessionData.session;
                  const cleanUrl = window.location.origin + window.location.pathname + '#/profile';
                  window.history.replaceState(null, '', cleanUrl);
                } else if (setSessionErr) {
                  console.warn('[Auth Debug] setSession error from OAuth hash:', setSessionErr.message);
                }
              }
            }
          } catch (oauthParseErr) {
            console.error('[Auth Debug] OAuth hash parsing error:', oauthParseErr);
          }
        }

        // 2. [OAuth PKCE Callback Handler] Fallback: handle ?code=... if present
        if (!sessionFromOAuth && fullSearch.includes('code=')) {
          const urlParams = new URLSearchParams(fullSearch);
          const pkceCode = urlParams.get('code');

          if (pkceCode) {
            console.log('[Auth Debug] 🔑 Detected PKCE authorization code in URL query string:', pkceCode);
            try {
              const { data: exchangeData, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(pkceCode);
              if (exchangeData?.session) {
                console.log('[Auth Debug] ✅ Successfully exchanged OAuth code for session!', exchangeData.session.user.email);
                sessionFromOAuth = exchangeData.session;
                const cleanUrl = window.location.origin + window.location.pathname + '#/profile';
                window.history.replaceState(null, '', cleanUrl);
              } else if (exchangeErr) {
                console.warn('[Auth Debug] exchangeCodeForSession notice:', exchangeErr.message);
              }
            } catch (codeEx: any) {
              console.warn('[Auth Debug] PKCE code exchange exception:', codeEx?.message || codeEx);
            }
          }
        }

        const { data: sessionData, error } = await supabase.auth.getSession();
        let session = sessionFromOAuth || sessionData.session;
        console.log('[Auth Debug] Initial session check complete. Active user:', session?.user?.email || 'None');
        if (error) {
          console.error('Error fetching initial session:', error.message);
        }

        // 1. Check for long-term session / credentials if no session is found
        if (!session) {
          const hydrated = await ensureSupabaseAuthSession();
          if (hydrated) {
            session = hydrated;
            console.log('[App] ✅ Supabase session successfully hydrated from persistent store.');
          }
        }

        // 2. Process the final session state
        if (session) {
          try {
            const appUser = await authService.getAppUserProfile(session.user);
            if (isMounted && appUser) {
              setUser(appUser);
              // Cache user profile for offline session persistence
              try {
                const serialized = JSON.stringify(appUser);
                localStorage.setItem('paradigm:cachedUser', serialized);
                Preferences.set({ key: 'paradigm:cachedUser', value: serialized }).catch(() => {});
                localStorage.setItem('paradigm:lastOnlineTimestamp', String(Date.now()));
              } catch (err) {
                console.debug('Failed to cache user', err);
              }

              // Initialize push notifications on initial session load
              pushNotificationService.init();
            } else if (isMounted) {
              await restoreFromOfflineCache();
            }
          } catch (e) {
            console.error('Failed to fetch user profile during initialization:', e);
            if (isMounted) {
              await restoreFromOfflineCache();
            }
          }
        } else {
          // No active Supabase session
          const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();
          const isNetworkOffline = typeof navigator !== 'undefined' && !navigator.onLine;
          if (isNetworkOffline || isMobileDevice) {
            // Device is mobile or offline — restore cached user for permanent persistent session
            console.log('[App] Device is mobile or offline. Restoring cached user for persistent session.');
            if (isMounted) {
              await restoreFromOfflineCache();
            }
          } else {
            // Only on desktop web when definitely online and no session exists
            console.warn('[App] Device is online desktop but Supabase session is expired or missing. Directing to login.');
            if (isMounted) {
              setUser(null);
              resetAttendance();
              localStorage.removeItem('paradigm:cachedUser');
              Preferences.remove({ key: 'paradigm:cachedUser' }).catch(() => {});
            }
          }
        }
      } catch (error) {
        console.error('Error during app initialization:', error);
        if (isMounted) {
          await restoreFromOfflineCache();
        }
      } finally {
        clearTimeout(fallbackTimeout);
        if (isMounted) {
          setLoading(false);
          setInitialized(true);
        }
      }
    };

    initializeApp();

    let lastSilentRenewalAttempt = 0;
    let silentRenewalFailureCount = 0;

    // Listen for subsequent auth changes (e.g., login, logout)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      console.log(`[AuthEvent] ${event}`);
      
      if (event === 'PASSWORD_RECOVERY') {
        navigate('/auth/update-password', { replace: true });
        return;
      }

      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && session) {
        silentRenewalFailureCount = 0;
        secureSet('supabase.auth.rememberMe', session.refresh_token).catch(err => console.error('Error synchronizing auth token:', err));
          
        if (session.user.email) {
          secureSet('rememberedEmail', session.user.email).catch(e => console.warn('[App] Prefs auth save failed:', e));
        }

        if (event === 'SIGNED_IN') {
          setTimeout(async () => {
            try {
              // If the newly signed-in user ID differs from what's currently in the store,
              // reset attendance state immediately so stale punch data from another device
              // or session never appears in the UI. (Bug fix: second-device stale data)
              const currentStoreUser = useAuthStore.getState().user;
              if (!currentStoreUser || currentStoreUser.id !== session.user.id) {
                console.log('[AuthEvent] SIGNED_IN: User ID changed or fresh login — resetting attendance state before profile fetch.');
                resetAttendance();
                try {
                  for (let i = localStorage.length - 1; i >= 0; i--) {
                    const k = localStorage.key(i);
                    if (k && (k.startsWith('attendance_') || k.startsWith('paradigm_site_attendance_cache_'))) {
                      localStorage.removeItem(k);
                    }
                  }
                } catch { /* ignore */ }
              }

              const appUser = await authService.getAppUserProfile(session.user);
              if (isMounted && appUser) {
                setUser(appUser);
                try {
                  const ser = JSON.stringify(appUser);
                  localStorage.setItem('paradigm:cachedUser', ser);
                  Preferences.set({ key: 'paradigm:cachedUser', value: ser }).catch(() => {});
                  localStorage.setItem('paradigm:lastOnlineTimestamp', String(Date.now()));
                } catch (err) {
                  console.debug('Failed to cache user', err);
                }
              }
            } catch (err) {
              console.error('Failed to fetch profile on SIGNED_IN:', err);
            }
          }, 0);
        }

      } else if (event === 'SIGNED_OUT') {
        const isExplicit = authService.isExplicitSignOut();
        const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();

        if (isExplicit) {
          // Explicit user-initiated logout (e.g., clicked Logout in Settings/Profile)
          authService.setExplicitSignOut(false);
          if (isMounted) {
            setUser(null);
            resetAttendance();
            useOnboardingStore.getState().reset();
            secureRemove('supabase.auth.rememberMe').catch(e => console.warn('[App] secureRemove failed:', e));
            secureRemove('rememberedEmail').catch(() => {});
            Preferences.remove({ key: 'supabase.auth.rememberMe' }).catch(() => {});
            Preferences.remove({ key: 'rememberedEmail' }).catch(() => {});
            localStorage.removeItem('paradigm:cachedUser');
            Preferences.remove({ key: 'paradigm:cachedUser' }).catch(() => {});
            localStorage.removeItem('paradigm:lastOnlineTimestamp');
          }
        } else if (isMobileDevice) {
          // On mobile, keep the user logged in and auto-renew the session in the background.
          // Guard against rapid-fire infinite loops if the refresh token is expired/revoked.
          const now = Date.now();
          if (now - lastSilentRenewalAttempt > 15000 && silentRenewalFailureCount < 3) {
            lastSilentRenewalAttempt = now;
            console.warn('[AuthEvent] SIGNED_OUT received on Mobile without explicit user logout. Attempting silent token renewal...');
            secureGet('supabase.auth.rememberMe').then(async (storedToken) => {
              const token = storedToken ?? (await Preferences.get({ key: 'supabase.auth.rememberMe' })).value;
              if (token) {
                supabase.auth.refreshSession({ refresh_token: token }).then(({ data, error: rErr }) => {
                  if (data?.session) {
                    silentRenewalFailureCount = 0;
                    console.log('[AuthEvent] ✅ Session auto-renewed successfully on mobile.');
                  } else {
                    silentRenewalFailureCount++;
                    console.warn('[AuthEvent] Silent token renewal unsuccessful:', rErr?.message);
                    // Attempt credential re-auth if token was invalid/already used
                    try {
                      const cachedRaw = localStorage.getItem('paradigm:cachedUser');
                      if (cachedRaw) {
                        const cachedUser = JSON.parse(cachedRaw);
                        if (cachedUser?.email && cachedUser?.passcode) {
                          supabase.auth.signInWithPassword({
                            email: cachedUser.email,
                            password: `PAR_${cachedUser.passcode}`
                          }).then(({ data: reData }) => {
                            if (reData?.session) {
                              silentRenewalFailureCount = 0;
                              console.log('[AuthEvent] ✅ Re-authenticated successfully with cached credentials on mobile.');
                            }
                          }).catch(() => {});
                        }
                      }
                    } catch (err) {
                      console.warn('[AuthEvent] Credential re-auth parse failure:', err);
                    }
                  }
                }).catch((rErr) => {
                  silentRenewalFailureCount++;
                  console.warn('[AuthEvent] Silent token renewal notice:', rErr?.message || rErr);
                });
              } else {
                silentRenewalFailureCount++;
              }
            }).catch(() => {});
          } else if (silentRenewalFailureCount >= 3) {
            console.warn('[AuthEvent] Multiple token renewals failed on mobile. Preserving offline cached user session.');
            if (isMounted) {
              restoreFromOfflineCache();
            }
          } else {
            console.warn('[AuthEvent] Suppressing rapid-fire silent token renewal on mobile to prevent infinite loop.');
          }
        } else {
          // Desktop web non-explicit sign out
          if (isMounted) {
            setUser(null);
            resetAttendance();
            useOnboardingStore.getState().reset();
            secureRemove('supabase.auth.rememberMe').catch(e => console.warn('[App] secureRemove failed:', e));
            secureRemove('rememberedEmail').catch(() => {});
            Preferences.remove({ key: 'supabase.auth.rememberMe' }).catch(() => {});
            Preferences.remove({ key: 'rememberedEmail' }).catch(() => {});
            localStorage.removeItem('paradigm:cachedUser');
            localStorage.removeItem('paradigm:lastOnlineTimestamp');
          }
        }
      }
    });

    // Unified App Resume Recovery (Handles both Capacitor appStateChange and native Android appResumeRecovery)
    let lastResumeTime = 0;
    const handleAppResume = async () => {
      const now = Date.now();
      // Debounce: prevent duplicate resume triggers within 2 seconds
      if (now - lastResumeTime < 2000) return;
      lastResumeTime = now;

      console.log('[AppResume] App returned to foreground. Performing connection & rendering recovery...');

      // 1. Kick Chromium rendering engine to wake up from GPU stall
      try {
        requestAnimationFrame(() => {
          document.body.style.opacity = '0.999';
          setTimeout(() => { document.body.style.opacity = '1'; }, 30);
        });
      } catch (domErr) {
        console.warn('[AppResume] DOM repaint trigger notice:', domErr);
      }

      // 2. Purge dead TCP sockets and reconnect Supabase Realtime
      reconnectSupabaseRealtime();

      // 3. Refresh notifications with a 15-second timeout
      const currentUser = useAuthStore.getState().user;
      if (currentUser) {
        withTimeout(
          useNotificationStore.getState().fetchNotifications(true),
          15000,
          'Notifications fetch on resume timed out'
        ).catch(err => {
          console.warn('[AppResume] Notification refresh notice:', err?.message || err);
        });

        // 3b. Recalculate attendance hours using current time.
        // When the app is backgrounded, JS timers freeze. On resume, the UI
        // shows stale working hours because setInterval in ProfilePage was paused.
        // Calling checkAttendanceStatus() here re-runs processDailyEvents(events, new Date())
        // which recalculates totalWorkingDurationToday against the actual current time.
        withTimeout(
          useAuthStore.getState().checkAttendanceStatus(),
          8000,
          'Attendance status refresh on resume timed out'
        ).catch(err => {
          console.warn('[AppResume] Attendance refresh notice:', err?.message || err);
        });
      }

      // 4. Verify & silently refresh session if near expiry (with strict timeout)
      try {
        const { data: { session } } = await withTimeout(
          supabase.auth.getSession(),
          5000,
          'Session check timed out'
        ).catch(() => ({ data: { session: null } }));

        const isSessionExpired = !session || (session.expires_at && session.expires_at * 1000 <= Date.now() + 60000);

        if (isSessionExpired) {
          const refreshToken = (await secureGet('supabase.auth.rememberMe'))
            ?? (await Preferences.get({ key: 'supabase.auth.rememberMe' })).value
            ?? session?.refresh_token;

          if (refreshToken) {
            console.log('[AppResume] Session expired or close to expiry. Silently refreshing from saved token...');
            await withTimeout(
              supabase.auth.refreshSession({ refresh_token: refreshToken }),
              8000,
              'Background session refresh timeout'
            ).then(({ data, error }) => {
              if (data?.session) {
                console.log('[AppResume] ✅ Session successfully refreshed on resume!');
                document.cookie = `sb-access-auth-token=${encodeURIComponent(JSON.stringify({ access_token: data.session.access_token }))}; path=/; max-age=3600; SameSite=Lax; Secure`;
              } else if (error) {
                console.warn('[AppResume] Session refresh notice:', error.message);
              }
            }).catch(e => {
              console.warn('[AppResume] Background session refresh timeout/notice:', e?.message || e);
            });
          }
        }
      } catch (sessionCheckErr) {
        console.warn('[AppResume] Error during resume session verification:', sessionCheckErr);
      }
    };

    // Listen to Capacitor native appStateChange
    const appStateSubscription = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        handleAppResume();
      }
    });

    // Listen to custom native Android resume recovery event from MainActivity.java
    const onNativeResume = () => {
      handleAppResume();
    };
    window.addEventListener('appResumeRecovery', onNativeResume);

    // Listen for global auth failures from API
    const handleAuthFailure = async (e: any) => {
        const error = e.detail;
        const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();
        try {
            // Shared recovery: refreshes the stored session first and only then falls back to the
            // rememberMe token (sending an outdated token directly would revoke the whole login).
            console.log('[App] Auth failure event received — attempting silent session recovery...');
            if (await recoverSupabaseSession()) {
                console.log('[App] ✅ Session silently recovered after auth failure event.');
                return;
            }
        } catch (rErr) {
            console.warn('[App] Session recovery attempt notice:', rErr);
        }

        if (!isMobileDevice) {
            useAuthStore.getState().forceLogout(
                error?.message?.includes('expired') 
                    ? 'Your session has expired. Please log in again.' 
                    : 'Authentication error. Please log in again.'
            );
        } else {
            console.warn('[App] Suppressed automatic logout on mobile device. Session preserved.');
        }
    };
    window.addEventListener('supabase-auth-failure', handleAuthFailure);

    const handleSessionLost = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      // force: a request was refused and no session could be recovered (refresh token, saved
      // credentials). The user only looks signed in and every save would fail, so send them to
      // sign in, on mobile too.
      if (detail?.force) {
        if (isMounted) useAuthStore.getState().forceLogout(detail.message || 'Your login has expired. Please sign in again.');
        return;
      }
      const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Capacitor.isNativePlatform();
      if (isMobileDevice) {
        console.warn('[App] Received supabase:session-lost on mobile — preserving persistent user session.');
        return;
      }
      console.warn('[App] Received supabase:session-lost event — clearing user and directing to login.');
      if (isMounted) {
        setUser(null);
        resetAttendance();
        localStorage.removeItem('paradigm:cachedUser');
        Preferences.remove({ key: 'paradigm:cachedUser' }).catch(() => {});
      }
    };
    window.addEventListener('supabase:session-lost', handleSessionLost);

    return () => {
      isMounted = false;
      subscription?.unsubscribe();
      appStateSubscription.then(h => h.remove()).catch(() => {});
      window.removeEventListener('appResumeRecovery', onNativeResume);
      window.removeEventListener('supabase-auth-failure', handleAuthFailure);
      window.removeEventListener('supabase:session-lost', handleSessionLost);
      clearTimeout(fallbackTimeout);
    };
  }, [setUser, setInitialized, resetAttendance, setLoading]);

  // Fetch initial app data on user login
  useEffect(() => {
    const fetchInitialData = async () => {
      try {
        const [{ settings: rawSettings, roles, holidays }, recurringHolidays] = await Promise.all([
          apiService.getInitialAppData(),
          apiService.getRecurringHolidays(),
        ]);
        const settings = rawSettings || {};

        if (settings.enrollmentRules) {
          initEnrollmentRules(settings.enrollmentRules);
        }
        if (roles) {
          initRoles(roles);
        }
        if (settings.attendanceSettings && holidays) {
          initSettings({
            holidays: holidays,
            attendanceSettings: settings.attendanceSettings,
            recurringHolidays: recurringHolidays || [],
            apiSettings: settings.apiSettings,
            addressSettings: settings.addressSettings,
            geminiApiSettings: settings.geminiApiSettings,
            kycApiSettings: settings.kycApiSettings,
            esignApiSettings: settings.esignApiSettings,
            offlineOcrSettings: settings.offlineOcrSettings,
            perfiosApiSettings: settings.perfiosApiSettings,
            otpSettings: settings.otpSettings,
            siteManagementSettings: settings.siteManagementSettings,
            notificationSettings: settings.notificationSettings,
            voipSettings: settings.voipSettings,
          });

          // --- Version Check: only on native mobile apps, not web ---
          if (Capacitor.isNativePlatform()) {
            const serverVersion = settings.apiSettings?.appVersion;
            if (serverVersion && isVersionOutdated(APP_VERSION, serverVersion)) {
              console.warn(`[VersionCheck] App v${APP_VERSION} is outdated. Server requires v${serverVersion}.`);
              setIsAppOutdated(true);
            }
          }
        }
      } catch (error) {
        console.error('Failed to load initial application data:', error);
      }
    };

    if (user && isInitialized) { // Ensure we only fetch after initialization is complete
      fetchInitialData();
      useAuthStore.getState().checkAttendanceStatus();
      
      // Trigger daily auto-backup check for admins
      if (user.role === 'admin' || user.role === 'hr' || user.role === 'super_admin' || user.role === 'developer') {
        apiService.autoBackupCheck();
      }
    }
  }, [user, isInitialized, initEnrollmentRules, initRoles, initSettings]);

  // Phase 5: Storage Quota Monitoring (80% Warning Threshold)
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  useEffect(() => {
    import('./services/offline/storageQuota').then(({ getStorageQuotaInfo }) => {
      getStorageQuotaInfo().then((info) => {
        if (info.isWarning) {
          setStorageWarning(`Device storage is ${info.usagePercent}% full. Please sync pending work soon.`);
        }
      });
    }).catch(() => {});
  }, []);

  // Post-initialization navigation logic.
  useEffect(() => {
    if (!isInitialized) {
      return; // Wait for the session check to complete.
    }

    // This effect handles cases where a logged-in user is landing on a non-app page
    // such as the auth routes, the splash screen, or the root ("/").  In these
    // situations we check if we have a last known path in localStorage and
    // navigate there.  This ensures that refreshing the browser or reopening
    // the app returns the user to the page they were last working on.  If no
    // last path is stored, we send the user to their profile page.
    // We also check isLoginAnimationPending to allow the login page to show a success animation.

    // IMPORTANT: Allow users to stay on /auth/update-password to set their new password
    // after clicking a password reset link
    if (location.pathname === '/auth/update-password') {
      return; // Don't redirect, let them set their password
    }

    if (user && !isLoginAnimationPending && (
      (location.pathname.startsWith('/auth') && location.pathname !== '/auth/logout') ||
      location.pathname === '/' ||
      location.pathname === '/splash'
    )) {
      const lastPath = localStorage.getItem(LAST_PATH_KEY);
      
      // Validation check: Is this path restricted/administrative?
      const isRestrictedPath = lastPath && (
        lastPath.startsWith('/admin') || 
        lastPath.startsWith('/hr') || 
        lastPath.startsWith('/developer') ||
        lastPath.startsWith('/billing') ||
        lastPath.startsWith('/enterprise') ||
        lastPath.startsWith('/finance')
      );

      // Check for administrative roles that are allowed to access restricted paths
      // We include management, hr, and developer as they have broad access in this app.
      const isAdminRole = ['admin', 'hr', 'super_admin', 'developer', 'management', 'hr_ops'].includes(user.role);

      if (lastPath && shouldStorePath(lastPath) && lastPath !== '/' && lastPath !== '/#') {
        // If it's a restricted path and the user is NOT an admin, clear it and go to profile
        if (isRestrictedPath && !isAdminRole) {
          console.warn('[App] Guarding against unauthorized lastPath redirect:', lastPath);
          localStorage.removeItem(LAST_PATH_KEY);
          navigate('/profile', { replace: true });
        } else {
          localStorage.removeItem(LAST_PATH_KEY); // Clear after use
          navigate(lastPath, { replace: true });
        }
      } else {
        if (user.role === 'unverified') {
          navigate('/pending-approval', { replace: true });
        } else if (location.pathname !== '/') {
          navigate('/profile', { replace: true });
        }
        // When location.pathname === '/', DefaultRouteRedirector handles the route natively
      }
    }
  }, [isInitialized, user, location.pathname, navigate, isLoginAnimationPending]);



  // Robust check for native platform at the App level
  const isAndroidUA = /Android/i.test(navigator.userAgent);
  const isIOSUA = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isLikelyMobile = isAndroidUA || isIOSUA || Capacitor.isNativePlatform();

  // Stable callback — must not be re-created on every render to avoid
  // re-running Splash's initialization effect (which could cause a loop).
  const handleSplashComplete = useCallback(() => {
    console.log('[App] Splash sequence complete.');
    setPermissionsComplete(true);
  }, []);

  // While the initial authentication check OR the permissions check is running, show the splash screen.
  // This prevents the router from rendering and making incorrect navigation decisions
  // and ensures push notification and other dependent services have the required state to initialize.
  if (!isInitialized || !permissionsComplete || isCheckingKiosk) {
    return (
      <Splash 
        onComplete={handleSplashComplete}
      />
    );
  }

  if (isKioskMode) {
    return (
      <Suspense fallback={<Splash onComplete={() => {}} />}>
        <GateKiosk />
        <Toaster position="top-right" />
      </Suspense>
    );
  }

  if (showProvision && !isKioskSkipped) {
    return (
      <Suspense fallback={<Splash onComplete={() => {}} />}>
        <KioskProvision />
      </Suspense>
    );
  }

  if (permissionSetup === 'show' && isPermissionSetupPath) {
    return (
      <PermissionsPrimer
        onComplete={() => setPermissionSetup('done')}
        onSkip={() => { localStorage.setItem(PERMISSION_SETUP_SKIP_KEY, new Date().toDateString()); setPermissionSetup('done'); }}
      />
    );
  }

  // Determine if the current route is allowed offline (Audit Finding 10)
  const OFFLINE_ALLOWED_PATHS = [
    '/',
    '/splash',
    '/mobile-home',
    '/sync-review',
    '/offline/diagnostics',
    '/settings/offline-diagnostics',
    '/settings/permissions',
    '/attendance/face',
    '/attendance/punch',
    '/profile',
    '/leaves/dashboard',
    '/leaves/apply',
    '/leaves/holidays',
    '/onboarding',
    '/gate',
    '/community-gate',
    '/patrol',
    '/tasks',
    '/support',
    '/assets',
    '/uniforms',
    '/field-reports'
  ];

  const isCurrentRouteOfflineAllowed = 
    OFFLINE_ALLOWED_PATHS.includes(location.pathname) || 
    location.pathname.startsWith('/auth') ||
    location.pathname.startsWith('/admin') ||
    location.pathname.startsWith('/operations') ||
    location.pathname.startsWith('/site') ||
    location.pathname.startsWith('/onboarding') ||
    location.pathname.startsWith('/gate') ||
    location.pathname.startsWith('/community-gate') ||
    location.pathname.startsWith('/patrol') ||
    location.pathname.startsWith('/tasks') ||
    location.pathname.startsWith('/support') ||
    location.pathname.startsWith('/assets') ||
    location.pathname.startsWith('/uniforms') ||
    location.pathname.startsWith('/field-reports');

  const shouldShowOfflineScreen = isOffline && (!user || !isCurrentRouteOfflineAllowed);

  // Once initialized, render the main application structure.
  return (
    <div className="relative min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-slate-900">
      <AnimatePresence mode="wait">
        {shouldShowOfflineScreen && (
          <OfflineScreen 
            key={`offline-screen-modal-${location.pathname}`} 
            forceBlock={!!user && !isCurrentRouteOfflineAllowed}
            onReturnHome={() => navigate('/mobile-home')}
          />
        )}
      </AnimatePresence>
      <ScrollToTop />
      <ThemeManager />
      {storageWarning && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 text-amber-900 dark:text-amber-200 px-4 py-2 text-xs flex items-center justify-between z-50">
          <div className="flex items-center gap-2">
            <span className="font-bold">⚠️ Storage Alert:</span>
            <span>{storageWarning}</span>
          </div>
          <button onClick={() => setStorageWarning(null)} className="text-amber-700 dark:text-amber-300 font-bold ml-2">✕</button>
        </div>
      )}
      {isAppOutdated && <UpdateRequiredBanner />}
      {isUpdateRequired && !(updateDismissed && !updateInfo?.isMandatory) && (
        <UpdatePromptModal
          updateInfo={updateInfo}
          onLater={() => { if (!updateInfo?.isMandatory) setUpdateDismissed(true); }}
        />
      )}
      <Suspense fallback={<LoadingScreen message="Loading..." fullScreen={true} />}>
      <Routes>
        {/* 1. Public Authentication & Form Routes */}
        <Route path="/auth" element={<AuthLayout />}>
          <Route index element={<Navigate to="login" replace />} />
          <Route path="login" element={<Login />} />
          <Route path="signup" element={<SignUp />} />
          <Route path="forgot-password" element={<ForgotPassword />} />
          <Route path="update-password" element={<UpdatePassword />} />
          <Route path="logout" element={<LogoutPage />} />
        </Route>

        <Route path="/public/forms" element={<FormsSelection />} />
        <Route path="/public/forms/gmc" element={<GMCForm />} />
        <Route path="/public/asset-passport/:assetId" element={<HTAssetPublicPassport />} />
        {/* Candidate self-service (token + OTP gated, no ERP login) */}
        <Route path="/public/apply" element={<JobApply />} />
        <Route path="/public/offer/:token" element={<CandidateOffer />} />
        <Route path="/public/onboarding/:token" element={<CandidateOnboarding />} />

        {/* Standalone Referral Portal (Clean layout, zero ERP nav/header clutter for direct link access) */}
        <Route path="/referral/employee" element={<EmployeeReferralForm />} />
        <Route path="/referral/business" element={<BusinessReferralForm />} />

        {/* Gate Attendance Kiosk — standalone public route for security guard device */}
        <Route path="/gate" element={<GateKiosk />} />
        
        {/* Paradigm Gate & Community OS (MyGate Full Replication) */}
        <Route path="/community-gate" element={<CommunityGateKiosk />} />
        <Route path="/resident/gate" element={<ResidentGatePassView />} />
        <Route path="/admin/gate-dashboard" element={<SocietyGateAdminDashboard />} />
        
        {/* Full-screen Image Viewer */}
        <Route path="/document-viewer" element={<DocumentViewerPage />} />

        {/* Offline Screen Preview */}
        <Route path="/offline" element={<OfflineScreen forceBlock={false} onReturnHome={() => { window.location.hash = '#/'; }} />} />
        <Route path="/offline-preview" element={<OfflineScreen forceBlock={false} onReturnHome={() => { window.location.hash = '#/'; }} />} />

        {/* 2. Page for unverified users */}
        <Route path="/pending-approval" element={user && user.role === 'unverified' ? <PendingApproval /> : <Navigate to="/auth/login" replace />} />

        {/* 3. Forbidden page for unauthorized access */}
        <Route path="/forbidden" element={<Forbidden />} />
        <Route path="/blocked-access" element={<BlockedAccessPage />} />

        {/* Full-screen Standalone Paradigm Assist AI Web App & Admin Suite */}
        <Route path="/assist" element={
          <SecurityWrapper>
            <GlobalErrorBoundary>
              {user ? <ParadigmAssistPage /> : <Navigate to="/auth/login" replace />}
            </GlobalErrorBoundary>
          </SecurityWrapper>
        } />
        <Route path="/admin/assist" element={
          <SecurityWrapper>
            <GlobalErrorBoundary>
              {user ? <ParadigmAssistAdminPage /> : <Navigate to="/auth/login" replace />}
            </GlobalErrorBoundary>
          </SecurityWrapper>
        } />

        {/* 4. All protected main application routes are nested here */}
        <Route path="/" element={
          <SecurityWrapper>
            <GlobalErrorBoundary>
              <MainLayoutWrapper />
            </GlobalErrorBoundary>
          </SecurityWrapper>
        }>
          {/* Default route for authenticated users */}
          <Route index element={<DefaultRouteRedirector />} />

          <Route element={<ProtectedRoute requiredPermission="view_profile" />}>
            <Route path="profile" element={<ProfilePage />} />
          </Route>
          {/* Paradigm Assist AI Knowledge & Operations Suite Pages */}
          <Route path="assist" element={<Navigate to="/assist" replace />} />
          <Route element={<ProtectedRoute requiredPermission="view_paradigm_assist" />}>
            <Route path="assist/emergency" element={<EmergencyHubPage />} />
            <Route path="assist/roster" element={<DutyRosterPage />} />
            <Route path="assist/faq" element={<AssistFaqPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_paradigm_assist" />}>
            <Route path="admin/assist" element={<ParadigmAssistAdminPage />} />
            <Route path="assist/admin" element={<Navigate to="/admin/assist" replace />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_whatsapp_helpdesk" />}>
            <Route path="admin/whatsapp-helpdesk" element={<WhatsAppHelpdeskAdminPage />} />
          </Route>
          <Route path="mobile-home" element={<MobileHome />} />
          <Route path="weather" element={<WeatherBroadcastPage />} />
          <Route path="operations/weather" element={<WeatherBroadcastPage />} />
          <Route path="sync-review" element={<SyncReview />} />
          <Route path="offline/diagnostics" element={<OfflineDiagnostics />} />
          <Route path="settings/offline-diagnostics" element={<OfflineDiagnostics />} />
          <Route path="settings/permissions" element={<PermissionsPage />} />
          <Route path="admin/sync-health" element={<SyncHealthDashboard />} />
          <Route path="settings/sync-health" element={<SyncHealthDashboard />} />

          {/* Referral Module */}
          <Route element={<ProtectedRoute requiredPermission="view_my_referrals" />}>
            <Route path="hrm/my-referrals" element={<MyReferralsPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_referrals" />}>
            <Route path="referral/management" element={<ReferralManagement />} />
            <Route path="hrm/calls/queue" element={<HRCallQueue />} />
            <Route path="hrm/candidate/:id" element={<CandidateDetailPage />} />
            <Route path="hrm/letters/templates" element={<TemplateManagerPage />} />
            <Route path="hrm/positions" element={<PositionsPage />} />
            <Route path="hrm/reports" element={<ReportsDashboard />} />
          </Route>

          {/* Onboarding Flow */}
          <Route element={<ProtectedRoute requiredPermission="create_enrollment" />}>
            <Route path="onboarding" element={<OnboardingHome />} />
            <Route path="onboarding/select-organization" element={<SelectOrganization />} />
            <Route path="onboarding/pre-upload" element={<PreUpload />} />
            <Route path="onboarding/submissions" element={<MySubmissions />} />
            <Route path="onboarding/aadhaar-scan" element={<AadhaarScannerPage />} />
            <Route path="onboarding/tasks" element={<MyTasks />} />
            <Route path="onboarding/uniforms" element={<UniformRequests />} />
            <Route path="onboarding/add" element={<AddEmployee />}>
              <Route path="personal" element={<PersonalDetails />} />
              <Route path="address" element={<AddressDetails />} />
              <Route path="organization" element={<OrganizationDetails />} />
              <Route path="family" element={<FamilyDetails />} />
              <Route path="education" element={<EducationDetails />} />
              <Route path="bank" element={<BankDetails />} />
              <Route path="uan" element={<UanDetails />} />
              <Route path="esi" element={<EsiDetails />} />
              <Route path="gmc" element={<GmcDetails />} />
              <Route path="uniform" element={<UniformDetails />} />
              <Route path="documents" element={<Documents />} />
              <Route path="review" element={<Review />} />
            </Route>
            <Route path="onboarding/review/:id" element={<OnboardingReviewRedirect />} />
            <Route path="onboarding/review" element={<Navigate to="/onboarding/submissions" replace />} />
            <Route path="onboarding/pdf/:id" element={<OnboardingPdfOutput />} />
            <Route path="onboarding/deboarding" element={<DeboardingInitiate />} />
            <Route path="onboarding/pcc" element={<PCCDashboard />} />
          </Route>

          {/* Verification */}
          <Route element={<ProtectedRoute requiredPermission="view_all_submissions" />}>
            <Route path="verification/dashboard" element={<VerificationDashboard />} />
            <Route path="verification/id-cards" element={<IdCardPrinting />} />
          </Route>

          {/* Home-to-home field day: travel + reimbursement */}
          <Route element={<ProtectedRoute requiredPermission="view_my_travel" />}>
            <Route path="attendance/my-travel" element={<MyTravel />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="approve_travel_reimbursement" />}>
            <Route path="finance/travel-approvals" element={<TravelApprovals />} />
          </Route>

          {/* Admin */}
          <Route element={<ProtectedRoute requiredPermission="manage_users" />}>
            <Route path="admin/users" element={<UserManagement />} />
            <Route path="admin/users/add" element={<AddUserPage />} />
            <Route path="admin/users/edit/:id" element={<AddUserPage />} />
            <Route path="admin/users/bulk-update-leaves" element={<BulkEarnedLeavePage />} />
            <Route path="admin/user-vehicles" element={<UserVehiclesManagement />} />
            <Route path="admin/user-home-details" element={<UserHomeDetails />} />
            <Route path="admin/site-routing" element={<SiteResponsibilityMatrix />} />
            <Route path="security/site-routing" element={<SiteResponsibilityMatrix />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_biometric_devices" />}>
            <Route path="admin/devices" element={<ManageDevices />} />
            <Route path="admin/device-approvals" element={<DeviceApprovals />} />
            <Route path="admin/device-logs" element={<DeviceLogsPage />} />
            <Route path="admin/kiosks" element={<KioskManagement />} />
            <Route path="admin/cctv-devices" element={<ManageCctvDevices />} />
            <Route path="admin/cctv-dashboard" element={<CctvDashboard />} />
            <Route path="admin/essl" element={<EsslAdminPanel />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_sites" />}>
            <Route path="admin/sites" element={<SiteManagement />} />
            <Route path="admin/sites/add" element={<AddSitePage />} />
            <Route path="admin/sites/quick-add" element={<QuickAddSitePage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_roles_and_permissions" />}>
            <Route path="admin/roles" element={<RoleManagement />} />
            <Route path="admin/roles/add" element={<AddRolePage />} />
            <Route path="admin/roles/edit/:id" element={<AddRolePage />} />
            <Route path="admin/helpdesk-departments" element={<HelpdeskDepartments />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_modules" />}>
            <Route path="admin/modules" element={<ModuleManagement />} />
            <Route path="admin/modules/add" element={<AddModulePage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_approval_workflow" />}>
            <Route path="admin/approval-workflow" element={<ApprovalWorkflow />} />
            <Route path="admin/workflow-chart" element={<WorkflowChartPage />} />
            <Route path="security/workflow-chart" element={<WorkflowChartPage />} />
            <Route path="admin/approval-workflow/chart" element={<WorkflowChartFullScreen />} />
          </Route>

          {/* Developer */}
          <Route element={<ProtectedRoute requiredPermission="view_developer_settings" />}>
            <Route path="developer/api" element={<ApiSettings />} />
            <Route path="developer/voip" element={<VoipSettings />} />
          </Route>

          {/* Operations & Site */}
          <Route element={<ProtectedRoute requiredPermission="view_operations_dashboard" />}>
            <Route path="operations/dashboard" element={<OperationsDashboard />} />
            <Route path="operations/team-activity" element={<TeamActivity />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_ht_yard_audits" />}>
            <Route path="operations/asset-qr-center" element={<AssetQRCenterPage />} />
            <Route path="operations/ht-yard-audits" element={<HTYardAuditDashboard />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_audit_change_log" />}>
            <Route path="operations/ht-yard-audit-logs" element={<HTYardAuditLogsPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_ppm_audits" />}>
            <Route path="operations/ppm-calendar" element={<PPMCalendarPage />} />
            <Route path="operations/ppm-audits" element={<PPMDashboard />} />
            <Route path="operations/ppm-audits/:categoryId" element={<PPMExecution />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_ht_master_data" />}>
            <Route path="admin/ht-master-data" element={<HTMasterDataAdmin />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_my_team" />}>
            {/* My Team is for admins and actual reporting managers only, not individuals */}
            <Route element={<ReportingManagerRoute />}>
              <Route path="my-team" element={<MyTeam />} />
              <Route path="my-team/reporting" element={<ReportingStructure />} />
              <Route path="my-team/:id" element={<TeamMemberProfile />} />
            </Route>
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_field_reports" />}>
            <Route path="my-team/field-reports" element={<FieldReports />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_snag_audit" />}>
            <Route path="operations/snag-audit" element={<SnagAuditPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_snag_report" />}>
            <Route path="operations/snag-report" element={<SnagReportPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_site_dashboard" />}>
            <Route path="site/dashboard" element={<SiteDashboard />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_client_dashboard" />}>
            <Route path="client/dashboard" element={<ClientDashboard />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_site_attendance" />}>
            {/* Client Attendance Dashboard — live data from MS SQL 2014 (eTimeTrack) */}
            <Route path="client/site-attendance" element={<ClientAttendanceDashboard />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_management_dashboard" />}>
            <Route path="management/dashboard" element={<ManagementDashboard />} />
          </Route>

          {/* Attendance & Leave */}
          <Route element={<ProtectedRoute requiredPermission="view_own_attendance" />}>
            <Route path="attendance/dashboard" element={<AttendanceDashboard />} />
            <Route path="attendance/check-in" element={<AttendanceActionPage />} />
            <Route path="attendance/check-out" element={<AttendanceActionPage />} />
            <Route path="attendance/break-in" element={<AttendanceActionPage />} />
            <Route path="attendance/break-out" element={<AttendanceActionPage />} />
            <Route path="attendance/request-unlock" element={<RequestUnlockPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_my_locations" />}>
            {/* New page for users to manage their own geofenced locations */}
            <Route path="attendance/locations" element={<MyLocations />} />
          </Route>

          {/* User Settings */}
          <Route path="settings/devices" element={<DeviceManagement />} />

          <Route element={<ProtectedRoute requiredPermission="apply_for_leave" />}>
            <Route path="leaves" element={<Navigate to="/leaves/dashboard" replace />} />
            <Route path="leaves/dashboard" element={<LeaveDashboard />} />
            <Route path="leaves/activity-timeline" element={<ActivityTimelinePage />} />
            <Route path="leaves/apply" element={<ApplyLeave />} />
            <Route path="leaves/holiday-selection" element={<HolidaySelectionPage />} />
          </Route>

          {/* HR */}
          <Route element={<ProtectedRoute requiredPermission="manage_attendance_rules" />}>
            <Route path="hr/attendance-settings" element={<AttendanceSettings />} />
            <Route path="hr/late-arrival-requests" element={<LateArrivalRequestsPage />} />
            <Route path="hr/third-saturday-policy" element={<ThirdSaturdayPolicyPage />} />
            <Route path="notifications" element={<NotificationsControl />} />
            <Route path="hr/advanced-notifications" element={<AdvancedNotificationSettings />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_family_verification" />}>
            <Route path="hr/family-verification" element={<FamilyVerification />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_leave_requests" />}>
            <Route path="hr/leave-management" element={<LeaveManagement />} />
            <Route path="hr/leave-management/grant-comp-off" element={<GrantCompOffPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_entity_management" />}>
            <Route path="hr/entity-management" element={<EntityManagement />} />
            <Route path="hr/entity-management/add-group" element={<AddGroupPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_policies" />}>
            <Route path="hr/policies-and-insurance" element={<PoliciesAndInsurance />} />
            <Route path="hr/policies/add" element={<AddPolicyPage />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="manage_enrollment_rules" />}>
            <Route path="hr/enrollment-rules" element={<EnrollmentRules />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_field_staff_tracking" />}>
            <Route path="hr/field-staff-tracking" element={<FieldStaffTracking />} />
          </Route>

          {/* Location Management (Geofencing) */}
          <Route element={<ProtectedRoute requiredPermission="manage_geo_locations" />}>
            <Route path="hr/locations" element={<LocationManagement />} />
          </Route>

          {/* Uniforms */}
          <Route element={<ProtectedRoute requiredPermission="manage_uniforms" />}>
            <Route path="uniforms" element={<UniformDashboard />} />
            <Route path="uniforms/request/new" element={<NewUniformRequestPage />} />
            <Route path="uniforms/request/edit/:id" element={<NewUniformRequestPage />} />
          </Route>

          {/* Billing */}
          <Route element={<ProtectedRoute requiredPermission="view_verification_costing" />}>
            <Route path="billing/cost-analysis" element={<CostAnalysis />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_attendance_tracker" />}>
            <Route path="finance" element={<FinanceModule />} />
            <Route path="finance/attendance/add" element={<AddSiteAttendanceRecord />} />
            <Route path="finance/attendance/edit/:id" element={<AddSiteAttendanceRecord />} />
            <Route path="finance/site-tracker/add" element={<AddSiteFinanceRecord />} />
            <Route path="finance/site-tracker/edit/:id" element={<AddSiteFinanceRecord />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_invoice_summary" />}>
            <Route path="billing/summary" element={<InvoiceSummary />} />
          </Route>

          {/* Tasks */}
          <Route path="tasks" element={<Tasks />} />
          <Route path="tasks/add" element={<AddTaskPage />} />
          <Route path="tasks/edit/:id" element={<AddTaskPage />} />

          {/* CRM */}
          <Route element={<ProtectedRoute requiredPermission="view_crm_pipeline" />}>
            <Route path="crm" element={<CrmDashboard />} />
            <Route path="crm/campaigns" element={<EmailMarketingDashboard />} />
            <Route path="crm/bd-report" element={<BdDailyReport />} />
            <Route path="crm/leads/:id" element={<LeadDetail />} />
            <Route path="crm/leads/:id/survey" element={<SiteSurveyForm />} />
            <Route path="crm/leads/:id/quotation" element={<QuotationBuilder />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_crm_checklists" />}>
            <Route path="crm/checklists" element={<ChecklistBuilder />} />
          </Route>

          {/* Operations Hub (Phase 2) */}
          <Route element={<ProtectedRoute requiredPermission="view_operations" />}>
            <Route path="operations/tickets" element={<HelpdeskTickets />} />
            <Route path="operations/maintenance" element={<MaintenanceScheduler />} />
            <Route path="operations/contracts" element={<ContractManager />} />
            <Route path="operations/resident-portal" element={<ResidentOperationsPortal />} />
            <Route path="operations/inventory" element={<InventoryManagement />} />
          </Route>

          {/* Finance Hub (Phase 3) */}
          <Route element={<ProtectedRoute requiredPermission="view_finance_reports" />}>
            <Route path="finance/profitability" element={<ProfitabilityDashboard />} />
            <Route path="finance/payments" element={<PaymentTracker />} />
          </Route>

          {/* Late comers report (data scope enforced by RLS: HR/admin all, managers their team) */}
          <Route element={<ProtectedRoute requiredPermission="view_all_attendance" />}>
            <Route path="reports/late-comers" element={<LateComersReport />} />
          </Route>

          {/* Enterprise Controls (Phase 4) */}
          <Route element={<ProtectedRoute requiredPermission="manage_approval_workflow" />}>
            <Route path="enterprise/approvals" element={<ApprovalsInbox />} />
            <Route path="enterprise/audit-trail" element={<AuditTrail />} />
          </Route>

          {/* Gate Attendance Admin */}
          <Route element={<ProtectedRoute requiredPermission="manage_gate_registration" />}>
            <Route path="gate/register" element={<RegisterGateUser />} />
          </Route>
          <Route element={<ProtectedRoute requiredPermission="view_gate_logs" />}>
            <Route path="gate/logs" element={<GateAttendanceLogs />} />
          </Route>

          {/* Support */}
          <Route element={<ProtectedRoute requiredPermission="access_support_desk" />}>
            <Route path="support" element={<SupportDashboard />} />
            <Route path="support/alerts" element={<Alerts />} />
          </Route>
          {/* Anyone signed in may raise a ticket and open their own; RLS limits which tickets load. */}
          <Route element={<ProtectedRoute requiredPermission="view_profile" />}>
            <Route path="support/ticket/new" element={<NewTicketPage />} />
            <Route path="support/ticket/:id" element={<TicketDetail />} />
          </Route>
        </Route>

        {/* 5. Catch-all: Redirects any unknown paths */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      <Toaster 
        position={location.pathname.startsWith('/auth') || (typeof window !== 'undefined' && window.location.hash.includes('/auth')) ? "bottom-center" : "top-right"} 
        reverseOrder={false} 
        gutter={8}
        containerStyle={location.pathname.startsWith('/auth') || (typeof window !== 'undefined' && window.location.hash.includes('/auth')) ? {
          bottom: 32,
          zIndex: 99999,
        } : {
          top: isImpersonating ? 116 : 76,
          right: 16,
          zIndex: 99999,
        }}
        toastOptions={{
          duration: 3500,
          style: {
            maxWidth: '340px',
            fontSize: '13px',
            padding: '10px 14px',
            borderRadius: '10px',
            wordBreak: 'break-word',
            cursor: 'pointer',
          },
        }}
      />
      {/* ── Break Alert Modal: full-screen overlay with looping alarm ── */}
      <ImpersonationBanner />
      <BreakAlertModal />
      {/* ── Exit Warning Modal: shown when user tries to close while clocked in ── */}
      <ExitWarningModal
        isOpen={showExitWarning}
        onConfirm={() => { setShowExitWarning(false); CapacitorApp.minimizeApp(); }}
        onCancel={() => setShowExitWarning(false)}
      />
      {/* ── Birthday Celebration Modal: Wish user when logged in on their birthday ── */}
      <BirthdayCelebrationModal />
      {/* ── Birthday Sprinkles Effect: Gentle festive sprinkles across the workspace on birthday ── */}
      <BirthdaySprinklesCanvas />
      {/* ── Send Birthday Wish Modal: Allows colleagues to send autogenerated/custom wishes ── */}
      <SendBirthdayWishModal />

    </div>
  );
};

export default App;

