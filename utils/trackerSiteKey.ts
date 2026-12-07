/**
 * One canonical key per billing entry for the tracker templates / imports, so the same site typed
 * differently ("Trans Indus" / "Trans Indus Residents Association" /
 * "Paradigm Integrated Facility Services Pvt Ltd(Trans Indus)") is one row and one record per month.
 *
 * A company tag in brackets — "42 Estate Queens(PPFMS)", "Shriram Spruthi(FM)" — is a separate billing
 * entry for the same site, so it stays a separate key.
 */
import { buildTrackerOrgMatcher, normName } from '../services/invoiceTrackerMatch';
import type { SiteResponsibilityMatrix } from '../types/siteRouting';

const COMPANY_TAG = /^(ppfms|pifs|swllp|fm|southwall|paradigm)$/i;

const bracketParts = (s?: string | null) =>
    Array.from((s || '').matchAll(/\(([^()]*)\)/g)).map(m => m[1].trim()).filter(Boolean);

/** "42 Estate Queens(PPFMS)" → "PPFMS"; "Paradigm …(Brigade Jacaranda)" → "" */
export const companyTagOf = (name?: string | null) =>
    bracketParts(name).filter(p => COMPANY_TAG.test(p.replace(/\s+/g, ''))).map(p => p.replace(/\s+/g, '').toUpperCase()).join('+');

export type SiteKeyer = (name?: string | null) => string;

export const buildSiteKeyer = (matrix: SiteResponsibilityMatrix[]): SiteKeyer => {
    const match = buildTrackerOrgMatcher(
        matrix.map(m => ({ id: m.id, short_name: m.siteName, full_name: m.billingLegalName || null })),
        []
    );
    const cache = new Map<string, string>();
    return (name) => {
        const raw = (name || '').trim();
        if (!raw) return '';
        const hit = cache.get(raw);
        if (hit) return hit;
        const id = match({ id: '', site_name: raw });
        const base = id ? `m:${id}` : `n:${normName(raw.replace(/\(.*?\)/g, ' ')) || normName(raw)}`;
        const tag = companyTagOf(raw);
        const key = tag ? `${base}|${tag}` : base;
        cache.set(raw, key);
        return key;
    };
};

export interface TemplateRowSeed<R> {
    key: string;
    /** Name written to the template: this month's record name, else the matrix name, else the latest record name */
    siteName: string;
    matrix?: SiteResponsibilityMatrix;
    /** Record already saved for the template month */
    current?: R;
    /** Latest record before the template month (used to carry values forward) */
    previous?: R;
    /** More than one record for the template month (existing duplicates) */
    duplicateCount: number;
}

/**
 * Builds the template rows: one per canonical key, from matrix sites, extra names (defaults / permitted list),
 * the template month's records and recent earlier records (so entries like "(PPFMS)" keep their own row).
 */
export function buildTemplateRows<R extends { siteName?: string }>(opts: {
    matrix: SiteResponsibilityMatrix[];
    records: R[];
    monthOf: (r: R) => string | null;
    targetYM: string;
    keyer: SiteKeyer;
    extraNames?: (string | null | undefined)[];
    /** Earlier records only create new rows when they are within this many months (default 3) */
    carryForwardMonths?: number;
}): TemplateRowSeed<R>[] {
    const { matrix, records, monthOf, targetYM, keyer, extraNames = [], carryForwardMonths = 3 } = opts;
    const rows = new Map<string, TemplateRowSeed<R>>();
    const ensure = (key: string, siteName: string) => {
        let seed = rows.get(key);
        if (!seed) { seed = { key, siteName, duplicateCount: 0 }; rows.set(key, seed); }
        return seed;
    };

    matrix.forEach(m => {
        if (!m.siteName?.trim()) return;
        const seed = ensure(keyer(m.siteName), m.siteName.trim());
        seed.matrix = seed.matrix || m;
    });
    extraNames.forEach(n => { if (n?.trim()) ensure(keyer(n), n.trim()); });

    const [ty, tm] = targetYM.split('-').map(Number);
    const monthIndex = (ym: string) => { const [y, m] = ym.split('-').map(Number); return y * 12 + m; };
    const targetIdx = ty * 12 + tm;

    const dated = records
        .map(r => ({ r, ym: monthOf(r) }))
        .filter((x): x is { r: R; ym: string } => !!x.ym && !!x.r.siteName?.trim())
        .sort((a, b) => a.ym.localeCompare(b.ym));

    dated.forEach(({ r, ym }) => {
        const key = keyer(r.siteName);
        if (ym < targetYM) {
            const recent = targetIdx - monthIndex(ym) <= carryForwardMonths;
            const seed = rows.get(key) || (recent ? ensure(key, r.siteName!.trim()) : undefined);
            if (!seed) return;
            seed.previous = r; // ascending order → ends with the latest earlier record
            if (!seed.matrix && !seed.current) seed.siteName = r.siteName!.trim();
        } else if (ym === targetYM) {
            const seed = ensure(key, r.siteName!.trim());
            if (seed.current) { seed.duplicateCount += 1; return; }
            seed.current = r;
            seed.siteName = r.siteName!.trim(); // keep the saved name so re-imports match exactly
        }
    });

    return Array.from(rows.values()).sort((a, b) => a.siteName.localeCompare(b.siteName));
}
