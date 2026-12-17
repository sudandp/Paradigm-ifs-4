import { UploadedFile } from './common';

export type UserRole = string;

export interface Role {
  id: string;
  displayName: string;
  permissions?: Permission[];
}

export type Permission =
  | 'view_site_attendance'
  | 'view_all_submissions'
  | 'manage_users'
  | 'manage_sites'
  | 'view_entity_management'
  | 'view_developer_settings'
  | 'view_operations_dashboard'
  | 'view_site_dashboard'
  | 'create_enrollment'
  | 'manage_roles_and_permissions'
  | 'manage_attendance_rules'
  | 'view_own_attendance'
  | 'view_all_attendance'
  | 'view_fms_productivity_command_center'
  | 'apply_for_leave'
  | 'manage_leave_requests'
  | 'manage_approval_workflow'
  | 'download_attendance_report'
  | 'manage_tasks'
  | 'manage_policies'
  | 'manage_insurance'
  | 'manage_enrollment_rules'
  | 'manage_uniforms'
  | 'view_invoice_summary'
  | 'view_verification_costing'
  | 'view_field_staff_tracking'
  | 'manage_modules'
  | 'access_support_desk'
  | 'view_my_team'
  | 'view_field_reports'
  | 'view_my_travel'
  | 'approve_travel_reimbursement'
  | 'manage_biometric_devices'
  | 'manage_device_approvals'
  | 'view_kiosk_monitoring'
  | 'manage_linked_devices'
  | 'manage_gate_registration'
  | 'view_gate_logs'
  | 'manage_gate_kiosk'
  | 'manage_geo_locations'
  | 'view_my_locations'
  | 'view_profile'
  | 'view_weather_broadcast'
  | 'view_mobile_nav_home'
  | 'view_mobile_nav_attendance'
  | 'view_mobile_nav_tasks'
  | 'view_mobile_nav_profile'
  | 'manage_finance_settings'
  | 'view_finance_reports'
  | 'view_attendance_tracker'
  | 'view_crm'
  | 'view_crm_pipeline'
  | 'view_crm_checklists'
  | 'view_crm_campaigns'
  | 'view_operations'
  | 'view_referrals'
  | 'view_candidate_referrals'
  | 'view_business_referrals'
  | 'view_my_referrals'
  | 'view_client_dashboard'
  | 'view_management_dashboard'
  | 'view_hr_call_queue'
  | 'view_letter_templates'
  | 'view_reports_dashboard'
  | 'view_snag_audit'
  | 'view_snag_report'
  | 'view_templates_hub'
  | 'view_ht_master_data'
  | 'view_ht_yard_audits'
  | 'view_ppm_audits'
  | 'view_audit_change_log'
  | 'view_site_audit_report'
  | 'view_ppm_audit_report'
  | 'manage_family_verification'
  | 'view_audit_trail'
  | 'view_profitability'
  | 'view_payment_tracker'
  | 'view_helpdesk_tickets'
  | 'manage_whatsapp_helpdesk'
  | 'view_preventive_maintenance'
  | 'view_contract_manager'
  | 'view_resident_portal'
  | 'manage_user_vehicles'
  | 'view_voip_configuration'
  | 'view_notification_management'
  | 'view_attendance_bulk_feed'
  | 'view_monthly_attendance_feed'
  | 'view_paradigm_assist'
  | 'manage_paradigm_assist';

export interface TaskGroup {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
}

/**
 * 14-day activity status shown as a dot in User Management.
 *  active / inactive          -> attendance staff: punched in or on leave (or not)
 *  app_active / app_inactive  -> non-attendance roles (directors, CXOs, admin, HR, finance):
 *                                logged in to the app (or not)
 *  unknown                    -> no dot (kiosk, client panel, gate-only, unverified, or lookup failed)
 */
