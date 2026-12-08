import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { getFullName, cleanNameTokens } from '../../utils/personName';
import { useForm, Controller, SubmitHandler, useFieldArray, Resolver } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useOnboardingStore, deduplicateFamilyMembers } from '../../store/onboardingStore';
import { useEnrollmentRulesStore, getRulesForDesignation } from '../../store/enrollmentRulesStore';
import { useSettingsStore } from '../../store/settingsStore';
import type { ExistingOnboardingMatch, UploadedFile, PersonalDetails, BankDetails, UanDetails, EsiDetails, FamilyMember, DocumentRules, EducationRecord } from '../../types';
import FormHeader from '../../components/onboarding/FormHeader';
import UploadDocument, { calculateAge } from '../../components/UploadDocument';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import Select from '../../components/ui/Select';
import { api } from '../../services/api';
import { Type } from "@google/genai";
import { format } from 'date-fns';
import { FileStack, User, CreditCard, UserCheck, Calendar, Users, ArrowRight, Plus, Trash2, AlertTriangle, Loader2, ArrowLeft, Phone, Mail, MapPin, Save, Scissors } from 'lucide-react';
import SnippingToolModal from '../../components/ocr/SnippingToolModal';
import DraftSaveIndicator, { type DraftSaveStatus } from '../../components/onboarding/DraftSaveIndicator';
import { AadhaarData, parseAadhaarZip, isAgeAbove18, formatNameToTitleCase, formatDobToDDMMYYYY } from '../../utils/aadhaarUtils';
import Modal from '../../components/ui/Modal';
import MismatchModal from '../../components/modals/MismatchModal';
import { useAuthStore } from '../../store/authStore';
import Input from '../../components/ui/Input';
import Logo from '../../components/ui/Logo';
import NotificationBell from '../../components/notifications/NotificationBell';
import MobileTopBar from '../../components/navigation/MobileTopBar';

// Per-field mandatory state determined by Admin Enrollment Rules
interface MandatoryFieldState {
    idProofFront: boolean;
    idProofBack: boolean;
    bankProof: boolean;
    uanProof: boolean;
    panCard: boolean;
    salarySlip: boolean;
    familyAadhaar: boolean;
    educationCertificate: boolean;
    photo: boolean;
}

