import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { OnboardingData, PersonalDetails, AddressDetails, FamilyMember, EducationRecord, BankDetails, UanDetails, EsiDetails, GmcDetails, OrganizationDetails, EmployeeUniformSelection, Address, SalaryChangeRequest, BiometricsData } from '../types';
import { format } from 'date-fns';

interface OnboardingState {
  data: OnboardingData;
  setData: (data: OnboardingData) => void;
  updatePersonal: (personal: Partial<PersonalDetails>) => void;
  setPersonalVerifiedStatus: (status: Partial<PersonalDetails['verifiedStatus']>) => void;
  updateAddress: (address: Partial<AddressDetails>) => void;
  setAddressVerifiedStatus: (type: 'present' | 'permanent', status: Partial<Address['verifiedStatus']>) => void;
  updateFamily: (family: FamilyMember[]) => void;
  updateEducation: (education: EducationRecord[]) => void;
  updateBank: (bank: Partial<BankDetails>) => void;
  setBankVerifiedStatus: (status: Partial<BankDetails['verifiedStatus']>) => void;
  updateUan: (uan: Partial<UanDetails>) => void;
  setUanVerifiedStatus: (status: Partial<UanDetails['verifiedStatus']>) => void;
  updateEsi: (esi: Partial<EsiDetails>) => void;
  setEsiVerifiedStatus: (status: Partial<EsiDetails['verifiedStatus']>) => void;
  updateGmc: (gmc: Partial<GmcDetails>) => void;
  updateOrganization: (org: Partial<OrganizationDetails>) => void;
  updateUniforms: (uniforms: EmployeeUniformSelection[]) => void;
  updateBiometrics: (biometrics: Partial<BiometricsData>) => void;
  setSalaryChangeRequest: (request: SalaryChangeRequest | null) => void;
  setRequiresManualVerification: (requires: boolean) => void;
  setFormsGenerated: (generated: boolean) => void;
  logVerificationUsage: (serviceName: string) => void;
  reset: () => void;
  addFamilyMember: () => void;
  updateFamilyMember: (id: string, updates: Partial<FamilyMember>) => void;
  removeFamilyMember: (id: string) => void;
  addEducationRecord: () => void;
  updateEducationRecord: (id: string, updates: Partial<EducationRecord>) => void;
  removeEducationRecord: (id: string) => void;
  addOrUpdateEmergencyContactAsFamilyMember: () => void;
}

export const isSouthWallCompany = (companyOrSiteName?: string | null): boolean => {
  if (!companyOrSiteName) return false;
  const lower = companyOrSiteName.toLowerCase();

  // Facility / MEP / technical staff belong to Paradigm Services unless explicitly SouthWall
  const isFacilityOrTechnical = 
    lower.includes('plumber') || lower.includes('electrician') || lower.includes('technician') ||
    lower.includes('carpenter') || lower.includes('painter') || lower.includes('stp') || lower.includes('wtp') ||
    lower.includes('facility');
  if (isFacilityOrTechnical && !lower.includes('south wall') && !lower.includes('southwall') && !lower.includes('swllp') && !lower.includes('comp_1774527590821')) {
    return false;
  }

  const keywords = [
    'south wall', 'southwall', 'south-wall', 'swllp', 'comp_1774527590821', 'akshaya patra', 'uber verdant',
    'gk_ispat', 'gk ispat', 'iskcon', 'habitat_aura', 'habitat aura', 'keshav_setlur', 'keshav setlur',
    'nikoo_homes', 'nikoo homes', 'brigade_jacaranda', 'brigade jacaranda', 'brigade_laburnum', 'brigade laburnum',
    'dsr_eden_greens', 'dsr eden greens', 'global_edifice_infra', 'global edifice', 'habitat_eden_heights', 'eden heights',
    'icon_sanctury', 'icon sanctuary', 'nadathur_fame_india', 'nadathur', 'paliwal_ttn', 'paliwal', 'purva_sunshine',
    'purva sunshine', 'raja_ritz_avenue', 'raja ritz', 'serene_brigade', 'shriram_smrithi', 'shriram smrithi',
    'shriram_spurthi', 'shriram spurthi', 'sjr_spencer', 'sjr spencer', 'snn_spiritua', 'snn spiritua',
    'birla alokya', 'birla_alokya', 'birla', 'brigade cornerstone utopia', 'brigade_cornerstone_utopia', 'cornerstone utopia', 'utopia', 'bcu serene', 'bcu'
  ];

  return keywords.some(kw => lower.includes(kw)) || lower.startsWith('sw-') || lower === 'sw';
};