export type UserActivityStatus = 'active' | 'inactive' | 'app_active' | 'app_inactive' | 'unknown';

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  gender?: string;
  dateOfBirth?: string; // YYYY-MM-DD
  date_of_birth?: string; // YYYY-MM-DD (Database column mirror)
  role: string; // Display name for UI
  roleId: string; // UUID from database
  organizationId?: string;
  organizationName?: string;
  reportingManagerId?: string;
  reportingManager2Id?: string;
  reportingManager3Id?: string;
  managerName?: string;
  manager2Name?: string;
  manager3Name?: string;
  photoUrl?: string;
  biometricId?: string;

  /**
   * Computed property used by some UI screens to indicate whether the
   * user is currently checked in (available) or not.  This field is
   * optional because most API calls do not include availability by
   * default.
   */
  isAvailable?: boolean;
  
  // Salary hold fields for violation enforcement
  salaryHold?: boolean;
  salaryHoldReason?: string | null;
  salaryHoldDate?: string | null; // ISO String
  earnedLeaveOpeningBalance?: number;
  earnedLeaveOpeningDate?: string; // YYYY-MM-DD
  sickLeaveOpeningBalance?: number;
  sickLeaveOpeningDate?: string; // YYYY-MM-DD
  compOffOpeningBalance?: number;
  compOffOpeningDate?: string; // YYYY-MM-DD
  floatingLeaveOpeningBalance?: number;
  floatingLeaveOpeningDate?: string; // YYYY-MM-DD
  otHoursBank?: number;
  monthlyOtHours?: number;
  childCareLeaveOpeningBalance?: number;
  childCareLeaveOpeningDate?: string; // YYYY-MM-DD
  joiningDate?: string; // YYYY-MM-DD
  /**
   * Optional human-readable location name for proximity logic.
   */
  locationName?: string;
  /**
   * Flag indicating if the user is considered "nearby" the current user.
   */
  isNearby?: boolean;
  /**
   * Flag indicating if the user is a team member (direct/indirect report) of the viewer.
   */
  isTeamMember?: boolean;
  location?: string;
  societyId?: string;
  societyName?: string;
  locationId?: string;
  passcode?: string;
  department?: string;
  /** Departments a senior user (director / CXO / management) is responsible for. Admin-only. */
  responsibilityAreas?: string[];
  weeklyOffDays?: number[];
  homeLatitude?: number | null;
  homeLongitude?: number | null;
  homeAddress?: string | null;
  homeRadius?: number | null;
  vehicle_type?: 'two_wheeler' | 'four_wheeler_petrol' | 'four_wheeler_diesel' | 'public_transport' | 'company_vehicle' | null;
  createdAt?: string;
  isBlocked?: boolean;
  status?: 'active' | 'left' | 'blocked' | 'pending' | string;
  leftDate?: string | null;
  left_date?: string | null;
  exitReason?: string | null;
  exit_reason?: string | null;
  exitNotes?: string | null;
  exit_notes?: string | null;
  archivedOriginalEmail?: string | null;
  archived_original_email?: string | null;
}


