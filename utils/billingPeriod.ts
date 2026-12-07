/**
 * Billing period rules (single source of truth for the finance module).
 *
 *   Billing month M = the month the services were rendered (e.g. October).
 *   - The manager attendance cut-off (manager_tentative_date) falls INSIDE M
 *     (31 Oct for the 3rd billing cycle, 25 Oct for the 2nd, …).
 *   - Everything after the cut-off happens in M+1: HR attendance, invoice sharing,
 *     invoice prepared / sent, and the tracker record usually being created.
 *
 *   So October's bill is generated in November, November's in December, and the
 *   "current" billing period is always the previous calendar month.
 */
import { addMonths, format, isValid, parseISO, startOfMonth } from 'date-fns';

export type MonthKey = string; // 'yyyy-MM'

const toDate = (s?: string | null): Date | null => {
    if (!s) return null;
    const d = parseISO(s);
    return isValid(d) ? d : null;
};

const keyOf = (d: Date): MonthKey => format(d, 'yyyy-MM');

export const shiftMonthKey = (key: MonthKey, delta: number): MonthKey =>
    keyOf(addMonths(parseISO(`${key}-01`), delta));

export interface BillingDatedRecord {
    billingMonth?: string | null;
    managerTentativeDate?: string | null;
    invoiceSharingTentativeDate?: string | null;
    invoicePreparedDate?: string | null;
    invoiceSentDate?: string | null;
    createdAt?: string | null;
}

/**
 * Billing month a record belongs to.
 * billingMonth and the manager cut-off date are inside M; the other dates are in M+1, so step back a month.
 */
export const getBillingMonthKey = (r: BillingDatedRecord): MonthKey | null => {
    const inMonth = toDate(r.billingMonth) || toDate(r.managerTentativeDate);
    if (inMonth) return keyOf(inMonth);
    const nextMonth = toDate(r.invoiceSharingTentativeDate) || toDate(r.invoicePreparedDate)
        || toDate(r.invoiceSentDate) || toDate(r.createdAt);
    return nextMonth ? keyOf(addMonths(nextMonth, -1)) : null;
};

/** Same as getBillingMonthKey for raw snake_case database rows. */
export const getBillingMonthKeyFromRow = (row: Record<string, any>): MonthKey | null =>
    getBillingMonthKey({
        billingMonth: row.billing_month,
        managerTentativeDate: row.manager_tentative_date,
        invoiceSharingTentativeDate: row.invoice_sharing_tentative_date,
        invoicePreparedDate: row.invoice_prepared_date,
        invoiceSentDate: row.invoice_sent_date,
        createdAt: row.created_at,
    });

/** The period being billed right now: the previous calendar month. */
export const getCurrentBillingPeriod = (today = new Date()) => {
    const d = addMonths(startOfMonth(today), -1);
    return { year: format(d, 'yyyy'), month: String(d.getMonth() + 1), key: keyOf(d) };
};

/** Month in which the invoice for billing month `key` is raised (M+1), e.g. '2026-10' -> 'November 2026'. */
export const getInvoicingMonthLabel = (key: MonthKey) => format(parseISO(`${shiftMonthKey(key, 1)}-01`), 'MMMM yyyy');

/**
 * Places a default day-of-month (from site invoice defaults) into the right month:
 * inside the billing month, unless that would fall before the attendance cut-off,
 * in which case it belongs to the following month (e.g. invoice sharing on the 5th → 5 Nov for October).
 */
export const placeDateForBillingMonth = (
    defaultDate: string | undefined,
    billingMonthStart: string,
    cutoffDate?: string
): string => {
    const def = toDate(defaultDate);
    const base = toDate(billingMonthStart);
    if (!def || !base) return '';
    const day = def.getDate();
    const build = (monthStart: Date) => {
        const lastDay = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
        return new Date(monthStart.getFullYear(), monthStart.getMonth(), Math.min(day, lastDay));
    };
    let placed = build(startOfMonth(base));
    const cutoff = toDate(cutoffDate);
    if (cutoff && placed < cutoff) placed = build(addMonths(startOfMonth(base), 1));
    return format(placed, 'yyyy-MM-dd');
};
