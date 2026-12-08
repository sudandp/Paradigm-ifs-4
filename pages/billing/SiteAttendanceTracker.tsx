import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import type { SiteInvoiceRecord, SiteInvoiceDefault } from '../../types';
import { format, differenceInCalendarDays, parseISO, isBefore, isToday, startOfDay, subDays } from 'date-fns';
import { Loader2, Plus, Trash2, Edit2, ClipboardList, CheckCircle2, Clock, Mail, AlertTriangle, Building2, Building, Download, Upload, FileSpreadsheet, X, Search, RotateCcw, ShieldX, Info, AlertCircle, FilterX, ShieldCheck, Lock } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import Toast from '../../components/ui/Toast';
import RevisionHistoryModal from '../../components/modals/RevisionHistoryModal';
import LoadingScreen from '../../components/ui/LoadingScreen';
import { getUserRoutingScope, validateImportRows, getSiteMetadataFromMatrix, normalizeCompanyShortName, isHistoricalLockedPeriod, getCanonicalUserName, getCleanRoot, normalizeHrInchargeName, normalizeOpsInchargeName, type UserRoutingScope } from '../../services/siteRoutingScope';
import SubmitSiteChangeRequestModal from '../../components/modals/SubmitSiteChangeRequestModal';
import type { SiteResponsibilityMatrix } from '../../types/siteRouting';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import { formatFieldLabel } from '../../utils/diff';
import { getBillingMonthKey, getCurrentBillingPeriod, placeDateForBillingMonth } from '../../utils/billingPeriod';
import { buildSiteKeyer, buildTemplateRows } from '../../utils/trackerSiteKey';

type ImportStatus = 'new' | 'updated' | 'unchanged';
type ImportPreviewRow = Partial<SiteInvoiceRecord> & {
    _rowNumber: number;
    _status: ImportStatus;
    _changes: Record<string, { old: string; new: string }>;
};
type ImportRejection = { rowNumber?: number; siteName: string; companyName?: string; reason: string };

const TEMPLATE_PASS = '2006';
const NEW_SITE_BUFFER_ROWS = 100;
const BILLING_CYCLE_OPTIONS = ['1st Billing Cycle', '2nd Billing Cycle', '3rd Billing Cycle'];

const TEMPLATE_FIELDS = [
    'siteName', 'companyName', 'billingCycle', 'opsIncharge', 'hrIncharge', 'invoiceIncharge',
    'opsRemarks', 'hrRemarks', 'financeRemarks',
    'managerTentativeDate', 'managerReceivedDate', 'hrTentativeDate', 'hrReceivedDate',
    'attendanceReceivedTime', 'invoiceSharingTentativeDate', 'invoicePreparedDate', 'invoiceSentDate',
    'invoiceSentTime', 'invoiceSentMethodRemarks', 'receivedBalance', 'receivedBalanceReceipt',
] as const;
const DATE_FIELDS = new Set<string>([
    'managerTentativeDate', 'managerReceivedDate', 'hrTentativeDate', 'hrReceivedDate',
    'invoiceSharingTentativeDate', 'invoicePreparedDate', 'invoiceSentDate',
]);
// 1-based column indexes of DATE_FIELDS in the template
/** Tentative dates the template pre-fills for a new month */
const PLANNED_DATE_FIELDS = new Set<string>(['managerTentativeDate', 'hrTentativeDate', 'invoiceSharingTentativeDate']);
const DATE_COLUMNS = TEMPLATE_FIELDS.map((f, i) => (DATE_FIELDS.has(f) ? i + 1 : 0)).filter(Boolean);

const normalizeField = (field: string, value: unknown): string => {
    const s = value == null ? '' : String(value).trim();
    return DATE_FIELDS.has(field) ? s.substring(0, 10) : s;
};

const diffTemplateFields = (existing: Partial<SiteInvoiceRecord>, incoming: Partial<SiteInvoiceRecord>) => {
    const changes: Record<string, { old: string; new: string }> = {};
    TEMPLATE_FIELDS.forEach(field => {
        const oldVal = normalizeField(field, (existing as any)[field]);
        const newVal = normalizeField(field, (incoming as any)[field]);
        // The server never clears a field (blank uploads keep the stored value), so filled → blank is not a real change.
        if (newVal !== '' && oldVal !== newVal) changes[field] = { old: oldVal, new: newVal };
    });
    return changes;
};

// Excel stores dates as UTC midnight; build them in UTC so the sheet shows the same calendar day in every timezone.
const toExcelDate = (value?: string | null): Date | string => {
    const m = value?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : '';
};


