import React, { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Loader2, Share2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { hrmApi } from '../../services/hrm.api';
import { useAuthStore } from '../../store/authStore';
import { referralWelcomeMessage, whatsappShareUrl } from '../../pages/public/apply/shareLinks';

/** "hr_manager" -> "HR Manager", "admin" -> "Admin". */
const humanize = (v: string): string | null => {
    const t = String(v || '').trim();
    if (!t) return null;
    if (/[A-Z]/.test(t) && t.includes(' ')) return t; // already a display name
    return t.split(/[_\s-]+/).filter(Boolean)
        .map(w => (w.length <= 3 && /^(hr|cxo|ceo|cfo|coo|it|gm|agm)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()))
        .join(' ');
};

/**
 * Opens WhatsApp with a "Welcome to Paradigm" invitation and the employee's signed referral apply
 * link. A candidate who applies through it is recorded as this employee's referral, with the
 * referrer's name / mobile / role attached automatically by the server.
 */
const ShareReferralLinkButton: React.FC<{ className?: string; iconClassName?: string; label?: string }> = ({
    className, iconClassName = 'w-4 h-4 mr-2 flex-shrink-0', label = 'Share Link',
}) => {
    const { user } = useAuthStore();
    const [busy, setBusy] = useState(false);

    const onClick = async () => {
        if (busy) return;
        // Open the tab synchronously (inside the click) so pop-up blockers allow it; fill it in after.
        const isWeb = !Capacitor.isNativePlatform();
        const win = isWeb ? window.open('', '_blank') : null;
        setBusy(true);
        try {
            const { ref, applyUrlBase } = await hrmApi.getReferralLink();
            // Opens the Employee Referral form with this employee's details pre-filled and locked.
            const referralBase = applyUrlBase.replace(/#\/public\/apply$/, '#/referral/employee');
            const link = `${referralBase}?ref=${encodeURIComponent(ref)}`;
            const text = referralWelcomeMessage({
                referrerName: user?.name?.trim() || 'a Paradigm colleague',
                designation: humanize((user as any)?.designation || user?.role || ''),
                link,
            });
            const url = whatsappShareUrl(text);
            if (win) {
                win.opener = null;
                win.location.href = url;
            } else {
                window.open(url, '_blank', 'noopener,noreferrer');
            }
        } catch (err: any) {
            win?.close();
            toast.error(err?.message || 'Could not create your referral link. Please try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <button type="button" onClick={onClick} disabled={busy} className={className} title="Share your job referral link on WhatsApp">
            {busy ? <Loader2 className={`${iconClassName} animate-spin`} /> : <Share2 className={iconClassName} />}
            {label}
        </button>
    );
};

export default ShareReferralLinkButton;