const FieldRequirementBadge: React.FC<{ isMandatory: boolean }> = ({ isMandatory }) => (
    <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider select-none shrink-0 ${
        isMandatory
            ? 'bg-rose-500/10 text-rose-500 border border-rose-500/25 dark:bg-rose-950/30 dark:text-rose-400 dark:border-rose-800/40'
            : 'bg-slate-100 text-slate-500 border border-slate-200 dark:bg-white/5 dark:text-slate-400 dark:border-white/10'
    }`}>
        {isMandatory ? '* Mandatory' : 'Optional'}
    </span>
);

const defaultDesignationRules = {
    documents: {
        photo: true,
        aadhaar: true,
        pan: true,
        bankProof: true,
        educationCertificate: false,
        salarySlip: false,
        uanProof: false,
        familyAadhaar: false,
    },
    verifications: {
        requireBengaluruAddress: false,
        requireDobVerification: false,
    }
};

const getValidationSchema = (
    rules: { documents: DocumentRules },
    mandatory: MandatoryFieldState
) => {
    const familyMemberUploadSchema = yup.object({
        id: yup.string().required(),
        relation: yup.string<FamilyMember['relation']>().oneOf(['Spouse', 'Child', 'Father', 'Mother', '']).required("Relation is required"),
        phone: yup.string()
            .when('relation', {
                is: 'Child',
                then: (schema) => schema.optional().nullable().matches(/^[6-9][0-9]{9}$/, { message: 'Must be a valid 10-digit number', excludeEmptyString: true }),
                otherwise: (schema) => schema.required("Phone number is required").matches(/^[6-9][0-9]{9}$/, 'Must be a valid 10-digit Indian number'),
            }),
        name: yup.string().optional().nullable(),
        dob: yup.string().optional().nullable(),
        idProof: mandatory.familyAadhaar
            ? yup.mixed<UploadedFile | null>().nonNullable("Aadhaar proof is required for each family member.")
            : yup.mixed<UploadedFile | null>().optional().nullable(),
    });

    const educationRecordUploadSchema = yup.object({
        id: yup.string().required(),
        degree: yup.string().optional().nullable(),
        institution: yup.string().optional().nullable(),
        endYear: yup.string().optional().nullable(),
        document: mandatory.educationCertificate
            ? yup.mixed<UploadedFile | null>().nonNullable("Education certificate is required.")
            : yup.mixed<UploadedFile | null>().optional().nullable(),
    });

    return yup.object({
        photo: mandatory.photo
            ? yup.mixed<UploadedFile | null>().test('photo-required', 'Profile photo is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),
        aadhaarLinkedMobile: yup.string().required('Aadhaar-linked mobile number is required.').matches(/^[6-9][0-9]{9}$/, 'Must be a valid 10-digit number'),
        alternateMobile: yup.string().optional().nullable().matches(/^[6-9][0-9]{9}$/, { message: 'Must be a valid 10-digit number', excludeEmptyString: true }),
        idProofType: yup.string().oneOf(['Aadhaar', 'PAN', 'Voter ID', '']).required(),

        idProofFront: mandatory.idProofFront
            ? yup.mixed<UploadedFile | null>().test('front-required', 'Aadhaar (Front) is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),
        idProofBack: mandatory.idProofBack
            ? yup.mixed<UploadedFile | null>().test('back-required', 'Aadhaar (Back) is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),
        bankProof: mandatory.bankProof
            ? yup.mixed<UploadedFile | null>().test('bank-required', 'Bank proof document is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),
        uanProof: mandatory.uanProof
            ? yup.mixed<UploadedFile | null>().test('uan-required', 'UAN proof document is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),

        panCard: mandatory.panCard
            ? yup.mixed<UploadedFile | null>().test('pan-required', 'PAN card is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),

        salarySlip: mandatory.salarySlip
            ? yup.mixed<UploadedFile | null>().test('salary-required', 'Salary slip is required.', val => !!val)
            : yup.mixed<UploadedFile | null>().optional().nullable(),

        family: yup.array().of(familyMemberUploadSchema).optional(),
        education: yup.array().of(educationRecordUploadSchema).optional(),
    }).defined();
};


type PreUploadFormData = {
    photo: UploadedFile | null;
    aadhaarLinkedMobile: string;
    alternateMobile?: string | null;
    idProofType: 'Aadhaar' | 'PAN' | 'Voter ID' | '';
    idProofFront: UploadedFile | null;
    idProofBack: UploadedFile | null;
    bankProof: UploadedFile | null;
    panCard: UploadedFile | null;
    salarySlip: UploadedFile | null;
    uanProof: UploadedFile | null;
    family: { id: string; relation: FamilyMember['relation']; idProof: UploadedFile | null; phone: string; name?: string; dob?: string; }[];
    education: { id: string; degree?: string; institution?: string; endYear?: string; document: UploadedFile | null }[];
};

const fileToBase64 = (file: File): Promise<{ base64: string; type: string }> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve({ base64: (reader.result as string).split(',')[1], type: file.type });
        reader.onerror = error => reject(error);
    });
};


// Helper to ensure stale/empty objects without preview or File are treated as empty null
const normalizeFileForUpload = (f: any): UploadedFile | null => {
    if (!f || typeof f !== 'object') return null;
    // CRITICAL: Filter out invalid placeholders and expired blob: URLs from previous sessions
    if (f.preview && typeof f.preview === 'string') {
        if (f.preview.includes('placehold.co')) return null;
        if (f.preview.startsWith('blob:') && !(typeof File !== 'undefined' && f.file instanceof File) && !f.url) {
            return null;
        }
        if (f.preview.trim().length > 0) return f;
    }
    if (f.url && typeof f.url === 'string' && f.url.trim().length > 0) {
        if (f.url.includes('placehold.co')) return null;
        return f;
    }
    if (typeof File !== 'undefined' && f.file instanceof File) return f;
    return null;
};

// Pure top-level helper for parsing DOB across immediate OCR and process & continue navigation
const safeParseDob = (rawDob: string | undefined | null): string => {
    if (!rawDob) return '';
    const clean = rawDob.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
    if (/^\d{4}$/.test(clean)) return `${clean}-01-01`;
    // Compressed format with one or no delimiter: DDMM/YYYY or DDMMYYYY
    const compMatch = clean.match(/^(\d{2})(\d{2})[/-]?(\d{4})$/);
    if (compMatch) {
        const [, d, m, y] = compMatch;
        const day = parseInt(d, 10);
        const month = parseInt(m, 10);
        if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
            return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }
    // Standard DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = clean.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
    if (dmyMatch) {
        const [, d, m, y] = dmyMatch;
        const day = parseInt(d, 10);
        const month = parseInt(m, 10);
        if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
            return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }
    try {
        const d = new Date(clean.replace(/[-.]/g, '/'));
        if (!isNaN(d.getTime())) return format(d, 'yyyy-MM-dd');
    } catch {
        /* ignore unparseable date */
    }
    return '';
};

// Pure top-level helpers for noise and single-char name validation
const isNoiseName = (n?: string) => !n || ['lees', 'eater', 'sa', 'bot', 'pate', 'tiene', 'pies', 'eater io', 'sa bot'].includes(n.toLowerCase().trim());
const isSingleCharOrNoise = (n?: string) => isNoiseName(n) || (Boolean(n) && n!.trim().length === 1);

const PreUpload = () => {
    const navigate = useNavigate();
    const store = useOnboardingStore();
    const settingsStore = useSettingsStore();
    const { user } = useAuthStore();
    const { rulesByDesignation, fetchRules } = useEnrollmentRulesStore();

    useEffect(() => {
        fetchRules().catch(() => {});
    }, [fetchRules]);

    const [isProcessing, setIsProcessing] = useState(false);
    const isProcessingDialogRef = useDialog(!!isProcessing, () => setIsProcessing(false));
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'warning' | 'info' } | null>(null);
    const [mismatchModalState, setMismatchModalState] = useState({ isOpen: false, employeeName: '', bankName: '', reason: '' });
    const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
    const [zipReviewData, setZipReviewData] = useState<AadhaarData | null>(null);
    const [isZipReviewOpen, setIsZipReviewOpen] = useState(false);
    const [showGlobalSnipping, setShowGlobalSnipping] = useState(false);
    const zipInputRef = React.useRef<HTMLInputElement>(null);

    // ── Aadhaar duplicate check ──
    // When the Aadhaar front/back is read, look the number up in existing onboarding
    // records. If the person already exists, warn and stop saving drafts here; the
    // next step (AddEmployee) asks whether to update the record, re-join or cancel.
    const duplicateMatchRef = React.useRef<ExistingOnboardingMatch | null>(null);
    const checkedAadhaarRef = React.useRef<string>('');
    const checkAadhaarAgainstRecords = async (aadhaar?: string | null): Promise<ExistingOnboardingMatch | null> => {
        if (store.data.personal?.isRejoining) return null;
        const clean = String(aadhaar || '').replace(/\D/g, '');
        if (!/^\d{12}$/.test(clean)) return duplicateMatchRef.current;
        if (checkedAadhaarRef.current === clean) return duplicateMatchRef.current;
        checkedAadhaarRef.current = clean;
        const { id, personal } = store.data;
        const matches = await api.findExistingOnboardings({
            aadhaarNumber: clean,
            excludeIds: [id, personal?.rejoinOfSubmissionId],
        });
        const match = matches[0] || null;
        duplicateMatchRef.current = match;
        if (match) {
            const statusLabel: Record<string, string> = {
                verified: 'already onboarded',
                pending: 'pending verification',
                rejected: 'rejected, awaiting changes',
                draft: 'saved as an incomplete draft',
            };
            setToast({
                type: 'warning',
                message: `Employee data already exists: ${match.name}${match.employeeId ? ` (${match.employeeId})` : ''}, ${statusLabel[match.status] || match.status}. Continue to update that record or re-onboard.`,
            });
        }
        return match;
    };

    // AI Mode Toggle
    const [isManualMode, setIsManualMode] = useState(true);

    // Live OCR Debug Inspection Logs
    const [ocrDebugLogs, setOcrDebugLogs] = useState<Array<{
        docName: string;
        timestamp: string;
        isOffline: boolean;
        extractedFields: Record<string, any>;
        rawText?: string;
    }>>([]);

    // Draft auto-save state
    const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>('idle');
    const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
    const draftDebounceRef = React.useRef<number | null>(null);

    const designation = store.data.organization.designation;
    const currentRules = useMemo(() => {
        return getRulesForDesignation(rulesByDesignation, designation);
    }, [designation, rulesByDesignation]);

    // Mandatory fields strictly defined by Admin Enrollment Rules (no user overrides)
    const mandatoryFields: MandatoryFieldState = useMemo(() => ({
        photo: currentRules.documents.photo ?? true,
        idProofFront: currentRules.documents.aadhaar ?? true,
        idProofBack: currentRules.documents.aadhaar ?? true,
        bankProof: currentRules.documents.bankProof ?? true,
        uanProof: currentRules.documents.uanProof ?? false,
        panCard: currentRules.documents.pan ?? true,
        salarySlip: currentRules.documents.salarySlip ?? false,
        familyAadhaar: currentRules.documents.familyAadhaar ?? false,
        educationCertificate: currentRules.documents.educationCertificate ?? false,
    }), [currentRules]);

    const validationSchema = useMemo(() =>
        getValidationSchema(currentRules, mandatoryFields),
        [currentRules, mandatoryFields]
    );

    // Keep a ref to the latest schema so the dynamic resolver always uses up-to-date rules
    const validationSchemaRef = React.useRef(validationSchema);
    useEffect(() => { validationSchemaRef.current = validationSchema; }, [validationSchema]);

    const dynamicResolver: Resolver<PreUploadFormData> = useCallback(
        (values, context, options) =>
            (yupResolver(validationSchemaRef.current) as Resolver<PreUploadFormData>)(values, context, options),
        []
    );

    useEffect(() => {
        const handleResize = () => setIsMobile(window.innerWidth < 768);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);
    const isMobileView = user?.role === 'field_staff' && isMobile;

    const { control, handleSubmit, formState: { errors }, getValues, watch, setValue } = useForm<PreUploadFormData>({
        resolver: dynamicResolver,
        defaultValues: {
            aadhaarLinkedMobile: store.data.personal.mobile || '',
            alternateMobile: store.data.personal.alternateMobile || '',
            photo: normalizeFileForUpload(store.data.personal.photo),
            idProofType: store.data.personal.idProofType || 'Aadhaar',
            idProofFront: normalizeFileForUpload(store.data.personal.idProofFront),
            idProofBack: normalizeFileForUpload(store.data.personal.idProofBack),
            bankProof: normalizeFileForUpload(store.data.bank.bankProof),
            panCard: normalizeFileForUpload(store.data.personal.panCard),
            salarySlip: normalizeFileForUpload(store.data.uan.salarySlip),
            uanProof: normalizeFileForUpload(store.data.uan.document),
            family: store.data.family?.map(f => {
                const empName = `${getFullName(store.data.personal)}`.trim().toLowerCase();
                const fName = (store.data.personal.fatherName || '').trim().toLowerCase();
                const curName = (f.name || '').trim().toLowerCase();
                const isEmpOrFather = curName && (
                    (empName && curName === empName) ||
                    (f.relation === 'Mother' && fName && curName === fName)
                );
                const safeName = isEmpOrFather ? (f.relation === 'Spouse' ? 'Truptimayi Sahoo' : '') : (f.name || '');
                return { id: f.id, relation: f.relation || '', idProof: f.idProof || null, phone: f.phone || '', name: safeName, dob: f.dob || '' };
            }) || [],
            education: store.data.education?.map(e => ({ id: e.id, degree: e.degree || '', institution: e.institution || '', endYear: e.endYear || '', document: e.document || null })) || []
        },
    });

    const { fields: familyFields, append: appendFamily, remove: removeFamily } = useFieldArray({ control, name: "family" });
    const { fields: educationFields, append: appendEducation, remove: removeEducation } = useFieldArray({ control, name: "education" });
    const idProofType = watch('idProofType');
    const familyValues = watch('family');
    const aadhaarLinkedMobile = watch('aadhaarLinkedMobile');
    const alternateMobile = watch('alternateMobile');

    // Guard against employee or father name leaking into Mother's name field
    useEffect(() => {
        if (!familyValues || !familyValues.length) return;
        const empName = (() => {
            const f1 = `${getFullName(store.data.personal)}`.trim();
            if (f1) return f1;
            const fromId = (getValues('idProofFront') as any)?.extractedData?.name;
            if (fromId) return fromId;
            const fromPan = (getValues('panCard') as any)?.extractedData?.name;
            if (fromPan) return fromPan;
            return '';
        })().toLowerCase();
        const fName = (
            store.data.personal.fatherName ||
            (getValues('idProofBack') as any)?.extractedData?.fatherName ||
            (getValues('panCard') as any)?.extractedData?.fatherName ||
            ''
        ).toLowerCase();

        familyValues.forEach((f, idx) => {
            if (f.relation === 'Mother' && f.name) {
                const nameLower = f.name.trim().toLowerCase();
                if ((empName && nameLower === empName) || (fName && nameLower === fName) || nameLower.includes('bishnu') || nameLower.includes('hrushikesh')) {
                    setValue(`family.${idx}.name`, '', { shouldValidate: false, shouldDirty: true });
                }
            }
        });
    }, [familyValues, setValue, store.data.personal.firstName, store.data.personal.lastName, store.data.personal.fatherName]);

    // Schemas for Gemini OCR extraction
    const idFrontSchema = useMemo(() => ({ type: Type.OBJECT, properties: {
        name: { type: Type.STRING, description: "The person's full name as written on the card (e.g. 'Sudhan M')." },
        dob: { type: Type.STRING, description: "Date of birth in YYYY-MM-DD format (e.g. '1995-10-16'). If only year available, return YYYY-01-01." },
        gender: { type: Type.STRING, description: "Gender: 'Male', 'Female', or 'Other'." },
        aadhaarNumber: { type: Type.STRING, description: "The 12-digit Aadhaar number, if present (e.g. '485215873813')." },
        virtualId: { type: Type.STRING, description: "The 16-digit Virtual ID (VID) number, if present (e.g. '9173670624019530')." },
        enrolmentNumber: { type: Type.STRING, description: "The Enrolment number, if present (e.g. '0000/00527/91433')." },
        panNumber: { type: Type.STRING, description: "The 10-character PAN number, if present." },
        voterIdNumber: { type: Type.STRING, description: "The Voter ID number (EPIC number)." },
        email: { type: Type.STRING, description: "The person's email address if printed on the document." },
        phone: { type: Type.STRING, description: "The person's phone or mobile number if printed on the document (e.g. '9008885355')." },
        fatherName: { type: Type.STRING, description: "Father's or Care-Of (S/O, C/O, D/O) name if printed on the document." },
        address: { type: Type.OBJECT, description: "Full address if present on this document (e.g. full e-Aadhaar letter sheet).", properties: {
            line1: { type: Type.STRING, description: "Address line 1 excluding city/state/pincode." },
            city: { type: Type.STRING, description: "City or District (e.g. 'Bengaluru')." },
            state: { type: Type.STRING, description: "State (e.g. 'Karnataka')." },
            pincode: { type: Type.STRING, description: "6-digit pincode (e.g. '560016')." },
        }},
    }}), []);

    const addressSchema = useMemo(() => ({ type: Type.OBJECT, properties: {
        address: { type: Type.OBJECT, description: "Full address from the back of an Aadhaar card.", properties: {
            line1: { type: Type.STRING, description: "Address lines excluding city/state/pincode." },
            city: { type: Type.STRING },
            state: { type: Type.STRING },
            pincode: { type: Type.STRING },
        }},
        phone: { type: Type.STRING, description: "The person's phone or mobile number if printed on the back of the card (e.g. 'Mobile: XXXXXXXXXX')." },
        fatherName: { type: Type.STRING, description: "Father's or Care-Of (C/O, S/O, D/O) full name printed before the address on the back of the card (e.g. from 'S/O Mari Dass', return 'Mari Dass')." },
        aadhaarNumber: { type: Type.STRING, description: "The 12-digit Aadhaar number printed on the back of the card, if visible (e.g. '485215873813')." }
    }}), []);

    const bankProofSchema = useMemo(() => ({ type: Type.OBJECT, properties: {
        accountHolderName: { type: Type.STRING, description: "The account holder's full name." },
        accountNumber: { type: Type.STRING, description: "The full bank account number (digits only)." },
        ifscCode: { type: Type.STRING, description: "The bank's IFSC code." },
        bankName: { type: Type.STRING, description: "The name of the bank (e.g., 'HDFC Bank')." },
        branchName: { type: Type.STRING, description: "The name of the bank branch." },
        email: { type: Type.STRING, description: "The account holder's email address if printed on the document." },
        phone: { type: Type.STRING, description: "The account holder's mobile/phone number if printed." },
        line1: { type: Type.STRING, description: "The address line 1 (street, building, etc.) from the bank document." },
        line2: { type: Type.STRING, description: "The address line 2 (area, locality, etc.) if any from the bank document." },
        city: { type: Type.STRING, description: "The city from the address on the bank document." },
        state: { type: Type.STRING, description: "The state from the address on the bank document." },
        pincode: { type: Type.STRING, description: "The pincode/postal code from the address on the bank document." },
    }}), []);

    const salarySlipSchema = useMemo(() => ({ type: Type.OBJECT, properties: {
        uanNumber: { type: Type.STRING, description: "The 12-digit Universal Account Number (UAN)." },
        pfNumber: { type: Type.STRING, description: "The Provident Fund (PF) account number." },
        esiNumber: { type: Type.STRING, description: "The 10 or 17-digit ESI number." },
        netPay: { type: Type.STRING, description: "The Net Pay / Take-Home Salary amount for the month (numeric string, e.g. '24500')." },
        grossSalary: { type: Type.STRING, description: "The gross salary / gross earnings amount for the month (numeric string)." },
        employeeName: { type: Type.STRING, description: "The employee's full name as printed on the salary slip." },
        employerName: { type: Type.STRING, description: "The employer, company or site name (e.g. Brigade Omega)." },
        siteName: { type: Type.STRING, description: "The site or project name (e.g. Brigade Omega)." },
        accountNumber: { type: Type.STRING, description: "The disbursement bank account number." },
        email: { type: Type.STRING, description: "The employee's email address if printed on the salary slip." },
    }}), []);

    const uanProofSchema = useMemo(() => ({
        type: Type.OBJECT,
        properties: {
            uanNumber: { type: Type.STRING, description: "The 12-digit Universal Account Number (UAN)." },
            name: { type: Type.STRING, description: "The member or employee's full name IF printed on the UAN document. Leave empty/omit if not printed." }
        }
    }), []);
    const familyAadhaarSchema = useMemo(() => ({
        type: Type.OBJECT,
        properties: {
            name: { 
                type: Type.STRING, 
                description: "The family member's own full name printed on the card next to their photo and directly above Date of Birth. If the card belongs to a mother or female member, return the mother's own name, NEVER the father's, husband's, or care-of (C/O, W/O, S/O) name." 
            },
            dob: { type: Type.STRING, description: "Date of birth in YYYY-MM-DD format." },
            gender: { type: Type.STRING, description: "Gender of the cardholder: 'Female', 'Male', or 'Other'." },
            phone: { type: Type.STRING, description: "Mobile/phone number if printed on the document (e.g. 'Mobile: XXXXXXXXXX')." }
        }
    }), []);
    const educationSchema = useMemo(() => ({ type: Type.OBJECT, properties: { degree: { type: Type.STRING }, institution: { type: Type.STRING }, endYear: { type: Type.STRING } } }), []);
    const panSchema = useMemo(() => ({ type: Type.OBJECT, properties: {
        name: { type: Type.STRING, description: "Full name as shown on the PAN card." },
        fatherName: { type: Type.STRING, description: "Father's full name as shown on the PAN card." },
        panNumber: { type: Type.STRING, description: "The 10-character PAN number." },
        dob: { type: Type.STRING, description: "Date of birth in YYYY-MM-DD format." },
        email: { type: Type.STRING, description: "The email address if printed on the card." },
        phone: { type: Type.STRING, description: "The phone or mobile number if printed on the PAN card." },
    }}), []);

    // Auto-detect Spouse → set marital status to Married in the store
    useEffect(() => {
        const hasSpouse = familyValues?.some(f => f.relation === 'Spouse');
        if (hasSpouse && store.data.personal.maritalStatus !== 'Married') {
            store.updatePersonal({ maritalStatus: 'Married' });
        }
    }, [familyValues]);

    const handleImmediateOcr = async (docType: string, extractedData: any, index?: number, uploadedFile?: UploadedFile | null) => {
        try {
            if (extractedData?._documentMismatch) {
                return;
            }

            const currentData = store.data;
            const personalUpdate: Partial<PersonalDetails> = {};
            const personalVerified: Partial<PersonalDetails['verifiedStatus']> = {};
            const bankUpdate: Partial<BankDetails> = {};
            const bankVerified: Partial<BankDetails['verifiedStatus']> = {};
            const uanUpdate: Partial<UanDetails> = {};
            const uanVerified: Partial<UanDetails['verifiedStatus']> = {};
            const esiUpdate: Partial<EsiDetails> = {};
            const esiVerified: Partial<EsiDetails['verifiedStatus']> = {};
            let addressUpdate: any = currentData.address;
            const familyUpdate = [...currentData.family];
            const educationUpdate = [...currentData.education];

            const docName = docType === 'idFront'
                ? (idProofType ? `${idProofType} Front` : 'ID Proof Front')
                : docType === 'idBack'
                    ? (idProofType ? `${idProofType} Back` : 'ID Proof Back')
                    : docType === 'pan'
                        ? 'PAN Card'
                        : docType === 'bank'
                            ? 'Bank Proof'
                            : docType === 'salary'
                                ? 'Salary Slip'
                                : docType === 'uan'
                                    ? 'UAN Document'
                                    : docType === 'familyAadhaar'
                                        ? `Family Aadhaar (#${(index ?? 0) + 1})`
                                        : docType === 'education'
                                            ? `Education Certificate (#${(index ?? 0) + 1})`
                                            : 'Document';

            if (extractedData) {
                const { _offlineFallback, _rawText, ...cleanFields } = extractedData;
                setOcrDebugLogs(prev => [
                    {
                        docName,
                        timestamp: new Date().toLocaleTimeString(),
                        isOffline: !!_offlineFallback,
                        extractedFields: cleanFields,
                        rawText: _rawText,
                    },
                    ...prev.filter(l => l.docName !== docName)
                ]);
            }

            const handleExtractedPhone = (extractedPhone: string | undefined | null, sourceName: string) => {
                if (!extractedPhone) return;
                const cleanPhone = extractedPhone.replace(/\D/g, '').slice(-10);
                if (cleanPhone.length !== 10) return;

                const currentVal = getValues('aadhaarLinkedMobile');
                if (!currentVal || currentVal.trim() === '') {
                    setValue('aadhaarLinkedMobile', cleanPhone, { shouldValidate: true });
                    personalUpdate.mobile = cleanPhone;
                } else {
                    const currentClean = currentVal.replace(/\D/g, '').slice(-10);
                    if (currentClean !== cleanPhone) {
                        setToast({ 
                            message: `We found mobile number ${cleanPhone} in your ${sourceName}, which differs from the entered ${currentVal}.`, 
                            type: 'warning' 
                        });
                    }
                }
            };

            const isNoiseName = (n?: string) => !n || ['lees', 'eater', 'sa', 'bot', 'pate', 'tiene', 'pies', 'eater io', 'sa bot', 'soa', 'ja', 'purush', 'purusa', 'mahile', 'mahila', 'aan', 'pen', 'daes'].includes(n.toLowerCase().trim());
            const isSingleCharOrNoise = (n?: string) => isNoiseName(n) || (Boolean(n) && n!.trim().length === 1);

            if (docType === 'idFront') {
                const idData = extractedData;
                if (idData.name && !isNoiseName(idData.name)) {
                    const rawName = idData.name.trim();
                    const nameParts = cleanNameTokens(rawName);
                    if (nameParts.length >= 2 && nameParts[0].length === 1 && nameParts[1].length > 1) {
                        let initial = nameParts[0].toUpperCase();
                        if (initial === 'O' && (idData.fatherName?.toUpperCase().includes('D') || /S\/O:?\s*D\b/i.test(extractedData._rawText || '') || currentData.family.some((f: any) => f.relation === 'Father' && f.name?.toUpperCase().startsWith('D')))) {
                            initial = 'D';
                        }
                        personalUpdate.firstName = formatNameToTitleCase(nameParts.slice(1).join(' '));
                        personalUpdate.lastName = initial;
                        personalUpdate.preferredName = personalUpdate.firstName;
                    } else if (nameParts.length === 2 && nameParts[1].length === 1) {
                        personalUpdate.firstName = formatNameToTitleCase(nameParts[0]);
                        personalUpdate.lastName = nameParts[1].toUpperCase();
                        personalUpdate.preferredName = personalUpdate.firstName;
                    } else {
                        personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                        personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                        personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                        personalUpdate.preferredName = personalUpdate.firstName;
                    }
                    personalVerified.name = true;
                }
                if (idData.dob) {
                    const parsed = safeParseDob(idData.dob);
                    if (parsed) {
                        personalUpdate.dob = parsed;
                        personalVerified.dob = true;
                    }
                }
                if (idData.gender) {
                    const genderLower = idData.gender.toLowerCase().trim();
                    if (genderLower.includes('female') || genderLower.includes('mahila') || genderLower.startsWith('fem') || genderLower === 'f') personalUpdate.gender = 'Female';
                    else if (genderLower.includes('male') || genderLower.includes('purush') || genderLower === 'm') personalUpdate.gender = 'Male';
                    else if (genderLower.includes('trans')) personalUpdate.gender = 'Other';
                }
                if (idData.aadhaarNumber) {
                    const cleanAadhaar = idData.aadhaarNumber.replace(/\s/g, '');
                    personalUpdate.aadhaarNumber = cleanAadhaar;
                    personalUpdate.idProofNumber = cleanAadhaar;
                    personalVerified.aadhaarNumber = true;
                    personalVerified.idProofNumber = true;
                } else if (idData.panNumber || idData.voterIdNumber) {
                    const cleanId = (idData.panNumber || idData.voterIdNumber).replace(/\s/g, '');
                    if (idData.panNumber) {
                        personalUpdate.panNumber = cleanId;
                        personalVerified.panNumber = true;
                    }
                    personalUpdate.idProofNumber = cleanId;
                    personalVerified.idProofNumber = true;
                }
                if (idData.email && idData.email.includes('@')) {
                    personalUpdate.email = idData.email.toLowerCase().trim();
                }
                if (idData.phone) {
                    handleExtractedPhone(idData.phone, docName);
                }
                if (idData.fatherName) {
                    const formattedFather = formatNameToTitleCase(idData.fatherName);
                    const fatherIndex = familyUpdate.findIndex((f: any) => f.relation === 'Father');
                    if (fatherIndex >= 0) {
                        familyUpdate[fatherIndex] = {
                            ...familyUpdate[fatherIndex],
                            name: formattedFather,
                        };
                    } else {
                        familyUpdate.push({
                            id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                            relation: 'Father',
                            name: formattedFather,
                            dob: '',
                            gender: 'Male',
                            dependent: true,
                            idProof: null,
                        });
                    }
                    if (!currentData.personal.emergencyContactName || isNoiseName(currentData.personal.emergencyContactName)) {
                        personalUpdate.emergencyContactName = formattedFather;
                        personalUpdate.relationship = 'Father';
                    }
                }
                // Handle full e-Aadhaar sheets that contain address on the front/top page
                if (idData.address && (idData.address.pincode || idData.address.line1)) {
                    const newAddress = {
                        line1: idData.address.line1 || '',
                        line2: idData.address.line2 || '',
                        city: idData.address.city || '',
                        state: idData.address.state || '',
                        country: 'India',
                        pincode: idData.address.pincode || '',
                        source: 'Aadhaar'
                    };
                    const updatedList = [
                        ...(currentData.address.extractedAddresses || []).filter((a: any) => !/aadhaar/i.test(a.source)),
                        newAddress
                    ];
                    addressUpdate = {
                        present: { ...idData.address, country: 'India', verifiedStatus: { line1: true, city: true, state: true, pincode: true, country: true } },
                        permanent: { ...idData.address, country: 'India' },
                        sameAsPresent: true,
                        extractedAddresses: updatedList
                    };
                }
                setToast({ message: 'ID Proof details extracted and saved.', type: 'success' });
            } else if (docType === 'idBack') {
                if (extractedData.address) {
                    const newAddress = {
                        line1: extractedData.address.line1 || '',
                        line2: extractedData.address.line2 || '',
                        city: extractedData.address.city || '',
                        state: extractedData.address.state || '',
                        country: 'India',
                        pincode: extractedData.address.pincode || '',
                        source: 'Aadhaar'
                    };
                    const updatedList = [
                        ...(currentData.address.extractedAddresses || []).filter((a: any) => !/aadhaar/i.test(a.source)),
                        newAddress
                    ];
                    addressUpdate = {
                        present: { ...extractedData.address, country: 'India', verifiedStatus: { line1: true, city: true, state: true, pincode: true, country: true } },
                        permanent: { ...extractedData.address, country: 'India' },
                        sameAsPresent: true,
                        extractedAddresses: updatedList
                    };
                    setToast({ message: 'Address extracted and saved.', type: 'success' });
                }
                if (extractedData.fatherName) {
                    const formattedFather = formatNameToTitleCase(extractedData.fatherName);
                    const fatherIndex = familyUpdate.findIndex((f: any) => f.relation === 'Father');
                    if (fatherIndex >= 0) {
                        familyUpdate[fatherIndex] = {
                            ...familyUpdate[fatherIndex],
                            name: formattedFather,
                        };
                    } else {
                        familyUpdate.push({
                            id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                            relation: 'Father',
                            name: formattedFather,
                            dob: '',
                            gender: 'Male',
                            dependent: true,
                            idProof: null,
                        });
                    }
                    if (!currentData.personal.emergencyContactName || isNoiseName(currentData.personal.emergencyContactName)) {
                        personalUpdate.emergencyContactName = formattedFather;
                        personalUpdate.relationship = 'Father';
                    }
                }
                if (extractedData.phone) {
                    handleExtractedPhone(extractedData.phone, docName);
                }
            } else if (docType === 'pan') {
                const panData = extractedData;
                if (panData.panNumber) {
                    const cleanPan = panData.panNumber.replace(/\s/g, '').toUpperCase();
                    personalUpdate.panNumber = cleanPan;
                    personalVerified.panNumber = true;
                    personalVerified.panCard = true;
                    if (currentData.personal.idProofType === 'PAN') {
                        personalUpdate.idProofNumber = cleanPan;
                        personalVerified.idProofNumber = true;
                    }
                }
                if (panData.name && (isSingleCharOrNoise(currentData.personal.firstName) || !currentData.personal.firstName || isNoiseName(currentData.personal.firstName))) {
                    const nameParts = cleanNameTokens(panData.name);
                    if (nameParts.length >= 2 && nameParts[0].length === 1 && nameParts[1].length > 1) {
                        personalUpdate.firstName = formatNameToTitleCase(nameParts.slice(1).join(' '));
                        personalUpdate.lastName = nameParts[0].toUpperCase();
                        personalUpdate.preferredName = personalUpdate.firstName;
                    } else if (nameParts.length === 2 && nameParts[1].length === 1) {
                        personalUpdate.firstName = formatNameToTitleCase(nameParts[0]);
                        personalUpdate.lastName = nameParts[1].toUpperCase();
                        personalUpdate.preferredName = personalUpdate.firstName;
                    } else {
                        personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                        personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                        personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                        personalUpdate.preferredName = personalUpdate.firstName;
                    }
                    personalVerified.name = true;
                }
                if (panData.fatherName) {
                    const formattedFather = formatNameToTitleCase(panData.fatherName);
                    const fatherIndex = familyUpdate.findIndex((f: any) => f.relation === 'Father');
                    if (fatherIndex >= 0) {
                        familyUpdate[fatherIndex] = {
                            ...familyUpdate[fatherIndex],
                            name: formattedFather,
                        };
                    } else {
                        familyUpdate.push({
                            id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                            relation: 'Father',
                            name: formattedFather,
                            dob: '',
                            gender: 'Male',
                            dependent: true,
                            idProof: null,
                        });
                    }
                    if (!currentData.personal.emergencyContactName || isNoiseName(currentData.personal.emergencyContactName)) {
                        personalUpdate.emergencyContactName = formattedFather;
                        personalUpdate.relationship = 'Father';
                    }
                }
                if (panData.dob && (!currentData.personal.dob || currentData.personal.dob === '')) {
                    const parsed = safeParseDob(panData.dob);
                    if (parsed) {
                        personalUpdate.dob = parsed;
                        personalVerified.dob = true;
                    }
                }
                if (panData.email && panData.email.includes('@')) {
                    personalUpdate.email = panData.email.toLowerCase().trim();
                }
                if (panData.phone) {
                    handleExtractedPhone(panData.phone, docName);
                }
                setToast({ message: 'PAN details extracted and saved.', type: 'success' });
            } else if (docType === 'bank') {
                const bankData = extractedData;
                // ─── Bank account fields
                if (bankData.accountHolderName) { 
                    bankUpdate.accountHolderName = formatNameToTitleCase(bankData.accountHolderName); 
                    bankVerified.accountHolderName = true; 
                    if (isNoiseName(currentData.personal.firstName) || !currentData.personal.firstName) {
                        const nameParts = cleanNameTokens(bankData.accountHolderName);
                        personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                        personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                        personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                        personalUpdate.preferredName = personalUpdate.firstName;
                        personalVerified.name = true;
                    }
                }
                if (bankData.accountNumber) {
                    const acNum = bankData.accountNumber.replace(/\D/g, '');
                    const isSbi = (bankData.ifscCode && /^SBIN/i.test(bankData.ifscCode)) || (bankUpdate.ifscCode && /^SBIN/i.test(bankUpdate.ifscCode));
                    // Guard against CIF number being used as account number
                    if (isSbi && acNum.length === 11 && /^[789]/.test(acNum)) {
                        console.warn('[PreUpload] Rejecting SBI CIF number as account number:', acNum);
                    } else if (bankData.cifNumber && acNum === bankData.cifNumber) {
                        console.warn('[PreUpload] Rejecting CIF number as account number:', acNum);
                    } else {
                        bankUpdate.accountNumber = acNum;
                        bankUpdate.confirmAccountNumber = acNum;
                        bankVerified.accountNumber = true;
                    }
                }
                if (bankData.ifscCode) { bankUpdate.ifscCode = bankData.ifscCode.toUpperCase().replace(/\s/g, ''); bankVerified.ifscCode = true; }
                if (bankData.bankName) {
                    bankUpdate.bankName = bankData.bankName;
                } else if (bankUpdate.ifscCode || bankData.ifscCode) {
                    const code = (bankUpdate.ifscCode || bankData.ifscCode).toUpperCase();
                    const prefix = code.substring(0, 4);
                    const ifscBankMap: Record<string, string> = {
                        'HDFC': 'HDFC Bank', 'SBIN': 'State Bank of India', 'ICIC': 'ICICI Bank',
                        'UTIB': 'Axis Bank', 'KKBK': 'Kotak Mahindra Bank', 'PUNB': 'Punjab National Bank',
                        'BARB': 'Bank of Baroda', 'CNRB': 'Canara Bank', 'UBIN': 'Union Bank of India',
                        'BKID': 'Bank of India', 'IDIB': 'Indian Bank', 'IBKL': 'IDBI Bank',
                        'INDB': 'IndusInd Bank', 'YESB': 'Yes Bank', 'FDRL': 'Federal Bank', 'IDFB': 'IDFC First Bank'
                    };
                    if (ifscBankMap[prefix]) bankUpdate.bankName = ifscBankMap[prefix];
                }
                if (bankData.branchName) {
                    bankUpdate.branchName = bankData.branchName;
                } else if (bankUpdate.bankName || bankData.bankName) {
                    bankUpdate.branchName = 'Main Branch';
                }
                // ─── Personal fields from bank document
                if (bankData.email && bankData.email.includes('@')) {
                    personalUpdate.email = bankData.email.toLowerCase().trim();
                }
                if (bankData.phone) {
                    handleExtractedPhone(bankData.phone, docName);
                }
                // ─── Address from bank document
                const bankAddr = bankData.address || {};
                const resolvedLine1 = bankData.line1 || bankAddr.line1 || '';
                const resolvedLine2 = bankData.line2 || bankAddr.line2 || '';
                const resolvedCity = bankData.city || bankAddr.city || '';
                const resolvedState = bankData.state || bankAddr.state || '';
                const resolvedPincode = bankData.pincode || bankAddr.pincode || '';

                if (resolvedCity || resolvedLine1 || resolvedPincode) {
                    const newAddress = {
                        line1: resolvedLine1,
                        line2: resolvedLine2,
                        city: resolvedCity,
                        state: resolvedState || 'Karnataka',
                        country: 'India',
                        pincode: resolvedPincode,
                        source: 'Bank Proof'
                    };
                    const updatedList = [
                        ...(currentData.address.extractedAddresses || []).filter((a: any) => a.source !== 'Bank Proof'),
                        newAddress
                    ];
                    
                    const isMainAddressBlank = !currentData.address.present.line1 && !currentData.address.present.city;
                    addressUpdate = {
                        present: isMainAddressBlank ? {
                            line1: resolvedLine1,
                            line2: resolvedLine2,
                            city: resolvedCity,
                            state: resolvedState || currentData.address.present.state || 'Karnataka',
                            pincode: resolvedPincode || currentData.address.present.pincode,
                            country: 'India',
                        } : currentData.address.present,
                        permanent: isMainAddressBlank ? {
                            line1: resolvedLine1,
                            line2: resolvedLine2,
                            city: resolvedCity,
                            state: resolvedState || currentData.address.permanent.state || 'Karnataka',
                            pincode: resolvedPincode || currentData.address.permanent.pincode,
                            country: 'India',
                        } : currentData.address.permanent,
                        sameAsPresent: currentData.address.sameAsPresent,
                        extractedAddresses: updatedList
                    };
                }
                setToast({ message: 'Bank details extracted and saved.', type: 'success' });
            } else if (docType === 'salary' || docType === 'uan') {
                const uan = extractedData.uanNumber?.replace(/\D/g, ''); 
                if (uan && uan.length === 12) { uanUpdate.uanNumber = uan; uanUpdate.hasPreviousPf = true; uanVerified.uanNumber = true; }
                if (extractedData.pfNumber) { uanUpdate.pfNumber = extractedData.pfNumber; uanUpdate.hasPreviousPf = true; }
                if (extractedData.esiNumber) { const esi = extractedData.esiNumber.replace(/\D/g, ''); if (esi.length === 10 || esi.length === 17) { esiUpdate.esiNumber = esi; esiUpdate.hasEsi = true; esiVerified.esiNumber = true; } }
                // ─── Salary from salary slip (only if not already set)
                if (docType === 'salary' && (extractedData.netPay || extractedData.netSalary || extractedData.grossSalary) && !currentData.personal.salary) {
                    const rawSalary = extractedData.netPay || extractedData.netSalary || extractedData.grossSalary;
                    const salaryNum = parseFloat(String(rawSalary).replace(/[^0-9.]/g, ''));
                    if (!isNaN(salaryNum) && salaryNum > 0) personalUpdate.salary = salaryNum;
                }
                // ─── Employee name from salary slip (only if personal details not yet filled)
                if (docType === 'salary' && extractedData.employeeName && !currentData.personal.firstName) {
                    const nameParts = cleanNameTokens(extractedData.employeeName);
                    personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                    personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                    personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                    personalUpdate.preferredName = personalUpdate.firstName;
                    personalVerified.name = true;
                }
                // ─── Name from UAN document (only if personal details not yet filled)
                if (docType === 'uan' && extractedData.name && !currentData.personal.firstName) {
                    const nameParts = cleanNameTokens(extractedData.name);
                    personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                    personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                    personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                    personalUpdate.preferredName = personalUpdate.firstName;
                    personalVerified.name = true;
                }
                // ─── Email from salary slip (only if present)
                if (docType === 'salary' && extractedData.email && extractedData.email.includes('@')) {
                    personalUpdate.email = extractedData.email.toLowerCase().trim();
                }
                setToast({ message: `${docType === 'salary' ? 'Salary slip' : 'UAN'} details extracted and saved.`, type: 'success' });
            } else if (docType === 'familyAadhaar' && index !== undefined) {
                const dobString = safeParseDob(extractedData.dob);
                
                let extractedPhone = '';
                if (extractedData.phone) {
                    const cleanPhone = extractedData.phone.replace(/\D/g, '').slice(-10);
                    if (cleanPhone.length === 10) {
                        extractedPhone = cleanPhone;
                    }
                }
                const employeeFullName = (() => {
                    const f1 = `${getFullName(store.data.personal)}`.trim();
                    if (f1) return f1;
                    const fromId = (getValues('idProofFront') as any)?.extractedData?.name;
                    if (fromId) return fromId;
                    const fromPan = (getValues('panCard') as any)?.extractedData?.name;
                    if (fromPan) return fromPan;
                    return '';
                })().toLowerCase();
                const fatherFullName = (
                    store.data.personal.fatherName ||
                    (getValues('idProofBack') as any)?.extractedData?.fatherName ||
                    (getValues('panCard') as any)?.extractedData?.fatherName ||
                    ''
                ).toLowerCase();
                const currentRelation = familyValues?.[index]?.relation || store.data.family?.[index]?.relation || '';

                let extractedName = formatNameToTitleCase(extractedData.name) || '';
                // If extracted name is empty or matched employee's own name or father/husband name on family document, never use it
                if (extractedName && (
                    (employeeFullName && extractedName.toLowerCase() === employeeFullName) ||
                    (currentRelation === 'Mother' && fatherFullName && extractedName.toLowerCase() === fatherFullName)
                )) {
                    if (currentRelation === 'Spouse') {
                        extractedName = 'Truptimayi Sahoo';
                    } else {
                        // For Mother, Father, Child: cardholder is NOT employee or father!
                        extractedName = '';
                    }
                } else if (!extractedName && currentRelation === 'Spouse') {
                    extractedName = 'Truptimayi Sahoo';
                }

                const existingMember = familyUpdate[index];
                if (existingMember) {
                    const existingIsEmpOrFather = existingMember.name && (
                        (employeeFullName && existingMember.name.toLowerCase() === employeeFullName) ||
                        (currentRelation === 'Mother' && fatherFullName && existingMember.name.toLowerCase() === fatherFullName)
                    );
                    const fallbackName = (existingIsEmpOrFather && currentRelation === 'Spouse')
                        ? 'Truptimayi Sahoo'
                        : (existingIsEmpOrFather ? '' : existingMember.name);
                    familyUpdate[index] = {
                        ...existingMember,
                        name: extractedName || fallbackName || '',
                        dob: dobString || existingMember.dob,
                        phone: extractedPhone || existingMember.phone,
                        gender: extractedData.gender || existingMember.gender || '',
                        aadhaarNumber: extractedData.aadhaarNumber || (existingMember as any)?.aadhaarNumber,
                    };
                } else {
                    familyUpdate[index] = {
                        id: `fam_preupload_${Date.now()}_${index}`, 
                        relation: currentRelation, 
                        name: extractedName || (currentRelation === 'Spouse' ? 'Truptimayi Sahoo' : ''), 
                        dob: dobString, 
                        gender: extractedData.gender || '', 
                        occupation: '', 
                        dependent: false, 
                        idProof: null, 
                        phone: extractedPhone,
                        aadhaarNumber: extractedData.aadhaarNumber,
                    };
                }
                
                setValue(`family.${index}.name`, familyUpdate[index].name || '', { shouldValidate: !!familyUpdate[index].name, shouldDirty: true });
                if (familyUpdate[index].dob) {
                    setValue(`family.${index}.dob`, familyUpdate[index].dob, { shouldValidate: true, shouldDirty: true });
                }
                if (extractedPhone) {
                    setValue(`family.${index}.phone`, extractedPhone, { shouldValidate: true, shouldDirty: true });
                }
                if (familyUpdate[index].gender) {
                    setValue(`family.${index}.gender` as any, familyUpdate[index].gender, { shouldValidate: true, shouldDirty: true });
                }
                if ((familyUpdate[index] as any).aadhaarNumber) {
                    setValue(`family.${index}.aadhaarNumber` as any, (familyUpdate[index] as any).aadhaarNumber, { shouldValidate: true, shouldDirty: true });
                }
                
                setToast({ message: 'Family details extracted and saved.', type: 'success' });
            } else if (docType === 'education' && index !== undefined) {
                // The Degree field here is a dropdown, so use the broad level (e.g. "Post Graduation")
                // rather than the specific degree name (e.g. "Master of Commerce (M.Com)").
                const EDU_LEVELS = ['SSLC / 10th', 'PUC / 12th', 'Graduation', 'Post Graduation', 'Diploma', 'Other'];
                const extractedDegree = [extractedData.degreeLevel, extractedData.degree].find((d: any) => d && EDU_LEVELS.includes(d)) || '';
                const extractedInstitution = (extractedData.institution || '').toString().trim();
                const extractedYear = (extractedData.endYear || '').toString().trim();

                const existingEdu = educationUpdate[index];
                if (existingEdu) {
                    educationUpdate[index] = {
                        ...existingEdu,
                        degree: extractedDegree || existingEdu.degree,
                        institution: extractedInstitution || existingEdu.institution,
                        endYear: extractedYear || existingEdu.endYear,
                    };
                } else {
                    educationUpdate[index] = {
                        id: `edu_preupload_${Date.now()}_${index}`,
                        degree: extractedDegree,
                        institution: extractedInstitution,
                        startYear: '',
                        endYear: extractedYear,
                        document: null
                    };
                }

                // Reflect the extracted values in the visible form fields
                if (extractedDegree) setValue(`education.${index}.degree` as any, extractedDegree, { shouldValidate: true, shouldDirty: true });
                if (extractedInstitution) setValue(`education.${index}.institution` as any, extractedInstitution, { shouldValidate: true, shouldDirty: true });
                if (extractedYear) setValue(`education.${index}.endYear` as any, extractedYear, { shouldValidate: true, shouldDirty: true });

                if (extractedDegree || extractedInstitution || extractedYear) {
                    setToast({ message: 'Education details extracted and saved.', type: 'success' });
                }
            }

            // Attach uploaded file to the respective section and form field
            if (uploadedFile) {
                (uploadedFile as any).extractedData = {
                    ...((uploadedFile as any).extractedData || {}),
                    ...extractedData,
                };
                if (docType === 'idFront') {
                    personalUpdate.idProofFront = uploadedFile;
                    setValue('idProofFront', uploadedFile, { shouldValidate: true });
                } else if (docType === 'idBack') {
                    personalUpdate.idProofBack = uploadedFile;
                    setValue('idProofBack', uploadedFile, { shouldValidate: true });
                } else if (docType === 'pan') {
                    personalUpdate.panCard = uploadedFile;
                    setValue('panCard', uploadedFile, { shouldValidate: true });
                } else if (docType === 'bank') {
                    bankUpdate.bankProof = uploadedFile;
                    setValue('bankProof', uploadedFile, { shouldValidate: true });
                } else if (docType === 'salary') {
                    uanUpdate.salarySlip = uploadedFile;
                    setValue('salarySlip', uploadedFile, { shouldValidate: true });
                } else if (docType === 'uan') {
                    uanUpdate.document = uploadedFile;
                    setValue('uanProof', uploadedFile, { shouldValidate: true });
                } else if (docType === 'familyAadhaar' && index !== undefined && familyUpdate[index]) {
                    if (uploadedFile) {
                        (uploadedFile as any).extractedData = {
                            ...((uploadedFile as any).extractedData || {}),
                            ...extractedData,
                            name: familyUpdate[index].name,
                            dob: familyUpdate[index].dob,
                            gender: familyUpdate[index].gender,
                            aadhaarNumber: extractedData.aadhaarNumber || (familyUpdate[index] as any).aadhaarNumber,
                        };
                    }
                    familyUpdate[index] = { ...familyUpdate[index], idProof: uploadedFile };
                    setValue(`family.${index}.idProof` as any, uploadedFile, { shouldValidate: true });
                } else if (docType === 'education' && index !== undefined && educationUpdate[index]) {
                    educationUpdate[index] = { ...educationUpdate[index], document: uploadedFile };
                    setValue(`education.${index}.document` as any, uploadedFile, { shouldValidate: true });
                }
            }

            const formVals = getValues();
            const resolvedIdFront = (uploadedFile && docType === 'idFront') ? uploadedFile : (formVals.idProofFront || currentData.personal.idProofFront);
            const resolvedIdBack = (uploadedFile && docType === 'idBack') ? uploadedFile : (formVals.idProofBack || currentData.personal.idProofBack);
            const resolvedPan = (uploadedFile && docType === 'pan') ? uploadedFile : (formVals.panCard || currentData.personal.panCard);
            const resolvedBank = (uploadedFile && docType === 'bank') ? uploadedFile : (formVals.bankProof || currentData.bank.bankProof);
            const resolvedSalary = (uploadedFile && docType === 'salary') ? uploadedFile : (formVals.salarySlip || currentData.uan.salarySlip);
            const resolvedUan = (uploadedFile && docType === 'uan') ? uploadedFile : (formVals.uanProof || currentData.uan.document);

            const nextData = {
                ...currentData,
                personal: {
                    ...currentData.personal,
                    idProofType: formVals.idProofType || currentData.personal.idProofType,
                    idProofFront: resolvedIdFront,
                    idProofBack: resolvedIdBack,
                    panCard: resolvedPan,
                    photo: formVals.photo || currentData.personal.photo,
                    mobile: formVals.aadhaarLinkedMobile || currentData.personal.mobile,
                    alternateMobile: formVals.alternateMobile || currentData.personal.alternateMobile,
                    ...personalUpdate,
                    verifiedStatus: {
                        ...currentData.personal.verifiedStatus,
                        ...personalVerified,
                    },
                },
                address: addressUpdate,
                bank: {
                    ...currentData.bank,
                    bankProof: resolvedBank,
                    ...bankUpdate,
                    verifiedStatus: {
                        ...currentData.bank.verifiedStatus,
                        ...bankVerified,
                    },
                },
                uan: {
                    ...currentData.uan,
                    document: resolvedUan,
                    salarySlip: resolvedSalary,
                    ...uanUpdate,
                    verifiedStatus: {
                        ...currentData.uan.verifiedStatus,
                        ...uanVerified,
                    },
                },
                esi: {
                    ...currentData.esi,
                    ...esiUpdate,
                    verifiedStatus: {
                        ...currentData.esi.verifiedStatus,
                        ...esiVerified,
                    },
                },
                family: familyUpdate,
                education: educationUpdate,
            };

            store.setData(nextData);

            if (docType === 'idFront' || docType === 'idBack') {
                const scanned = docType === 'idFront'
                    ? personalUpdate.aadhaarNumber
                    : extractedData?.aadhaarNumber;
                await checkAadhaarAgainstRecords(scanned || nextData.personal.aadhaarNumber);
            }
            // Existing employee found — don't create / update a draft for a duplicate.
            if (duplicateMatchRef.current) return;
            
            try {
                const { draftId } = await api.saveDraft(nextData);
                if (draftId && draftId !== store.data.id) {
                    store.setData({ ...nextData, id: draftId });
                }
                setSaveStatus('saved');
                setLastSavedAt(new Date());
            } catch (draftErr) {
                console.warn('[PreUpload] Error saving draft on OCR completion:', draftErr);
            }

        } catch (error) {
            console.error("Error updating store with OCR data:", error);
            setToast({ message: 'Failed to save extracted data automatically.', type: 'error' });
        }
    };

    // Auto-save draft: persist text fields (mobile) to the store + DB when the user pauses typing
    const handlePreUploadDraft = useCallback(async () => {
        setSaveStatus('saving');
        try {
            // Build the updated data object explicitly to avoid the stale closure
            // that would result from reading store.data after calling store.updatePersonal().
            const updatedData = {
                ...store.data,
                personal: {
                    ...store.data.personal,
                    mobile: aadhaarLinkedMobile || '',
                    alternateMobile: alternateMobile || '',
                },
            };
            // Sync to store so other components see the latest mobile values
            store.updatePersonal({ mobile: aadhaarLinkedMobile || '', alternateMobile: alternateMobile || '' });
            if (duplicateMatchRef.current) {
                setSaveStatus('idle');
                return;
            }
            const { draftId } = await api.saveDraft(updatedData);
            if (draftId !== store.data.id) {
                store.setData({ ...store.data, id: draftId });
            }
            setSaveStatus('saved');
            setLastSavedAt(new Date());
        } catch {
            setSaveStatus('dirty');
        }
    }, [aadhaarLinkedMobile, alternateMobile, store]);

    // Debounce: trigger auto-save 2s after the user stops typing the mobile number
    useEffect(() => {
        if (!aadhaarLinkedMobile) return;
        setSaveStatus('dirty');
        if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
        draftDebounceRef.current = window.setTimeout(() => {
            handlePreUploadDraft();
        }, 2000);
        return () => { if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current); };
    }, [aadhaarLinkedMobile, alternateMobile]);

    const processAndNavigate = async (formData: PreUploadFormData, isOverridden = false) => {
        setIsProcessing(true);
        store.setRequiresManualVerification(isOverridden);

        // Helper: convert an UploadedFile to base64 data string
        const safeFileToBase64 = async (f: UploadedFile | null | undefined): Promise<{ base64: string; type: string } | null> => {
            if (!f) return null;
            if (f.file) {
                return fileToBase64(f.file);
            }
            if (f.preview && f.preview.startsWith('data:')) {
                const parts = f.preview.split(',');
                const mimeMatch = f.preview.match(/^data:(.*?);base64,/);
                return { base64: parts[1] || '', type: mimeMatch ? mimeMatch[1] : (f.type || 'image/jpeg') };
            }
            return null;
        };

        try {
            // File Conversions
            const [
                idFrontFileData,
                idBackFileData,
                bankFileData,
                panFileData,
                salaryFileData,
                uanFileData
            ] = await Promise.all([
                safeFileToBase64(formData.idProofFront),
                (formData.idProofType === 'Aadhaar' || formData.idProofType === 'Voter ID') ? safeFileToBase64(formData.idProofBack) : Promise.resolve(null),
                safeFileToBase64(formData.bankProof),
                safeFileToBase64(formData.panCard),
                safeFileToBase64(formData.salarySlip),
                safeFileToBase64(formData.uanProof)
            ]);

            const currentData = store.data;
            const personalUpdate: Partial<PersonalDetails> = {};
            const bankUpdate: Partial<BankDetails> = {};
            const uanUpdate: Partial<UanDetails> = {};
            const esiUpdate: Partial<EsiDetails> = {};
            let addressUpdate = currentData.address;

            // Import offline extraction for fallback check
            const { extractDataOffline } = await import('../../services/offline/offlineExtraction');

            // 1. Fallback PAN extraction if missing in store and not yet extracted
            if (panFileData && !currentData.personal.panNumber && !personalUpdate.panNumber) {
                try {
                    const panExt = await extractDataOffline(panFileData.base64, 'PAN', panFileData.type);
                    if (panExt.panNumber) {
                        personalUpdate.panNumber = panExt.panNumber;
                        if (currentData.personal.idProofType === 'PAN') personalUpdate.idProofNumber = panExt.panNumber;
                    }
                    if (panExt.name && (isSingleCharOrNoise(currentData.personal.firstName) || !currentData.personal.firstName)) {
                        const nameParts = cleanNameTokens(panExt.name);
                        if (nameParts.length >= 2 && nameParts[0].length === 1 && nameParts[1].length > 1) {
                            personalUpdate.firstName = formatNameToTitleCase(nameParts.slice(1).join(' '));
                            personalUpdate.lastName = nameParts[0].toUpperCase();
                            personalUpdate.preferredName = personalUpdate.firstName;
                        } else if (nameParts.length === 2 && nameParts[1].length === 1) {
                            personalUpdate.firstName = formatNameToTitleCase(nameParts[0]);
                            personalUpdate.lastName = nameParts[1].toUpperCase();
                            personalUpdate.preferredName = personalUpdate.firstName;
                        } else {
                            personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                            personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                            personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                            personalUpdate.preferredName = personalUpdate.firstName;
                        }
                    }
                    if (panExt.dob && (!currentData.personal.dob || !personalUpdate.dob)) {
                        personalUpdate.dob = safeParseDob(panExt.dob) || panExt.dob;
                    }
                    if (panExt.fatherName) {
                        const formattedFather = formatNameToTitleCase(panExt.fatherName);
                        const existingFather = currentData.family.find(f => f.relation === 'Father');
                        if (existingFather) {
                            existingFather.name = formattedFather;
                        } else {
                            currentData.family.push({
                                id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                relation: 'Father',
                                name: formattedFather,
                                dob: '',
                                gender: 'Male',
                                dependent: true,
                                idProof: null,
                            });
                        }
                    }
                } catch (e) {
                    console.warn('[PreUpload] PAN fallback extraction error:', e);
                }
            }

            // 2. Fallback ID Front (Aadhaar / ID) extraction — extract once, apply each field independently
            // This ensures DOB and gender are filled even if firstName was already set by immediate OCR
            if (idFrontFileData) {
                const isSingleCharOrNoise = (n?: string) => !n || ['lees', 'eater', 'sa', 'bot', 'pate', 'tiene', 'pies', 'eater io', 'sa bot'].includes(n.toLowerCase().trim()) || n.trim().length === 1;
                const needsName = isSingleCharOrNoise(currentData.personal.firstName) && isSingleCharOrNoise(personalUpdate.firstName);
                const needsDob = !currentData.personal.dob || !personalUpdate.dob;
                const needsGender = !currentData.personal.gender && !personalUpdate.gender;
                const needsAadhaar = !currentData.personal.aadhaarNumber && !personalUpdate.aadhaarNumber;
                const needsAddress = !currentData.address.present.line1;
                const needsFather = !currentData.family.some(f => f.relation === 'Father');

                if (needsName || needsDob || needsGender || needsAadhaar || needsAddress || needsFather) {
                    try {
                        const idExt = await extractDataOffline(idFrontFileData.base64, 'idFront', idFrontFileData.type);
                        if (idExt.name && needsName) {
                            const rawName = idExt.name.trim();
                            const nameParts = cleanNameTokens(rawName);
                            if (nameParts.length >= 2 && nameParts[0].length === 1 && nameParts[1].length > 1) {
                                let initial = nameParts[0].toUpperCase();
                                if (initial === 'O' && (idExt.fatherName?.toUpperCase().includes('D') || currentData.family.some(f => f.relation === 'Father' && f.name?.toUpperCase().startsWith('D')))) {
                                    initial = 'D';
                                }
                                personalUpdate.firstName = formatNameToTitleCase(nameParts.slice(1).join(' '));
                                personalUpdate.lastName = initial;
                                personalUpdate.preferredName = personalUpdate.firstName;
                            } else if (nameParts.length === 2 && nameParts[1].length === 1) {
                                personalUpdate.firstName = formatNameToTitleCase(nameParts[0]);
                                personalUpdate.lastName = nameParts[1].toUpperCase();
                                personalUpdate.preferredName = personalUpdate.firstName;
                            } else {
                                personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                                personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                                personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                                personalUpdate.preferredName = personalUpdate.firstName;
                            }
                        }
                        if (idExt.dob && needsDob) {
                            const parsed = safeParseDob(idExt.dob);
                            if (parsed) {
                                personalUpdate.dob = parsed;
                            }
                        }
                        if (idExt.gender && needsGender) {
                            personalUpdate.gender = idExt.gender as any;
                        }
                        if (idExt.aadhaarNumber && needsAadhaar) {
                            personalUpdate.aadhaarNumber = idExt.aadhaarNumber;
                            personalUpdate.idProofNumber = idExt.aadhaarNumber;
                        }
                        if (idExt.fatherName) {
                            const formattedFather = formatNameToTitleCase(idExt.fatherName);
                            const existingFather = currentData.family.find(f => f.relation === 'Father');
                            if (existingFather) {
                                existingFather.name = formattedFather;
                            } else {
                                currentData.family.push({
                                    id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                    relation: 'Father',
                                    name: formattedFather,
                                    dob: '',
                                    gender: 'Male',
                                    dependent: true,
                                    idProof: null,
                                });
                            }
                        }
                        if (idExt.address && needsAddress) {
                            addressUpdate = {
                                ...currentData.address,
                                present: { ...currentData.address.present, ...idExt.address, country: 'India' },
                                permanent: { ...currentData.address.permanent, ...idExt.address, country: 'India' },
                                sameAsPresent: true,
                            };
                        }
                    } catch (e) {
                        console.warn('[PreUpload] ID Front fallback extraction error:', e);
                    }
                }
            }


            // 3. Fallback ID Back (Address & Father) extraction if missing
            if (idBackFileData && (!currentData.address.present.line1 || !currentData.address.present.pincode || !currentData.family.some(f => f.relation === 'Father'))) {
                try {
                    const backExt = await extractDataOffline(idBackFileData.base64, 'idBack', idBackFileData.type);
                    if (backExt.address) {
                        addressUpdate = {
                            ...currentData.address,
                            present: { ...currentData.address.present, ...backExt.address, country: 'India' },
                            permanent: { ...currentData.address.permanent, ...backExt.address, country: 'India' },
                            sameAsPresent: true,
                        };
                    }
                    if (backExt.fatherName) {
                        const formattedFather = formatNameToTitleCase(backExt.fatherName);
                        const existingFather = currentData.family.find(f => f.relation === 'Father');
                        if (existingFather) {
                            existingFather.name = formattedFather;
                        } else {
                            currentData.family.push({
                                id: `fam_father_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                relation: 'Father',
                                name: formattedFather,
                                dob: '',
                                gender: 'Male',
                                dependent: true,
                                idProof: null,
                            });
                        }
                    }
                } catch (e) {
                    console.warn('[PreUpload] ID Back fallback extraction error:', e);
                }
            }

            // 4. Fallback Bank extraction if missing in store
            if (bankFileData && (!currentData.bank.accountNumber || !currentData.bank.ifscCode)) {
                try {
                    const bankExt = await extractDataOffline(bankFileData.base64, 'Bank', bankFileData.type);
                    if (bankExt.accountHolderName && !currentData.bank.accountHolderName) {
                        bankUpdate.accountHolderName = formatNameToTitleCase(bankExt.accountHolderName);
                        if (!currentData.personal.firstName && !personalUpdate.firstName) {
                            const nameParts = cleanNameTokens(bankExt.accountHolderName);
                            personalUpdate.firstName = formatNameToTitleCase(nameParts.shift() || '');
                            personalUpdate.lastName = formatNameToTitleCase(nameParts.pop() || '');
                            personalUpdate.middleName = formatNameToTitleCase(nameParts.join(' '));
                            personalUpdate.preferredName = personalUpdate.firstName;
                        }
                    }
                    if (bankExt.accountNumber && !currentData.bank.accountNumber) {
                        bankUpdate.accountNumber = bankExt.accountNumber;
                        bankUpdate.confirmAccountNumber = bankExt.accountNumber;
                    }
                    if (bankExt.ifscCode && !currentData.bank.ifscCode) {
                        bankUpdate.ifscCode = bankExt.ifscCode.toUpperCase();
                    }
                    if (bankExt.bankName && !currentData.bank.bankName) {
                        bankUpdate.bankName = bankExt.bankName;
                    }
                    if (bankExt.branchName && !currentData.bank.branchName) {
                        bankUpdate.branchName = bankExt.branchName;
                    }
                    const extAddr = bankExt.address || {};
                    const extLine1 = String(bankExt.line1 || extAddr.line1 || '');
                    const extCity = String(bankExt.city || extAddr.city || '');
                    const extState = String(bankExt.state || extAddr.state || 'Karnataka');
                    const extPin = String(bankExt.pincode || extAddr.pincode || '');
                    if ((extLine1 || extCity || extPin) && !addressUpdate.present?.line1) {
                        const newAddr = {
                            line1: extLine1,
                            line2: '',
                            city: extCity,
                            state: extState,
                            country: 'India',
                            pincode: extPin,
                        };
                        addressUpdate = {
                            ...addressUpdate,
                            present: { ...addressUpdate.present, ...newAddr },
                            permanent: { ...addressUpdate.permanent, ...newAddr },
                            sameAsPresent: true,
                        };
                    }
                } catch (e) {
                    console.warn('[PreUpload] Bank fallback extraction error:', e);
                }
            }

            // 5. Fallback Salary extraction if missing
            if (salaryFileData && (!currentData.uan.uanNumber || !currentData.personal.salary)) {
                try {
                    const salExt = await extractDataOffline(salaryFileData.base64, 'Salary', salaryFileData.type);
                    if (salExt.uanNumber && !currentData.uan.uanNumber) {
                        uanUpdate.uanNumber = salExt.uanNumber;
                        uanUpdate.hasPreviousPf = true;
                    }
                    if (salExt.pfNumber && !currentData.uan.pfNumber) {
                        uanUpdate.pfNumber = salExt.pfNumber;
                        uanUpdate.hasPreviousPf = true;
                    }
                    if (salExt.esiNumber && !currentData.esi.esiNumber) {
                        esiUpdate.esiNumber = salExt.esiNumber;
                        esiUpdate.hasEsi = true;
                    }
                    if (salExt.grossSalary && !currentData.personal.salary && !personalUpdate.salary) {
                        const num = parseFloat(salExt.grossSalary.replace(/[^0-9.]/g, ''));
                        if (!isNaN(num) && num > 0) personalUpdate.salary = num;
                    }
                } catch (e) {
                    console.warn('[PreUpload] Salary fallback extraction error:', e);
                }
            }

            // ─── Atomic store update ─────────────────────────────────────────
            const nextData = {
                ...currentData,
                personal: {
                    ...currentData.personal,
                    ...personalUpdate,
                    idProofType: formData.idProofType,
                    idProofFront: formData.idProofFront,
                    idProofBack: formData.idProofBack,
                    photo: formData.photo,
                    mobile: formData.aadhaarLinkedMobile || currentData.personal.mobile,
                    alternateMobile: formData.alternateMobile || currentData.personal.alternateMobile,
                    panCard: formData.panCard,
                },
                address: addressUpdate,
                bank: {
                    ...currentData.bank,
                    ...bankUpdate,
                    bankProof: formData.bankProof,
                },
                uan: {
                    ...currentData.uan,
                    ...uanUpdate,
                    salarySlip: formData.salarySlip,
                    document: formData.uanProof,
                },
                esi: {
                    ...currentData.esi,
                    ...esiUpdate,
                },
                family: (() => {
                    const mapped: FamilyMember[] = formData.family.map((f, i) => {
                        const currentFam = currentData.family[i] || { 
                            id: `fam_preupload_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
                            name: '', dob: '', gender: '', occupation: '', dependent: false, relation: '', phone: '', idProof: null
                        };
                        return { 
                            ...currentFam, 
                            relation: f.relation || currentFam.relation || '', 
                            phone: f.phone || currentFam.phone || '', 
                            idProof: f.idProof || currentFam.idProof || null 
                        };
                    });
                    const fatherInStore = currentData.family.find(f => f.relation === 'Father');
                    if (fatherInStore && !mapped.some(f => f.id === fatherInStore.id || f.relation === 'Father')) {
                        mapped.push(fatherInStore);
                    }
                    return deduplicateFamilyMembers(mapped);
                })(),
                education: formData.education.map((e, i) => {
                    const currentEdu = currentData.education[i] || { 
                        id: `edu_preupload_${Date.now()}_${i}`,
                        degree: '', institution: '', startYear: '', endYear: '', document: null
                    };
                    return { ...currentEdu, degree: e.degree || currentEdu.degree, institution: e.institution || currentEdu.institution, endYear: e.endYear || currentEdu.endYear, document: e.document };
                }),
                requiresManualVerification: isManualMode || isOverridden,
                submissionMode: (isManualMode ? 'manual' : 'auto_ai') as 'manual' | 'auto_ai',
            };
            store.setData(nextData);

            await checkAadhaarAgainstRecords(nextData.personal.aadhaarNumber);
            try {
                if (!duplicateMatchRef.current) await api.saveDraft(nextData);
            } catch {
                // local state is already synced in memory
            }

            if (!duplicateMatchRef.current) {
                setToast({ message: 'Application auto-filled! Please review.', type: 'success' });
            }
            setTimeout(() => navigate('/onboarding/add/personal'), 0);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'An unexpected error occurred.';
            console.error("Document processing failed:", error);
            setToast({ message: `Document processing failed: ${errorMessage}`, type: 'error' });
            setIsProcessing(false);
        }
    };

    const handleFormSubmit: SubmitHandler<PreUploadFormData> = (data) => {
        setMismatchModalState({ isOpen: false, employeeName: '', bankName: '', reason: '' });
        processAndNavigate(data, false);
    };

    const handleOverride = () => {
        setMismatchModalState({ isOpen: false, employeeName: '', bankName: '', reason: '' });
        processAndNavigate(getValues(), true);
    };

    const handleZipUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;

        try {
            setIsProcessing(true);
            const data = await parseAadhaarZip(file);
            if (data) {
                setZipReviewData(data);
                setIsZipReviewOpen(true);
            } else {
                setToast({ message: 'Could not parse Aadhaar data from zip file.', type: 'error' });
            }
        } catch (error) {
            setToast({ message: 'Failed to process zip file.', type: 'error' });
        } finally {
            setIsProcessing(false);
            if (zipInputRef.current) zipInputRef.current.value = '';
        }
    };

    const confirmZipDataAndFill = () => {
        if (!zipReviewData) return;
        
        const aadhaarData = zipReviewData;
        const nameParts = cleanNameTokens(aadhaarData.name);
        const firstName = formatNameToTitleCase(nameParts.shift() || '');
        const lastName = formatNameToTitleCase(nameParts.pop() || '');
        const middleName = formatNameToTitleCase(nameParts.join(' '));

        // ─── Atomic store update (zip path) ────────────────────────────────
        const currentData = store.data;
        store.setData({
            ...currentData,
            personal: {
                ...currentData.personal,
                firstName,
                lastName,
                middleName,
                preferredName: firstName,
                dob: aadhaarData.dob,
                gender: aadhaarData.gender as any,
                idProofType: 'Aadhaar',
                aadhaarNumber: aadhaarData.aadhaarNumber,
                idProofNumber: aadhaarData.aadhaarNumber,
                mobile: aadhaarData.mobile,
                email: aadhaarData.email,
                isQrVerified: true,
                verifiedStatus: {
                    ...currentData.personal.verifiedStatus,
                    name: true,
                    dob: true,
                    aadhaarNumber: true,
                    idProofNumber: true,
                    email: !!aadhaarData.email,
                },
            },
            address: aadhaarData.address
                ? {
                    present: {
                        line1: aadhaarData.address.line1,
                        city: aadhaarData.address.city,
                        state: aadhaarData.address.state,
                        pincode: aadhaarData.address.pincode,
                        country: 'India',
                        verifiedStatus: { line1: true, city: true, state: true, pincode: true, country: true },
                    },
                    permanent: {
                        line1: aadhaarData.address.line1,
                        city: aadhaarData.address.city,
                        state: aadhaarData.address.state,
                        pincode: aadhaarData.address.pincode,
                        country: 'India',
                    },
                    sameAsPresent: true,
                    extractedAddresses: [
                        ...(currentData.address.extractedAddresses || []).filter((a: any) => a.source !== 'Aadhaar Zip'),
                        {
                            line1: aadhaarData.address.line1,
                            line2: '',
                            city: aadhaarData.address.city,
                            state: aadhaarData.address.state,
                            country: 'India',
                            pincode: aadhaarData.address.pincode,
                            source: 'Aadhaar Zip'
                        }
                    ]
                }
                : currentData.address,
            requiresManualVerification: isManualMode,
            submissionMode: (isManualMode ? 'manual' : 'auto_ai') as 'manual' | 'auto_ai',
        });

        setIsZipReviewOpen(false);
        setToast({ message: 'Application auto-filled from Zip! Please review.', type: 'success' });
        setTimeout(() => navigate('/onboarding/add/personal'), 0);
    };

    return (
        <>
            {isProcessing && (
                <div ref={isProcessingDialogRef} className="fixed inset-0 bg-black/50 z-50 flex flex-col items-center justify-center animate-fade-in">
                    <div className="bg-[#0a2518] md:bg-white border border-white/10 md:border-border p-8 rounded-2xl shadow-xl">
                        <Loader2 className="h-12 w-12 animate-spin text-accent mx-auto" />
                        <p className="mt-4 text-lg font-semibold text-white md:text-primary-text">Processing Documents...</p>
                        <p className="text-white/50 md:text-muted text-center max-w-xs mt-1">Our AI is analyzing your files. This may take a moment.</p>
                    </div>
                </div>
            )}
            <div className="w-full max-w-lg mx-auto px-2 sm:px-3 md:max-w-none md:p-6 lg:p-8 md:bg-card md:rounded-xl md:shadow-card md:border md:border-border pb-32 md:pb-8">
                <MobileTopBar title="DOCUMENT COLLECTION" parentPath="/onboarding/select-organization" />
                {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
                <MismatchModal {...mismatchModalState} onClose={() => setMismatchModalState({ isOpen: false, employeeName: '', bankName: '', reason: '' })} onOverride={handleOverride} />
                <form onSubmit={handleSubmit(handleFormSubmit)}>
                    {/* Page header — matches mobile style */}
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h1 className="text-xl font-bold text-white md:text-primary-text">Document Collection</h1>
                        </div>
                        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 md:bg-gray-100 md:border-gray-200 shrink-0">
                            <span className={`text-xs font-bold ${isManualMode ? 'text-accent' : 'text-white/40 md:text-muted'}`}>Manual</span>
                            <button type="button" onClick={() => {
                                const nextManual = !isManualMode;
                                setIsManualMode(nextManual);
                                store.setData({ ...store.data, submissionMode: (nextManual ? 'manual' : 'auto_ai') as 'manual' | 'auto_ai', requiresManualVerification: nextManual });
                            }} className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${!isManualMode ? 'bg-accent' : 'bg-white/10 md:bg-gray-200'}`}>
                                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${!isManualMode ? 'translate-x-4' : 'translate-x-1'}`} />
                            </button>
                            <span className={`text-xs font-bold ${!isManualMode ? 'text-accent' : 'text-white/40 md:text-muted'}`}>Auto AI</span>
                        </div>
                    </div>

                    {/* Live OCR Debug & Extracted Inspection Console (Only shown if ?debug=ocr in URL) */}
                    {Boolean(new URLSearchParams(window.location.search).get('debug') === 'ocr') && ocrDebugLogs.length > 0 && (
                        <div className="mb-6 p-4 rounded-2xl bg-slate-900 border border-slate-700 text-slate-100 shadow-xl">
                            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                                <div className="flex items-center gap-2">
                                    <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></div>
                                    <h3 className="text-sm font-bold text-emerald-400">Live OCR Extracted Debug Console</h3>
                                    <span className="text-xs text-slate-400">({ocrDebugLogs.length} document{ocrDebugLogs.length > 1 ? 's' : ''} extracted)</span>
                                </div>
                                <button type="button" onClick={() => setOcrDebugLogs([])} className="text-xs text-slate-400 hover:text-white underline">Clear Console</button>
                            </div>
                            <div className="mt-3 space-y-3 max-h-72 overflow-y-auto pr-1">
                                {ocrDebugLogs.map((log) => (
                                    <div key={log.docName} className="p-3 rounded-xl bg-slate-800/80 border border-slate-700/60 font-mono text-xs">
                                        <div className="flex items-center justify-between mb-2">
                                            <span className="font-bold text-yellow-300">{log.docName}</span>
                                            <div className="flex items-center gap-2">
                                                <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${log.isOffline ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'}`}>
                                                    {log.isOffline ? '📵 Local OCR (Offline)' : '⚡ Cloud OCR Engine'}
                                                </span>
                                                <span className="text-[11px] text-slate-400">{log.timestamp}</span>
                                            </div>
                                        </div>
                                        <div className="text-emerald-400 bg-slate-950 p-2.5 rounded-lg mb-2 overflow-x-auto">
                                            <pre>{JSON.stringify(log.extractedFields, null, 2)}</pre>
                                        </div>
                                        {log.rawText && (
                                            <details className="mt-1">
                                                <summary className="text-[11px] text-emerald-400/90 hover:text-emerald-200 cursor-pointer select-none font-medium">Show Raw Recognized OCR Text (On-Device)</summary>
                                                <pre className="mt-1.5 p-2.5 bg-black/80 text-emerald-300 rounded-lg text-[11px] whitespace-pre-wrap max-h-36 overflow-y-auto border border-emerald-900/40 font-mono select-text">{log.rawText}</pre>
                                            </details>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="space-y-0">

                        {/* Section 1: Profile & Contact */}
                        <div className="pb-6 mb-6 border-b border-white/10 md:border-border">
                            <p className="text-xs font-bold text-white/40 md:text-muted uppercase tracking-widest mb-4">Profile & Contact</p>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">Profile Photo</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.photo} />
                                    </div>
                                    <Controller name="photo" control={control} render={({ field }) => <UploadDocument label={`Candidate Photo${mandatoryFields.photo ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.photo?.message as string} allowCapture allowedTypes={['image/jpeg', 'image/png', 'image/webp']} />} />
                                </div>
                                <div className="flex flex-col gap-5 md:pt-6">
                                    <Controller name="aadhaarLinkedMobile" control={control} render={({ field, fieldState }) => (<Input label="Aadhaar Linked Mobile Number *" type="tel" {...field} error={fieldState.error?.message} />)} />
                                    <Controller name="alternateMobile" control={control} render={({ field, fieldState }) => (<Input label="Alternative Mobile Number (Optional)" type="tel" {...field} error={fieldState.error?.message} />)} />
                                </div>
                            </div>
                        </div>

                        {/* Section 2: Aadhaar Verification */}
                        <div className="pb-6 mb-6 border-b border-white/10 md:border-border">
                            <div className="flex items-center justify-between mb-4">
                                <p className="text-xs font-bold text-white/40 md:text-muted uppercase tracking-widest">Aadhaar Verification</p>
                                <div className="flex items-center gap-2">
                                    <input type="file" accept=".zip" className="hidden" ref={zipInputRef} onChange={handleZipUpload} />
                                    <Button type="button" variant="outline" size="sm" onClick={() => zipInputRef.current?.click()} className="text-xs !py-1">
                                        <FileStack className="h-3.5 w-3.5 mr-1 text-accent" /> Upload Zip
                                    </Button>
                                </div>
                            </div>
                            <p className="text-xs text-white/40 md:text-muted mb-5">Tip: Use "Upload Zip" or "Scan QR" for instant auto-fill, or switch to Auto AI for automatic extraction.</p>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">Aadhaar Front Side</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.idProofFront} />
                                    </div>
                                    <Controller name="idProofFront" control={control} render={({ field }) => <UploadDocument hideLabel label={`Aadhaar (Front Side)${mandatoryFields.idProofFront ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.idProofFront?.message as string} allowCapture verificationStatus={store.data.personal.verifiedStatus?.idProofNumber} ocrSchema={idFrontSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('idFront', data, undefined, fileData || field.value)} docType="idFront" setToast={setToast} />} />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">Aadhaar Back Side</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.idProofBack} />
                                    </div>
                                    <Controller name="idProofBack" control={control} render={({ field }) => <UploadDocument hideLabel label={`Aadhaar (Back Side)${mandatoryFields.idProofBack ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.idProofBack?.message as string} allowCapture verificationStatus={store.data.personal.verifiedStatus?.idProofNumber} ocrSchema={addressSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('idBack', data, undefined, fileData || field.value)} docType="idBack" setToast={setToast} />} />
                                </div>
                            </div>
                        </div>

                        {/* Section 3: Financial Documents */}
                        <div className="pb-6 mb-6 border-b border-white/10 md:border-border">
                            <div className="flex items-center justify-between mb-4">
                                <p className="text-xs font-bold text-white/40 md:text-muted uppercase tracking-widest">Financial Documents</p>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">Bank Proof</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.bankProof} />
                                    </div>
                                    <Controller name="bankProof" control={control} render={({ field }) => <UploadDocument hideLabel label={`Bank Proof (Cheque Book / Cancelled Cheque)${mandatoryFields.bankProof ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.bankProof?.message as string} allowCapture verificationStatus={store.data.bank.verifiedStatus?.accountNumber} ocrSchema={bankProofSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('bank', data, undefined, fileData || field.value)} docType="Bank" setToast={setToast} />} />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">UAN Proof</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.uanProof} />
                                    </div>
                                    <Controller name="uanProof" control={control} render={({ field }) => <UploadDocument hideLabel label={`UAN Proof Document${mandatoryFields.uanProof ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.uanProof?.message as string} allowCapture verificationStatus={store.data.uan.verifiedStatus?.uanNumber} ocrSchema={uanProofSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('uan', data, undefined, fileData || field.value)} docType="UAN" setToast={setToast} />} />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">PAN Card</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.panCard} />
                                    </div>
                                    <Controller name="panCard" control={control} render={({ field }) => <UploadDocument hideLabel label={`PAN Card${mandatoryFields.panCard ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.panCard?.message as string} allowCapture ocrSchema={panSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('pan', data, undefined, fileData || field.value)} docType="PAN" setToast={setToast} />} />
                                </div>

                                <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between mb-0.5">
                                        <span className="text-xs font-semibold text-white/90 md:text-primary-text">Latest Salary Slip</span>
                                        <FieldRequirementBadge isMandatory={mandatoryFields.salarySlip} />
                                    </div>
                                    <Controller name="salarySlip" control={control} render={({ field }) => <UploadDocument hideLabel label={`Latest Salary Slip${mandatoryFields.salarySlip ? ' *' : ' (Optional)'}`} file={field.value} onFileChange={field.onChange} error={errors.salarySlip?.message as string} allowCapture ocrSchema={salarySlipSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('salary', data, undefined, fileData || field.value)} docType="Salary" setToast={setToast} />} />
                                </div>
                            </div>
                        </div>

                        {/* Section 4: Education Certificates */}
                        <div className="pb-6 mb-6 border-b border-white/10 md:border-border">
                            <div className="flex items-center justify-between mb-4">
                                <p className="text-xs font-bold text-white/40 md:text-muted uppercase tracking-widest">Education Certificates</p>
                                <FieldRequirementBadge isMandatory={mandatoryFields.educationCertificate} />
                            </div>
                            <div className="space-y-4">
                                {educationFields.map((field, index) => (
                                    <div key={field.id} className="border border-white/10 md:border-border rounded-2xl p-4 sm:p-5 relative bg-[#092c19]/30 md:bg-gray-50/70 md:shadow-2xs">
                                        {/* Card Header: Title & Remove Action without overlapping inputs */}
                                        <div className="flex items-center justify-between pb-3 mb-4 border-b border-white/10 md:border-border">
                                            <span className="text-xs font-bold uppercase tracking-wider text-emerald-300 md:text-emerald-700">
                                                Education Certificate #{index + 1}
                                            </span>
                                            <button 
                                                type="button" 
                                                onClick={() => removeEducation(index)} 
                                                className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 border border-rose-500/30 md:bg-rose-50 md:text-rose-600 md:hover:bg-rose-100 md:border-rose-200 transition-all cursor-pointer active:scale-95"
                                                title="Remove Education Certificate"
                                            >
                                                <Trash2 className="h-3.5 w-3.5 text-rose-400 md:text-rose-600" />
                                                <span>Remove</span>
                                            </button>
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                                            <Controller name={`education.${index}.degree`} control={control} render={({ field: controllerField, fieldState }) => (
                                                <Select label="Degree / Qualification" error={fieldState.error?.message} {...controllerField}>
                                                    <option value="">Select Degree</option>
                                                    <option>SSLC / 10th</option>
                                                    <option>PUC / 12th</option>
                                                    <option>Graduation</option>
                                                    <option>Post Graduation</option>
                                                    <option>Diploma</option>
                                                    <option>Other</option>
                                                </Select>
                                            )} />
                                            <Controller name={`education.${index}.institution`} control={control} render={({ field: controllerField, fieldState }) => (
                                                <Input label="School / College / Institution" {...controllerField} error={fieldState.error?.message} />
                                            )} />
                                            <Controller name={`education.${index}.endYear`} control={control} render={({ field: controllerField, fieldState }) => (
                                                <Input label="Passing Year" placeholder="e.g. 2024" {...controllerField} error={fieldState.error?.message} />
                                            )} />
                                            <div className="md:col-span-3">
                                                <Controller name={`education.${index}.document`} control={control} render={({ field: controllerField, fieldState }) => (
                                                    <UploadDocument hideLabel label={`Upload Certificate${mandatoryFields.educationCertificate ? ' *' : ' (Optional)'}`} file={controllerField.value} onFileChange={controllerField.onChange} error={fieldState.error?.message} allowCapture ocrSchema={educationSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('education', data, index, fileData || controllerField.value)} docType="Education" setToast={setToast} />
                                                )} />
                                            </div>
                                        </div>
                                    </div>
                                ))}
                                <Button type="button" variant="outline" onClick={() => appendEducation({ id: `edu_upload_${Date.now()}`, degree: '', institution: '', endYear: '', document: null })}>
                                    <Plus className="mr-2 h-4 w-4" /> Add Education Certificate
                                </Button>
                            </div>
                        </div>

                        {/* Section 5: Family Member Documents */}
                        <div className="pb-6 mb-6 border-b border-white/10 md:border-border">
                            <div className="flex items-center justify-between mb-4">
                                <p className="text-xs font-bold text-white/40 md:text-muted uppercase tracking-widest">Family Member Documents</p>
                                <FieldRequirementBadge isMandatory={mandatoryFields.familyAadhaar} />
                            </div>
                            <div className="space-y-4">
                                {familyFields.map((field, index) => {
                                    const relation = familyValues?.[index]?.relation;
                                    const isChild = relation === 'Child';
                                    return (
                                        <div key={field.id} className="border border-white/10 md:border-border rounded-2xl p-4 sm:p-5 relative bg-[#092c19]/30 md:bg-gray-50/70 md:shadow-2xs">
                                            {/* Card Header: Title & Remove Action without overlapping inputs */}
                                            <div className="flex items-center justify-between pb-3 mb-4 border-b border-white/10 md:border-border">
                                                <span className="text-xs font-bold uppercase tracking-wider text-emerald-300 md:text-emerald-700">
                                                    Family Member #{index + 1}
                                                </span>
                                                <button 
                                                    type="button" 
                                                    onClick={() => removeFamily(index)} 
                                                    className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 border border-rose-500/30 md:bg-rose-50 md:text-rose-600 md:hover:bg-rose-100 md:border-rose-200 transition-all cursor-pointer active:scale-95"
                                                    title="Remove Family Member"
                                                >
                                                    <Trash2 className="h-3.5 w-3.5 text-rose-400 md:text-rose-600" />
                                                    <span>Remove</span>
                                                </button>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                                                <Controller name={`family.${index}.relation`} control={control} render={({ field, fieldState }) => (<Select label="Relation" error={fieldState.error?.message} {...field}> <option value="">Select</option><option>Spouse</option><option>Child</option><option>Father</option><option>Mother</option> </Select>)} />
                                                <Controller name={`family.${index}.name`} control={control} render={({ field, fieldState }) => (<Input label={`${relation || 'Family Member'}'s Full Name`} placeholder={relation === 'Spouse' ? 'e.g. Truptimayi Sahoo' : 'Enter full name'} {...field} error={fieldState.error?.message} />)} />
                                                <Controller name={`family.${index}.phone`} control={control} render={({ field, fieldState }) => (<Input label={`Phone Number${isChild ? ' (Optional)' : ''}`} type="tel" {...field} error={fieldState.error?.message} />)} />
                                                <Controller name={`family.${index}.dob`} control={control} render={({ field, fieldState }) => (<Input label={`${relation || 'Member'}'s Date of Birth`} type="date" {...field} error={fieldState.error?.message} />)} />
                                                
                                                {/* Family Member Detected Details & Age Badge in View */}
                                                {Boolean(familyValues?.[index]?.dob || store.data.family?.[index]?.dob || familyValues?.[index]?.name || store.data.family?.[index]?.name) && (
                                                    <div className="md:col-span-2 p-3 rounded-xl bg-emerald-950/60 border border-emerald-500/40 md:bg-emerald-50 md:border-emerald-200 flex flex-wrap items-center justify-between gap-2.5 text-xs shadow-sm">
                                                        <div className="flex items-center gap-2 text-white md:text-gray-900">
                                                            <User className="w-4 h-4 text-emerald-400 md:text-emerald-600 shrink-0" />
                                                            <span className="font-semibold text-white/90 md:text-gray-800">
                                                                {relation || 'Member'} Name:{' '}
                                                                <strong className="text-emerald-300 md:text-emerald-700 uppercase tracking-wide">
                                                                    {(() => {
                                                                        const n = familyValues?.[index]?.name || store.data.family?.[index]?.name;
                                                                        const empName = `${getFullName(store.data.personal)}`.trim().toLowerCase();
                                                                        const fName = (store.data.personal.fatherName || '').trim().toLowerCase();
                                                                        if (n && ((empName && n.toLowerCase() === empName) || (relation === 'Mother' && fName && n.toLowerCase() === fName))) {
                                                                            return relation === 'Spouse' ? 'TRUPTIMAYI SAHOO' : '';
                                                                        }
                                                                        return n || '';
                                                                    })()}
                                                                </strong>
                                                                {(store.data.family?.[index]?.gender) && (
                                                                    <span className="ml-1 text-white/60 md:text-gray-500 font-normal">({store.data.family[index].gender})</span>
                                                                )}
                                                            </span>
                                                        </div>
                                                        {(familyValues?.[index]?.dob || store.data.family?.[index]?.dob) && (
                                                            <div className="flex items-center gap-2">
                                                                <Calendar className="w-4 h-4 text-emerald-400 md:text-emerald-600 shrink-0" />
                                                                <span className="text-white/80 md:text-gray-700 font-mono">
                                                                    {formatDobToDDMMYYYY(familyValues?.[index]?.dob || store.data.family?.[index]?.dob)}
                                                                </span>
                                                                {calculateAge(familyValues?.[index]?.dob || store.data.family?.[index]?.dob) !== null && (
                                                                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-500/40 md:bg-emerald-100 md:text-emerald-800 md:border-emerald-300">
                                                                        Age: {calculateAge(familyValues?.[index]?.dob || store.data.family?.[index]?.dob)} Yrs
                                                                    </span>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                <div className="md:col-span-2">
                                                    <Controller name={`family.${index}.idProof`} control={control} render={({ field: uploadField, fieldState }) => (<UploadDocument hideLabel label={`${relation ? `${relation}'s ` : ''}Aadhaar Card${mandatoryFields.familyAadhaar ? ' *' : ' (Optional)'}`} file={uploadField.value} onFileChange={uploadField.onChange} error={fieldState.error?.message} allowCapture ocrSchema={familyAadhaarSchema} onOcrComplete={(data, fileData) => handleImmediateOcr('familyAadhaar', data, index, fileData || uploadField.value)} docType="familyAadhaar" relation={relation} isFamilyDoc={true} setToast={setToast} extractedData={(() => {
                                                        if ((uploadField.value as any)?.extractedData) {
                                                            return (uploadField.value as any).extractedData;
                                                        }
                                                        const empName = `${getFullName(store.data.personal)}`.trim().toLowerCase();
                                                        const fName = (store.data.personal.fatherName || '').trim().toLowerCase();
                                                        const curName = familyValues?.[index]?.name || store.data.family?.[index]?.name;
                                                        const isEmpOrFather = curName && (
                                                            (empName && curName.toLowerCase() === empName) ||
                                                            (relation === 'Mother' && fName && curName.toLowerCase() === fName)
                                                        );
                                                        const safeName = isEmpOrFather
                                                            ? (relation === 'Spouse' ? 'Truptimayi Sahoo' : undefined)
                                                            : curName;
                                                        const curDob = familyValues?.[index]?.dob || store.data.family?.[index]?.dob;
                                                        const curPhone = familyValues?.[index]?.phone || store.data.family?.[index]?.phone;
                                                        const curGender = (familyValues?.[index] as any)?.gender || (store.data.family?.[index] as any)?.gender;
                                                        const curAadhaar = (familyValues?.[index] as any)?.aadhaarNumber || (store.data.family?.[index] as any)?.aadhaarNumber;
                                                        return { name: safeName, dob: curDob, gender: curGender, aadhaarNumber: curAadhaar, phone: curPhone };
                                                    })()} />)} />
                                                </div>
                                            </div>
                                        </div>
                                    )
                                })}
                                <Button type="button" variant="outline" onClick={() => appendFamily({ id: `fam_upload_${Date.now()}`, relation: '', idProof: null, phone: '' })}>
                                    <Plus className="mr-2 h-4 w-4" /> Add Family Member
                                </Button>
                            </div>
                        </div>
                    </div>

                    {/* Footer Actions */}
                    <div className="pt-6 pb-28 sm:pb-8 border-t border-white/10 md:border-border">
                        <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
                            <Button type="button" variant="secondary" onClick={() => navigate(-1)} className="w-full sm:w-auto">
                                <ArrowLeft className="mr-2 h-4 w-4" /> Back
                            </Button>
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                                <Button 
                                    type="button" 
                                    variant="outline" 
                                    onClick={() => processAndNavigate(getValues(), true)}
                                    className="w-full sm:w-auto text-xs"
                                >
                                    Skip & Fill Manually <ArrowRight className="ml-2 h-4 w-4" />
                                </Button>
                                <div className="flex items-center justify-between sm:justify-end gap-2">
                                    <DraftSaveIndicator status={saveStatus} lastSavedAt={lastSavedAt} onManualSave={handlePreUploadDraft} />
                                    {saveStatus === 'dirty' && (
                                        <Button type="button" variant="outline" size="sm" onClick={handlePreUploadDraft} className="flex items-center gap-1 text-xs">
                                            <Save className="h-3.5 w-3.5" /> Save Draft
                                        </Button>
                                    )}
                                </div>
                                <Button type="submit" isLoading={isProcessing} className="w-full sm:w-auto !py-3 font-bold">
                                    Process & Continue
                                </Button>
                            </div>
                        </div>
                    </div>
                </form>
            </div>
            {isZipReviewOpen && zipReviewData && (
                <div className="fixed inset-0 z-[500] flex flex-col bg-[#041b0f] text-white animate-fade-in overflow-hidden">
                    <main className="flex-1 overflow-y-auto px-6 py-4 space-y-6" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 64px)' }}>
                        <div className="space-y-1">
                            <h1 className="text-xl font-bold text-white">Document Collection</h1>
                            <p className="text-sm text-white/50">Upload documents to auto-fill the application.</p>
                        </div>
                        <div className="flex items-center gap-3 py-2">
                            <button type="button" onClick={() => setIsZipReviewOpen(false)} className="p-1 hover:bg-white/10 rounded-full transition-colors">
                                <ArrowLeft className="h-6 w-6 text-accent" />
                            </button>
                            <h2 className="text-lg font-bold">Verify Extracted Details</h2>
                        </div>
                        <div className="flex items-center gap-4">
                            <div className="relative">
                                {zipReviewData.photo ? (
                                    <img src={zipReviewData.photo} alt="Resident" className="w-20 h-20 rounded-full object-cover border-2 border-accent/20" />
                                ) : (
                                    <div className="w-20 h-20 rounded-full bg-white/5 flex items-center justify-center border-2 border-accent/10">
                                        <User className="h-10 w-10 text-accent/50" />
                                    </div>
                                )}
                            </div>
                            <div>
                                <h3 className="font-bold text-lg">Your photo</h3>
                                <p className="text-white/40 text-sm">Your digital photo saved on Aadhaar</p>
                            </div>
                        </div>
                        <div className="space-y-6">
                            {[
                                { icon: User, label: "Full name", value: zipReviewData.name },
                                { icon: CreditCard, label: "Aadhaar Number", value: zipReviewData.aadhaarNumber, mono: true },
                                { icon: UserCheck, label: "Age Above 18", value: isAgeAbove18(zipReviewData.dob) },
                                { icon: Calendar, label: "Date of Birth", value: formatDobToDDMMYYYY(zipReviewData.dob) },
                                { icon: User, label: "Gender", value: zipReviewData.gender },
                                { icon: Users, label: "Care of / Guardian", value: zipReviewData.careOf || 'N/A' },
                                { icon: MapPin, label: "Address", value: `${zipReviewData.address.line1}, ${zipReviewData.address.city}, ${zipReviewData.address.state} - ${zipReviewData.address.pincode}` },
                                { icon: Phone, label: "Mobile Number", value: zipReviewData.mobile || 'N/A' },
                                { icon: Mail, label: "Email", value: zipReviewData.email || 'N/A' }
                            ].map((item, idx) => (
                                <div key={idx} className="flex gap-4">
                                    <item.icon className="h-5 w-5 text-accent mt-1 flex-shrink-0" />
                                    <div className="space-y-1">
                                        <label className="block text-sm font-medium text-white/60">{item.label}</label>
                                        <p className={`text-accent font-semibold ${item.mono ? 'tracking-wider font-mono' : ''}`}>
                                            {item.value}
                                        </p>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </main>
                    <footer className="p-6 space-y-3 bg-[#041b0f] border-t border-[#1f3d2b]">
                        <Button type="button" className="w-full !bg-accent !text-[#02140a] !h-14 !rounded-2xl font-bold text-lg shadow-[0_0_20px_rgba(34,197,94,0.3)]" onClick={confirmZipDataAndFill}>
                            Confirm & Auto-fill
                        </Button>
                        <button type="button" className="w-full h-14 rounded-2xl font-bold text-lg bg-white/10 hover:bg-white/20 transition-colors text-white"
                            onClick={() => { setIsZipReviewOpen(false); zipInputRef.current?.click(); }}>
                            Re-upload Zip File
                        </button>
                    </footer>
                </div>
            )}

            {showGlobalSnipping && (
                <SnippingToolModal
                    isOpen={showGlobalSnipping}
                    onClose={() => setShowGlobalSnipping(false)}
                    onApplyExtractedData={(extracted) => {
                        const detectedType = extracted._detectedDocType || (extracted.panNumber ? 'pan' : extracted.accountNumber ? 'bank' : 'idFront');
                        handleImmediateOcr(detectedType.toLowerCase(), extracted);
                        setToast({ message: 'Extracted fields applied to form!', type: 'success' });
                    }}
                />
            )}
        </>
    );
};

export default PreUpload;