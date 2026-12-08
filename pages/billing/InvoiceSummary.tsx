import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import type { Organization, InvoiceData } from '../../types';
import Button from '../../components/ui/Button';
import Toast from '../../components/ui/Toast';
import { Loader2, Download, Eye, X, ArrowLeft, Search, FilterX, Users } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { getCurrentBillingPeriod, shiftMonthKey } from '../../utils/billingPeriod';
import {
    INVOICE_SELLER, INVOICE_HSN_SAC, INVOICE_PAYMENT_TERMS_DAYS, GST_RATE,
    calculateInvoiceTotals, formatINR, formatPercent, getInvoiceDates, getStateFromGstin, amountInWords, isDeductionItem,
    type InvoiceBuyer, type InvoiceCalculations,
} from '../../utils/taxInvoice';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import Pagination from '../../components/ui/Pagination';
import { useAuthStore } from '../../store/authStore';
import { useDevice } from '../../hooks/useDevice';
import type { SiteResponsibilityMatrix } from '../../types/siteRouting';
import { getUserRoutingScope, normalizeCompanyShortName } from '../../services/siteRoutingScope';


// New component for status chip
type InvoiceStatus = 'Not Generated' | 'Generated' | 'Sent' | 'Paid';
const InvoiceStatusChip: React.FC<{ status?: InvoiceStatus }> = ({ status }) => {
    if (!status) return <span className="text-xs text-muted">-</span>;
    // Updated styles for better contrast and UI consistency based on screenshot and UX principles
    const statusStyles: Record<InvoiceStatus, string> = {
        'Not Generated': 'bg-slate-700 text-white dark:bg-slate-600 dark:text-slate-200',
        'Generated': 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300',
        'Sent': 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
        'Paid': 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300',
    };

    return (
        <span className={`px-2.5 py-0.5 inline-flex text-xs leading-5 font-semibold rounded-full ${statusStyles[status]}`}>{status}</span>
    );
};