export interface UserChild {
  id: string;
  userId: string;
  childName: string;
  dateOfBirth: string; // YYYY-MM-DD
  birthCertificateUrl?: string | null;
  verificationStatus: 'pending' | 'approved' | 'rejected';
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface FamilyVerificationRecord extends UserChild {
  userName: string;
  userPhotoUrl: string | null;
  verifierName: string | null;
  verifierPhotoUrl: string | null;
}

export interface PersonalDetails {
  /** Candidate confirmed they have no family members to declare (Family step). */
  noFamilyDeclarationAccepted?: boolean;
  noFamilyDeclarationAt?: string | null;
  /** How the candidate signature was captured on the Review step. */
  signatureMode?: 'draw' | 'type' | null;
  signedAt?: string | null;
  employeeId: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  preferredName?: string;
  badgeName?: string;
  fatherName?: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other' | '';
  maritalStatus: 'Single' | 'Married' | 'Divorced' | 'Widowed' | '';
  bloodGroup: '' | 'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-' | 'O+' | 'O-';
  mobile: string;
  alternateMobile?: string;
  email: string;
  idProofType?: 'Aadhaar' | 'PAN' | 'Voter ID' | '';
  idProofNumber?: string;
  aadhaarNumber?: string;
  panNumber?: string;
  /** Set when this enrollment is a re-joining of a previously onboarded employee. */
  isRejoining?: boolean;
  /** Earlier onboarding_submissions.id this re-joining links back to. */
  rejoinOfSubmissionId?: string | null;
  /** Employee ID the person held in their earlier stint. */
  previousEmployeeId?: string | null;
  photo?: UploadedFile | null;
  idProofFront?: UploadedFile | null;
  idProofBack?: UploadedFile | null;
  panCard?: UploadedFile | null;
  emergencyContactName: string;
  emergencyContactNumber: string;
  emergencyContactId?: string;
  relationship: 'Spouse' | 'Wife' | 'Husband' | 'Child' | 'Father' | 'Mother' | 'Sibling' | 'Other' | '';
  salary: number | null;
  verifiedStatus?: {
    name?: boolean | null;
    dob?: boolean | null;
    idProofNumber?: boolean | null;
    aadhaarNumber?: boolean | null;
    panNumber?: boolean | null;
    email?: boolean | null;
    panCard?: boolean | null;
  };
  isQrVerified?: boolean;
  spokenLanguages?: string[];
  writtenLanguages?: string[];
  rejectionReason?: string | null;
  rejection_reason?: string | null;
  rejectedBy?: string | null;
  rejected_by?: string | null;
  rejectedAt?: string | null;
  rejected_at?: string | null;
}

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  country: string;
  pincode: string;
  verifiedStatus?: {
    line1?: boolean | null;
    city?: boolean | null;
    state?: boolean | null;
    pincode?: boolean | null;
    country?: boolean | null;
  };
}

export interface ExtractedAddress {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  country: string;
  pincode: string;
  source: string;
}

/** Proof for a present address that differs from the Aadhaar (permanent) address. */
export interface PresentAddressProof {
  type: string;
  file: UploadedFile | null;
}

/** The field officer (record creator) confirming the present address and its proof. */
export interface PresentAddressAttestation {
  userId: string;
  name: string;
  role: string;
  at: string;
  /** utils/addressLocality.ts addressFingerprint() of the present address that was confirmed. */
  addressKey: string;
}

export interface AddressDetails {
  present: Address;
  permanent: Address;
  /** True when the present address is the same as the permanent (Aadhaar) address. */
  sameAsPresent: boolean;
  extractedAddresses?: ExtractedAddress[];
  presentProof?: PresentAddressProof | null;
  presentAttestation?: PresentAddressAttestation | null;
}

export interface FamilyMember {
  id: string;
  relation: 'Spouse' | 'Wife' | 'Husband' | 'Child' | 'Father' | 'Mother' | '';
  name: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other' | '';
  occupation?: string;
  dependent: boolean;
  idProof: UploadedFile | null;
  phone?: string;
  aadhaarNumber?: string;
}

export interface EducationRecord {
  id: string;
  degree: string;
  institution: string;
  startYear: string;
  endYear: string;
  percentage?: number | null;
  grade?: string;
  document?: UploadedFile | null;
}

export interface BankDetails {
  accountHolderName: string;
  accountNumber: string;
  confirmAccountNumber: string;
  ifscCode: string;
  bankName: string;
  branchName: string;
  bankProof?: UploadedFile | null;
  nameMismatchReason?: string;
  nameMismatchAcknowledged?: boolean;
  nameMismatchAcknowledgedBy?: string;
  nameMismatchAcknowledgedAt?: string;
  verifiedStatus?: {
    accountHolderName?: boolean | null;
    accountNumber?: boolean | null;
    ifscCode?: boolean | null;
  };
}

export interface UanDetails {
  uanNumber?: string;
  pfNumber?: string;
  hasPreviousPf: boolean;
  document?: UploadedFile | null;
  salarySlip?: UploadedFile | null;
  verifiedStatus?: {
    uanNumber?: boolean | null;
  };
}