export const generateEmployeeId = (companyOrSiteName?: string | null): string => {
  const prefix = isSouthWallCompany(companyOrSiteName) ? 'SW' : 'PARA';
  return `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
};

const getInitialState = (): OnboardingData => {
  let authUser: any = null;
  try {
    const raw = typeof window !== 'undefined'
      ? (localStorage.getItem('paradigm-auth-storage') || localStorage.getItem('auth-storage'))
      : null;
    if (raw) authUser = JSON.parse(raw)?.state?.user;
  } catch (_e) {
    void _e; // ignore parse error during initial state recovery
  }

  const userName = authUser?.name || authUser?.full_name || authUser?.email?.split('@')[0] || '';
  const userPhoto = authUser?.avatar_url || authUser?.photo_url || authUser?.profile_photo || null;
  const userRole = authUser?.role || '';
  const userId = authUser?.id || '';
  const authCompany = authUser?.societyName || authUser?.organizationName || authUser?.companyName || '';

  return {
    id: `draft_${Date.now()}`,
    status: 'draft',
    enrollmentDate: new Date().toISOString().split('T')[0],
    created_user_id: userId || null,
    createdUserId: userId || null,
    created_by_name: userName || null,
    createdByName: userName || null,
    created_by_photo: userPhoto || null,
    createdByPhoto: userPhoto || null,
    created_by_role: userRole || null,
    createdByRole: userRole || null,
    personal: {
      employeeId: generateEmployeeId(authCompany),
      firstName: '',
      lastName: '',
      dob: '',
      gender: '',
      maritalStatus: '',
      bloodGroup: '',
      mobile: '',
      alternateMobile: '',
      email: '',
      aadhaarNumber: '',
      panNumber: '',
      emergencyContactName: '',
      emergencyContactNumber: '',
      emergencyContactId: '',
      relationship: '',
      salary: null,
      verifiedStatus: {},
    },
  address: {
    present: { line1: '', city: '', state: '', country: 'India', pincode: '', verifiedStatus: { country: true } },
    permanent: { line1: '', city: '', state: '', country: 'India', pincode: '', verifiedStatus: { country: true } },
    sameAsPresent: true,
    extractedAddresses: [],
  },
  family: [],
  education: [],
  bank: {
    accountHolderName: '',
    accountNumber: '',
    confirmAccountNumber: '',
    ifscCode: '',
    bankName: '',
    branchName: '',
    nameMismatchReason: '',
    nameMismatchAcknowledged: false,
    nameMismatchAcknowledgedBy: '',
    nameMismatchAcknowledgedAt: '',
    verifiedStatus: {},
  },
  uan: { hasPreviousPf: false, verifiedStatus: {}, salarySlip: null },
  esi: { hasEsi: false, verifiedStatus: {} },
  gmc: {
    isOptedIn: null,
    policyAmount: '',
    nomineeName: '',
    nomineeRelation: '',
    selectedSpouseId: '',
    selectedChildIds: [],
    gmcPolicyCopy: null,
    declarationAccepted: false,
  },
  organization: {
    designation: '',
    department: '',
    reportingManager: '',
    organizationId: '',
    organizationName: '',
    joiningDate: format(new Date(), 'yyyy-MM-dd'),
    workType: 'Full-time',
    defaultSalary: null,
    groupId: '',
    location: '',
    companyId: '',
  },
  uniforms: [],
  biometrics: {
    signatureImage: null,
    fingerprints: {
      leftThumb: null, leftIndex: null, leftMiddle: null, leftRing: null, leftLittle: null,
      rightThumb: null, rightIndex: null, rightMiddle: null, rightRing: null, rightLittle: null,
    }
  },
  salaryChangeRequest: null,
  requiresManualVerification: false,
  formsGenerated: false,
  verificationUsage: [],
  };
};

// Helper to recursively strip transient base64 image data from drafts before saving to localStorage
const stripHeavyData = (obj: any): any => {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripHeavyData);

  const clean: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string' && value.startsWith('data:') && value.length > 2048) {
      // Omit large base64 image strings from persistent localStorage draft
      clean[key] = undefined;
    } else if (typeof value === 'string' && value.startsWith('blob:')) {
      // In-memory blob: URLs expire on app reload/restart — do not persist dead URLs
      clean[key] = undefined;
    } else if (typeof value === 'object' && value !== null) {
      if (typeof File !== 'undefined' && value instanceof File) {
        continue;
      }
      clean[key] = stripHeavyData(value);
    } else {
      clean[key] = value;
    }
  }
  return clean;
};

/**
 * Browser persistence switch. Internal ERP enrollment keeps its localStorage draft (offline
 * safety). The public candidate self-onboarding page turns persistence OFF: the server is the
 * source of truth (autosave), so a candidate's personal data is never written to this device's
 * long-term storage (DPDP — shared phones / cyber-cafe PCs).
 */
const ONBOARDING_DRAFT_STORAGE_KEY = 'paradigm_onboarding_draft';
let browserPersistenceEnabled = true;

// While disabled, nothing is read from or written to localStorage. An existing internal ERP draft
// on the same device is left untouched (not overwritten, not deleted).
export const setOnboardingBrowserPersistence = (enabled: boolean): void => {
  browserPersistenceEnabled = enabled;
};

// Safe storage wrapper that gracefully catches QuotaExceededError and prevents state crashes
const safeLocalStorage = {
  getItem: (name: string): string | null => {
    try {
      if (!browserPersistenceEnabled) return null;
      if (typeof localStorage === 'undefined') return null;
      return localStorage.getItem(name);
    } catch (err) {
      console.warn('[Storage] Failed to read from localStorage:', err);
      return null;
    }
  },
  setItem: (name: string, value: string): void => {
    try {
      if (!browserPersistenceEnabled) return;
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(name, value);
    } catch (err) {
      console.warn('[Storage] LocalStorage quota warning — sanitizing draft storage:', err);
      try {
        const parsed = JSON.parse(value);
        const stripped = stripHeavyData(parsed);
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(name, JSON.stringify(stripped));
        }
      } catch (fallbackErr) {
        console.warn('[Storage] LocalStorage full, retaining state in memory safely.');
      }
    }
  },
  removeItem: (name: string): void => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(name);
      }
    } catch {
      /* ignore */
    }
  }
};

// Helper to deduplicate family members and guarantee unique React keys
export const deduplicateFamilyMembers = (family: FamilyMember[]): FamilyMember[] => {
  if (!Array.isArray(family)) return [];
  const result: FamilyMember[] = [];
  const seenIds = new Set<string>();
  const seenUniqueRelations = new Set<string>(); // Father, Mother, Spouse, Wife, Husband

  for (let i = 0; i < family.length; i++) {
    let m = family[i];
    if (!m) continue;

    // 1. Check if another member with the exact same ID already exists
    if (m.id && seenIds.has(m.id)) {
      const existingIdx = result.findIndex(r => r.id === m.id);
      if (existingIdx >= 0) {
        const existing = result[existingIdx];
        const namesDiffer = !!(existing.name && m.name && existing.name.trim().toLowerCase() !== m.name.trim().toLowerCase());
        if (!namesDiffer) {
          // Same person duplicated -> merge fields into single entry
          result[existingIdx] = {
            ...existing,
            ...m,
            name: m.name || existing.name,
            relation: m.relation || existing.relation,
            phone: m.phone || existing.phone,
            dob: m.dob || existing.dob,
            idProof: m.idProof || existing.idProof,
            occupation: m.occupation || existing.occupation,
            gender: m.gender || existing.gender,
            dependent: m.dependent ?? existing.dependent,
          };
          continue;
        }
        // Distinct persons sharing same ID collision -> re-key second member
        m = { ...m, id: `fam_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}` };
      }
    }

    // 2. Check if duplicate of single-instance relation (Father, Mother, Spouse, etc.)
    const rel = (m.relation || '').trim().toLowerCase();
    const isSingleInstanceRel = ['father', 'mother', 'spouse', 'wife', 'husband'].includes(rel);

    if (isSingleInstanceRel && seenUniqueRelations.has(rel)) {
      const existingIdx = result.findIndex(r => (r.relation || '').trim().toLowerCase() === rel);
      if (existingIdx >= 0) {
        result[existingIdx] = {
          ...result[existingIdx],
          ...m,
          name: m.name || result[existingIdx].name,
          phone: m.phone || result[existingIdx].phone,
          dob: m.dob || result[existingIdx].dob,
          idProof: m.idProof || result[existingIdx].idProof,
          relation: m.relation || result[existingIdx].relation,
          occupation: m.occupation || result[existingIdx].occupation,
          gender: m.gender || result[existingIdx].gender,
          dependent: m.dependent ?? result[existingIdx].dependent,
        };
        continue;
      }
    }

    if (isSingleInstanceRel && m.name) {
      seenUniqueRelations.add(rel);
    }

    let memberId = m.id;
    if (!memberId) {
      memberId = `fam_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
    }
    seenIds.add(memberId);
    result.push({ ...m, id: memberId });
  }

  return result;
};

