import { addDays, endOfMonth, format, isValid, parse, startOfMonth } from 'date-fns';
import type { InvoiceData } from '../types';

/** Seller (supplier) details printed on every tax invoice. */
export const INVOICE_SELLER = {
    name: 'Paradigm Integrated Facility Services Pvt Ltd',
    addressLines: [
        'No 15, 1st Floor, Krishik Sarvodaya Foundation,',
        'Golf View Road, HAL Airport Road, Kodihalli,',
        'Bangalore - 560008',
    ],
    phone: '08042043037',
    udyam: 'UDYAM-KR-03-0027079 (Small)',
    gstin: '29AAFCP5511R1ZT',
    pan: 'AAFCP5511R',
    stateName: 'Karnataka',
    stateCode: '29',
    cin: 'U45201KA2010PTC063905',
    email: 'accounts@paradigmfms.com',
    logo: '/paradigm-logo.png',
};

export const INVOICE_HSN_SAC = '997221';
export const INVOICE_PAYMENT_TERMS_DAYS = 45;
export const GST_RATE = 9; // CGST and SGST each

export interface InvoiceBuyer {
    legalName: string;
    address: string;
    gstin?: string | null;
}

export interface InvoiceCalculations {
    subTotal: number;
    serviceCharge: number;
    adminPercent: number;
    grandTotal: number; // taxable value
    gst: number; // each of CGST / SGST
    totalTax: number;
    roundOff: number;
    finalTotal: number;
}

export const isDeductionItem = (description: string) => description.toLowerCase().includes('deduction');

export const DEFAULT_ADMIN_PERCENT = 10;

/**
 * Totals for a tax invoice. Admin charge defaults to the tracker's billed management fee
 * (falling back to DEFAULT_ADMIN_PERCENT of the sub total); round off defaults to the
 * nearest rupee. Pass explicit values to override either.
 */
export const calculateInvoiceTotals = (
    invoiceData: InvoiceData,
    opts: { adminCharge?: number | null; discount?: number; roundOff?: number | null } = {}
): InvoiceCalculations => {
    const discount = opts.discount || 0;
    const subTotal = invoiceData.lineItems.reduce((acc, item) => {
        const amount = item.deployment * item.ratePerMonth;
        return isDeductionItem(item.description) ? acc - amount : acc + amount;
    }, 0);
    const serviceCharge = opts.adminCharge ?? invoiceData.managementFee ?? subTotal * (DEFAULT_ADMIN_PERCENT / 100);
    const adminPercent = subTotal ? (serviceCharge / subTotal) * 100 : 0;
    const grandTotal = subTotal + serviceCharge - discount;
    const gst = grandTotal * (GST_RATE / 100);
    const totalTax = gst * 2;
    const unrounded = grandTotal + totalTax;
    const roundOff = opts.roundOff ?? Number((Math.round(unrounded) - unrounded).toFixed(2));
    const finalTotal = unrounded + roundOff;
    return { subTotal, serviceCharge, adminPercent, grandTotal, gst, totalTax, roundOff, finalTotal };
};

/** 10 -> "10", 8.5 -> "8.5", 10.0034 -> "10" */
export const formatPercent = (n: number) => String(Number(n.toFixed(2)));

export const formatINR = (amount: number) =>
    new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);

const parseDateSafe = (val?: string, fmt?: string): Date | null => {
    if (!val) return null;
    const d = fmt ? parse(val, fmt, new Date()) : new Date(val);
    return isValid(d) ? d : null;
};

/** Dates shown on the invoice, derived defensively from InvoiceData. */
export const getInvoiceDates = (invoiceData: InvoiceData) => {
    const invoiceDate = parseDateSafe(invoiceData.invoiceDate) || new Date();
    const monthDate =
        parseDateSafe(invoiceData.statementMonth, 'MMMM yyyy') ||
        parseDateSafe(invoiceData.statementMonth, 'yyyy-MM') ||
        invoiceDate;
    return {
        invoiceDate: format(invoiceDate, 'd-MMM-yy'),
        dueDate: format(addDays(invoiceDate, INVOICE_PAYMENT_TERMS_DAYS), 'd-MMM-yy'),
        periodLabel: format(monthDate, 'MMMM yyyy'),
        periodRange: `${format(startOfMonth(monthDate), 'dd/MM/yyyy')} to ${format(endOfMonth(monthDate), 'dd/MM/yyyy')}`,
    };
};

const GST_STATE_CODES: Record<string, string> = {
    '29': 'Karnataka', '33': 'Tamil Nadu', '32': 'Kerala', '36': 'Telangana', '37': 'Andhra Pradesh',
    '27': 'Maharashtra', '07': 'Delhi', '24': 'Gujarat', '30': 'Goa',
};

export const getStateFromGstin = (gstin?: string | null) => {
    const code = (gstin || '').trim().slice(0, 2);
    if (GST_STATE_CODES[code]) return { name: GST_STATE_CODES[code], code };
    return { name: INVOICE_SELLER.stateName, code: INVOICE_SELLER.stateCode };
};

// ── Amount in words (Indian numbering) ──
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
    'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const twoDigits = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const threeDigits = (n: number) => {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return [h ? `${ONES[h]} Hundred` : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
};

const integerToWords = (num: number): string => {
    if (num === 0) return 'Zero';
    const parts: string[] = [];
    const crore = Math.floor(num / 10000000);
    const lakh = Math.floor((num % 10000000) / 100000);
    const thousand = Math.floor((num % 100000) / 1000);
    const rest = num % 1000;
    if (crore) parts.push(`${integerToWords(crore)} Crore`);
    if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
    if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
    if (rest) parts.push(threeDigits(rest));
    return parts.join(' ');
};

export const amountInWords = (amount: number): string => {
    const totalPaise = Math.round(Math.abs(amount) * 100);
    const rupees = Math.floor(totalPaise / 100);
    const paise = totalPaise % 100;
    let words = `INR ${integerToWords(rupees)}`;
    if (paise > 0) words += ` and ${twoDigits(paise)} paise`;
    return `${amount < 0 ? 'Minus ' : ''}${words} Only`;
};