// Tax invoice preview (mirrors the Tally-style e-invoice layout)
const InvoiceContent: React.FC<{
    invoiceData: InvoiceData,
    buyer: InvoiceBuyer,
    calculations: InvoiceCalculations,
    adminPercent: number,
    discount: number,
    roundOff: number,
}> = ({ invoiceData, buyer, calculations, adminPercent, discount, roundOff }) => {
    const dates = getInvoiceDates(invoiceData);
    const buyerState = getStateFromGstin(buyer.gstin);
    const seller = INVOICE_SELLER;
    const cell = 'border-black px-1.5 py-1 align-top';

    const MetaCell: React.FC<{ label: string; value?: React.ReactNode; className?: string }> = ({ label, value, className = '' }) => (
        <div className={`px-1.5 py-1 min-h-[34px] ${className}`}>
            <div className="text-[11px] text-gray-600">{label}</div>
            <div className="font-bold">{value || ' '}</div>
        </div>
    );

    const PartyBlock: React.FC<{ title: string }> = ({ title }) => (
        <div className="px-2 py-1.5">
            <div className="text-[11px] text-gray-600">{title}</div>
            <div className="font-bold text-[12px] uppercase">{buyer.legalName}</div>
            <div className="whitespace-pre-line leading-snug">{buyer.address}</div>
            <div className="grid grid-cols-[80px_1fr] mt-0.5">
                <span>GSTIN/UIN</span><span>: {buyer.gstin || '—'}</span>
                <span>State Name</span><span>: {buyerState.name}, Code : {buyerState.code}</span>
            </div>
        </div>
    );

    let slNo = 0;

    return (
        <div className="bg-white text-black text-[11px] leading-tight mx-auto w-full max-w-[820px] p-5 shadow-sm border border-gray-200 printable-area">
            {/* Title bar */}
            <div className="grid grid-cols-3 items-end mb-2">
                <img src={seller.logo} alt="Paradigm" className="h-9 w-auto object-contain" />
                <h1 className="text-center text-base font-bold tracking-wide">Tax Invoice</h1>
                <div className="text-right text-[11px] italic text-gray-600">(Original for Recipient)</div>
            </div>

            <div className="border border-black">
                {/* Seller + invoice meta */}
                <div className="grid grid-cols-2 border-b border-black">
                    <div className="px-2 py-1.5 border-r border-black">
                        <div className="font-bold text-[12px]">{seller.name}</div>
                        {seller.addressLines.map(l => <div key={l}>{l}</div>)}
                        <div>Ph No: {seller.phone}</div>
                        <div>UDYAM : {seller.udyam}</div>
                        <div>GSTIN/UIN: {seller.gstin}</div>
                        <div>State Name : {seller.stateName}, Code : {seller.stateCode}</div>
                        <div>CIN: {seller.cin}</div>
                        <div>E-Mail : {seller.email}</div>
                    </div>
                    <div className="grid grid-cols-2 auto-rows-fr">
                        <MetaCell className="border-r border-b border-black" label="Invoice No." value={invoiceData.invoiceNumber} />
                        <MetaCell className="border-b border-black" label="Dated" value={dates.invoiceDate} />
                        <MetaCell className="border-r border-b border-black" label="Billing Period" value={dates.periodLabel} />
                        <MetaCell className="border-b border-black" label="Mode/Terms of Payment" value={`${INVOICE_PAYMENT_TERMS_DAYS} Days`} />
                        <MetaCell className="border-r border-b border-black" label="Service Period" value={dates.periodRange} />
                        <MetaCell className="border-b border-black" label="Due Date" value={dates.dueDate} />
                        <MetaCell className="border-r border-black" label="Buyer's Order No." />
                        <MetaCell label="Place of Supply" value={`${buyerState.name} (${buyerState.code})`} />
                    </div>
                </div>

                {/* Consignee + Buyer */}
                <div className="grid grid-cols-2 border-b border-black">
                    <div className="border-r border-black divide-y divide-black">
                        <PartyBlock title="Consignee (Ship to)" />
                        <PartyBlock title="Buyer (Bill to)" />
                    </div>
                    <div className="px-2 py-1.5">
                        <div className="text-[11px] text-gray-600">Terms of Delivery</div>
                        <div className="mt-1">Facility management services rendered at <span className="font-bold">{invoiceData.siteName}</span> for the month of {dates.periodLabel}.</div>
                    </div>
                </div>

                {/* Line items */}
                <table className="w-full border-collapse">
                    <thead>
                        <tr className="text-center font-semibold border-b border-black">
                            <th className={`${cell} border-r w-8`}>Sl No.</th>
                            <th className={`${cell} border-r`}>Particulars</th>
                            <th className={`${cell} border-r w-16`}>HSN/SAC</th>
                            <th className={`${cell} border-r w-14`}>No. of Days</th>
                            <th className={`${cell} border-r w-16`}>Deployment</th>
                            <th className={`${cell} border-r w-20`}>Rate</th>
                            <th className={`${cell} border-r w-12`}>per</th>
                            <th className={`${cell} w-24`}>Amount</th>
                        </tr>
                    </thead>
                    <tbody className="[&_td]:border-r [&_td:last-child]:border-r-0 [&_td]:border-black">
                        {invoiceData.lineItems.length === 0 && (
                            <tr><td className={cell}></td><td className={`${cell} italic text-gray-500`}>No billable line items found for this period.</td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td></tr>
                        )}
                        {invoiceData.lineItems.map(item => {
                            const deduction = isDeductionItem(item.description);
                            const special = item.deployment === 0;
                            const amount = item.deployment * item.ratePerMonth;
                            slNo += 1;
                            return (
                                <tr key={item.id}>
                                    <td className={`${cell} text-center`}>{slNo}</td>
                                    <td className={`${cell} font-bold ${deduction ? 'text-red-600' : ''}`}>{item.description}</td>
                                    <td className={`${cell} text-center`}>{INVOICE_HSN_SAC}</td>
                                    <td className={`${cell} text-right`}>{special ? '' : item.noOfDays}</td>
                                    <td className={`${cell} text-right`}>{special ? '' : item.deployment}</td>
                                    <td className={`${cell} text-right`}>{special ? '' : formatINR(item.ratePerMonth)}</td>
                                    <td className={`${cell} text-center`}>{special ? '' : 'Month'}</td>
                                    <td className={`${cell} text-right font-bold ${deduction ? 'text-red-600' : ''}`}>{deduction ? '-' : ''}{formatINR(amount)}</td>
                                </tr>
                            );
                        })}
                        <tr>
                            <td className={`${cell} text-center`}>{++slNo}</td>
                            <td className={cell}>
                                <div className="font-bold">Admin Charges-FM</div>
                                <div className="italic text-[11px]">Admin, Overheads and Service Charges @ {formatPercent(adminPercent)}%</div>
                            </td>
                            <td className={`${cell} text-center`}>{INVOICE_HSN_SAC}</td>
                            <td className={cell}></td><td className={cell}></td>
                            <td className={`${cell} text-right`}>{formatPercent(adminPercent)} %</td>
                            <td className={cell}></td>
                            <td className={`${cell} text-right font-bold`}>{formatINR(calculations.serviceCharge)}</td>
                        </tr>
                        {discount !== 0 && (
                            <tr>
                                <td className={cell}></td>
                                <td className={`${cell} font-bold italic text-right text-red-600`}>Less : Discount</td>
                                <td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td>
                                <td className={`${cell} text-right text-red-600`}>-{formatINR(discount)}</td>
                            </tr>
                        )}
                        {/* Spacer keeps the invoice body a consistent height */}
                        <tr className="h-24"><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td></tr>
                        {(['CGST', 'SGST'] as const).map(t => (
                            <tr key={t}>
                                <td className={cell}></td>
                                <td className={`${cell} font-bold italic text-right`}>{t} Output @ {GST_RATE}%</td>
                                <td className={cell}></td><td className={cell}></td><td className={cell}></td>
                                <td className={`${cell} text-right`}>{GST_RATE}</td>
                                <td className={`${cell} text-center`}>%</td>
                                <td className={`${cell} text-right font-bold`}>{formatINR(calculations.gst)}</td>
                            </tr>
                        ))}
                        {roundOff !== 0 && (
                            <tr>
                                <td className={cell}></td>
                                <td className={`${cell} italic text-right`}>Round Off</td>
                                <td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td><td className={cell}></td>
                                <td className={`${cell} text-right`}>{roundOff > 0 ? '' : '-'}{formatINR(Math.abs(roundOff))}</td>
                            </tr>
                        )}
                        <tr className="border-t border-black">
                            <td className={cell}></td>
                            <td className={`${cell} text-right font-bold`}>Total</td>
                            <td className={cell}></td><td className={cell}></td>
                            <td className={`${cell} text-right font-bold`}>{invoiceData.lineItems.reduce((a, i) => a + (i.deployment || 0), 0) || ''}</td>
                            <td className={cell}></td><td className={cell}></td>
                            <td className={`${cell} text-right font-bold text-[12px] whitespace-nowrap`}>₹ {formatINR(calculations.finalTotal)}</td>
                        </tr>
                    </tbody>
                </table>

                {/* Amount in words */}
                <div className="border-t border-black px-2 py-1.5 flex justify-between gap-4">
                    <div>
                        <div className="text-[11px] text-gray-600">Amount Chargeable (in words)</div>
                        <div className="font-bold">{amountInWords(calculations.finalTotal)}</div>
                    </div>
                    <div className="italic text-[11px] shrink-0">E. &amp; O.E</div>
                </div>

                {/* HSN-wise tax summary */}
                <table className="w-full border-collapse border-t border-black text-center [&_td]:border-black [&_th]:border-black">
                    <thead>
                        <tr className="font-semibold">
                            <th rowSpan={2} className={`${cell} border-r border-b`}>HSN/SAC</th>
                            <th rowSpan={2} className={`${cell} border-r border-b`}>Taxable Value</th>
                            <th colSpan={2} className={`${cell} border-r border-b`}>Central Tax</th>
                            <th colSpan={2} className={`${cell} border-r border-b`}>State Tax</th>
                            <th rowSpan={2} className={`${cell} border-b`}>Total Tax Amount</th>
                        </tr>
                        <tr className="font-semibold">
                            <th className={`${cell} border-r border-b`}>Rate</th>
                            <th className={`${cell} border-r border-b`}>Amount</th>
                            <th className={`${cell} border-r border-b`}>Rate</th>
                            <th className={`${cell} border-r border-b`}>Amount</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td className={`${cell} border-r text-left`}>{INVOICE_HSN_SAC}</td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.grandTotal)}</td>
                            <td className={`${cell} border-r`}>{GST_RATE}%</td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.gst)}</td>
                            <td className={`${cell} border-r`}>{GST_RATE}%</td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.gst)}</td>
                            <td className={`${cell} text-right`}>{formatINR(calculations.totalTax)}</td>
                        </tr>
                        <tr className="font-bold border-t border-black">
                            <td className={`${cell} border-r text-right`}>Total</td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.grandTotal)}</td>
                            <td className={`${cell} border-r`}></td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.gst)}</td>
                            <td className={`${cell} border-r`}></td>
                            <td className={`${cell} border-r text-right`}>{formatINR(calculations.gst)}</td>
                            <td className={`${cell} text-right`}>{formatINR(calculations.totalTax)}</td>
                        </tr>
                    </tbody>
                </table>

                <div className="border-t border-black px-2 py-1.5">
                    <span className="text-gray-600">Tax Amount (in words) : </span>
                    <span className="font-bold">{amountInWords(calculations.totalTax)}</span>
                </div>

                {/* Declaration + signatory */}
                <div className="grid grid-cols-2 border-t border-black">
                    <div className="px-2 py-1.5 border-r border-black">
                        <div>Company's PAN : <span className="font-bold">{seller.pan}</span></div>
                        <div className="mt-2 underline">Declaration</div>
                        <div className="text-[11px] leading-snug">We declare that this invoice shows the actual price of the services described and that all particulars are true and correct.</div>
                    </div>
                    <div className="px-2 py-1.5 flex flex-col justify-between min-h-[80px] text-right">
                        <div className="font-bold">for {seller.name}</div>
                        <div>Authorised Signatory</div>
                    </div>
                </div>
            </div>
            <div className="text-center text-[11px] mt-1.5">This is a Computer Generated Invoice</div>
        </div>
    );
};