// Fix: Removed generic type argument from create() to avoid untyped function call error.
export const useOnboardingStore = create<OnboardingState>()(
  persist(
    (set) => ({
      data: getInitialState(),
      setData: (data) => {
        let nextData = data;
        if (nextData && Array.isArray(nextData.family)) {
          nextData = {
            ...nextData,
            family: deduplicateFamilyMembers(nextData.family),
          };
        }
        set({ data: nextData });
      },
      updatePersonal: (personalUpdate) => set((state) => ({
        data: {
          ...state.data,
          personal: { ...state.data.personal, ...personalUpdate },
        },
      })),
      setPersonalVerifiedStatus: (status) => set((state) => ({ data: { ...state.data, personal: { ...state.data.personal, verifiedStatus: { ...state.data.personal.verifiedStatus, ...status } } } })),
      updateAddress: (address) => set((state) => ({ data: { ...state.data, address: { ...state.data.address, ...address } } })),
      setAddressVerifiedStatus: (type, status) => set((state) => ({
        data: {
            ...state.data,
            address: {
                ...state.data.address,
                [type]: {
                    ...state.data.address[type],
                    verifiedStatus: {
                        ...state.data.address[type].verifiedStatus,
                        ...status,
                    },
                },
            },
        },
      })),
      updateFamily: (family) => set((state) => ({
        data: {
          ...state.data,
          family: deduplicateFamilyMembers(family),
        },
      })),
      updateEducation: (education) => set((state) => ({ data: { ...state.data, education } })),
      updateBank: (bank) => set((state) => ({ data: { ...state.data, bank: { ...state.data.bank, ...bank } } })),
      setBankVerifiedStatus: (status) => set((state) => ({ data: { ...state.data, bank: { ...state.data.bank, verifiedStatus: { ...state.data.bank.verifiedStatus, ...status } } } })),
      updateUan: (uan) => set((state) => ({ data: { ...state.data, uan: { ...state.data.uan, ...uan } } })),
      setUanVerifiedStatus: (status) => set((state) => ({ data: { ...state.data, uan: { ...state.data.uan, verifiedStatus: { ...state.data.uan.verifiedStatus, ...status } } } })),
      updateEsi: (esi) => set((state) => ({ data: { ...state.data, esi: { ...state.data.esi, ...esi } } })),
      setEsiVerifiedStatus: (status) => set((state) => ({ data: { ...state.data, esi: { ...state.data.esi, verifiedStatus: { ...state.data.esi.verifiedStatus, ...status } } } })),
      updateGmc: (gmc) => set((state) => ({ data: { ...state.data, gmc: { ...state.data.gmc, ...gmc } } })),
      updateOrganization: (org) => set((state) => {
        const nextOrg = { ...state.data.organization, ...org };
        const companyToCheck = `${nextOrg.companyName || ''} ${nextOrg.organizationName || ''} ${nextOrg.site || ''} ${nextOrg.companyId || ''} ${nextOrg.department || ''} ${nextOrg.designation || ''}`.trim();
        const currentEmpId = state.data.personal?.employeeId || '';
        let nextEmpId = currentEmpId;

        const isSW = isSouthWallCompany(companyToCheck);
        if (isSW && (!nextOrg.companyName || nextOrg.companyName.toLowerCase().includes('paradigm'))) {
          nextOrg.companyName = 'SOUTHWALL SECURITY LLP';
        }

        // If current employeeId is an auto-generated draft ID, keep prefix in sync with company
        const isDraftId = !currentEmpId || currentEmpId.startsWith('PARA-') || currentEmpId.startsWith('SW-');
        if (isDraftId) {
          const expectedPrefix = isSW ? 'SW' : 'PARA';
          const numericPart = currentEmpId.replace(/^[A-Za-z]+-/, '') || `${Math.floor(1000 + Math.random() * 9000)}`;
          nextEmpId = `${expectedPrefix}-${numericPart}`;
        }

        return {
          data: {
            ...state.data,
            organization: nextOrg,
            personal: {
              ...state.data.personal,
              employeeId: nextEmpId,
            },
          },
        };
      }),
      updateUniforms: (uniforms) => set((state) => ({ data: { ...state.data, uniforms } })),
      updateBiometrics: (biometrics) => set((state) => ({ data: { ...state.data, biometrics: { ...state.data.biometrics, ...biometrics } } })),
      setSalaryChangeRequest: (salaryChangeRequest) => set((state) => ({ data: { ...state.data, salaryChangeRequest } })),
      setRequiresManualVerification: (requiresManualVerification) => set((state) => ({ data: { ...state.data, requiresManualVerification } })),
      setFormsGenerated: (formsGenerated) => set((state) => ({ data: { ...state.data, formsGenerated } })),
      logVerificationUsage: (serviceName: string) => set((state) => ({
        data: {
          ...state.data,
          verificationUsage: [
            ...state.data.verificationUsage,
            {
              serviceName,
              timestamp: new Date().toISOString(),
              cost: 0,
            }
          ]
        }
      })),
      reset: () => set({ data: getInitialState() }),
      addFamilyMember: () => set((state) => ({
        data: {
          ...state.data,
          family: [...state.data.family, { id: `fam_${Date.now()}`, name: '', relation: 'Spouse', dob: '', gender: '', occupation: '', dependent: true, idProof: null, phone: '' }]
        }
      })),
      updateFamilyMember: (id, updates) => set((state) => ({
        data: {
            ...state.data,
            family: state.data.family.map(member => member.id === id ? { ...member, ...updates } : member)
        }
      })),
      removeFamilyMember: (id) => set((state) => ({
        data: {
            ...state.data,
            family: state.data.family.filter(member => member.id !== id)
        }
      })),
      addEducationRecord: () => set((state) => ({
        data: {
          ...state.data,
          education: [...state.data.education, { id: `edu_${Date.now()}`, degree: '', institution: '', startYear: '', endYear: '' }]
        }
      })),
      updateEducationRecord: (id, updates) => set((state) => ({
        data: {
            ...state.data,
            education: state.data.education.map(record => record.id === id ? { ...record, ...updates } : record)
        }
      })),
      removeEducationRecord: (id) => set((state) => ({
        data: {
            ...state.data,
            education: state.data.education.filter(record => record.id !== id)
        }
      })),
      addOrUpdateEmergencyContactAsFamilyMember: () => set((state) => {
        const { personal, family } = state.data;
        const { emergencyContactName, emergencyContactNumber, relationship } = personal;
    
        // Define which relationships are considered family members
        const familyRelationships: Array<FamilyMember['relation']> = ['Spouse', 'Child', 'Father', 'Mother'];
    
        if (emergencyContactName && familyRelationships.includes(relationship as FamilyMember['relation'])) {
            const existingMember = family.find(
                member => member.name.toLowerCase() === emergencyContactName.toLowerCase() && member.relation === relationship
            );
            
            if (existingMember) {
                // Update phone if different
                if (existingMember.phone !== emergencyContactNumber) {
                    const updatedFamily = family.map(member => 
                        member.id === existingMember.id 
                        ? { ...member, phone: emergencyContactNumber } 
                        : member
                    );
                    return { data: { ...state.data, family: updatedFamily } };
                }
            } else {
                // Add as new family member
                const newMember: FamilyMember = {
                    id: `fam_emergency_${Date.now()}`,
                    name: emergencyContactName,
                    relation: relationship as FamilyMember['relation'],
                    phone: emergencyContactNumber,
                    dob: '',
                    gender: '',
                    dependent: false,
                    idProof: null,
                    occupation: '',
                };
                return { data: { ...state.data, family: [...family, newMember] } };
            }
        }
        
        // No changes needed if not a family relationship or no name
        return state;
    }),
    }),
    {
      name: ONBOARDING_DRAFT_STORAGE_KEY,
      storage: createJSONStorage(() => safeLocalStorage),
      partialize: (state: any) => ({
        data: stripHeavyData(state.data),
      }),
      onRehydrateStorage: () => (state) => {
        if (state && state.data && Array.isArray(state.data.family)) {
          state.data.family = deduplicateFamilyMembers(state.data.family);
        }
        // Asynchronously rehydrate heavy document attachments from IndexedDB after restart/refresh
        if (state && state.data && state.data.id) {
          import('../services/offline/enrollmentOfflineService')
            .then(({ restoreDraftDocumentsFromIndexedDb }) => {
              restoreDraftDocumentsFromIndexedDb(state.data).then((hydrated) => {
                if (hydrated && state.setData) {
                  state.setData(hydrated);
                }
              }).catch(() => {});
            })
            .catch(() => {});
        }
      },
    }
  )
);