const SiteAttendanceTracker: React.FC = () => {
    const navigate = useNavigate();
    const [records, setRecords] = useState<SiteInvoiceRecord[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' | 'warning' } | null>(null);
    const [isExporting, setIsExporting] = useState(false);
    const [previewData, setPreviewData] = useState<ImportPreviewRow[]>([]);
    const [rejectedImportRows, setRejectedImportRows] = useState<ImportRejection[]>([]);
    const [previewFilter, setPreviewFilter] = useState<'all' | ImportStatus>('all');
    const [expandedPreviewRow, setExpandedPreviewRow] = useState<number | null>(null);
    const [templateProgress, setTemplateProgress] = useState<number | null>(null);
    const [importedMonth, setImportedMonth] = useState<string>(''); // BUG-11: billing month label from imported template
    const [isImporting, setIsImporting] = useState(false);
    const [siteDefaults, setSiteDefaults] = useState<SiteInvoiceDefault[]>([]);
    const [matrixList, setMatrixList] = useState<SiteResponsibilityMatrix[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [revisionModal, setRevisionModal] = useState<{ isOpen: boolean; recordId: string; siteName: string }>({ isOpen: false, recordId: '', siteName: '' });
    const [changeRequestModal, setChangeRequestModal] = useState<{
        isOpen: boolean;
        requestType: 'ADD' | 'EDIT' | 'DELETE';
        recordId?: string;
        siteName: string;
        companyName?: string;
        targetMonth: string;
        targetYear: string;
        proposedData: Record<string, any>;
        originalData?: Record<string, any>;
    }>({
        isOpen: false,
        requestType: 'EDIT',
        siteName: '',
        targetMonth: '',
        targetYear: '',
        proposedData: {}
    });

    const { user } = useAuthStore();
    // BUG-06 FIX: isAdmin must be declared BEFORE handler functions that reference it.
    // Previously declared at L596, causing it to evaluate as undefined (falsy) inside handlers.
    const isAdmin = ['admin', 'super_admin', 'management', 'hr'].includes(user?.role || '');

    // Filter & Pagination State
    const getDefaultBillingPeriod = () => {
        const d = new Date();
        d.setDate(1);
        d.setMonth(d.getMonth() - 1);
        return {
            month: (d.getMonth() + 1).toString(),
            year: d.getFullYear().toString()
        };
    };

    const [searchQuery, setSearchQuery] = useState('');
    const [filters, setFilters] = useState(() => {
        const defaultPeriod = getDefaultBillingPeriod();
        return {
            company: 'all',
            siteName: '', 
            status: '',
            opsIncharge: 'all',
            hrIncharge: 'all',
            billingCycle: 'all',
            year: defaultPeriod.year,
            month: defaultPeriod.month,
            startDate: '',
            endDate: ''
        };
    });

    const clearFilters = () => {
        const defaultPeriod = getDefaultBillingPeriod();
        setFilters({ 
            company: 'all',
            siteName: '', 
            status: '',
            opsIncharge: 'all',
            hrIncharge: 'all',
            billingCycle: 'all',
            year: defaultPeriod.year,
            month: defaultPeriod.month,
            startDate: '',
            endDate: ''
        });
        setSearchQuery('');
    };

    const [currentPage, setCurrentPage] = useState(1);
    const [rowsPerPage, setRowsPerPage] = useState(20);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [isBulkDeleting, setIsBulkDeleting] = useState(false);
    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const showDeleteModalDialogRef = useDialog(!!showDeleteModal, () => setShowDeleteModal(false));

    const getPageNumbers = (current: number, total: number) => {
        if (total <= 15) {
            return Array.from({ length: total }, (_, i) => i + 1);
        }
        const pages: (number | string)[] = [];
        if (current <= 4) {
            for (let i = 1; i <= 5; i++) pages.push(i);
            pages.push('...');
            pages.push(total);
        } else if (current >= total - 3) {
            pages.push(1);
            pages.push('...');
            for (let i = total - 4; i <= total; i++) pages.push(i);
        } else {
            pages.push(1);
            pages.push('...');
            pages.push(current - 1);
            pages.push(current);
            pages.push(current + 1);
            pages.push('...');
            pages.push(total);
        }
        return pages;
    };

    // Deletion State
    const [deletedRecords, setDeletedRecords] = useState<SiteInvoiceRecord[]>([]);
    const [activeSubTab, setActiveSubTab] = useState<'active' | 'log'>('active');
    const [recordToDelete, setRecordToDelete] = useState<SiteInvoiceRecord | null>(null);
    const [deleteReason, setDeleteReason] = useState('');
    const [isDeleting, setIsDeleting] = useState(false);
    const [isRestoring, setIsRestoring] = useState<string | null>(null);

    // Compute site routing scope based on Image 1 matrix
    const routingScope = useMemo(() => getUserRoutingScope(user, matrixList), [user, matrixList]);

    const fetchInitialData = useCallback(async () => {
        if (!user) return;
        setIsLoading(true);
        try {
            const [fetchedRecords, fetchedDefaults, fetchedDeleted, matrixData] = await Promise.all([
                api.getSiteInvoiceRecords(),
                api.getSiteInvoiceDefaults(),
                api.getDeletedSiteInvoiceRecords(),
                api.getSiteResponsibilityMatrix()
            ]);
            setRecords(fetchedRecords);
            setSiteDefaults(fetchedDefaults);
            setDeletedRecords(fetchedDeleted);
            setMatrixList(matrixData || []);

            // If default billing period has no records, automatically switch to the latest month that has records
            if (fetchedRecords.length > 0) {
                const defaultPeriod = getDefaultBillingPeriod();
                const defaultKey = `${defaultPeriod.year}-${defaultPeriod.month.padStart(2, '0')}`;
                const hasDefault = fetchedRecords.some(r => getBillingMonthKey(r) === defaultKey);
                if (!hasDefault) {
                    const validDates = fetchedRecords
                        .map(r => getBillingMonthKey(r))
                        .filter(Boolean)
                        .map(k => parseISO(`${k}-01`))
                        .sort((a, b) => b.getTime() - a.getTime());
                    if (validDates.length > 0) {
                        const latest = validDates[0];
                        setFilters(prev => ({
                            ...prev,
                            year: latest.getFullYear().toString(),
                            month: (latest.getMonth() + 1).toString(),
                        }));
                    } else {
                        setFilters(prev => ({ ...prev, year: 'all', month: 'all' }));
                    }
                }
            }

            // Auto-cleanup records older than 7 days
            const sevenDaysAgo = subDays(new Date(), 7);
            const recordsToCleanup = fetchedDeleted.filter(r => 
                r.deletedAt && new Date(r.deletedAt) < sevenDaysAgo
            );

            if (recordsToCleanup.length > 0) {
                await Promise.all(recordsToCleanup.map(r => api.permanentlyDeleteSiteInvoiceRecord(r.id)));
                const refreshedDeleted = await api.getDeletedSiteInvoiceRecords();
                setDeletedRecords(refreshedDeleted);
            }
        } catch (error) {
            console.error('Error fetching tracker data:', error);
            setToast({ message: 'Failed to load data', type: 'error' });
        } finally {
            setIsLoading(false);
        }
    // BUG-09 FIX: Add `user` to the dependency array — previously empty, causing a stale
    // closure that would not re-run if user changed role mid-session.
    }, [user]);

    useEffect(() => {
        fetchInitialData();
    }, [fetchInitialData]);

    const handleDelete = async (reason: string) => {
        if (isBulkDeleting) {
            await handleBulkDelete(reason);
            return;
        }
        if (!recordToDelete || !user) return;
        setIsDeleting(true);
        try {
            await api.softDeleteSiteInvoiceRecord(recordToDelete.id, reason, user.id, user.name || 'Unknown');
            setToast({ message: 'Record moved to deletion log', type: 'success' });
            setRecordToDelete(null);
            setDeleteReason('');
            setShowDeleteModal(false);
            fetchInitialData();
        } catch (error) {
            setToast({ message: 'Failed to delete record', type: 'error' });
        } finally {
            setIsDeleting(false);
        }
    };

    const handleBulkDelete = async (reason: string) => {
        if (selectedIds.size === 0 || !user) return;
        setIsDeleting(true);
        try {
            const ids = Array.from(selectedIds);
            await api.bulkSoftDeleteSiteInvoiceRecords(
                ids,
                reason,
                user.id,
                user.name || 'Unknown'
            );
            setToast({ message: `${selectedIds.size} records moved to deletion log`, type: 'success' });
            setSelectedIds(new Set());
            setDeleteReason('');
            setIsBulkDeleting(false);
            setShowDeleteModal(false);
            fetchInitialData();
        } catch (error) {
            console.error('Bulk delete error:', error);
            setToast({ message: 'Failed to delete selected records', type: 'error' });
        } finally {
            setIsDeleting(false);
        }
    };

    const handleRestore = async (id: string) => {
        setIsRestoring(id);
        try {
            await api.restoreSiteInvoiceRecord(id);
            setToast({ message: 'Record restored successfully', type: 'success' });
            fetchInitialData();
        } catch (error) {
            setToast({ message: 'Failed to restore record', type: 'error' });
        } finally {
            setIsRestoring(null);
        }
    };

  const handlePermanentDelete = async (id: string) => {
        if (!window.confirm('This will permanently delete the record. Continue?')) return;
        try {
            await api.permanentlyDeleteSiteInvoiceRecord(id);
            setToast({ message: 'Record permanently deleted', type: 'success' });
            fetchInitialData();
        } catch (error) {
            setToast({ message: 'Failed to delete record', type: 'error' });
        }
    };

    const handleBulkRestore = async () => {
        if (selectedIds.size === 0 || !isAdmin) return;
        setIsRestoring('bulk');
        try {
            const ids = Array.from(selectedIds);
            await api.bulkRestoreSiteInvoiceRecords(ids);
            setToast({ message: `${selectedIds.size} records restored successfully`, type: 'success' });
            setSelectedIds(new Set());
            fetchInitialData();
        } catch (error) {
            setToast({ message: 'Failed to restore records', type: 'error' });
        } finally {
            setIsRestoring(null);
        }
    };

    const handleBulkPermanentDelete = async () => {
        if (selectedIds.size === 0 || !isAdmin) return;
        if (!window.confirm(`Are you sure you want to permanently delete these ${selectedIds.size} records? This action cannot be undone.`)) return;

        try {
            const ids = Array.from(selectedIds);
            await api.bulkPermanentlyDeleteSiteInvoiceRecords(ids);
            setToast({ message: `${selectedIds.size} records permanently deleted`, type: 'success' });
            setSelectedIds(new Set());
            fetchInitialData();
        } catch (error) {
            setToast({ message: 'Failed to delete records', type: 'error' });
        }
    };

    const getDelayColor = (delay: number | null) => {
        if (delay === null) return 'text-gray-500';
        if (delay > 5) return 'text-rose-600 bg-rose-50 px-2 py-0.5 rounded font-bold';
        if (delay > 0) return 'text-amber-600 bg-amber-50 px-2 py-0.5 rounded font-semibold';
        return 'text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded font-medium';
    };

    const parseExcelDate = (val: any): string | null => {
        if (!val) return null;
        if (val instanceof Date) return isNaN(val.getTime()) ? null : val.toISOString().substring(0, 10);
        const str = val.toString().trim();
        if (!str) return null;

        // IMP-04 FIX: Detect DD/MM/YYYY format typed manually in India (e.g. "05/07/2026").
        // JavaScript's Date constructor parses this as MM/DD/YYYY (May 7), not DD/MM/YYYY (July 5).
        const ddmmyyyy = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (ddmmyyyy) {
            const [, day, month, year] = ddmmyyyy;
            const date = new Date(Number(year), Number(month) - 1, Number(day));
            if (!isNaN(date.getTime())) {
                return format(date, 'yyyy-MM-dd');
            }
        }

        // Handle common Excel date formats or raw strings
        try {
            const date = new Date(str);
            if (!isNaN(date.getTime())) {
                return format(date, 'yyyy-MM-dd');
            }
        } catch (e) {
            console.warn('Failed to parse date:', str);
        }
        return null;
    };

    const calculateDelay = (received: string, tentative: string): number | null => {
        if (!received || !tentative) return null;
        try {
            return differenceInCalendarDays(parseISO(received), parseISO(tentative));
        } catch (e) {
            return null;
        }
    };

    // --- Excel Functions ---
    const handleExport = async () => {
        setIsExporting(true);
        try {
            const [ExcelJSModule, { saveAs }] = await Promise.all([
                import('exceljs'),
                import('../../utils/fileDownloader')
            ]);
            const ExcelJS = ExcelJSModule.default || ExcelJSModule;
            const workbook = new ExcelJS.Workbook();
            const ws = workbook.addWorksheet('Invoice Tracker');
            ws.columns = [
                { header: 'Site Name', key: 'siteName', width: 25 },
                { header: 'Company Name', key: 'companyName', width: 18 },
                { header: 'Billing Cycle', key: 'billingCycle', width: 18 },
                { header: 'Ops Incharge', key: 'opsIncharge', width: 15 },
                { header: 'HR Incharge', key: 'hrIncharge', width: 15 },
                { header: 'Invoice Incharge', key: 'invoiceIncharge', width: 18 },
                { header: 'Ops Remarks', key: 'opsRemarks', width: 20 },
                { header: 'HR Remarks', key: 'hrRemarks', width: 20 },
                { header: 'Finance Remarks', key: 'financeRemarks', width: 20 },
                { header: 'Manager Tentative Date', key: 'managerTentativeDate', width: 15 },
                { header: 'Manager Received Date', key: 'managerReceivedDate', width: 15 },
                { header: 'HR Tentative Date', key: 'hrTentativeDate', width: 15 },
                { header: 'HR Received Date', key: 'hrReceivedDate', width: 15 },
                { header: 'Attendance Received Time', key: 'attendanceReceivedTime', width: 12 },
                { header: 'Invoice Sharing Tentative Date', key: 'invoiceSharingTentativeDate', width: 15 },
                { header: 'Invoice Prepared Date', key: 'invoicePreparedDate', width: 15 },
                { header: 'Invoice Sent Date', key: 'invoiceSentDate', width: 15 },
                { header: 'Invoice Sent Time', key: 'invoiceSentTime', width: 12 },
                { header: 'Invoice Sent Method Remarks', key: 'invoiceSentMethodRemarks', width: 25 },
                { header: 'Received Balance', key: 'receivedBalance', width: 15 },
                { header: 'Balance Receipt No / Remarks', key: 'receivedBalanceReceipt', width: 25 },
            ];
            ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF006B3F' } };
            
            // Export filteredRecords honoring user's active filter and authorized scope
            filteredRecords.forEach(r => ws.addRow(r));
            const buffer = await workbook.xlsx.writeBuffer();
            const exportMonthLabel = filters.month !== 'all' ? `_M${filters.month}` : '';
            const exportYearLabel = filters.year !== 'all' ? `_Y${filters.year}` : '';
            saveAs(new Blob([buffer]), `Attendance_Tracker${exportYearLabel}${exportMonthLabel}_${format(new Date(), 'yyyyMMdd')}.xlsx`);
            setToast({ message: `Exported ${filteredRecords.length} records successfully!`, type: 'success' });
        } catch (err) {
            setToast({ message: 'Failed to export', type: 'error' });
        } finally {
            setIsExporting(false);
        }
    };

    // Canonical site key: name variants of one site are one row / one record per month;
    // "(PPFMS)" / "(FM)" company tags stay separate entries.
    const siteKeyer = useMemo(() => buildSiteKeyer(matrixList), [matrixList]);

    const findExistingRecord = (siteName: string | undefined, targetYM: string) => {
        const key = siteKeyer(siteName);
        if (!key) return undefined;
        return records.find(r => getBillingMonthKey(r) === targetYM && siteKeyer(r.siteName) === key);
    };

    const handleDownloadTemplate = async () => {
        setIsExporting(true);
        setTemplateProgress(5);
        try {
            const [ExcelJSModule, { saveAs }] = await Promise.all([
                import('exceljs'),
                import('../../utils/fileDownloader')
            ]);
            const ExcelJS = ExcelJSModule.default || ExcelJSModule;
            setTemplateProgress(20);

            // BUG-04 FIX: Use selected filter month (not current month) and embed BILLING_MONTH
            // metadata so the import function knows which billing period the records belong to.
            const uploadYearStr = filters.year === 'all' ? getCurrentBillingPeriod().year : filters.year;
            const uploadMonthStr = filters.month === 'all' ? getCurrentBillingPeriod().month : filters.month;
            const templateMonthDate = new Date(Number(uploadYearStr), Number(uploadMonthStr) - 1, 1);
            const templateMonthCode = format(templateMonthDate, 'yyyy-MM-dd');
            const templateMonthLabel = format(templateMonthDate, 'MMMM yyyy');
            const targetYM = format(templateMonthDate, 'yyyy-MM');

            const workbook = new ExcelJS.Workbook();
            const ws = workbook.addWorksheet('Template');

            // Row 1: Metadata row — BILLING_MONTH (same pattern as Finance tracker)
            ws.getRow(1).getCell(1).value = 'BILLING_MONTH';
            ws.getRow(1).getCell(2).value = templateMonthCode;
            ws.getRow(1).font = { size: 7, color: { argb: 'FFBFBFBF' } };
            ws.getRow(1).height = 14;

            // Row 2: Column headers
            const headerRow = ws.getRow(2);
            const headers = [
                { header: 'Site Name', key: 'siteName', width: 25 },
                { header: 'Company Name', key: 'companyName', width: 20 },
                { header: 'Billing Cycle', key: 'billingCycle', width: 20 },
                { header: 'Ops Incharge', key: 'opsIncharge', width: 20 },
                { header: 'HR Incharge', key: 'hrIncharge', width: 20 },
                { header: 'Invoice Incharge', key: 'invoiceIncharge', width: 20 },
                { header: 'Ops Remarks', key: 'opsRemarks', width: 20 },
                { header: 'HR Remarks', key: 'hrRemarks', width: 20 },
                { header: 'Finance Remarks', key: 'financeRemarks', width: 20 },
                { header: 'Manager Tentative Date', key: 'managerTentativeDate', width: 15 },
                { header: 'Manager Received Date', key: 'managerReceivedDate', width: 15 },
                { header: 'HR Tentative Date', key: 'hrTentativeDate', width: 15 },
                { header: 'HR Received Date', key: 'hrReceivedDate', width: 15 },
                { header: 'Attendance Received Time', key: 'attendanceReceivedTime', width: 12 },
                { header: 'Invoice Sharing Tentative Date', key: 'invoiceSharingTentativeDate', width: 15 },
                { header: 'Invoice Prepared Date', key: 'invoicePreparedDate', width: 15 },
                { header: 'Invoice Sent Date', key: 'invoiceSentDate', width: 15 },
                { header: 'Invoice Sent Time', key: 'invoiceSentTime', width: 12 },
                { header: 'Invoice Sent Method Remarks', key: 'invoiceSentMethodRemarks', width: 25 },
                { header: 'Received Balance', key: 'receivedBalance', width: 15 },
                { header: 'Balance Receipt No / Remarks', key: 'receivedBalanceReceipt', width: 25 },
            ];
            // No `header` here: ExcelJS would write it into row 1 and wipe the BILLING_MONTH marker.
            ws.columns = headers.map(({ key, width }) => ({ key, width }));
            headers.forEach((h, idx) => {
                const cell = headerRow.getCell(idx + 1);
                cell.value = h.header;
            });
            headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            // One row per canonical site (no repeats for name variants), pre-filled with matrix metadata,
            // this month's saved values, or — for a month with no record yet — tentative dates carried
            // forward from the site's previous month / invoice defaults.
            const seeds = buildTemplateRows({
                matrix: matrixList,
                records,
                monthOf: r => getBillingMonthKey(r),
                targetYM,
                keyer: siteKeyer,
                extraNames: [...routingScope.permittedSiteList, ...siteDefaults.map(d => d.siteName)],
            }).filter(seed => {
                const company = seed.current?.companyName || seed.matrix?.billingCompany || seed.previous?.companyName;
                return routingScope.isSitePermitted(seed.matrix?.siteName || seed.siteName, company)
                    || routingScope.isSitePermitted(seed.siteName, company);
            });
            const templateSites = seeds.map(s => s.siteName);

            seeds.forEach(seed => {
                const sName = seed.siteName;
                const meta = seed.matrix || getSiteMetadataFromMatrix(sName, matrixList);
                const defaultItem: any = siteDefaults.find(d => siteKeyer(d.siteName) === seed.key);
                const existingRec = seed.current;
                const prev = seed.previous;

                // Planned dates for a new month: same day-of-month as last month (or the site defaults),
                // manager cut-off inside the billing month, HR / invoice sharing after it.
                const plannedManager = existingRec ? existingRec.managerTentativeDate
                    : (placeDateForBillingMonth(prev?.managerTentativeDate || defaultItem?.managerTentativeDate, templateMonthCode) || undefined);
                const plannedHr = existingRec ? existingRec.hrTentativeDate
                    : (placeDateForBillingMonth(prev?.hrTentativeDate || defaultItem?.hrTentativeDate, templateMonthCode, plannedManager) || undefined);
                const plannedSharing = existingRec ? existingRec.invoiceSharingTentativeDate
                    : (placeDateForBillingMonth(prev?.invoiceSharingTentativeDate || defaultItem?.invoiceSharingTentativeDate, templateMonthCode, plannedManager) || undefined);

                ws.addRow({
                    siteName: sName,
                    companyName: existingRec?.companyName || meta?.billingCompany || prev?.companyName || defaultItem?.companyName || 'PIFS',
                    billingCycle: existingRec?.billingCycle || meta?.billingCycle || prev?.billingCycle || '1st Billing Cycle',
                    opsIncharge: existingRec?.opsIncharge || meta?.opsManagerName || prev?.opsIncharge || '',
                    hrIncharge: existingRec?.hrIncharge || meta?.hrInchargeName || prev?.hrIncharge || '',
                    invoiceIncharge: existingRec?.invoiceIncharge || meta?.accountsInchargeName || prev?.invoiceIncharge || '',
                    opsRemarks: existingRec?.opsRemarks || '',
                    hrRemarks: existingRec?.hrRemarks || '',
                    financeRemarks: existingRec?.financeRemarks || '',
                    managerTentativeDate: toExcelDate(plannedManager),
                    managerReceivedDate: toExcelDate(existingRec?.managerReceivedDate),
                    hrTentativeDate: toExcelDate(plannedHr),
                    hrReceivedDate: toExcelDate(existingRec?.hrReceivedDate),
                    attendanceReceivedTime: existingRec?.attendanceReceivedTime || '',
                    invoiceSharingTentativeDate: toExcelDate(plannedSharing),
                    invoicePreparedDate: toExcelDate(existingRec?.invoicePreparedDate),
                    invoiceSentDate: toExcelDate(existingRec?.invoiceSentDate),
                    invoiceSentTime: existingRec?.invoiceSentTime || '',
                    invoiceSentMethodRemarks: existingRec?.invoiceSentMethodRemarks || '',
                    receivedBalance: existingRec?.receivedBalance || '',
                    receivedBalanceReceipt: existingRec?.receivedBalanceReceipt || ''
                });
            });

            setTemplateProgress(45);
            const LOCKED_COL_COUNT = 6; // Site Name, Company, Billing Cycle, Ops/HR/Invoice Incharge
            const firstDataRow = 3;
            const lastPrefilledRow = firstDataRow + templateSites.length - 1;
            const lastTemplateRow = lastPrefilledRow + NEW_SITE_BUFFER_ROWS;
            const NEW_ROW_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFF0FDF4' } };

            // Hidden Lookups sheet feeds the dropdowns (Company, Billing Cycle, Ops/HR/Invoice Incharge)
            const lookupsWs = workbook.addWorksheet('Lookups');
            lookupsWs.state = 'hidden';
            const uniqueSorted = (values: (string | undefined | null)[]) =>
                Array.from(new Set(values.map(v => v?.trim()).filter((v): v is string => !!v))).sort((a, b) => a.localeCompare(b));
            const lookupLists = [
                uniqueSorted([...matrixList.map(m => m.billingCompany), ...siteDefaults.map(d => d.companyName), ...records.map(r => r.companyName)]),
                uniqueSorted([...BILLING_CYCLE_OPTIONS, ...matrixList.map(m => m.billingCycle)]),
                uniqueSorted(matrixList.map(m => m.opsManagerName)),
                uniqueSorted(matrixList.map(m => m.hrInchargeName)),
                uniqueSorted(matrixList.map(m => m.accountsInchargeName)),
            ];
            const lookupRefs = lookupLists.map((list, idx) => {
                const colLetter = String.fromCharCode(65 + idx);
                list.forEach((v, r) => { lookupsWs.getCell(`${colLetter}${r + 1}`).value = v; });
                return list.length ? `Lookups!$${colLetter}$1:$${colLetter}$${list.length}` : null;
            });

            for (let r = firstDataRow; r <= lastTemplateRow; r++) {
                const row = ws.getRow(r);
                const isNewSiteRow = r > lastPrefilledRow;
                for (let col = 1; col <= headers.length; col++) {
                    const cell = row.getCell(col);
                    // Existing site identity is locked; the blank rows below stay open for new sites
                    cell.protection = { locked: col <= LOCKED_COL_COUNT && !isNewSiteRow };
                    if (isNewSiteRow) cell.fill = NEW_ROW_FILL;
                }
                // Company and Billing Cycle must come from the list; incharges warn but allow new names
                lookupRefs.forEach((ref, idx) => {
                    if (!ref) return;
                    const isStrict = idx < 2;
                    row.getCell(idx + 2).dataValidation = {
                        type: 'list',
                        allowBlank: true,
                        formulae: [ref],
                        showErrorMessage: true,
                        errorStyle: isStrict ? 'stop' : 'warning',
                        errorTitle: 'Invalid value',
                        error: isStrict ? 'Select a value from the dropdown list.' : 'This name is not in the responsibility matrix. Continue anyway?',
                    };
                });
                DATE_COLUMNS.forEach(col => {
                    const cell = row.getCell(col);
                    cell.numFmt = 'dd/mm/yyyy';
                    cell.dataValidation = {
                        type: 'date',
                        operator: 'greaterThan',
                        allowBlank: true,
                        showErrorMessage: true,
                        errorTitle: 'Invalid date',
                        error: 'Enter a valid date in DD/MM/YYYY format.',
                        formulae: [new Date(Date.UTC(2000, 0, 1))],
                    };
                });
            }

            // Duplicate site names turn red; a row with data but no site name turns pink
            ws.addConditionalFormatting({
                ref: `A${firstDataRow}:A${lastTemplateRow}`,
                rules: [
                    {
                        priority: 1,
                        type: 'expression',
                        formulae: [`AND(A${firstDataRow}<>"",COUNTIF($A$${firstDataRow}:$A$${lastTemplateRow},A${firstDataRow})>1)`],
                        style: {
                            fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' }, bgColor: { argb: 'FFFFC7CE' } },
                            font: { color: { argb: 'FF9C0006' }, bold: true },
                        },
                    },
                    {
                        priority: 2,
                        type: 'expression',
                        formulae: [`AND(ISBLANK(A${firstDataRow}),COUNTA($B${firstDataRow}:$U${firstDataRow})>0)`],
                        style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFCCCC' }, bgColor: { argb: 'FFFFCCCC' } } },
                    },
                ],
            });
            ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 2 }];
            setTemplateProgress(70);

            // Always lock metadata row (1) and header row (2) entirely
            [1, 2].forEach(rowNum => {
                ws.getRow(rowNum).eachCell({ includeEmpty: true }, (cell) => {
                    cell.protection = { locked: true };
                });
            });

            // Lock header styling for locked columns: gray fill + " (Locked)" label
            for (let col = 1; col <= LOCKED_COL_COUNT; col++) {
                const cell = headerRow.getCell(col);
                cell.value = headers[col - 1].header + ' (Locked)';
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8E8E8E' } };
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }
            // Green fill for unlocked columns
            for (let col = LOCKED_COL_COUNT + 1; col <= headers.length; col++) {
                const cell = headerRow.getCell(col);
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF006B3F' } };
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }

            // Protect worksheet: locked cells need password, but new rows can be inserted freely
            await ws.protect(TEMPLATE_PASS, {
                selectLockedCells: true,
                selectUnlockedCells: true,
                autoFilter: true,
                sort: true,
                formatCells: true,
                formatColumns: true,
                formatRows: true,
                insertRows: true,
                insertColumns: false,
                deleteColumns: false,
                deleteRows: false,
            });

            await lookupsWs.protect(TEMPLATE_PASS, {});

            // --- Instructions Sheet ---
            const instrWs = workbook.addWorksheet('Instructions');
            instrWs.getColumn(1).width = 80;
            instrWs.getCell('A1').value = 'Attendance Tracker Template — Instructions';
            instrWs.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
            instrWs.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF006B3F' } };
            const instructions = [
                '',
                `Billing Period: ${templateMonthLabel}`,
                '',
                'COLUMN PROTECTION:',
                '  Columns A–F (Site Name, Company, Billing Cycle, Ops/HR/Invoice Incharge) are LOCKED.',
                '  Columns G onwards (Remarks, Dates, Times, Balance) are freely editable.',
                '',
                'TO EDIT LOCKED COLUMNS (e.g. change site name or incharges):',
                '  1. Go to Review tab → Unprotect Sheet',
                '  2. Enter password: 2006',
                '  3. Edit the locked cells as needed',
                '',
                'ADDING NEW SITES:',
                `  Use the light-green blank rows below the existing sites (${NEW_SITE_BUFFER_ROWS} rows). They are fully editable without a password.`,
                '  Fill in the Site Name, then pick Company, Billing Cycle and Incharges from the dropdowns.',
                '',
                'BUILT-IN CHECKS:',
                '  Company and Billing Cycle only accept values from the dropdown list.',
                '  Incharge names warn you if the name is not in the responsibility matrix.',
                '  Date columns only accept valid dates (DD/MM/YYYY).',
                '  Duplicate site names are highlighted red. Rows with data but no Site Name are highlighted pink.',
                '',
                'IMPORTING:',
                '  Upload this file back via the "Import Data" button on the Tracker page.',
                '  You will see a preview marking every row as NEW, UPDATED (with the exact changes) or NO CHANGE.',
                '  Only NEW and UPDATED rows are saved. Rejected rows can be downloaded as an error report.',
                '',
                'NOTE: Only sites within your authorized scope will be imported.',
            ];
            const sectionHeadings = new Set(['COLUMN PROTECTION:', 'TO EDIT LOCKED COLUMNS (e.g. change site name or incharges):', 'ADDING NEW SITES:', 'BUILT-IN CHECKS:', 'IMPORTING:', 'NOTE: Only sites within your authorized scope will be imported.']);
            instructions.forEach((line, i) => {
                const cell = instrWs.getCell(`A${i + 2}`);
                cell.value = line;
                if (sectionHeadings.has(line)) cell.font = { bold: true };
            });
            await instrWs.protect(TEMPLATE_PASS, { selectLockedCells: true, selectUnlockedCells: true });
            setTemplateProgress(85);

            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

            const templateMonth = format(templateMonthDate, 'yyyy-MM');
            saveAs(blob, `Attendance_Tracker_Template_${templateMonth}.xlsx`);
            setTemplateProgress(100);
            setToast({ message: `Template for ${templateMonthLabel} downloaded (${templateSites.length} authorized sites with live data)`, type: 'success' });
        } catch (err) {
            console.error('Template error:', err);
            setToast({ message: 'Failed to download template', type: 'error' });
        } finally {
            setIsExporting(false);
            setTemplateProgress(null);
        }
    };

    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const ExcelJSModule = await import('exceljs');
            const ExcelJS = ExcelJSModule.default || ExcelJSModule;
            const workbook = new ExcelJS.Workbook();
            await workbook.xlsx.load(await file.arrayBuffer());
            const ws = workbook.getWorksheet(1);
            const parsed: (Partial<SiteInvoiceRecord> & { _rowNumber: number })[] = [];
            const rowErrors: ImportRejection[] = [];
            const seenSites = new Map<string, number>();
            // Row numbers typed into the unlocked green rows — always real new sites, even with only name + company.
            const addedRows = new Set<number>();
            const cellText = (row: any, col: number) => String(row.getCell(col).text ?? '').trim();

            // BUG-04 FIX: Read BILLING_MONTH metadata from row 1 (embedded by handleDownloadTemplate).
            // Row 1 col A = 'BILLING_MONTH', col B = 'yyyy-MM-dd'
            const metaLabel = ws?.getRow(1).getCell(1).value?.toString() || '';
            const metaValue = ws?.getRow(1).getCell(2).value?.toString() || '';
            let effectiveBillingMonth: string;
            let importMonthDisplay: string;

            if (metaLabel === 'BILLING_MONTH' && metaValue) {
                effectiveBillingMonth = metaValue;
                importMonthDisplay = format(new Date(metaValue), 'MMMM yyyy');
            } else {
                // Legacy template: fall back to current filter or current month
                const uploadYearStr = filters.year === 'all' ? getCurrentBillingPeriod().year : filters.year;
                const uploadMonthStr = filters.month === 'all' ? getCurrentBillingPeriod().month : filters.month;
                effectiveBillingMonth = format(new Date(Number(uploadYearStr), Number(uploadMonthStr) - 1, 1), 'yyyy-MM-dd');
                importMonthDisplay = format(new Date(effectiveBillingMonth), 'MMMM yyyy');
            }

            // Data rows start at row 2 for new templates (row 1 = metadata), row 1 for legacy
            const dataStartRow = metaLabel === 'BILLING_MONTH' ? 3 : 2; // row 2 = headers in new template

            ws?.eachRow((row, i) => {
                if (i < dataStartRow) return;
                const rawSiteName = cellText(row, 1);
                if (rawSiteName === 'Site Name' || rawSiteName === 'Site Name (Locked)') return;
                if (!rawSiteName) {
                    rowErrors.push({ rowNumber: i, siteName: '(blank)', companyName: cellText(row, 2), reason: 'Site Name is missing' });
                    return;
                }
                const dupKey = siteKeyer(rawSiteName) || rawSiteName.toLowerCase();
                const firstSeenRow = seenSites.get(dupKey);
                if (firstSeenRow) {
                    rowErrors.push({ rowNumber: i, siteName: rawSiteName, companyName: cellText(row, 2), reason: `Duplicate site — same site as row ${firstSeenRow}` });
                    return;
                }
                seenSites.set(dupKey, i);
                if (row.getCell(1).protection?.locked === false) addedRows.add(i);

                const dateErrors: string[] = [];
                const readDate = (col: number) => {
                    const raw = row.getCell(col).value;
                    if (raw == null || raw === '') return null;
                    const iso = parseExcelDate(raw);
                    if (!iso) dateErrors.push(`${formatFieldLabel(TEMPLATE_FIELDS[col - 1])} "${cellText(row, col)}" is not a valid date`);
                    return iso;
                };

                // Pre-fetch matrix metadata to enrich if spreadsheet cells are blank
                const meta = getSiteMetadataFromMatrix(rawSiteName, matrixList);

                const record = {
                    _rowNumber: i,
                    siteName: rawSiteName,
                    companyName: cellText(row, 2) || meta?.billingCompany || '',
                    billingCycle: cellText(row, 3) || meta?.billingCycle || '',
                    opsIncharge: cellText(row, 4) || meta?.opsManagerName || '',
                    hrIncharge: cellText(row, 5) || meta?.hrInchargeName || '',
                    invoiceIncharge: cellText(row, 6) || meta?.accountsInchargeName || '',
                    opsRemarks: cellText(row, 7),
                    hrRemarks: cellText(row, 8),
                    financeRemarks: cellText(row, 9),
                    managerTentativeDate: readDate(10),
                    managerReceivedDate: readDate(11),
                    hrTentativeDate: readDate(12),
                    hrReceivedDate: readDate(13),
                    attendanceReceivedTime: cellText(row, 14),
                    invoiceSharingTentativeDate: readDate(15),
                    invoicePreparedDate: readDate(16),
                    invoiceSentDate: readDate(17),
                    invoiceSentTime: cellText(row, 18),
                    invoiceSentMethodRemarks: cellText(row, 19),
                    receivedBalance: cellText(row, 20),
                    receivedBalanceReceipt: cellText(row, 21),
                    billingMonth: effectiveBillingMonth,
                };

                if (dateErrors.length) {
                    rowErrors.push({ rowNumber: i, siteName: rawSiteName, companyName: record.companyName, reason: dateErrors.join('; ') });
                    return;
                }
                parsed.push(record as Partial<SiteInvoiceRecord> & { _rowNumber: number });
            });

            // Validate parsed rows against user's routing scope and authorized company
            const { validRows, rejectedRows } = validateImportRows(parsed, routingScope, matrixList);
            const rejections: ImportRejection[] = [
                ...rowErrors,
                ...rejectedRows.map(({ row, reason }) => ({ rowNumber: row._rowNumber, siteName: row.siteName || '', companyName: row.companyName, reason })),
            ].sort((a, b) => (a.rowNumber ?? 0) - (b.rowNumber ?? 0));

            const targetYM = effectiveBillingMonth.substring(0, 7);
            const classified: ImportPreviewRow[] = validRows.map(row => {
                const existing = findExistingRecord(row.siteName, targetYM);
                if (!existing) {
                    // A pre-filled site with no record this month and nothing typed in its editable columns is not new data.
                    // Planned (tentative) dates are pre-filled by the template, so they alone don't count as new data.
                    const hasUserData = addedRows.has(row._rowNumber) || TEMPLATE_FIELDS.slice(6)
                        .filter(f => !PLANNED_DATE_FIELDS.has(f))
                        .some(f => normalizeField(f, (row as any)[f]) !== '');
                    return { ...row, _status: hasUserData ? 'new' as const : 'unchanged' as const, _changes: {} };
                }
                const changes = diffTemplateFields(existing, row);
                // Carry the existing id so the server updates that exact record instead of inserting a duplicate.
                return { ...row, id: existing.id, _status: Object.keys(changes).length ? 'updated' as const : 'unchanged' as const, _changes: changes };
            });

            if (classified.length === 0 && rejections.length === 0) {
                setToast({ message: 'No site rows found in the uploaded file', type: 'error' });
                return;
            }

            // BUG-11 FIX: Store month label so the preview panel can display it.
            setImportedMonth(importMonthDisplay);
            setPreviewData(classified);
            setRejectedImportRows(rejections);
            setPreviewFilter('all');
            setExpandedPreviewRow(null);
            const changedCount = classified.filter(r => r._status !== 'unchanged').length;
            setToast({
                message: `${importMonthDisplay}: ${changedCount} change(s) ready to review${rejections.length ? `, ${rejections.length} row(s) rejected` : ''}.`,
                type: rejections.length ? 'warning' : 'success',
            });
        } catch (err) {
            console.error('Failed to parse file:', err);
            setToast({ message: 'Failed to parse file. Make sure it is the .xlsx template downloaded from this page.', type: 'error' });
        } finally {
            e.target.value = '';
        }
    };

    const closeImportPreview = () => {
        setPreviewData([]);
        setRejectedImportRows([]);
        setImportedMonth('');
        setPreviewFilter('all');
        setExpandedPreviewRow(null);
    };

    const previewCounts: Record<ImportStatus, number> = {
        new: previewData.filter(r => r._status === 'new').length,
        updated: previewData.filter(r => r._status === 'updated').length,
        unchanged: previewData.filter(r => r._status === 'unchanged').length,
    };
    const changesToImport = previewCounts.new + previewCounts.updated;
    const visiblePreviewRows = previewFilter === 'all' ? previewData : previewData.filter(r => r._status === previewFilter);

    const handleDownloadErrorReport = async () => {
        try {
            const [ExcelJSModule, { saveAs }] = await Promise.all([
                import('exceljs'),
                import('../../utils/fileDownloader')
            ]);
            const ExcelJS = ExcelJSModule.default || ExcelJSModule;
            const wb = new ExcelJS.Workbook();
            const sheet = wb.addWorksheet('Rejected Rows');
            sheet.columns = [{ width: 10 }, { width: 32 }, { width: 20 }, { width: 70 }];
            const hdr = sheet.addRow(['Row #', 'Site Name', 'Company', 'Reason']);
            hdr.eachCell(c => {
                c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDC2626' } };
            });
            rejectedImportRows.forEach(r => sheet.addRow([r.rowNumber ?? '', r.siteName, r.companyName || '', r.reason]));
            sheet.views = [{ state: 'frozen', ySplit: 1 }];
            const buf = await wb.xlsx.writeBuffer();
            saveAs(
                new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
                `Attendance_Import_Errors_${format(new Date(), 'yyyy-MM-dd_HHmm')}.xlsx`
            );
        } catch (err) {
            console.error('Error report failed:', err);
            setToast({ message: 'Failed to generate error report', type: 'error' });
        }
    };

    const handleConfirmImport = async () => {
        if (!user) return;
        const toSave = previewData.filter(r => r._status !== 'unchanged');
        if (toSave.length === 0) {
            setToast({ message: 'Nothing to import — every row matches the saved data.', type: 'info' });
            closeImportPreview();
            return;
        }
        setIsImporting(true);
        try {
            const recordsWithUser = toSave.map(({ _rowNumber, _status, _changes, ...r }) => ({
                ...r,
                createdBy: user.id,
                createdByName: user.name,
                createdByRole: user.role
            }));
            const result = await api.bulkSaveSiteInvoiceRecords(recordsWithUser);
            setToast({
                message: `Bulk sync complete! ${result?.updatedCount || 0} records updated, ${result?.createdCount || 0} created.`,
                type: 'success'
            });
            closeImportPreview();
            await fetchInitialData();
        } catch (err: any) {
            console.error('Import failed:', err);
            const detailedError = err.message || err.details || 'Check console for details';
            setToast({ message: `Import failed: ${detailedError}`, type: 'error' });
        } finally {
            setIsImporting(false);
        }
    };

    // Scoped datasets according to Site Responsibility Matrix permissions
    const scopedRecords = useMemo(() => {
        return records.filter(r => routingScope.isSitePermitted(r.siteName, r.companyName));
    }, [records, routingScope]);

    const scopedDeletedRecords = useMemo(() => {
        return deletedRecords.filter(r => routingScope.isSitePermitted(r.siteName, r.companyName));
    }, [deletedRecords, routingScope]);

    const scopedSiteDefaults = useMemo(() => {
        return siteDefaults.filter(s => routingScope.isSitePermitted(s.siteName, s.companyName));
    }, [siteDefaults, routingScope]);

    // --- Filter & Stats ---
    const currentRecords = activeSubTab === 'active' ? scopedRecords : scopedDeletedRecords;

    const siteOptions = useMemo(() => {
        const sites = new Set<string>();
        routingScope.permittedSiteList.forEach(s => { if (s) sites.add(s); });
        scopedRecords.forEach(r => { if (r.siteName) sites.add(r.siteName); });
        scopedSiteDefaults.forEach(s => { if (s.siteName) sites.add(s.siteName); });
        matrixList.forEach(m => {
            if (m.siteName && routingScope.isSitePermitted(m.siteName, m.billingCompany)) {
                sites.add(m.siteName);
            }
        });
        return Array.from(sites).sort((a, b) => a.localeCompare(b));
    }, [routingScope, scopedRecords, scopedSiteDefaults, matrixList]);

    const opsInchargeOptions = useMemo(() => {
        const canonicalCurrentUser = getCanonicalUserName(user);
        const userRoot = getCleanRoot(canonicalCurrentUser);

        const seenNames = new Set<string>();
        const options: { value: string; label: string; isCurrentUser: boolean }[] = [];

        const rawNames: string[] = [];
        scopedRecords.forEach(r => { if (r.opsIncharge?.trim()) rawNames.push(r.opsIncharge.trim()); });
        matrixList.forEach(m => { if (m.opsManagerName?.trim()) rawNames.push(m.opsManagerName.trim()); });

        rawNames.forEach(raw => {
            const normalized = normalizeOpsInchargeName(raw);
            if (!normalized) return;

            if (!seenNames.has(normalized)) {
                seenNames.add(normalized);
                const isUser = !!userRoot && (
                    getCleanRoot(normalized) === userRoot || 
                    normalized.toLowerCase() === canonicalCurrentUser.toLowerCase() ||
                    (user?.name && normalized.toLowerCase() === user.name.toLowerCase().trim())
                );
                options.push({
                    value: normalized,
                    label: isUser ? `${normalized} (You)` : normalized,
                    isCurrentUser: isUser
                });
            }
        });

        return options.sort((a, b) => {
            if (a.isCurrentUser && !b.isCurrentUser) return -1;
            if (!a.isCurrentUser && b.isCurrentUser) return 1;
            return a.value.localeCompare(b.value);
        });
    }, [scopedRecords, matrixList, user]);

    const hrInchargeOptions = useMemo(() => {
        const canonicalCurrentUser = getCanonicalUserName(user);
        const userRoot = getCleanRoot(canonicalCurrentUser);

        const seenNames = new Set<string>();
        const options: { value: string; label: string; isCurrentUser: boolean }[] = [];

        const rawNames: string[] = [];
        scopedRecords.forEach(r => { if (r.hrIncharge?.trim()) rawNames.push(r.hrIncharge.trim()); });
        matrixList.forEach(m => { if (m.hrInchargeName?.trim()) rawNames.push(m.hrInchargeName.trim()); });

        rawNames.forEach(raw => {
            const normalized = normalizeHrInchargeName(raw);
            if (!normalized) return;

            if (!seenNames.has(normalized)) {
                seenNames.add(normalized);
                const isUser = !!userRoot && (
                    getCleanRoot(normalized) === userRoot || 
                    normalized.toLowerCase() === canonicalCurrentUser.toLowerCase() ||
                    (user?.name && normalized.toLowerCase() === user.name.toLowerCase().trim())
                );
                options.push({
                    value: normalized,
                    label: isUser ? `${normalized} (You)` : normalized,
                    isCurrentUser: isUser
                });
            }
        });

        return options.sort((a, b) => {
            if (a.isCurrentUser && !b.isCurrentUser) return -1;
            if (!a.isCurrentUser && b.isCurrentUser) return 1;
            return a.value.localeCompare(b.value);
        });
    }, [scopedRecords, matrixList, user]);

    const billingCycleOptions = useMemo(() => {
        const cycles = new Set<string>();
        scopedRecords.forEach(r => { if (r.billingCycle?.trim()) cycles.add(r.billingCycle.trim()); });
        matrixList.forEach(m => { if (m.billingCycle?.trim()) cycles.add(m.billingCycle.trim()); });
        return Array.from(cycles).sort((a, b) => a.localeCompare(b));
    }, [scopedRecords, matrixList]);

    const filteredRecords = useMemo(() => {
        return currentRecords.filter(r => {
            const meta = getSiteMetadataFromMatrix(r.siteName, matrixList);
            const effectiveOps = r.opsIncharge || meta?.opsManagerName || '';
            const effectiveHr = r.hrIncharge || meta?.hrInchargeName || '';
            const effectiveCompany = r.companyName || meta?.billingCompany || '';
            const effectiveCycle = r.billingCycle || meta?.billingCycle || '';

            const matchesSearch = r.siteName.toLowerCase().includes(searchQuery.toLowerCase()) ||
                (effectiveCompany || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                (effectiveOps || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                (effectiveHr || '').toLowerCase().includes(searchQuery.toLowerCase());
            
            const recordCompNorm = normalizeCompanyShortName(effectiveCompany);
            const filterCompNorm = normalizeCompanyShortName(filters.company);
            const matchesCompany = !filters.company || filters.company === 'all' || 
                recordCompNorm === filterCompNorm ||
                (effectiveCompany || '').toUpperCase().includes(filters.company.toUpperCase());

            const matchesSiteName = !filters.siteName || 
                r.siteName.toLowerCase().trim() === filters.siteName.toLowerCase().trim() ||
                r.siteName.toLowerCase().includes(filters.siteName.toLowerCase().trim());
                
            const matchesStatus = !filters.status || (() => {
                const isSent = !!r.invoiceSentDate;
                return filters.status === 'sent' ? isSent : !isSent;
            })();

            const matchesOps = !filters.opsIncharge || filters.opsIncharge === 'all' || (() => {
                const filterNorm = normalizeOpsInchargeName(filters.opsIncharge);
                const filterRoot = getCleanRoot(filterNorm);
                const recordNorm = normalizeOpsInchargeName(effectiveOps);
                const recordRoot = getCleanRoot(recordNorm);
                const rawRecord = (effectiveOps || '').toLowerCase();
                
                return recordNorm.toLowerCase() === filterNorm.toLowerCase() ||
                       (filterRoot && recordRoot === filterRoot) ||
                       rawRecord.includes(filterNorm.toLowerCase()) ||
                       rawRecord.includes(filters.opsIncharge.toLowerCase()) ||
                       recordNorm.toLowerCase().includes(filterNorm.toLowerCase()) ||
                       filterNorm.toLowerCase().includes(recordNorm.toLowerCase());
            })();

            const matchesHr = !filters.hrIncharge || filters.hrIncharge === 'all' || (() => {
                const filterNorm = normalizeHrInchargeName(filters.hrIncharge);
                const filterRoot = getCleanRoot(filterNorm);
                const recordNorm = normalizeHrInchargeName(effectiveHr);
                const recordRoot = getCleanRoot(recordNorm);
                const rawRecord = (effectiveHr || '').toLowerCase();
                
                return recordNorm.toLowerCase() === filterNorm.toLowerCase() ||
                       (filterRoot && recordRoot === filterRoot) ||
                       rawRecord.includes(filterNorm.toLowerCase()) ||
                       rawRecord.includes(filters.hrIncharge.toLowerCase()) ||
                       recordNorm.toLowerCase().includes(filterNorm.toLowerCase()) ||
                       filterNorm.toLowerCase().includes(recordNorm.toLowerCase());
            })();

            const matchesBillingCycle = !filters.billingCycle || filters.billingCycle === 'all' || 
                (effectiveCycle || '').toLowerCase().trim() === filters.billingCycle.toLowerCase().trim();

            // Billing month filter (Oct bill = Oct services, even though it's prepared/shared in Nov)
            const billingKey = getBillingMonthKey(r);
            const recordDate = billingKey ? parseISO(`${billingKey}-01`) : null;
            const matchesYear = filters.year === 'all' || (recordDate && recordDate.getFullYear().toString() === filters.year);
            const matchesMonth = filters.month === 'all' || (recordDate && (recordDate.getMonth() + 1).toString() === filters.month);

            // Custom Date Range
            let matchesCustomRange = true;
            if (recordDate) {
                const dateOnly = startOfDay(recordDate);
                if (filters.startDate) {
                    matchesCustomRange = matchesCustomRange && (dateOnly >= startOfDay(parseISO(filters.startDate)));
                }
                if (filters.endDate) {
                    matchesCustomRange = matchesCustomRange && (dateOnly <= startOfDay(parseISO(filters.endDate)));
                }
            } else if (filters.startDate || filters.endDate) {
                matchesCustomRange = false;
            }

            return matchesSearch && matchesCompany && matchesSiteName && matchesStatus && matchesOps && matchesHr && matchesBillingCycle && matchesYear && matchesMonth && matchesCustomRange;
        });
    }, [currentRecords, searchQuery, filters]);

    const stats = useMemo(() => {
        const total = filteredRecords.length;
        const sent = filteredRecords.filter(r => !!r.invoiceSentDate).length;
        const pending = total - sent;
        const today = startOfDay(new Date());
        const due = filteredRecords.filter(r => {
            if (!!r.invoiceSentDate || !r.invoiceSharingTentativeDate) return false;
            return isBefore(parseISO(r.invoiceSharingTentativeDate), today) || isToday(parseISO(r.invoiceSharingTentativeDate));
        });
        return { total, sent, pending, due };
    }, [filteredRecords]);

    const totalPages = Math.ceil(filteredRecords.length / rowsPerPage);
    const paginatedRecords = filteredRecords.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage);

    const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.checked) {
            const allIds = paginatedRecords.map(r => r.id);
            setSelectedIds(new Set(allIds));
        } else {
            setSelectedIds(new Set());
        }
    };

    const handleSelectRow = (id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    useEffect(() => { 
        setCurrentPage(1); 
    }, [searchQuery, filters, activeSubTab]);

    useEffect(() => {
        const defaultPeriod = getDefaultBillingPeriod();
        setFilters({ 
            company: 'all',
            siteName: '', 
            status: '',
            opsIncharge: 'all',
            hrIncharge: 'all',
            billingCycle: 'all',
            year: defaultPeriod.year,
            month: defaultPeriod.month,
            startDate: '',
            endDate: ''
        });
        setSelectedIds(new Set());
    }, [activeSubTab]);

    // isAdmin is declared at the top of the component (BUG-06 FIX).
    // The duplicate declaration that was here has been removed.

    if (isLoading) {
        return <LoadingScreen message="Loading page data..." />;
    }

    return (
        <div className="space-y-6 w-full px-4">
      <MobileTopBar title="ATTENDANCE TRACKER" parentPath="/finance" />
            {/* ── Action Bar ── */}
            <div className="bg-[#06251c] md:bg-white rounded-2xl border border-white/5 md:border-slate-200/90 shadow-2xs p-4 space-y-3.5">
                {/* Row 1 & 2: Uniform 4-Column Filter Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <select
                        value={filters.year}
                        onChange={(e) => setFilters(prev => ({ ...prev, year: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer"
                    >
                        <option value="all">All Years</option>
                        {Array.from({ length: 5 }, (_, i) => {
                            const year = new Date().getFullYear() - i;
                            return <option key={year} value={year.toString()}>{year}</option>;
                        })}
                    </select>

                    <select
                        value={filters.month}
                        onChange={(e) => setFilters(prev => ({ ...prev, month: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer"
                    >
                        <option value="all">All Months</option>
                        {Array.from({ length: 12 }, (_, i) => {
                            const date = new Date(2000, i, 1);
                            return <option key={i + 1} value={(i + 1).toString()}>{format(date, 'MMMM')}</option>;
                        })}
                    </select>

                    <select
                        value={filters.status}
                        onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer"
                    >
                        <option value="">All Status</option>
                        <option value="sent">Sent</option>
                        <option value="pending">Pending</option>
                    </select>

                    <select
                        value={filters.company || 'all'}
                        onChange={(e) => setFilters(prev => ({ ...prev, company: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer truncate"
                        title="Filter by Company Entity"
                    >
                        <option value="all">All Companies</option>
                        <option value="PIFS">PIFS</option>
                        <option value="SWLLP">SWLLP (SOUTHWALL)</option>
                        <option value="PIFS & SWLLP">PIFS &amp; SWLLP (Split)</option>
                        <option value="PPFMS">PPFMS</option>
                        <option value="PIFS & PPFMS">PIFS &amp; PPFMS</option>
                        <option value="PPFMS & SWLLP">PPFMS &amp; SWLLP</option>
                    </select>

                    <select
                        value={filters.opsIncharge || 'all'}
                        onChange={(e) => setFilters(prev => ({ ...prev, opsIncharge: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer truncate"
                        title="Filter by Operations Incharge"
                    >
                        <option value="all">All Ops Incharge</option>
                        {opsInchargeOptions.map(ops => (
                            <option key={ops.value} value={ops.value}>{ops.label}</option>
                        ))}
                    </select>

                    <select
                        value={filters.hrIncharge || 'all'}
                        onChange={(e) => setFilters(prev => ({ ...prev, hrIncharge: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer truncate"
                        title="Filter by HR Incharge"
                    >
                        <option value="all">All HR Incharge</option>
                        {hrInchargeOptions.map(hr => (
                            <option key={hr.value} value={hr.value}>{hr.label}</option>
                        ))}
                    </select>

                    <select
                        value={filters.billingCycle || 'all'}
                        onChange={(e) => setFilters(prev => ({ ...prev, billingCycle: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer truncate"
                        title="Filter by Billing Cycle"
                    >
                        <option value="all">All Billing Cycles</option>
                        {billingCycleOptions.map(cycle => (
                            <option key={cycle} value={cycle}>{cycle}</option>
                        ))}
                    </select>

                    <select
                        value={filters.siteName}
                        onChange={(e) => setFilters(prev => ({ ...prev, siteName: e.target.value }))}
                        className="w-full h-9 px-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all font-semibold cursor-pointer truncate"
                    >
                        <option value="">All Sites</option>
                        {siteOptions.map(site => (
                            <option key={site} value={site}>{site}</option>
                        ))}
                    </select>

                    {/* Search (2 cols) */}
                    <div className="col-span-2 relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-emerald-500/50 md:text-slate-400 pointer-events-none" />
                        <input
                            type="text"
                            placeholder="Search site or company..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full h-9 pl-9 pr-3 bg-[#041b0f] md:bg-slate-50 border border-white/10 md:border-slate-200 rounded-xl text-xs text-white md:text-slate-800 placeholder-emerald-500/30 md:placeholder-slate-400 focus:outline-none focus:border-[#00D27F] md:focus:bg-white transition-all"
                        />
                    </div>

                    {/* Date Range + Clear (2 cols) */}
                    <div className="col-span-2 flex items-center gap-2">
                        <div className="flex-1 h-9 flex items-center justify-between gap-1 bg-[#041b0f] md:bg-slate-50 px-2.5 rounded-xl border border-white/10 md:border-slate-200 min-w-0">
                            <input
                                type={filters.startDate ? 'date' : 'text'}
                                placeholder="From date"
                                value={filters.startDate}
                                onFocus={(e) => { e.currentTarget.type = 'date'; }}
                                onBlur={(e) => { if (!e.currentTarget.value) e.currentTarget.type = 'text'; }}
                                onChange={(e) => setFilters(prev => ({ ...prev, startDate: e.target.value }))}
                                className="h-7 bg-transparent text-[11px] text-white md:text-slate-800 placeholder:text-slate-400 focus:outline-none font-semibold cursor-pointer min-w-0 flex-1"
                                title="Start Date"
                            />
                            <span className="text-white/30 md:text-slate-400 text-xs shrink-0">–</span>
                            <input
                                type={filters.endDate ? 'date' : 'text'}
                                placeholder="To date"
                                value={filters.endDate}
                                onFocus={(e) => { e.currentTarget.type = 'date'; }}
                                onBlur={(e) => { if (!e.currentTarget.value) e.currentTarget.type = 'text'; }}
                                onChange={(e) => setFilters(prev => ({ ...prev, endDate: e.target.value }))}
                                className="h-7 bg-transparent text-[11px] text-white md:text-slate-800 placeholder:text-slate-400 focus:outline-none font-semibold cursor-pointer min-w-0 flex-1"
                                title="End Date"
                            />
                        </div>
                        <button
                            onClick={clearFilters}
                            className="h-9 px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-rose-400 md:text-rose-600 bg-white/5 md:bg-rose-50 border border-white/10 md:border-rose-200/80 rounded-xl hover:bg-rose-500/15 md:hover:bg-rose-100 transition-all shrink-0 cursor-pointer"
                            title="Clear All Filters"
                        >
                            <FilterX className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Reset</span>
                        </button>
                    </div>
                </div>

                {/* Row 3: All Primary Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-white/5 md:border-slate-100">
                    <div className="flex items-center gap-2.5">
                        <button
                            onClick={() => navigate(`/finance/attendance/add?month=${filters.month}&year=${filters.year}`)}
                            className="whitespace-nowrap h-9 inline-flex items-center justify-center gap-1.5 px-4 text-xs font-bold text-[#041b0f] md:text-white bg-[#00D27F] md:bg-[#006B3F] rounded-xl hover:bg-[#00b86e] md:hover:bg-[#005632] transition-all shadow-2xs active:scale-95 cursor-pointer"
                        >
                            <Plus className="h-3.5 w-3.5" />
                            <span>New Entry</span>
                        </button>

                        {!routingScope.isGlobalAdmin && (
                            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 md:bg-emerald-50 border border-emerald-500/20 md:border-emerald-200 text-xs font-bold text-emerald-400 md:text-emerald-800">
                                <ShieldCheck className="h-3.5 w-3.5 text-[#00D27F] md:text-emerald-600" />
                                <span>
                                    {routingScope.allowedCompanies.length > 0 
                                        ? `Scope: ${routingScope.allowedCompanies.join(', ')} (${routingScope.permittedSiteList.length} sites)` 
                                        : `Assigned Sites (${routingScope.permittedSiteList.length})`}
                                </span>
                            </div>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            onClick={handleDownloadTemplate}
                            disabled={isExporting}
                            className="whitespace-nowrap h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-emerald-400 md:text-emerald-700 bg-emerald-500/10 md:bg-emerald-50 border border-emerald-500/20 md:border-emerald-200/80 rounded-xl hover:bg-emerald-500/20 md:hover:bg-emerald-100 transition-all disabled:opacity-50 cursor-pointer"
                        >
                            {isExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                            <span>Download Template</span>
                        </button>
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            className="whitespace-nowrap h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-amber-400 md:text-amber-700 bg-amber-500/10 md:bg-amber-50 border border-amber-500/20 md:border-amber-200/80 rounded-xl hover:bg-amber-500/20 md:hover:bg-amber-100 transition-all cursor-pointer"
                        >
                            <Upload className="h-3.5 w-3.5" />
                            <span>Import Data</span>
                        </button>
                        <button
                            onClick={handleExport}
                            disabled={isExporting}
                            className="whitespace-nowrap h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-semibold text-blue-400 md:text-blue-700 bg-blue-500/10 md:bg-blue-50 border border-blue-500/20 md:border-blue-200/80 rounded-xl hover:bg-blue-500/20 md:hover:bg-blue-100 transition-all disabled:opacity-50 cursor-pointer"
                        >
                            {isExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />}
                            <span>Export Data</span>
                        </button>
                    </div>
                </div>
            </div>


            {/* ── KPI Summary Cards ── */}
            {!isLoading && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                    <div className="bg-[#06251c] md:bg-white rounded-2xl border border-white/5 md:border-slate-200/90 p-4 shadow-2xs">
                        <div className="flex items-start justify-between">
                            <div>
                                <p className="text-[11px] font-semibold text-emerald-400/60 md:text-slate-500 uppercase tracking-wider">Total Sites</p>
                                <h3 className="text-2xl font-black text-white md:text-slate-900 mt-1 tabular-nums">{stats.total}</h3>
                                <p className="text-[11px] font-medium text-emerald-400/50 md:text-slate-400 mt-1">Active this month</p>
                            </div>
                            <div className="w-9 h-9 rounded-xl bg-white/5 md:bg-slate-50 flex items-center justify-center border border-white/10 md:border-slate-200/70">
                                <Building2 className="h-4 w-4 text-emerald-400/70 md:text-slate-500" />
                            </div>
                        </div>
                    </div>

                    <div className="bg-[#06251c] md:bg-white rounded-2xl border border-white/5 md:border-slate-200/90 p-4 shadow-2xs">
                        <div className="flex items-start justify-between">
                            <div>
                                <p className="text-[11px] font-semibold text-emerald-400/60 md:text-slate-500 uppercase tracking-wider">Sent Status</p>
                                <h3 className="text-2xl font-black text-emerald-400 md:text-emerald-600 mt-1 tabular-nums">{stats.sent}</h3>
                                <p className="text-[11px] font-semibold text-emerald-400 md:text-emerald-600/80 mt-1">Ready for billing</p>
                            </div>
                            <div className="w-9 h-9 rounded-xl bg-white/5 md:bg-emerald-50 flex items-center justify-center border border-white/10 md:border-emerald-200/70">
                                <CheckCircle2 className="h-4 w-4 text-emerald-400 md:text-emerald-600" />
                            </div>
                        </div>
                    </div>

                    <div className="bg-[#06251c] md:bg-white rounded-2xl border border-white/5 md:border-slate-200/90 p-4 shadow-2xs">
                        <div className="flex items-start justify-between">
                            <div>
                                <p className="text-[11px] font-semibold text-emerald-400/60 md:text-slate-500 uppercase tracking-wider">Pending</p>
                                <h3 className="text-2xl font-black text-amber-400 md:text-amber-600 mt-1 tabular-nums">{stats.pending}</h3>
                                <p className="text-[11px] font-semibold text-amber-400/80 md:text-amber-600/80 mt-1">In processing</p>
                            </div>
                            <div className="w-9 h-9 rounded-xl bg-amber-400/10 md:bg-amber-50 flex items-center justify-center border border-amber-400/20 md:border-amber-200/70">
                                <Clock className="h-4 w-4 text-amber-400 md:text-amber-600" />
                            </div>
                        </div>
                    </div>

                    <div className={`rounded-2xl border p-4 shadow-2xs ${
                        stats.due.length > 0
                            ? 'bg-[#FFF1F2] border-rose-200'
                            : 'bg-[#06251c] md:bg-white border-white/5 md:border-slate-200/90'
                    }`}>
                        <div className="flex items-start justify-between">
                            <div>
                                <p className={`text-[11px] font-semibold uppercase tracking-wider ${stats.due.length > 0 ? 'text-rose-600' : 'text-emerald-400/60 md:text-slate-500'}`}>Due / Overdue</p>
                                <h3 className={`text-2xl font-black mt-1 tabular-nums ${stats.due.length > 0 ? 'text-rose-700' : 'text-white md:text-slate-900'}`}>{stats.due.length}</h3>
                                <p className={`text-[11px] font-semibold mt-1 ${stats.due.length > 0 ? 'text-rose-600' : 'text-emerald-400/50 md:text-slate-400'}`}>
                                    {stats.due.length > 0 ? 'Action required' : 'All on schedule'}
                                </p>
                            </div>
                            <div className={`w-9 h-9 rounded-xl flex items-center justify-center border ${
                                stats.due.length > 0
                                    ? 'bg-rose-100 border-rose-200'
                                    : 'bg-white/5 md:bg-slate-50 border-white/10 md:border-slate-200/70'
                            }`}>
                                <AlertCircle className="h-4 w-4 md:h-5 md:w-5 text-rose-600" />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Due Alerts ── */}
            {!isLoading && stats.due.length > 0 && (
                <div className="bg-white/5 md:bg-rose-50 border border-white/10 md:border-rose-100 rounded-xl p-4 flex items-start gap-4 shadow-xl md:shadow-none">
                    <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center shrink-0">
                        <AlertCircle className="h-5 w-5 text-rose-500" />
                    </div>
                    <div className="flex-1">
                        <h4 className="text-sm font-bold text-white md:text-rose-900 flex items-center gap-2">
                            Immediate Action Required
                            <span className="flex h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                        </h4>
                        <p className="text-[11px] text-emerald-400/60 md:text-rose-700 mt-0.5">The following sites have reached their tentative invoice sharing date:</p>
                        <div className="flex flex-wrap gap-2 mt-3">
                            {stats.due.map(site => (
                                <span key={site.id} className="inline-flex items-center px-3 py-1 rounded-full bg-[#041b0f] md:bg-white border border-white/10 md:border-rose-200 text-rose-400 md:text-rose-700 text-[11px] font-bold shadow-soft">
                                    {site.siteName} <span className="mx-1.5 text-white/20">•</span> Due: {site.invoiceSharingTentativeDate ? format(parseISO(site.invoiceSharingTentativeDate), 'dd MMM') : 'N/A'}
                                </span>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* ── Main Data Section ── */}
            <div className="bg-[#06251c] md:bg-white rounded-xl border border-white/5 md:border-gray-200 shadow-sm overflow-hidden min-h-[400px]">
                <div className="px-5 py-3 border-b border-white/5 md:border-gray-100 flex flex-col sm:flex-row items-center justify-between gap-4">
                    <div className="flex items-center gap-6">
                        <div className="flex bg-[#041b0f] md:bg-gray-100/50 p-1 rounded-lg border border-white/5 md:border-gray-200">
                            <button
                                onClick={() => setActiveSubTab('active')}
                                className={`px-4 py-1.5 rounded-md text-xs font-bold transition-all ${
                                    activeSubTab === 'active' 
                                        ? 'bg-[#00D27F] md:bg-white text-[#041b0f] md:text-emerald-700 shadow-sm' 
                                        : 'text-emerald-400/50 md:text-gray-500 hover:text-emerald-400 md:hover:text-gray-700'
                                }`}
                            >
                                Active Records
                            </button>
                            <button
                                onClick={() => setActiveSubTab('log')}
                                className={`px-4 py-1.5 rounded-md text-xs font-bold transition-all ${
                                    activeSubTab === 'log' 
                                        ? 'bg-rose-500 text-white shadow-sm' 
                                        : 'text-emerald-400/50 md:text-gray-500 hover:text-emerald-400 md:hover:text-gray-700'
                                }`}
                            >
                                Deletion Log
                                {deletedRecords.length > 0 && (
                                    <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[11px] ${activeSubTab === 'log' ? 'bg-white text-rose-600' : 'bg-rose-500/20 text-rose-400'}`}>
                                        {deletedRecords.length}
                                    </span>
                                )}
                            </button>
                        </div>
                    </div>


                </div>

                {isLoading ? (
                    <div className="flex flex-col items-center justify-center py-24 gap-3">
                        <Loader2 className="h-7 w-7 animate-spin text-[#00D27F] md:text-emerald-600" />
                        <span className="text-sm text-emerald-400/40 font-medium tracking-tight">Loading records...</span>
                    </div>
                ) : filteredRecords.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
                        <div className="w-16 h-16 bg-white/5 rounded-2xl flex items-center justify-center mb-5 border border-white/5">
                            <ClipboardList className="h-7 w-7 text-emerald-500/20" />
                        </div>
                        <h3 className="text-lg font-bold text-white md:text-gray-900">
                            {activeSubTab === 'active' ? 'No attendance records' : 'Deletion log is empty'}
                        </h3>
                        <p className="text-sm text-emerald-400/60 md:text-gray-500 mt-1.5 max-w-md leading-relaxed">
                            {activeSubTab === 'active' 
                                ? `No attendance records found for ${filters.month !== 'all' ? format(new Date(2000, Number(filters.month) - 1, 1), 'MMMM') : 'All Months'} ${filters.year !== 'all' ? filters.year : ''}. ${currentRecords.length > 0 ? `${currentRecords.length} record(s) exist in other months/filters.` : `You have ${routingScope.permittedSiteList.length} assigned site(s) in your authorized scope.`}` 
                                : 'Records deleted in the last 7 days will appear here.'}
                        </p>
                        {activeSubTab === 'active' && (
                            <div className="flex flex-wrap items-center justify-center gap-3 mt-5">
                                {currentRecords.length > 0 && (
                                    <button
                                        onClick={() => setFilters(prev => ({ ...prev, year: 'all', month: 'all', status: '', company: 'all', opsIncharge: 'all', hrIncharge: 'all', billingCycle: 'all', siteName: '', startDate: '', endDate: '' }))}
                                        className="inline-flex items-center gap-1.5 px-5 py-2.5 text-sm font-bold text-white bg-[#006B3F] rounded-lg hover:bg-[#005632] transition-all shadow-sm active:scale-95 cursor-pointer"
                                    >
                                        Show All Records ({currentRecords.length})
                                    </button>
                                )}
                                <button
                                    onClick={() => navigate(`/finance/attendance/add?month=${filters.month}&year=${filters.year}`)}
                                    className="inline-flex items-center gap-1.5 px-5 py-2.5 text-sm font-bold text-[#041b0f] bg-[#00D27F] rounded-lg hover:bg-[#00b86e] transition-all shadow-lg shadow-emerald-500/20 active:scale-95"
                                >
                                    <Plus className="h-4 w-4" />
                                    Add New Entry
                                </button>
                                <button
                                    onClick={handleDownloadTemplate}
                                    className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-bold text-emerald-400 md:text-emerald-700 bg-emerald-500/10 md:bg-emerald-50 border border-emerald-500/20 md:border-emerald-200 rounded-lg hover:bg-emerald-500/20 md:hover:bg-emerald-100 transition-all active:scale-95"
                                >
                                    <Download className="h-4 w-4" />
                                    Download Template
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <>
                        {/* Desktop Table View */}
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="bg-[#041b0f] md:bg-gray-50 border-b border-white/5 md:border-gray-200">
                                        <th className="px-5 py-3 text-left w-10">
                                            <input 
                                                type="checkbox" 
                                                className="w-4 h-4 rounded border-white/20 md:border-gray-300 bg-white/5 md:bg-white text-[#00D27F] md:text-emerald-600 focus:ring-[#00D27F] cursor-pointer"
                                                checked={paginatedRecords.length > 0 && paginatedRecords.every(r => selectedIds.has(r.id))}
                                                onChange={handleSelectAll}
                                            />
                                        </th>
                                        <th className="px-5 py-3 text-left text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider">Site Information</th>
                                        <th className="px-4 py-3 text-left text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider hidden md:table-cell">Incharges (Ops / HR)</th>
                                        {activeSubTab === 'active' ? (
                                            <>
                                                <th className="px-4 py-3 text-center text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider whitespace-nowrap">Mgr Delay</th>
                                                <th className="px-4 py-3 text-center text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider whitespace-nowrap">HR Delay</th>
                                                <th className="px-4 py-3 text-center text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider whitespace-nowrap">Sharing Delay</th>
                                                <th className="px-4 py-3 text-center text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider whitespace-nowrap">Status</th>
                                                <th className="px-4 py-3 text-center text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider whitespace-nowrap">Date</th>
                                            </>
                                        ) : (
                                            <>
                                                <th className="px-4 py-3 text-left text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider">Deleted By</th>
                                                <th className="px-4 py-3 text-left text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider">Reason</th>
                                                <th className="px-4 py-3 text-left text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider">Deleted At</th>
                                            </>
                                        )}
                                        <th className="px-4 py-3 text-right text-[11px] font-semibold text-emerald-400/60 md:text-gray-500 uppercase tracking-wider w-24">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5 md:divide-slate-100">
                                    {paginatedRecords.map((record, idx) => {
                                        const mgrDelay = calculateDelay(record.managerReceivedDate!, record.managerTentativeDate!);
                                        const hrDelay = calculateDelay(record.hrReceivedDate!, record.hrTentativeDate!);
                                        const sharingDelay = calculateDelay(record.invoiceSentDate!, record.invoiceSharingTentativeDate!);
                                        const isSelected = selectedIds.has(record.id);

                                        return (
                                            <tr key={record.id} className={`hover:bg-white/5 md:hover:bg-slate-50/80 transition-colors duration-100 group ${isSelected ? 'bg-emerald-500/10 md:bg-emerald-50' : ''}`}>
                                                <td className="px-4 py-3">
                                                    <input 
                                                        type="checkbox" 
                                                        className="w-4 h-4 rounded border-white/20 bg-white/5 text-[#00D27F] focus:ring-[#00D27F] cursor-pointer"
                                                        checked={isSelected}
                                                        onChange={() => handleSelectRow(record.id)}
                                                    />
                                                </td>
                                                <td className="px-4 py-3">
                                                    {(() => {
                                                        const meta = getSiteMetadataFromMatrix(record.siteName, matrixList);
                                                        const effectiveCompany = record.companyName || meta?.billingCompany || '';
                                                        const effectiveCycle = record.billingCycle || meta?.billingCycle || '';
                                                        return (
                                                            <>
                                                                <div className="font-bold text-white md:text-slate-900 text-sm leading-snug">{record.siteName}</div>
                                                                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                                                    <span className="text-[11px] text-emerald-400/50 md:text-slate-500 font-bold uppercase tracking-wider">{normalizeCompanyShortName(effectiveCompany) || '—'}</span>
                                                                    {effectiveCycle && <span className="inline-block px-1.5 py-0.2 rounded bg-emerald-500/10 md:bg-slate-100 text-[#00D27F] md:text-slate-600 text-[11px] font-bold uppercase tracking-tight border border-emerald-500/20 md:border-slate-200">{effectiveCycle}</span>}
                                                                    {record.revisionCount && record.revisionCount > 0 ? (
                                                                        <button 
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                setRevisionModal({ isOpen: true, recordId: record.id, siteName: record.siteName });
                                                                            }}
                                                                            className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-blue-500/10 md:bg-blue-50 text-blue-400 md:text-blue-600 border border-blue-500/20 md:border-blue-100 text-[11px] font-bold uppercase tracking-tight hover:bg-blue-500/20 md:hover:bg-blue-100 transition-colors cursor-pointer"
                                                                        >
                                                                            <RotateCcw className="h-2.5 w-2.5" />
                                                                            Revised ({record.revisionCount})
                                                                        </button>
                                                                    ) : null}
                                                                </div>
                                                            </>
                                                        );
                                                    })()}
                                                </td>
                                                <td className="px-4 py-3 hidden md:table-cell">
                                                    {(() => {
                                                        const meta = getSiteMetadataFromMatrix(record.siteName, matrixList);
                                                        const effectiveOps = record.opsIncharge || meta?.opsManagerName || '';
                                                        const effectiveHr = record.hrIncharge || meta?.hrInchargeName || '';
                                                        return (
                                                            <>
                                                                <div className="text-xs text-emerald-400 md:text-slate-700 font-medium whitespace-nowrap">Ops: {normalizeOpsInchargeName(effectiveOps) || effectiveOps || '—'}</div>
                                                                <div className="text-[11px] text-emerald-400/40 md:text-slate-400 mt-0.5 whitespace-nowrap">HR: {normalizeHrInchargeName(effectiveHr) || effectiveHr || '—'}</div>
                                                            </>
                                                        );
                                                    })()}
                                                </td>
                                                {activeSubTab === 'active' ? (
                                                    <>
                                                        <td className="px-3 py-3 text-center text-xs tabular-nums">
                                                            <span className={`${getDelayColor(mgrDelay)} min-w-[38px] justify-center`}>
                                                                {mgrDelay !== null ? `${mgrDelay}d` : '—'}
                                                            </span>
                                                        </td>
                                                        <td className="px-3 py-3 text-center text-xs tabular-nums">
                                                            <span className={`${getDelayColor(hrDelay)} min-w-[38px] justify-center`}>
                                                                {hrDelay !== null ? `${hrDelay}d` : '—'}
                                                            </span>
                                                        </td>
                                                        <td className="px-3 py-3 text-center text-xs tabular-nums">
                                                            <span className={`${getDelayColor(sharingDelay)} min-w-[38px] justify-center`}>
                                                                {sharingDelay !== null ? `${sharingDelay}d` : '—'}
                                                            </span>
                                                        </td>
                                                        <td className="px-3 py-3 text-center whitespace-nowrap">
                                                            {record.invoiceSentDate ? (
                                                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 md:bg-emerald-50 text-[#00D27F] md:text-emerald-700 md:border md:border-emerald-200/80 text-[11px] font-black uppercase tracking-tight">
                                                                    <CheckCircle2 className="h-3 w-3" />
                                                                    Sent
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/10 md:bg-amber-50 text-amber-400 md:text-amber-700 md:border md:border-amber-200/80 text-[11px] font-black uppercase tracking-tight whitespace-nowrap">
                                                                    <Clock className="h-3 w-3" />
                                                                    Pending
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td className="px-3 py-3 text-center whitespace-nowrap">
                                                            <div className="text-[11px] font-bold text-white md:text-slate-800 tabular-nums">
                                                                {record.invoiceSentDate
                                                                    ? format(parseISO(record.invoiceSentDate), 'dd MMM yyyy')
                                                                    : record.createdAt
                                                                        ? format(parseISO(record.createdAt), 'dd MMM yyyy')
                                                                        : '—'}
                                                            </div>
                                                            <div className="flex items-center justify-center gap-1 mt-0.5">
                                                                <span className="text-[11px] text-emerald-400/40 md:text-slate-400">{record.createdByName || 'System'}</span>
                                                                {record.createdByRole && (
                                                                    <span className="px-1 py-0.2 rounded bg-white/5 md:bg-slate-100 text-[11px] font-bold text-emerald-400/60 md:text-slate-500 uppercase border border-white/5 md:border-slate-200 tracking-tight">
                                                                        {record.createdByRole.replace('_', ' ')}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </>
                                                ) : (
                                                    <>
                                                        <td className="px-4 py-3.5">
                                                            <div className="text-xs font-bold text-white md:text-gray-900">{record.deletedByName || 'Unknown'}</div>
                                                            <div className="text-[11px] text-emerald-400/40 md:text-gray-400 mt-0.5 font-mono">ID: {record.deletedBy?.slice(0, 8)}...</div>
                                                        </td>
                                                        <td className="px-4 py-3.5">
                                                            <div className="flex items-start gap-1.5">
                                                                <Info className="h-3 w-3 text-rose-400/60 md:text-rose-400 mt-0.5 shrink-0" />
                                                                <p className="text-[11px] text-rose-400/80 md:text-rose-600 font-medium leading-relaxed italic">"{record.deletedReason || 'No reason provided'}"</p>
                                                            </div>
                                                        </td>
                                                        <td className="px-4 py-3.5">
                                                            <div className="text-[11px] font-bold text-white md:text-gray-900">{record.deletedAt ? format(parseISO(record.deletedAt), 'dd MMM, HH:mm') : '—'}</div>
                                                            <div className="text-[11px] text-rose-400/40 md:text-rose-400 mt-0.5 uppercase tracking-tighter font-black">Auto-purge in 7 days</div>
                                                        </td>
                                                    </>
                                                )}
                                                <td className="px-4 py-3.5 text-center">
                                                    <div className="flex items-center justify-center gap-1">
                                                        {activeSubTab === 'active' ? (
                                                            (() => {
                                                                const recKey = getBillingMonthKey(record);
                                                                const recDate = recKey ? parseISO(`${recKey}-01`) : new Date();
                                                                const recYear = recDate.getFullYear().toString();
                                                                const recMonth = (recDate.getMonth() + 1).toString();
                                                                const isLocked = isHistoricalLockedPeriod(recYear, recMonth, user?.role);

                                                                return (
                                                                    <>
                                                                        <button 
                                                                            onClick={() => {
                                                                                if (isLocked) {
                                                                                    setChangeRequestModal({
                                                                                        isOpen: true,
                                                                                        requestType: 'EDIT',
                                                                                        recordId: record.id,
                                                                                        siteName: record.siteName,
                                                                                        companyName: record.companyName,
                                                                                        targetMonth: recMonth,
                                                                                        targetYear: recYear,
                                                                                        proposedData: record,
                                                                                        originalData: record
                                                                                    });
                                                                                } else {
                                                                                    navigate(`/finance/attendance/edit/${record.id}`);
                                                                                }
                                                                            }} 
                                                                            className={`p-1.5 rounded-md transition-all h-8 w-8 flex items-center justify-center border border-white/5 md:border-gray-100 shadow-sm ${
                                                                                isLocked 
                                                                                    ? 'text-amber-400 hover:text-amber-300 hover:bg-amber-500/10' 
                                                                                    : 'text-emerald-500 md:text-gray-500 hover:text-[#00D27F] md:hover:text-emerald-600 hover:bg-white/5 md:hover:bg-gray-100'
                                                                            }`}
                                                                            title={isLocked ? "Historical Record Locked — Submit Change Request" : "Edit Record"}
                                                                        >
                                                                            {isLocked ? <Lock className="h-3.5 w-3.5" /> : <Edit2 className="h-3.5 w-3.5" />}
                                                                        </button>
                                                                        <button 
                                                                            onClick={() => {
                                                                                if (isLocked) {
                                                                                    setChangeRequestModal({
                                                                                        isOpen: true,
                                                                                        requestType: 'DELETE',
                                                                                        recordId: record.id,
                                                                                        siteName: record.siteName,
                                                                                        companyName: record.companyName,
                                                                                        targetMonth: recMonth,
                                                                                        targetYear: recYear,
                                                                                        proposedData: {},
                                                                                        originalData: record
                                                                                    });
                                                                                } else {
                                                                                    setRecordToDelete(record);
                                                                                    setIsBulkDeleting(false);
                                                                                    setShowDeleteModal(true);
                                                                                }
                                                                            }} 
                                                                            className="p-1.5 text-rose-500 md:text-gray-500 hover:text-rose-400 md:hover:text-rose-600 hover:bg-rose-500/10 md:hover:bg-rose-50 rounded-md transition-all h-8 w-8 flex items-center justify-center border border-white/5 md:border-gray-100 shadow-sm"
                                                                            title={isLocked ? "Historical Record Locked — Request Deletion" : "Delete"}
                                                                        >
                                                                            <Trash2 className="h-3.5 w-3.5" />
                                                                        </button>
                                                                    </>
                                                                );
                                                            })()
                                                        ) : (
                                                            <>
                                                                <button 
                                                                    onClick={() => handleRestore(record.id)} 
                                                                    disabled={isRestoring === record.id || !isAdmin}
                                                                    className="p-1.5 text-emerald-400/40 hover:text-[#00D27F] hover:bg-white/5 rounded-md transition-all h-8 w-8 flex items-center justify-center border border-white/5 disabled:opacity-50"
                                                                    title="Restore"
                                                                >
                                                                    {isRestoring === record.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                                                                </button>
                                                                <button 
                                                                    onClick={() => handlePermanentDelete(record.id)} 
                                                                    disabled={!isAdmin}
                                                                    className="p-1.5 text-rose-400/40 hover:text-rose-400 hover:bg-rose-500/10 rounded-md transition-all h-8 w-8 flex items-center justify-center border border-white/5 disabled:opacity-50"
                                                                    title="Permanent Delete"
                                                                >
                                                                    <ShieldX className="h-3.5 w-3.5" />
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        {/* Mobile Card-Based List View */}
                        <div className="md:hidden divide-y divide-white/5">
                            {paginatedRecords.map(record => {
                                const mgrDelay = calculateDelay(record.managerReceivedDate!, record.managerTentativeDate!);
                                const hrDelay = calculateDelay(record.hrReceivedDate!, record.hrTentativeDate!);
                                const sharingDelay = calculateDelay(record.invoiceSentDate!, record.invoiceSharingTentativeDate!);
                                const isSelected = selectedIds.has(record.id);

                                return (
                                    <div 
                                        key={record.id} 
                                        className={`p-4 transition-all duration-150 border-b border-white/5 ${isSelected ? 'bg-emerald-500/10' : 'active:bg-white/5'}`}
                                        onClick={(e) => {
                                            if ((e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('input')) return;
                                            handleSelectRow(record.id);
                                        }}
                                    >
                                        <div className="flex items-start justify-between mb-3">
                                            <div className="flex items-start gap-3">
                                                <input 
                                                    type="checkbox" 
                                                    className="w-4 h-4 mt-1 rounded border-white/20 bg-white/5 text-[#00D27F] focus:ring-[#00D27F] cursor-pointer"
                                                    checked={isSelected}
                                                    onChange={() => handleSelectRow(record.id)}
                                                />
                                                <div>
                                                    <h4 className="font-bold text-white leading-tight">{record.siteName}</h4>
                                                    {(() => {
                                                        const meta = getSiteMetadataFromMatrix(record.siteName, matrixList);
                                                        const effectiveCompany = record.companyName || meta?.billingCompany || '';
                                                        const effectiveCycle = record.billingCycle || meta?.billingCycle || '';
                                                        const effectiveHr = record.hrIncharge || meta?.hrInchargeName || '';
                                                        const effectiveOps = record.opsIncharge || meta?.opsManagerName || '';
                                                        return (
                                                            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                                                <span className="text-[11px] text-emerald-400/40 font-bold uppercase tracking-wider">{normalizeCompanyShortName(effectiveCompany) || '—'}</span>
                                                                {effectiveCycle && (
                                                                    <span className="px-1.5 py-0.5 bg-emerald-500/10 text-[#00D27F] text-[11px] font-black rounded uppercase tracking-tighter border border-emerald-500/20">
                                                                        {effectiveCycle}
                                                                    </span>
                                                                )}
                                                                {effectiveHr && (
                                                                    <span className="text-[11px] text-emerald-400/60 font-medium">
                                                                        HR: {normalizeHrInchargeName(effectiveHr)}
                                                                    </span>
                                                                )}
                                                                {effectiveOps && (
                                                                    <span className="text-[11px] text-emerald-400/60 font-medium">
                                                                        Ops: {normalizeOpsInchargeName(effectiveOps)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        );
                                                    })()}
                                                </div>
                                            </div>
                                            {activeSubTab === 'active' && (
                                                <div className="text-right">
                                                    {record.invoiceSentDate ? (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-[#00D27F] text-[11px] font-black uppercase tracking-tight">
                                                            <CheckCircle2 className="h-2.5 w-2.5" />
                                                            Sent
                                                        </span>
                                                    ) : (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 text-[11px] font-black uppercase tracking-tight whitespace-nowrap">
                                                            <Clock className="h-2.5 w-2.5" />
                                                            Pending
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {activeSubTab === 'active' ? (
                                            <div className="space-y-3">
                                                <div className="grid grid-cols-3 gap-2">
                                                    <div className="text-center p-2 bg-[#041b0f] rounded-lg border border-white/5">
                                                        <p className="text-[11px] font-bold text-emerald-400/40 uppercase tracking-widest mb-1">Mgr</p>
                                                        <p className={`text-xs font-black ${getDelayColor(mgrDelay)}`}>
                                                            {mgrDelay !== null ? `${mgrDelay}d` : '—'}
                                                        </p>
                                                    </div>
                                                    <div className="text-center p-2 bg-[#041b0f] rounded-lg border border-white/5">
                                                        <p className="text-[11px] font-bold text-emerald-400/40 uppercase tracking-widest mb-1">HR</p>
                                                        <p className={`text-xs font-black ${getDelayColor(hrDelay)}`}>
                                                            {hrDelay !== null ? `${hrDelay}d` : '—'}
                                                        </p>
                                                    </div>
                                                    <div className="text-center p-2 bg-[#041b0f] rounded-lg border border-white/5">
                                                        <p className="text-[11px] font-bold text-emerald-400/40 uppercase tracking-widest mb-1">Share</p>
                                                        <p className={`text-xs font-black ${getDelayColor(sharingDelay)}`}>
                                                            {sharingDelay !== null ? `${sharingDelay}d` : '—'}
                                                        </p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center justify-between pt-2 border-t border-dashed border-white/5">
                                                    <div className="text-[11px] text-emerald-400/40 font-bold uppercase tracking-tight">
                                                        {record.createdAt && format(parseISO(record.createdAt), 'dd MMM yyyy')} • <span className="text-white">{record.createdByName?.split(' ')[0] || 'System'}</span>
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                        {(() => {
                                                            const recKey = getBillingMonthKey(record);
                                                            const recDate = recKey ? parseISO(`${recKey}-01`) : new Date();
                                                            const recYear = recDate.getFullYear().toString();
                                                            const recMonth = (recDate.getMonth() + 1).toString();
                                                            const isLocked = isHistoricalLockedPeriod(recYear, recMonth, user?.role);

                                                            return (
                                                                <>
                                                                    <button 
                                                                        onClick={(e) => { 
                                                                            e.stopPropagation();
                                                                            if (isLocked) {
                                                                                setChangeRequestModal({
                                                                                    isOpen: true,
                                                                                    requestType: 'EDIT',
                                                                                    recordId: record.id,
                                                                                    siteName: record.siteName,
                                                                                    companyName: record.companyName,
                                                                                    targetMonth: recMonth,
                                                                                    targetYear: recYear,
                                                                                    proposedData: record,
                                                                                    originalData: record
                                                                                });
                                                                            } else {
                                                                                navigate(`/finance/attendance/edit/${record.id}`); 
                                                                            }
                                                                        }} 
                                                                        className={`p-2 rounded-lg transition-all border border-white/5 ${isLocked ? 'text-amber-400/70 hover:text-amber-300 hover:bg-amber-500/10' : 'text-emerald-400/40 hover:text-[#00D27F] hover:bg-white/5'}`}
                                                                        title={isLocked ? "Historical Month Locked - Request Edit" : "Edit"}
                                                                    >
                                                                        {isLocked ? <Lock className="h-4 w-4 text-amber-400" /> : <Edit2 className="h-4 w-4" />}
                                                                    </button>
                                                                    <button 
                                                                        onClick={(e) => { 
                                                                            e.stopPropagation();
                                                                            if (isLocked) {
                                                                                setChangeRequestModal({
                                                                                    isOpen: true,
                                                                                    requestType: 'DELETE',
                                                                                    recordId: record.id,
                                                                                    siteName: record.siteName,
                                                                                    companyName: record.companyName,
                                                                                    targetMonth: recMonth,
                                                                                    targetYear: recYear,
                                                                                    proposedData: {},
                                                                                    originalData: record
                                                                                });
                                                                            } else {
                                                                                setRecordToDelete(record); 
                                                                                setIsBulkDeleting(false); 
                                                                                setShowDeleteModal(true); 
                                                                            }
                                                                        }} 
                                                                        className="p-2 text-rose-400/40 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-all border border-white/5"
                                                                        title={isLocked ? "Historical Month Locked - Request Delete" : "Delete"}
                                                                    >
                                                                        {isLocked ? <Lock className="h-4 w-4 text-rose-400" /> : <Trash2 className="h-4 w-4" />}
                                                                    </button>
                                                                </>
                                                            );
                                                        })()}
                                                    </div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="space-y-3">
                                                <div className="bg-rose-500/5 rounded-xl p-3 text-[11px] leading-relaxed italic text-rose-400/80 border border-rose-500/10 flex gap-2">
                                                    <Info className="h-3.5 w-3.5 shrink-0 text-rose-500/50" />
                                                    <span>"{record.deletedReason || 'No reason provided'}"</span>
                                                </div>
                                                <div className="flex items-center justify-between pt-1">
                                                    <div className="text-[11px] text-emerald-400/40">
                                                        <span className="font-bold text-white uppercase tracking-tight">{record.deletedByName || '—'}</span> • {record.deletedAt && format(parseISO(record.deletedAt), 'dd MMM, HH:mm')}
                                                    </div>
                                                    {isAdmin && (
                                                        <div className="flex items-center gap-1.5">
                                                            <button 
                                                                onClick={(e) => { e.stopPropagation(); handleRestore(record.id); }} 
                                                                disabled={isRestoring === record.id}
                                                                className="px-3 py-1.5 text-[11px] font-black uppercase tracking-tighter text-[#041b0f] bg-[#00D27F] rounded-lg hover:bg-[#00b86e] disabled:opacity-50 shadow-lg shadow-emerald-500/10"
                                                            >
                                                                Restore
                                                            </button>
                                                            <button 
                                                                onClick={(e) => { e.stopPropagation(); handlePermanentDelete(record.id); }} 
                                                                className="p-1.5 text-emerald-400/30 hover:text-rose-400 transition-colors"
                                                            >
                                                                <Trash2 className="h-4 w-4" />
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        {/* Pagination */}
                        {filteredRecords.length > 0 && (
                            <div className="px-5 py-4 border-t border-white/5 md:border-border flex flex-col md:flex-row items-center justify-between bg-[#041b0f]/30 md:bg-card gap-4 md:gap-0">
                                <div className="flex items-center gap-4">
                                    <div className="flex items-center gap-2">
                                        <span className="text-[11px] md:text-xs text-emerald-400/40 md:text-muted font-bold md:font-semibold uppercase tracking-widest md:tracking-wide">Rows:</span>
                                        <select
                                            value={rowsPerPage}
                                            onChange={(e) => {
                                                setRowsPerPage(Number(e.target.value));
                                                setCurrentPage(1);
                                            }}
                                            className="h-8 md:h-9 px-2 text-[11px] md:text-xs font-black md:font-bold text-emerald-400 md:text-primary-text bg-[#041b0f] md:bg-page border border-white/10 md:border-border rounded-lg outline-none focus:border-[#00D27F] md:focus:border-emerald-500 transition-all cursor-pointer shadow-sm"
                                        >
                                            <option value={10}>10</option>
                                            <option value={20}>20</option>
                                            <option value={50}>50</option>
                                            <option value={100}>100</option>
                                        </select>
                                    </div>
                                    <p className="text-[11px] md:text-xs text-emerald-400/40 md:text-muted font-bold md:font-semibold uppercase tracking-tight md:tracking-wide">
                                        Showing {((currentPage - 1) * rowsPerPage) + 1}–{Math.min(currentPage * rowsPerPage, filteredRecords.length)} of {filteredRecords.length}
                                    </p>
                                </div>
                                {totalPages > 1 && (
                                    <div className="flex items-center gap-1">
                                        <button
                                            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                            disabled={currentPage === 1}
                                            className="px-3 md:px-4 py-1.5 md:h-9 text-[11px] md:text-xs font-black md:font-bold uppercase tracking-tighter md:tracking-wide text-emerald-400/60 md:text-primary-text bg-white/5 md:bg-page border border-white/5 md:border-border rounded-lg hover:bg-white/10 md:hover:bg-gray-100 disabled:opacity-20 disabled:cursor-not-allowed transition-all"
                                        >Prev</button>
                                        <div className="flex items-center gap-1 mx-2">
                                            {getPageNumbers(currentPage, totalPages).map((p, idx) => (
                                                p === '...' ? (
                                                    <span key={`dots-${idx}`} className="px-1 text-xs text-emerald-400/40 md:text-muted font-bold">...</span>
                                                ) : (
                                                    <button
                                                        key={p}
                                                        onClick={() => setCurrentPage(Number(p))}
                                                        className={`w-8 h-8 md:w-9 md:h-9 text-xs font-black rounded-lg transition-all ${p === currentPage ? 'bg-[#00D27F] md:bg-emerald-600 text-[#041b0f] md:text-white shadow-lg md:shadow-sm shadow-emerald-500/20' : 'text-emerald-400/40 md:text-muted hover:text-emerald-400 md:hover:text-primary-text hover:bg-white/5 md:hover:bg-page border border-white/5 md:border-border'}`}
                                                    >{p}</button>
                                                )
                                            ))}
                                        </div>
                                        <button
                                            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                            disabled={currentPage === totalPages}
                                            className="px-3 md:px-4 py-1.5 md:h-9 text-[11px] md:text-xs font-black md:font-bold uppercase tracking-tighter md:tracking-wide text-emerald-400/60 md:text-primary-text bg-white/5 md:bg-page border border-white/5 md:border-border rounded-lg hover:bg-white/10 md:hover:bg-gray-100 disabled:opacity-20 disabled:cursor-not-allowed transition-all"
                                        >Next</button>
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* ── Import Preview Modal ── */}
            {(previewData.length > 0 || rejectedImportRows.length > 0) && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md">
                    <div className="bg-[#06251c] rounded-2xl w-full max-w-5xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden border border-white/10">
                        <div className="px-6 py-5 border-b border-white/5 flex items-start justify-between gap-4">
                            <div className="min-w-0">
                                <h2 className="text-lg font-bold text-white">Attendance Import Preview</h2>
                                <p className="text-sm text-emerald-400/40 mt-0.5">
                                    {changesToImport} of {previewData.length} rows will be saved{rejectedImportRows.length > 0 && ` · ${rejectedImportRows.length} rejected`}
                                </p>
                                {/* BUG-11 FIX: Show billing month badge so user can verify they're importing to the correct month */}
                                {importedMonth && (
                                    <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#00D27F]/10 border border-[#00D27F]/30">
                                        <span className="text-[11px] font-bold text-[#00D27F] uppercase tracking-wider">📅 Importing to: {importedMonth}</span>
                                    </div>
                                )}
                            </div>
                            <button onClick={closeImportPreview} aria-label="Close preview" className="p-2 hover:bg-white/5 rounded-xl transition-colors shrink-0">
                                <X className="h-5 w-5 text-emerald-400/40" />
                            </button>
                        </div>

                        <div className="px-6 py-3 border-b border-white/5 flex flex-wrap gap-2">
                            {([
                                { key: 'all', label: 'All', count: previewData.length, active: 'bg-white/15 text-white border-white/30' },
                                { key: 'new', label: 'New', count: previewCounts.new, active: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50' },
                                { key: 'updated', label: 'Updated', count: previewCounts.updated, active: 'bg-amber-500/20 text-amber-300 border-amber-400/50' },
                                { key: 'unchanged', label: 'No change', count: previewCounts.unchanged, active: 'bg-slate-500/20 text-slate-300 border-slate-400/50' },
                            ] as const).map(chip => (
                                <button
                                    key={chip.key}
                                    onClick={() => setPreviewFilter(chip.key)}
                                    className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider border transition-colors ${previewFilter === chip.key ? chip.active : 'text-emerald-400/50 border-white/10 hover:bg-white/5'}`}
                                >
                                    {chip.label} · {chip.count}
                                </button>
                            ))}
                            {rejectedImportRows.length > 0 && (
                                <span className="px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider border bg-rose-500/15 text-rose-300 border-rose-400/40">
                                    Rejected · {rejectedImportRows.length}
                                </span>
                            )}
                        </div>

                        <div className="flex-1 overflow-auto bg-[#041b0f]/50">
                            {visiblePreviewRows.length > 0 && (
                                <table className="w-full text-sm">
                                    <thead className="bg-[#041b0f] border-b border-white/5 sticky top-0 z-10">
                                        <tr>
                                            <th className="px-5 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Status</th>
                                            <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Site Name</th>
                                            <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Company</th>
                                            <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Billing</th>
                                            <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Ops / HR Incharge</th>
                                            <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-400/60 uppercase tracking-widest">Changes</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {visiblePreviewRows.map(record => {
                                            const changeKeys = Object.keys(record._changes);
                                            const isExpanded = expandedPreviewRow === record._rowNumber;
                                            return (
                                                <React.Fragment key={record._rowNumber}>
                                                    <tr className={`hover:bg-white/5 transition-colors ${record._status === 'unchanged' ? 'opacity-60' : ''}`}>
                                                        <td className="px-5 py-3">
                                                            <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wider border ${
                                                                record._status === 'new' ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40'
                                                                : record._status === 'updated' ? 'bg-amber-500/20 text-amber-300 border-amber-400/40'
                                                                : 'bg-slate-500/20 text-slate-300 border-slate-400/30'
                                                            }`}>
                                                                {record._status === 'unchanged' ? 'No change' : record._status}
                                                            </span>
                                                        </td>
                                                        <td className="px-4 py-3 font-bold text-white">
                                                            {record.siteName}
                                                            <span className="block text-[11px] font-normal text-emerald-400/30">Row {record._rowNumber}</span>
                                                        </td>
                                                        <td className="px-4 py-3 text-xs text-emerald-400/60">{record.companyName}</td>
                                                        <td className="px-4 py-3 text-xs text-emerald-400/60">{record.billingCycle}</td>
                                                        <td className="px-4 py-3 text-xs text-emerald-400/60">{record.opsIncharge || '—'} / {record.hrIncharge || '—'}</td>
                                                        <td className="px-4 py-3 text-xs">
                                                            {record._status === 'updated' ? (
                                                                <button
                                                                    onClick={() => setExpandedPreviewRow(isExpanded ? null : record._rowNumber)}
                                                                    className="font-bold text-amber-300 hover:text-amber-200 underline-offset-2 hover:underline"
                                                                >
                                                                    {changeKeys.length} field{changeKeys.length > 1 ? 's' : ''} {isExpanded ? '▴' : '▾'}
                                                                </button>
                                                            ) : (
                                                                <span className="text-emerald-400/40">{record._status === 'new' ? 'New record' : '—'}</span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                    {isExpanded && (
                                                        <tr className="bg-black/20">
                                                            <td colSpan={6} className="px-5 py-3">
                                                                <div className="grid gap-1.5">
                                                                    {changeKeys.map(field => (
                                                                        <div key={field} className="grid grid-cols-[minmax(0,180px)_1fr] gap-3 text-xs items-baseline">
                                                                            <span className="font-bold text-emerald-400/60">{formatFieldLabel(field)}</span>
                                                                            <span className="min-w-0 break-words">
                                                                                <span className="text-rose-400 line-through opacity-80">{record._changes[field].old || '(empty)'}</span>
                                                                                <span className="mx-2 text-emerald-400/40">→</span>
                                                                                <span className="text-emerald-300 font-semibold">{record._changes[field].new || '(empty)'}</span>
                                                                            </span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </React.Fragment>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}

                            {rejectedImportRows.length > 0 && (
                                <div className="m-4 rounded-xl border border-rose-400/30 bg-rose-500/5">
                                    <div className="px-4 py-3 flex items-center gap-2 border-b border-rose-400/20">
                                        <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                                        <span className="text-sm font-bold text-rose-300">{rejectedImportRows.length} row(s) will not be imported</span>
                                    </div>
                                    <ul className="divide-y divide-rose-400/10 max-h-48 overflow-auto">
                                        {rejectedImportRows.map((r, idx) => (
                                            <li key={idx} className="px-4 py-2 text-xs flex flex-wrap gap-x-3 gap-y-0.5">
                                                <span className="text-rose-300/60 font-mono">Row {r.rowNumber ?? '?'}</span>
                                                <span className="font-bold text-white">{r.siteName}</span>
                                                <span className="text-rose-300/80 basis-full sm:basis-auto">{r.reason}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>

                        <div className="px-6 py-4 border-t border-white/5 bg-[#041b0f] flex flex-wrap items-center justify-between gap-3">
                            <div>
                                {rejectedImportRows.length > 0 && (
                                    <button
                                        onClick={handleDownloadErrorReport}
                                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-bold text-rose-300 border border-rose-400/40 rounded-xl hover:bg-rose-500/10 transition-all"
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                        Download Error Report
                                    </button>
                                )}
                            </div>
                            <div className="flex gap-3 ml-auto">
                                <button onClick={closeImportPreview} className="px-5 py-2 text-sm font-bold text-emerald-400/60 hover:text-emerald-400 hover:bg-white/5 rounded-xl transition-all border border-white/10">Cancel</button>
                                <button
                                    onClick={handleConfirmImport}
                                    disabled={isImporting || changesToImport === 0}
                                    className="inline-flex items-center gap-1.5 px-6 py-2 text-sm font-black text-[#041b0f] bg-[#00D27F] rounded-xl hover:bg-[#00b86e] transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isImporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                    {changesToImport === 0 ? 'Nothing to import' : `Import ${changesToImport} change${changesToImport > 1 ? 's' : ''}`}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {templateProgress !== null && (
                <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" role="status" aria-live="polite">
                    <div className="bg-white rounded-2xl p-8 flex flex-col items-center gap-4 shadow-2xl w-full max-w-xs">
                        <div className="relative w-20 h-20">
                            <div className="absolute inset-0 rounded-full border-4 border-gray-200" />
                            <div className="absolute inset-0 rounded-full border-4 border-[#006B3F] border-t-transparent animate-spin" />
                            <div className="absolute inset-0 flex items-center justify-center">
                                <span className="text-lg font-bold tabular-nums text-gray-900">{templateProgress}%</span>
                            </div>
                        </div>
                        <p className="text-sm font-medium text-gray-600 text-center">
                            {templateProgress < 100 ? 'Building template with dropdowns and validations…' : 'Template ready! Downloading…'}
                        </p>
                        <div className="w-full h-2 bg-gray-200 rounded-full overflow-hidden">
                            <div className="h-full bg-[#006B3F] transition-all duration-300 ease-out rounded-full" style={{ width: `${templateProgress}%` }} />
                        </div>
                    </div>
                </div>
            )}

            {/* Bulk Actions Bar */}
            {selectedIds.size > 0 && (
                <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300">
                    <div className="bg-[#041b0f] border border-[#00D27F]/20 text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-6 backdrop-blur-xl">
                        <span className="text-sm font-bold text-emerald-400 border-r border-white/10 pr-6 uppercase tracking-wider">
                            {selectedIds.size} Selected
                        </span>
                        <div className="flex items-center gap-3">
                            {activeSubTab === 'active' ? (
                                <button
                                    onClick={() => {
                                        setIsBulkDeleting(true);
                                        setShowDeleteModal(true);
                                    }}
                                    className="flex items-center gap-2 px-5 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 rounded-xl text-xs font-black uppercase tracking-tight transition-all shadow-lg shadow-rose-500/10"
                                >
                                    <Trash2 size={14} />
                                    Delete
                                </button>
                            ) : (
                                <>
                                    <button
                                        onClick={handleBulkRestore}
                                        disabled={isRestoring === 'bulk'}
                                        className="flex items-center gap-2 px-5 py-2 bg-[#00D27F] hover:bg-[#00b86e] text-[#041b0f] rounded-xl text-xs font-black uppercase tracking-tight transition-all disabled:opacity-50 shadow-lg shadow-emerald-500/20"
                                    >
                                        <RotateCcw size={14} className={isRestoring === 'bulk' ? 'animate-spin' : ''} />
                                        Restore
                                    </button>
                                    <button
                                        onClick={handleBulkPermanentDelete}
                                        disabled={!isAdmin}
                                        className="flex items-center gap-2 px-5 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/20 rounded-xl text-xs font-black uppercase tracking-tight transition-all disabled:opacity-50"
                                    >
                                        <ShieldX size={14} />
                                        Delete Forever
                                    </button>
                                </>
                            )}
                            <button
                                onClick={() => setSelectedIds(new Set())}
                                className="px-4 py-2 hover:bg-white/5 rounded-xl text-xs font-bold text-emerald-400/60 hover:text-emerald-400 transition-all uppercase tracking-widest"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete Modal */}
            {showDeleteModal && (
                <div ref={showDeleteModalDialogRef} className="fixed inset-0 bg-black/70 backdrop-blur-md z-50 flex items-center justify-center p-4">
                    <div className="bg-[#06251c] rounded-3xl shadow-2xl max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-200 border border-white/5">
                        <div className="p-8">
                            <div className="flex items-center gap-5 mb-8">
                                <div className="w-14 h-14 bg-rose-500/10 rounded-2xl flex items-center justify-center text-rose-500 border border-rose-500/20">
                                    <Trash2 size={28} />
                                </div>
                                <div>
                                    <h3 className="text-xl font-black text-white uppercase tracking-tight leading-none">
                                        {isBulkDeleting ? `Delete ${selectedIds.size} Records` : 'Delete Record'}
                                    </h3>
                                    <p className="text-xs text-emerald-400/40 mt-2 font-bold uppercase tracking-widest">
                                        Move to Deletion Log
                                    </p>
                                </div>
                            </div>

                            {!isBulkDeleting && recordToDelete && (
                                <div className="bg-[#041b0f] rounded-2xl p-4 mb-8 border border-white/5">
                                    <p className="text-[11px] font-black text-emerald-400/20 uppercase tracking-widest mb-2">Selected Site</p>
                                    <p className="text-sm font-bold text-white">{recordToDelete.siteName}</p>
                                    <p className="text-[11px] text-emerald-400/40 mt-1 font-bold uppercase tracking-wider">{recordToDelete.companyName}</p>
                                </div>
                            )}

                            <div className="mb-8">
                                <label className="block text-xs font-black text-emerald-400/60 uppercase tracking-widest mb-3">Reason for Deletion</label>
                                <textarea
                                    value={deleteReason}
                                    onChange={(e) => setDeleteReason(e.target.value)}
                                    placeholder="Why are you deleting this?"
                                    className="w-full h-28 px-4 py-4 bg-[#041b0f] border border-white/10 focus:border-rose-500/50 rounded-2xl outline-none transition-all resize-none text-sm text-white placeholder-emerald-800"
                                />
                            </div>

                            <div className="bg-amber-500/5 rounded-2xl p-4 border border-amber-500/10 mb-8 flex items-start gap-4">
                                <AlertTriangle className="text-amber-500/40 flex-shrink-0 mt-0.5" size={18} />
                                <p className="text-[11px] text-amber-200/50 leading-relaxed font-bold uppercase tracking-tight">
                                    Restorable from Log within 7 days. After that, records purge automatically.
                                </p>
                            </div>

                            <div className="flex gap-4">
                                <button
                                    onClick={() => {
                                        setShowDeleteModal(false);
                                        setRecordToDelete(null);
                                        setIsBulkDeleting(false);
                                    }}
                                    className="flex-1 py-4 px-4 bg-white/5 hover:bg-white/10 text-emerald-400 font-black uppercase tracking-widest rounded-2xl text-xs transition-all border border-white/5"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={() => handleDelete(deleteReason)}
                                    disabled={!deleteReason.trim() || isDeleting}
                                    className="flex-[1.5] py-4 px-6 bg-rose-500 hover:bg-rose-600 disabled:opacity-50 disabled:cursor-not-allowed text-[#041b0f] rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-rose-500/20 transition-all flex items-center justify-center gap-2"
                                >
                                    {isDeleting ? 'Processing...' : 'Delete Now'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            {/* Hidden File Input */}
            <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileUpload}
                className="hidden"
                accept=".xlsx,.xls"
            />

            <RevisionHistoryModal
                isOpen={revisionModal.isOpen}
                onClose={() => setRevisionModal({ ...revisionModal, isOpen: false })}
                recordId={revisionModal.recordId}
                siteName={revisionModal.siteName}
                trackerType="attendance"
            />

            <SubmitSiteChangeRequestModal
                isOpen={changeRequestModal.isOpen}
                onClose={() => setChangeRequestModal({ ...changeRequestModal, isOpen: false })}
                recordType="attendance"
                requestType={changeRequestModal.requestType}
                recordId={changeRequestModal.recordId}
                siteName={changeRequestModal.siteName}
                companyName={changeRequestModal.companyName}
                targetMonth={changeRequestModal.targetMonth}
                targetYear={changeRequestModal.targetYear}
                proposedData={changeRequestModal.proposedData}
                originalData={changeRequestModal.originalData}
                onSuccess={() => {
                    fetchInitialData();
                }}
            />
        </div>
    );
};

export default SiteAttendanceTracker;