const InvoiceSummary: React.FC = () => {
    const navigate = useNavigate();
    const { isMobile } = useDevice();
    const { user } = useAuthStore();
    const [allOrganizations, setAllOrganizations] = useState<Organization[]>([]);
    const [matrixList, setMatrixList] = useState<SiteResponsibilityMatrix[]>([]);
    const [isLoadingSites, setIsLoadingSites] = useState(true);
    const [isLoadingStatuses, setIsLoadingStatuses] = useState(false);

    // Billing month (services rendered). October's bill is raised in November, so default to the previous month.
    const [selectedMonth, setSelectedMonth] = useState(getCurrentBillingPeriod().key);
    const [monthsWithData, setMonthsWithData] = useState<string[] | null>(null);
    const [statuses, setStatuses] = useState<Record<string, InvoiceStatus>>({});

    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [searchTerm, setSearchTerm] = useState('');
    const [companyFilter, setCompanyFilter] = useState('all');
    const [billingCycleFilter, setBillingCycleFilter] = useState('all');
    const [opsFilter, setOpsFilter] = useState('all');
    const [accountsFilter, setAccountsFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');

    // Modal State
    const [modalState, setModalState] = useState<{
        isOpen: boolean;
        site: Organization | null;
        invoiceData: InvoiceData | null;
        isLoading: boolean;
    }>({ isOpen: false, site: null, invoiceData: null, isLoading: false });
    const invoiceDialogRef = useDialog(modalState.isOpen, () => closeModal());

    const [discount, setDiscount] = useState(0);
    // null = auto (tracker management fee / nearest-rupee round off)
    const [adminChargeOverride, setAdminChargeOverride] = useState<number | null>(null);
    const [roundOffOverride, setRoundOffOverride] = useState<number | null>(null);
    const [trackerOnlySites, setTrackerOnlySites] = useState<{ id: string; siteName: string; companyName: string }[]>([]);

    const invoiceBuyer = useMemo<InvoiceBuyer | null>(() => {
        const site = modalState.site;
        if (!site) return null;
        const norm = (s?: string | null) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const sName = site.shortName || site.fullName || '';
        const matrix = matrixList.find(m => m.siteId === site.id || m.organizationId === site.id)
            || matrixList.find(m => norm(m.siteName) === norm(sName));
        return {
            legalName: matrix?.billingLegalName || site.fullName || sName,
            address: matrix?.buyerAddress || modalState.invoiceData?.siteAddress || (site as any).address || '',
            gstin: matrix?.gstin || null,
        };
    }, [modalState.site, modalState.invoiceData, matrixList]);

    const invoiceCalculations = useMemo(
        () => modalState.invoiceData
            ? calculateInvoiceTotals(modalState.invoiceData, { adminCharge: adminChargeOverride, discount, roundOff: roundOffOverride })
            : null,
        [modalState.invoiceData, adminChargeOverride, discount, roundOffOverride]
    );

    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [isGenerating, setIsGenerating] = useState(false);

    useEffect(() => {
        let cancelled = false;
        setIsLoadingSites(true);
        Promise.all([
            api.getOrganizations().catch(() => [] as Organization[]),
            api.getSiteResponsibilityMatrix().catch(() => [] as SiteResponsibilityMatrix[])
        ])
            .then(([orgsRes, matrixData]) => {
                if (cancelled) return;
                const orgsList: Organization[] = Array.isArray(orgsRes) ? orgsRes : ((orgsRes as any)?.data || []);
                setAllOrganizations(orgsList);
                setMatrixList(matrixData || []);
            })
            .catch(() => setToast({ message: "Failed to load sites.", type: 'error' }))
            .finally(() => {
                if (!cancelled) setIsLoadingSites(false);
            });

        return () => { cancelled = true; };
    }, []);

    // Scoped access using Site Responsibility Matrix
    const routingScope = useMemo(() => getUserRoutingScope(user, matrixList), [user, matrixList]);

    // Non-admins see ONLY their allocated sites (e.g., Sandeep B sees 42 Estate Queens Square, etc.)
    // Tracker records that couldn't be linked to an organization still get a row
    const scopedSites = useMemo(() => {
        const trackerRows = trackerOnlySites.map(t => ({
            id: t.id,
            shortName: t.siteName,
            fullName: t.siteName,
            companyName: t.companyName,
        }) as unknown as Organization);
        return [...allOrganizations, ...trackerRows].filter(site => {
            const sName = site.shortName || site.fullName || '';
            return routingScope.isSitePermitted(sName, (site as any).companyName);
        });
    }, [allOrganizations, trackerOnlySites, routingScope]);

    // Months with tracker data; jump to the latest one if the default period has nothing yet.
    useEffect(() => {
        let cancelled = false;
        api.getFinanceBillingMonths()
            .then(months => {
                if (cancelled) return;
                setMonthsWithData(months);
                setSelectedMonth(prev => (months.length && !months.includes(prev) ? months[0] : prev));
            })
            .catch(() => { if (!cancelled) setMonthsWithData(null); });
        return () => { cancelled = true; };
    }, []);

    // Last 12 billing months, ending at the current billing period (no future / in-progress months).
    const monthOptions = useMemo(() => {
        const current = getCurrentBillingPeriod().key;
        const opts: { value: string; label: string; disabled: boolean }[] = [];
        for (let i = 0; i < 12; i++) {
            const key = shiftMonthKey(current, -i);
            const hasData = !monthsWithData || monthsWithData.includes(key);
            opts.push({
                value: key,
                label: `${format(parseISO(`${key}-01`), 'MMMM yyyy')} · billed ${format(parseISO(`${shiftMonthKey(key, 1)}-01`), 'MMM')}${hasData ? '' : ' (no data)'}`,
                disabled: !hasData,
            });
        }
        return opts;
    }, [monthsWithData]);

    const { companyOptions, cycleOptions, opsOptions, accountsOptions } = useMemo(() => {
        const companies = new Set<string>();
        const cycles = new Set<string>();
        const ops = new Set<string>();
        const accts = new Set<string>();
        scopedSites.forEach(site => {
            const sName = site.shortName || site.fullName || '';
            const team = routingScope.siteTeams[sName];
            const comp = team?.billingCompany || normalizeCompanyShortName((site as any).companyName);
            if (comp) companies.add(comp);
            if (team?.billingCycle) cycles.add(team.billingCycle);
            if (team?.opsManagerName && team.opsManagerName !== 'Unassigned') ops.add(team.opsManagerName);
            if (team?.accountsInchargeName && team.accountsInchargeName !== 'Unassigned') accts.add(team.accountsInchargeName);
        });
        return {
            companyOptions: Array.from(companies).sort(),
            cycleOptions: Array.from(cycles).sort(),
            opsOptions: Array.from(ops).sort(),
            accountsOptions: Array.from(accts).sort(),
        };
    }, [scopedSites, routingScope]);

    const hasActiveFilters = Boolean(
        searchTerm.trim() ||
        companyFilter !== 'all' ||
        billingCycleFilter !== 'all' ||
        opsFilter !== 'all' ||
        accountsFilter !== 'all' ||
        statusFilter !== 'all'
    );

    const clearAllFilters = () => {
        setSearchTerm('');
        setCompanyFilter('all');
        setBillingCycleFilter('all');
        setOpsFilter('all');
        setAccountsFilter('all');
        setStatusFilter('all');
    };

    const filteredSites = useMemo(() => {
        const term = searchTerm.toLowerCase().trim();
        return scopedSites.filter(site => {
            const sName = site.shortName || site.fullName || '';
            const team = routingScope.siteTeams[sName];
            const company = team?.billingCompany || normalizeCompanyShortName((site as any).companyName) || '';
            const cycle = team?.billingCycle || '';
            const ops = team?.opsManagerName || '';
            const hr = team?.hrInchargeName || '';
            const accounts = team?.accountsInchargeName || '';
            const invStatus = statuses[site.id] || 'Not Generated';

            if (companyFilter !== 'all' && company !== companyFilter) return false;
            if (billingCycleFilter !== 'all' && cycle !== billingCycleFilter) return false;
            if (opsFilter !== 'all' && ops !== opsFilter) return false;
            if (accountsFilter !== 'all' && accounts !== accountsFilter) return false;
            if (statusFilter !== 'all' && invStatus !== statusFilter) return false;

            if (!term) return true;
            return (
                sName.toLowerCase().includes(term) ||
                (site.fullName || '').toLowerCase().includes(term) ||
                company.toLowerCase().includes(term) ||
                ops.toLowerCase().includes(term) ||
                hr.toLowerCase().includes(term) ||
                accounts.toLowerCase().includes(term)
            );
        });
    }, [scopedSites, searchTerm, companyFilter, billingCycleFilter, opsFilter, accountsFilter, statusFilter, statuses, routingScope]);

    const totalSites = filteredSites.length;

    const paginatedSites = useMemo(() => {
        const start = (currentPage - 1) * pageSize;
        return filteredSites.slice(start, start + pageSize);
    }, [filteredSites, currentPage, pageSize]);

    useEffect(() => {
        setCurrentPage(1);
    }, [pageSize, searchTerm, companyFilter, billingCycleFilter, opsFilter, accountsFilter, statusFilter]);

    const fetchStatuses = useCallback(async (month: string) => {
        setIsLoadingStatuses(true);
        try {
            const date = new Date(month + '-02');
            const overview = await api.getInvoiceMonthOverview(date);
            setStatuses(overview.statuses);
            setTrackerOnlySites(overview.trackerOnlySites);
        } catch (error) {
            setToast({ message: "Failed to fetch invoice statuses.", type: 'error' });
        } finally {
            setIsLoadingStatuses(false);
        }
    }, []);

    useEffect(() => {
        if (selectedMonth) {
            fetchStatuses(selectedMonth);
        }
    }, [selectedMonth, fetchStatuses]);

    const handleViewInvoice = async (site: Organization) => {
        setModalState({ isOpen: true, site, invoiceData: null, isLoading: true });
        try {
            const date = new Date(selectedMonth + '-02');
            const data = await api.getInvoiceSummaryData(site.id, date);
            setModalState({ isOpen: true, site, invoiceData: data, isLoading: false });
        } catch (error) {
            setToast({ message: 'Failed to fetch invoice data.', type: 'error' });
            setModalState({ isOpen: false, site: null, invoiceData: null, isLoading: false });
        }
    };

    const handleModalDownload = async () => {
        if (!modalState.invoiceData) {
            setToast({ message: 'Could not find invoice to export.', type: 'error' });
            return;
        }

        setIsGenerating(true);
        try {
            const invoiceData = modalState.invoiceData;
            const calculations = invoiceCalculations || calculateInvoiceTotals(invoiceData, { discount });
            const buyer: InvoiceBuyer = invoiceBuyer || { legalName: invoiceData.siteName, address: invoiceData.siteAddress };

            const [{ pdf }, { InvoiceSummaryDocument }] = await Promise.all([
                import('@react-pdf/renderer'),
                import('../attendance/PDFReports')
            ]);

            const doc = (
                <InvoiceSummaryDocument 
                    invoiceData={invoiceData}
                    buyer={buyer}
                    calculations={calculations}
                    adminPercent={calculations.adminPercent}
                    discount={discount}
                    roundOff={calculations.roundOff}
                    logoUrl={`${window.location.origin}${INVOICE_SELLER.logo}`}
                />
            );
            
            const blob = await pdf(doc).toBlob();
            if (blob) {
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = `Tax_Invoice_${invoiceData.invoiceNumber}_${invoiceData.siteName.replace(/[^A-Za-z0-9]+/g, '_')}.pdf`;
                link.click();
                URL.revokeObjectURL(url);
            }
        } catch (error) {
            console.error("PDF generation failed:", error);
            setToast({ message: 'Failed to generate PDF.', type: 'error' });
        } finally {
            setIsGenerating(false);
        }
    };

    const closeModal = () => {
        setModalState({ isOpen: false, site: null, invoiceData: null, isLoading: false });
        setDiscount(0);
        setAdminChargeOverride(null);
        setRoundOffOverride(null);
    };

    if (isLoadingSites) {
        return <div className="flex justify-center items-center h-64"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>;
    }

    return (
        <div className={`p-4 ${isMobile ? 'bg-[#041b0f] text-white min-h-screen pb-36' : 'md:p-0'}`}>
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            {/* Standardized Mobile Top Navigation Bar */}
            {isMobile && (
                <div className="flex items-center gap-3 pt-1 pb-2 -mx-4 -mt-4 px-4 bg-[#041b0f] border-b border-[#134426]/60 mb-4">
                    <button
                        type="button"
                        onClick={() => window.history.state?.idx > 0 ? navigate(-1) : navigate('/mobile-home')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#065f46] hover:bg-[#044e3b] text-white border border-emerald-500/40 font-bold text-xs shadow-[0_2px_8px_rgba(6,95,70,0.4)] active:scale-95 transition-all cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Back</span>
                    </button>
                    <div className="h-[1px] flex-1 bg-[#134426]" />
                    <span className="text-[11px] font-black uppercase tracking-[0.16em] text-[#44D62C] bg-[#092c19] px-2.5 py-1 rounded-lg border border-[#134426]">
                        INVOICE SUMMARY
                    </span>
                </div>
            )}

            <div className={`${isMobile ? 'bg-[#092c19] p-4 rounded-2xl border border-[#134426]' : 'border-0 shadow-none md:bg-card md:p-6 md:rounded-xl md:shadow-card'}`}>
                {!isMobile && <AdminPageHeader title="Invoice Summary" />}

                <div className="space-y-5">
                    {/* Redesigned Filter Toolbar */}
                    <div className={`rounded-2xl border p-4 space-y-3 ${isMobile ? 'bg-[#041b0f]/60 border-[#134426]' : 'bg-slate-50/70 border-slate-200/80'}`}>
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                            <div className="relative flex-1">
                                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="Search site, client, ops, HR, or accounts..."
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                    className="w-full h-9 pl-9 pr-8 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 transition-all"
                                />
                                {searchTerm && (
                                    <button
                                        type="button"
                                        onClick={() => setSearchTerm('')}
                                        aria-label="Clear search"
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-600"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>

                            <select
                                id="month-select"
                                value={selectedMonth}
                                onChange={e => setSelectedMonth(e.target.value)}
                                className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:border-emerald-500 cursor-pointer sm:w-56"
                                title="Billing month (services rendered) — invoice is raised the following month"
                            >
                                {monthOptions.map(m => (
                                    <option key={m.value} value={m.value} disabled={m.disabled}>{m.label}</option>
                                ))}
                            </select>

                            <span className="hidden md:inline-flex items-center px-3 h-9 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 tabular-nums whitespace-nowrap">
                                {totalSites} Sites
                            </span>

                            {hasActiveFilters && (
                                <button
                                    type="button"
                                    onClick={clearAllFilters}
                                    className="h-9 px-3 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-600 hover:bg-rose-100 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
                                >
                                    <FilterX className="h-3.5 w-3.5" />
                                    <span>Reset</span>
                                </button>
                            )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                            <select
                                value={companyFilter}
                                onChange={e => setCompanyFilter(e.target.value)}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer truncate"
                            >
                                <option value="all">All Companies</option>
                                {companyOptions.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>

                            <select
                                value={billingCycleFilter}
                                onChange={e => setBillingCycleFilter(e.target.value)}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer truncate"
                            >
                                <option value="all">All Billing Cycles</option>
                                {cycleOptions.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>

                            <select
                                value={opsFilter}
                                onChange={e => setOpsFilter(e.target.value)}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer truncate"
                            >
                                <option value="all">All Ops Incharge</option>
                                {opsOptions.map(o => <option key={o} value={o}>{o}</option>)}
                            </select>

                            <select
                                value={accountsFilter}
                                onChange={e => setAccountsFilter(e.target.value)}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer truncate"
                            >
                                <option value="all">All Accounts Incharge</option>
                                {accountsOptions.map(a => <option key={a} value={a}>{a}</option>)}
                            </select>

                            <select
                                value={statusFilter}
                                onChange={e => setStatusFilter(e.target.value)}
                                className="col-span-2 sm:col-span-1 w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer truncate"
                            >
                                <option value="all">All Invoice Status</option>
                                <option value="Not Generated">Not Generated</option>
                                <option value="Generated">Generated</option>
                                <option value="Sent">Sent</option>
                                <option value="Paid">Paid</option>
                            </select>
                        </div>
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-slate-200/80">
                        <table className="min-w-full text-sm responsive-table">
                            <thead className="bg-slate-50/90 border-b border-slate-200/80">
                                <tr>
                                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">Site / Client Name</th>
                                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">Company &amp; Team</th>
                                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-slate-500">Invoice Status</th>
                                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-500">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 md:bg-card">
                                {paginatedSites.length === 0 ? (
                                    <tr>
                                        <td colSpan={4} className="px-4 py-8 text-center text-muted">
                                            No allocated sites found matching your criteria.
                                        </td>
                                    </tr>
                                ) : (
                                    paginatedSites.map(site => {
                                        const sName = site.shortName || site.fullName;
                                        const team = routingScope.siteTeams[sName];
                                        const companyCode = team?.billingCompany || normalizeCompanyShortName((site as any).companyName);

                                        return (
                                            <tr key={site.id} className="hover:bg-hover/50 transition-colors">
                                                <td data-label="Site Name" className="px-4 py-3">
                                                    <div className="font-semibold text-primary-text">{sName}</div>
                                                    {site.fullName && site.fullName !== sName && (
                                                        <div className="text-xs text-muted truncate max-w-xs">{site.fullName}</div>
                                                    )}
                                                </td>
                                                <td data-label="Company & Team" className="px-4 py-3">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="px-2 py-0.5 text-xs font-semibold rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                                                            {companyCode}
                                                        </span>
                                                        {team?.billingCycle && (
                                                            <span className="text-xs text-muted">
                                                                ({team.billingCycle})
                                                            </span>
                                                        )}
                                                    </div>
                                                    {team && (
                                                        <div className="text-xs text-muted mt-1 flex flex-wrap gap-x-2">
                                                            {team.opsManagerName && team.opsManagerName !== 'Unassigned' && (
                                                                <span>Ops: <strong className="text-primary-text">{team.opsManagerName}</strong></span>
                                                            )}
                                                            {team.hrInchargeName && team.hrInchargeName !== 'Unassigned' && (
                                                                <span>HR: <strong className="text-primary-text">{team.hrInchargeName}</strong></span>
                                                            )}
                                                            {team.accountsInchargeName && team.accountsInchargeName !== 'Unassigned' && (
                                                                <span>Accts: <strong className="text-primary-text">{team.accountsInchargeName}</strong></span>
                                                            )}
                                                        </div>
                                                    )}
                                                </td>
                                                <td data-label="Status" className="px-4 py-3">
                                                    {isLoadingStatuses ? <Loader2 className="h-4 w-4 animate-spin text-accent" /> : <InvoiceStatusChip status={statuses[site.id] || 'Not Generated'} />}
                                                </td>
                                                <td data-label="Actions" className="px-4 py-3">
                                                    <div className="flex items-center gap-2 justify-end">
                                                        <Button variant="icon" size="sm" onClick={() => handleViewInvoice(site)} disabled={!statuses[site.id] || statuses[site.id] === 'Not Generated' || isLoadingStatuses} title="View Invoice">
                                                            <Eye className="h-4 w-4" />
                                                        </Button>
                                                        <Button variant="icon" size="sm" onClick={() => handleViewInvoice(site)} disabled={!statuses[site.id] || statuses[site.id] === 'Not Generated' || isLoadingStatuses} title="Download Invoice">
                                                            <Download className="h-4 w-4" />
                                                        </Button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>

                    <Pagination 
                        currentPage={currentPage}
                        totalItems={totalSites}
                        pageSize={pageSize}
                        onPageChange={setCurrentPage}
                        onPageSizeChange={setPageSize}
                        className="mt-6"
                    />
                </div>
            </div>

            {modalState.isOpen && (
                <div ref={invoiceDialogRef} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4" onClick={closeModal}>
                    <div className="bg-card rounded-xl shadow-card w-full max-w-5xl max-h-[94vh] animate-fade-in-scale flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="px-5 py-3 border-b border-border flex justify-between items-center gap-3 no-print">
                            <div className="min-w-0">
                                <h3 className="text-base font-bold text-primary-text truncate">Tax Invoice · {modalState.site?.shortName}</h3>
                                {modalState.invoiceData && (
                                    <p className="text-xs text-muted">{modalState.invoiceData.invoiceNumber} · {modalState.invoiceData.statementMonth}</p>
                                )}
                            </div>
                            <Button variant="icon" onClick={closeModal} aria-label="Close"><X className="h-5 w-5" /></Button>
                        </div>

                        {modalState.invoiceData && (
                            <div className="px-5 py-2.5 border-b border-border bg-page flex flex-wrap items-end gap-3 no-print">
                                {invoiceCalculations && ([
                                    { label: 'Admin charges (₹)', value: adminChargeOverride ?? Number(invoiceCalculations.serviceCharge.toFixed(2)), set: setAdminChargeOverride, step: '1', auto: adminChargeOverride === null },
                                    { label: 'Discount (₹)', value: discount, set: (v: number) => setDiscount(v), step: '1', auto: false },
                                    { label: 'Round off (₹)', value: roundOffOverride ?? invoiceCalculations.roundOff, set: setRoundOffOverride, step: '0.01', auto: roundOffOverride === null },
                                ]).map(f => (
                                    <label key={f.label} className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
                                        <span>{f.label}{f.auto && <span className="ml-1 text-emerald-600">· auto</span>}</span>
                                        <input
                                            type="number"
                                            step={f.step}
                                            value={f.value}
                                            onChange={e => f.set(parseFloat(e.target.value) || 0)}
                                            className="h-8 w-32 px-2 rounded-lg border border-border bg-card text-right text-sm text-primary-text focus:outline-none focus:border-emerald-500"
                                        />
                                    </label>
                                ))}
                                {(adminChargeOverride !== null || roundOffOverride !== null || discount !== 0) && (
                                    <button
                                        type="button"
                                        onClick={() => { setAdminChargeOverride(null); setRoundOffOverride(null); setDiscount(0); }}
                                        className="h-8 px-3 rounded-lg border border-border text-xs font-semibold text-muted hover:text-primary-text"
                                    >
                                        Reset to tracker values
                                    </button>
                                )}
                                {(() => {
                                    const d = modalState.invoiceData;
                                    if (d.amountSource === 'billed') return (
                                        <span className="ml-auto self-center text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2.5 py-1">
                                            Billed amounts · Monthly Invoice Tracker, {d.statementMonth}
                                        </span>
                                    );
                                    if (d.amountSource === 'contract') return (
                                        <span className="ml-auto self-center text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 max-w-md">
                                            No {d.statementMonth} entry in the Monthly Invoice Tracker — showing contract values from {d.amountSourceMonth}. Enter billed amounts there for the final invoice.
                                        </span>
                                    );
                                    return (
                                        <span className="ml-auto self-center text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1 max-w-md">
                                            No amounts found for this site in the Monthly Invoice Tracker or site invoice defaults.
                                        </span>
                                    );
                                })()}
                                {!invoiceBuyer?.gstin && (
                                    <p className="text-[11px] text-amber-600 self-center">Buyer GSTIN missing — add it in the Site Responsibility Matrix.</p>
                                )}
                            </div>
                        )}

                        <div className="flex-1 overflow-auto bg-gray-100 p-3 sm:p-6">
                            {modalState.isLoading ? (
                                <div className="flex justify-center items-center h-64"><Loader2 className="h-8 w-8 animate-spin text-accent" /></div>
                            ) : modalState.invoiceData && invoiceCalculations && invoiceBuyer ? (
                                <div className="min-w-[760px]">
                                    <InvoiceContent
                                        invoiceData={modalState.invoiceData}
                                        buyer={invoiceBuyer}
                                        calculations={invoiceCalculations}
                                        adminPercent={invoiceCalculations.adminPercent}
                                        discount={discount}
                                        roundOff={invoiceCalculations.roundOff}
                                    />
                                </div>
                            ) : (
                                <p className="text-center text-muted">No data to display.</p>
                            )}
                        </div>

                        <div className="px-5 py-3 border-t border-border flex items-center justify-between gap-3 no-print">
                            <div className="text-sm text-muted">
                                {invoiceCalculations && <>Invoice total: <span className="font-bold text-primary-text">₹ {formatINR(invoiceCalculations.finalTotal)}</span></>}
                            </div>
                            <Button onClick={handleModalDownload} disabled={!modalState.invoiceData || isGenerating}>
                                {isGenerating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                                {isGenerating ? 'Generating...' : 'Download PDF'}
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default InvoiceSummary;