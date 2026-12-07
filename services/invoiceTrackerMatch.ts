/**
 * Matches tracker rows (site_finance_tracker / site_invoice_tracker) to organizations (sites),
 * so the Invoice Summary is fed automatically from the trackers.
 *
 * Tracker site names are typed by hand, so matching falls back through several strategies, strongest first:
 *   1. site_id that is an organization id
 *   2. exact normalized name (org short/full name, matrix site name / legal name)
 *   3. "core" name (legal suffixes and bracketed parts removed)
 *   4. bracketed site names — e.g. "Paradigm Integrated Facility Services Pvt Ltd(Brigade Jacaranda)"
 *   5. unique prefix / containment ("Ahad" → "Ahad Euphoria")
 *   6. unique close spelling ("Kolte Patil Mirablis" → "Kolte Patil Mirabilis")
 * Any fuzzy step only accepts a result that points to exactly one organization.
 */

export interface MatchOrg { id: string; short_name?: string | null; full_name?: string | null }
export interface MatchMatrixRow { site_id?: string | null; organization_id?: string | null; site_name?: string | null; billing_legal_name?: string | null }
export interface MatchTrackerRow { id: string; site_id?: string | null; site_name?: string | null }

export const normName = (s?: string | null) =>
    (s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]/g, '');

/** Strips bracketed parts and common legal / descriptive words before comparing. */
const coreName = (s?: string | null) =>
    normName(
        (s || '')
            .replace(/\(.*?\)/g, ' ')
            .replace(/&/g, ' and ')
            .replace(/\b(pvt|private|ltd|limited|llp|inc|co|operative|apartment|apartments|owners?|association|residents?|welfare|society|the|and)\b\.?/gi, ' ')
    );

/** Names inside brackets, e.g. "X(Brigade Jacaranda)(Phase 2)" → ["Brigade Jacaranda", "Phase 2"]. */
const bracketParts = (s?: string | null) =>
    Array.from((s || '').matchAll(/\(([^()]*)\)/g)).map(m => m[1].trim()).filter(Boolean);

/** The outer name is our own company (an aggregated record), so the bracket holds the real site. */
const isOwnCompanyName = (s: string) => /paradigm|south\s*wall|southwall/i.test(s);

const MIN_FUZZY_LEN = 4;

const levenshtein = (a: string, b: string) => {
    if (a === b) return 0;
    const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const tmp = prev[j];
            prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = tmp;
        }
    }
    return prev[b.length];
};

export const buildTrackerOrgMatcher = (orgs: MatchOrg[], matrix: MatchMatrixRow[]) => {
    const orgIds = new Set(orgs.map(o => o.id));
    const exact = new Map<string, string>();
    const core = new Map<string, string>();
    const add = (map: Map<string, string>, key: string, id: string) => { if (key && !map.has(key)) map.set(key, id); };

    orgs.forEach(o => {
        add(exact, normName(o.short_name), o.id);
        add(exact, normName(o.full_name), o.id);
        add(core, coreName(o.short_name), o.id);
        add(core, coreName(o.full_name), o.id);
    });

    // Matrix rows link a site name / legal name to an organization id
    matrix.forEach(m => {
        const id = [m.organization_id, m.site_id].find(x => x && orgIds.has(x))
            || exact.get(normName(m.site_name));
        if (!id) return;
        add(exact, normName(m.site_name), id);
        add(exact, normName(m.billing_legal_name), id);
        add(core, coreName(m.site_name), id);
        add(core, coreName(m.billing_legal_name), id);
    });

    const coreEntries = Array.from(core.entries()).filter(([k]) => k.length >= MIN_FUZZY_LEN);
    const uniqueId = (ids: string[]) => { const set = new Set(ids); return set.size === 1 ? ids[0] : null; };

    const matchName = (name: string): string | null => {
        const n = normName(name);
        if (n && exact.has(n)) return exact.get(n)!;
        const c = coreName(name);
        if (c && core.has(c)) return core.get(c)!;
        if (c.length < MIN_FUZZY_LEN) return null;

        // Prefix / containment ("Ahad" → "Ahad Euphoria", "Artisane Builders Real Serve" ⊇ "Artisane Builders")
        const prefixHit = uniqueId(coreEntries.filter(([k]) => k.startsWith(c) || c.startsWith(k)).map(([, id]) => id));
        if (prefixHit) return prefixHit;
        if (c.length >= 6) {
            const containHit = uniqueId(coreEntries.filter(([k]) => k.length >= 6 && (k.includes(c) || c.includes(k))).map(([, id]) => id));
            if (containHit) return containHit;
        }

        // Close spelling — allow ~1 typo per 8 characters, best distance must be unique
        if (c.length >= 6) {
            const maxDist = Math.max(1, Math.floor(c.length / 8));
            let best = Infinity;
            let ids: string[] = [];
            coreEntries.forEach(([k, id]) => {
                if (Math.abs(k.length - c.length) > maxDist) return;
                const d = levenshtein(c, k);
                if (d > maxDist) return;
                if (d < best) { best = d; ids = [id]; } else if (d === best) ids.push(id);
            });
            const typoHit = uniqueId(ids);
            if (typoHit) return typoHit;
        }
        return null;
    };

    return (row: MatchTrackerRow): string | null => {
        if (row.site_id && orgIds.has(row.site_id)) return row.site_id;
        const name = (row.site_name || '').trim();
        if (!name) return null;

        const inner = bracketParts(name);
        const outer = name.replace(/\(.*?\)/g, ' ').trim();
        // "Paradigm …(Site)" → the bracket is the site; otherwise the outer name is the site
        // and brackets are usually a company / note, e.g. "42 Estate Queens(PPFMS)".
        // Never fall back to the outer name there — it would link to our own company record.
        const candidates = isOwnCompanyName(outer)
            ? inner
            : [name, outer, ...inner];

        for (const cand of candidates) {
            const hit = matchName(cand);
            if (hit) return hit;
        }
        return null;
    };
};

/** Id used for tracker rows that could not be linked to any organization. */
export const TRACKER_ONLY_PREFIX = 'tracker:';
