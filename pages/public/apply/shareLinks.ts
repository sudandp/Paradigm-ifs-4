/**
 * Apply-link helpers shared by the HR positions page and the employee "share job link" section.
 * Only free share URLs are used (no APIs, no keys). Naukri and Indeed have no public share URL:
 * HR copies the link + job description and pastes it into their job post.
 */
import { Capacitor } from '@capacitor/core';

const PROD_APP_URL = 'https://app.paradigmfms.com';

/** `<app>/#/public/apply` as people outside the app can open it (never a capacitor:// origin). */
export function publicApplyBase(): string {
    const configured = (import.meta as any).env?.VITE_APP_URL as string | undefined;
    if (configured) return `${configured.replace(/\/+$/, '')}/#/public/apply`;
    if (Capacitor.isNativePlatform()) return `${PROD_APP_URL}/#/public/apply`;
    return `${window.location.origin}${window.location.pathname}#/public/apply`;
}

export function buildApplyLink(base: string, opts: { positionId?: string | null; src?: string | null; ref?: string | null } = {}): string {
    const q = new URLSearchParams();
    if (opts.positionId) q.set('position', opts.positionId);
    if (opts.src) q.set('src', opts.src);
    if (opts.ref) q.set('ref', opts.ref);
    const qs = q.toString();
    return qs ? `${base}?${qs}` : base;
}

export type ShareChannel = 'naukri' | 'indeed' | 'linkedin' | 'whatsapp' | 'facebook' | 'instagram' | 'website' | 'walk_in' | 'other';

export const SHARE_CHANNELS: { id: ShareChannel; label: string; hint: string }[] = [
    { id: 'naukri', label: 'Naukri', hint: 'Paste the link + description into your Naukri job post' },
    { id: 'indeed', label: 'Indeed', hint: 'Paste the link + description into your Indeed job post' },
    { id: 'linkedin', label: 'LinkedIn', hint: 'Share as a post, or paste into a LinkedIn job' },
    { id: 'whatsapp', label: 'WhatsApp', hint: 'Send to a chat, group or status' },
    { id: 'facebook', label: 'Facebook', hint: 'Share to your page or a group' },
    { id: 'instagram', label: 'Instagram', hint: 'Paste into your bio or a story link sticker' },
    { id: 'website', label: 'Website', hint: 'Use on the company careers page' },
    { id: 'walk_in', label: 'Walk-in (QR)', hint: 'Print the QR code for walk-in candidates' },
    { id: 'other', label: 'Other', hint: 'Any other job board or channel' },
];

export interface ShareablePosition {
    title: string;
    location?: string | null;
    description?: string | null;
    requirements?: { label: string; mandatory?: boolean }[];
}

/** Plain-text job post: title, location, description, requirements and the apply link. */
export function jobPostText(p: ShareablePosition, link: string): string {
    const lines = [`We're hiring: ${p.title}`];
    if (p.location) lines.push(`Location: ${p.location}`);
    if (p.description?.trim()) lines.push('', p.description.trim());
    const reqs = (p.requirements || []).filter(r => r.label?.trim());
    if (reqs.length) {
        lines.push('', 'Requirements:');
        reqs.forEach(r => lines.push(`• ${r.label.trim()}${r.mandatory ? ' (required)' : ''}`));
    }
    lines.push('', `Apply online: ${link}`);
    return lines.join('\n');
}

export const shortShareText = (title: string, link: string) => `We're hiring: ${title}. Apply online: ${link}`;

// api.whatsapp.com/send directly: the wa.me short link redirects there and the redirect corrupts
// emoji (they arrive as "�" in WhatsApp Web / Desktop).
export const whatsappShareUrl = (text: string) => `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
export const linkedinShareUrl = (link: string) => `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(link)}`;
export const facebookShareUrl = (link: string) => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`;
export const mailtoShareUrl = (subject: string, body: string) =>
    `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export const canNativeShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/** navigator.share; resolves false if unavailable, true if shared or the person cancelled. */
export async function nativeShare(data: { title: string; text: string; url: string }): Promise<boolean> {
    if (!canNativeShare()) return false;
    try {
        await navigator.share(data);
    } catch (err: any) {
        if (err?.name !== 'AbortError') throw err;
    }
    return true;
}

/** Opens an external share URL in a new tab (or the system browser in the native app). */
export function openShareUrl(url: string) {
    window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * WhatsApp-ready "Welcome to Paradigm" invitation carrying the employee's referral apply link.
 * Uses WhatsApp formatting (*bold*, _italic_); the link is on its own line so it stays tappable.
 */
export function referralWelcomeMessage(opts: { referrerName: string; designation?: string | null; link: string }): string {
    const who = opts.designation ? `${opts.referrerName}, ${opts.designation}` : opts.referrerName;
    return [
        '🌟 *Welcome to Paradigm Services* 🌟',
        '',
        `Hello! 👋 I'm *${who}* at Paradigm Integrated Facility Services.`,
        '',
        "*Looking for a job?* We're hiring, and I'd be happy to refer you. 💼",
        '',
        '✅ Several open positions',
        '✅ Apply online in 2 minutes, no login needed',
        '✅ Your application reaches HR with my referral',
        '',
        '👉 *Apply here:*',
        opts.link,
        '',
        '_Looking forward to welcoming you to the team!_',
        '',
        'Warm regards,',
        `*${opts.referrerName}*`,
        'Paradigm Integrated Facility Services',
    ].join('\n');
}