export interface EsiDetails {
  esiNumber?: string;
  esiRegistrationDate?: string;
  esicBranch?: string;
  hasEsi: boolean;
  document?: UploadedFile | null;
  verifiedStatus?: {
    esiNumber?: boolean | null;
  };
}

export interface GmcDetails {
  isOptedIn: boolean | null;
  policyAmount?: '1L' | '2L' | '';
  nomineeName?: string;
  nomineeRelation?: 'Spouse' | 'Child' | 'Father' | 'Mother' | '';
  wantsToAddDependents?: boolean;
  selectedSpouseId?: string;
  selectedChildIds?: string[];
  gmcPolicyCopy?: UploadedFile | null;
  declarationAccepted?: boolean;
  optOutReason?: string;
  alternateInsuranceProvider?: string;
  alternateInsuranceStartDate?: string;
  alternateInsuranceEndDate?: string;
  alternateInsuranceCoverage?: string;
}

export interface OrganizationDetails {
  designation: string;
  department: string;
  reportingManager: string;
  organizationId: string;
  organizationName: string;
  joiningDate: string;
  workType: 'Full-time' | 'Part-time' | 'Contract' | '';
  site?: string;
  entityId?: string;
  defaultSalary?: number | null;
  groupId?: string;
  location?: string;
  companyId?: string;
  companyName?: string;
  oshFitness?: Record<string, boolean>;
  compensationPackage?: any;
}

export interface EmployeeUniformSelection {
  itemId: string; // From UniformItem.id
  itemName: string; // From UniformItem.name
  sizeId: string; // From MasterGents/LadiesUniforms.pants/shirts[].id
  sizeLabel: string; // e.g., "32" or "L"
  fit: string; // e.g., "Regular Fit"
  quantity: number;
}

export interface SalaryChangeRequest {
  id: string;
  onboardingId: string;
  employeeName: string;
  siteName: string;
  requestedBy: string; // userId
  requestedByName: string;
  requestedAt: string; // ISO string
  originalAmount: number;
  requestedAmount: number;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  approvedBy?: string; // userId
  approvedAt?: string;
  rejectionReason?: string;
}

export interface Fingerprints {
  leftThumb: UploadedFile | null;
  leftIndex: UploadedFile | null;
  leftMiddle: UploadedFile | null;
  leftRing: UploadedFile | null;
  leftLittle: UploadedFile | null;
  rightThumb: UploadedFile | null;
  rightIndex: UploadedFile | null;
  rightMiddle: UploadedFile | null;
  rightRing: UploadedFile | null;
  rightLittle: UploadedFile | null;
}

export interface BiometricsData {
  signatureImage: UploadedFile | null;
  fingerprints: Fingerprints;
}

export interface SiteStaffConfig {
  id?: string;
  userId: string;
  ctcPerMonth: number;
  weeklyOffsPerWeek: number;
  earnedLeavesPerAnnum: number;
  nfhPerAnnum: number;
  nhBillingConfig: 'Per Day Extra' | 'Standard Per Day';
  nhSalaryConfig: 'Per Day Extra' | 'Standard Per Day';
  shift: string;
  shiftHours: number;
  perDayBillingRate: number;
  rateEffectiveDate: string; // YYYY-MM-DD
  perAnnumRate: number;
  billableDutiesInYear: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface SiteStaffConfigLog {
  id?: string;
  userId: string;
  ctcPerMonth: number;
  weeklyOffsPerWeek: number;
  earnedLeavesPerAnnum: number;
  nfhPerAnnum: number;
  nhBillingConfig: 'Per Day Extra' | 'Standard Per Day';
  nhSalaryConfig: 'Per Day Extra' | 'Standard Per Day';
  shift: string;
  shiftHours: number;
  perDayBillingRate: number;
  rateEffectiveDate: string; // YYYY-MM-DD
  perAnnumRate: number;
  billableDutiesInYear: number;
  updatedBy?: string | null;
  updatedByName?: string;
  updatedAt?: string;
}
