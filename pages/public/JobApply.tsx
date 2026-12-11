import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Briefcase, CheckCircle2, FileUp, Loader2, MapPin, AlertCircle, ShieldCheck, UserCheck, Lock, Sparkles } from 'lucide-react';
import 'altcha';
import type {} from 'altcha/types/react';
import Logo from '../../components/ui/Logo';
import { applyApi, ALTCHA_CHALLENGE_URL, type PublicPosition, type PublicReferrer } from './apply/applyApi';

const RESUME_ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_RESUME_MB = 5;
const PRIVACY_POLICY_URL = 'https://sudhan-ops.github.io/paradigm-privacy-policy/';

// text-base (16px) on phones stops iOS Safari from zooming into inputs on focus.
const inputCls = 'w-full h-12 sm:h-11 px-4 bg-white border border-slate-200 rounded-xl text-base sm:text-sm text-slate-900 outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-all';
const labelCls = 'block text-xs font-semibold text-slate-600 mb-1.5';

type AltchaElement = HTMLElement & {
    verify: () => Promise<{ payload: string } | null>;
    reset: () => void;
};

/** Public job application: pick a position, upload a resume, tick the requirements you meet. */
const JobApply: React.FC = () => {
    const [params] = useSearchParams();
    const directPositionId = params.get('position');
    // ?src= (job board / channel) and ?ref= (employee referral code) are validated by the server.
    const sourceChannel = (params.get('src') || '').slice(0, 40);
    const referralCode = (params.get('ref') || '').slice(0, 100);

    const [positions, setPositions] = useState<PublicPosition[]>([]);
    const [positionId, setPositionId] = useState<string>('');
    const [referrer, setReferrer] = useState<PublicReferrer | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [name, setName] = useState('');
    const [mobile, setMobile] = useState('');
    const [email, setEmail] = useState('');
    const [location, setLocation] = useState('');
    const [currentRole, setCurrentRole] = useState('');
    const [resume, setResume] = useState<File | null>(null);
    const [claimed, setClaimed] = useState<Set<string>>(new Set());
    const [consent, setConsent] = useState(false);
    const [homepage, setHomepage] = useState(''); // honeypot

    const altchaRef = useRef<AltchaElement | null>(null);
    const verifiedPayload = useRef<string | null>(null);

    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // A direct link (?position=<id>) can open a position that isn't listed publicly.
                const [{ positions: list, referrer: ref }, direct] = await Promise.all([
                    applyApi.listPositions(referralCode || null),
                    directPositionId ? applyApi.getPosition(directPositionId).catch(() => null) : Promise.resolve(null),
                ]);
                if (cancelled) return;
                const all = direct && !list.some(p => p.id === direct.position.id) ? [direct.position, ...list] : list;
                setPositions(all);
                setReferrer(ref || null);
                setPositionId(direct?.position.id || (all.length === 1 ? all[0].id : ''));
            } catch (e) {
                if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Could not load open positions');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [directPositionId, referralCode]);

    // Remember the payload when the person ticks "I'm not a robot"; forget it when it expires.
    useEffect(() => {
        const el = altchaRef.current;
        if (!el) return;
        const onState = (ev: Event) => {
            const detail = (ev as CustomEvent).detail || {};
            verifiedPayload.current = detail.state === 'verified' && detail.payload ? detail.payload : null;
        };
        const onExpired = () => { verifiedPayload.current = null; };
        el.addEventListener('statechange', onState);
        el.addEventListener('expired', onExpired);
        return () => {
            el.removeEventListener('statechange', onState);
            el.removeEventListener('expired', onExpired);
        };
    }, [loading]);

    const position = useMemo(() => positions.find(p => p.id === positionId) || null, [positions, positionId]);

    const toggle = (id: string) => setClaimed(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const onResume = (f: File | null) => {
        setError(null);
        if (f && f.size > MAX_RESUME_MB * 1024 * 1024) {
            setError(`Resume must be smaller than ${MAX_RESUME_MB} MB`);
            return;
        }
        setResume(f);
    };

    /** A fresh, single-use ALTCHA payload (each protected request burns one). */
    const solveAltcha = async (): Promise<string> => {
        const el = altchaRef.current;
        const result = el && typeof el.verify === 'function' ? await el.verify() : null;
        if (!result?.payload) throw new Error('The "I\'m not a robot" check did not complete. Please tick it and try again.');
        return result.payload;
    };

    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        if (!position) return setError('Please choose the position you are applying for');
        if (!resume) return setError('Please upload your resume');
        if (!consent) return setError('Please read the privacy notice and tick the consent box');
        setSubmitting(true);
        try {
            const uploadProof = verifiedPayload.current || await solveAltcha();
            verifiedPayload.current = null;
            const resumePath = await applyApi.uploadResume(resume, uploadProof);
            const submitProof = await solveAltcha();
            verifiedPayload.current = null;
            await applyApi.submit({
                positionId: position.id,
                name, mobile, email, location, currentRole, resumePath,
                claimedRequirementIds: Array.from(claimed),
                consent: true,
                ...(sourceChannel ? { src: sourceChannel } : {}),
                ...(referralCode ? { ref: referralCode } : {}),
                altcha: submitProof,
                homepage,
            });
            setDone(true);
        } catch (err) {
            verifiedPayload.current = null;
            altchaRef.current?.reset?.();
            setError(err instanceof Error ? err.message : 'Could not submit your application. Please try again.');
        } finally {
            setSubmitting(false);
        }
    };

    if (done) {
        return (
            <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 sm:px-6">
                <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 text-center">
                    <CheckCircle2 className="h-14 w-14 text-emerald-600 mx-auto mb-4" />
                    <h1 className="text-xl sm:text-2xl font-bold text-slate-900 mb-2">Application submitted</h1>
                    <p className="text-slate-600">
                        Thank you for applying{position ? ` for ${position.title}` : ''}. Our HR team will review your
                        application and call you. A confirmation has been sent to your email.
                    </p>
                    {referrer && (
                        <p className="mt-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-100 rounded-xl px-4 py-2">
                            Your application is linked to <strong>{referrer.name || referrer.firstName}</strong>'s referral.
                        </p>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50">
            <header className="bg-white border-b border-slate-200 h-16 sm:h-20 flex items-center justify-center px-4">
                <Logo className="h-7 sm:h-8" />
            </header>

            <main className="max-w-2xl mx-auto px-4 sm:px-5 py-6 sm:py-8 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
                {/* Welcome banner */}
                <section className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-700 via-emerald-800 to-emerald-950 text-white p-5 sm:p-7 mb-4 sm:mb-6 shadow-lg">
                    <div aria-hidden="true" className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
                    <div aria-hidden="true" className="absolute -right-4 bottom-[-3rem] h-28 w-28 rounded-full bg-amber-300/20" />
                    <p className="relative flex items-center gap-2 text-[11px] sm:text-xs font-bold uppercase tracking-[0.2em] text-amber-200">
                        <Sparkles className="h-4 w-4" /> We're hiring
                    </p>
                    <h1 className="relative mt-2 text-2xl sm:text-3xl font-extrabold leading-tight">Welcome to Paradigm</h1>
                    <p className="relative mt-2 text-sm sm:text-base text-emerald-50/90 max-w-lg">
                        {referrer
                            ? <><strong className="text-white">{referrer.name || referrer.firstName}</strong> has invited you to build your career with us. Apply below in under two minutes. No login needed.</>
                            : <>Looking for a job? Build your career with Paradigm Integrated Facility Services. Apply below in under two minutes. No login needed.</>}
                    </p>
                    {referrer && (
                        <div className="relative mt-4 inline-flex items-center gap-3 rounded-xl bg-white/10 border border-white/20 px-3 py-2 backdrop-blur-sm">
                            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-amber-300 text-emerald-950 font-extrabold">
                                {(referrer.name || referrer.firstName).charAt(0).toUpperCase()}
                            </span>
                            <span className="text-sm leading-tight">
                                <span className="block text-[11px] uppercase tracking-wider text-emerald-100/80">Employee referral</span>
                                <strong>{referrer.name || referrer.firstName}</strong>
                                {referrer.designation && <span className="text-emerald-100/90"> · {referrer.designation}</span>}
                            </span>
                        </div>
                    )}
                </section>

                {loading ? (
                    <div className="flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading open positions…</div>
                ) : loadError ? (
                    <div className="p-4 rounded-xl bg-red-50 text-red-700 text-sm">{loadError}</div>
                ) : positions.length === 0 ? (
                    <div className="p-6 rounded-xl bg-white border border-slate-200 text-slate-600">There are no open positions right now. Please check back later.</div>
                ) : (
                    <form onSubmit={onSubmit} className="space-y-4 sm:space-y-6">
                        <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4">
                            <div>
                                <label className={labelCls} htmlFor="position">Position</label>
                                <select id="position" className={inputCls} value={positionId} onChange={e => { setPositionId(e.target.value); setClaimed(new Set()); }} required>
                                    <option value="">Select a position</option>
                                    {positions.map(p => <option key={p.id} value={p.id}>{p.title}{p.location ? ` – ${p.location}` : ''}</option>)}
                                </select>
                            </div>
                            {position && (
                                <div className="text-sm text-slate-600 space-y-1 break-words">
                                    <p className="flex items-center gap-2 font-semibold text-slate-800"><Briefcase className="h-4 w-4 shrink-0" />{position.title}</p>
                                    {position.location && <p className="flex items-center gap-2"><MapPin className="h-4 w-4 shrink-0" />{position.location}</p>}
                                    {position.description && <p className="whitespace-pre-line pt-1">{position.description}</p>}
                                </div>
                            )}
                        </section>

                        <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="sm:col-span-2">
                                <label className={labelCls} htmlFor="name">Full name</label>
                                <input id="name" className={inputCls} value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} autoComplete="name" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="mobile">Mobile number</label>
                                <input id="mobile" type="tel" className={inputCls} value={mobile} onChange={e => setMobile(e.target.value)} required inputMode="numeric" pattern="(\+?91)?[\s-]?[6-9]\d{4}[\s-]?\d{5}" title="10-digit Indian mobile number" autoComplete="tel" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="email">Email</label>
                                <input id="email" type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)} required maxLength={200} autoComplete="email" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="location">Current city</label>
                                <input id="location" className={inputCls} value={location} onChange={e => setLocation(e.target.value)} maxLength={120} autoComplete="address-level2" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="currentRole">Current / last role</label>
                                <input id="currentRole" className={inputCls} value={currentRole} onChange={e => setCurrentRole(e.target.value)} maxLength={200} />
                            </div>
                            <div className="sm:col-span-2">
                                <label className={labelCls} htmlFor="resume">Resume (PDF or Word, max {MAX_RESUME_MB} MB)</label>
                                <label htmlFor="resume" className="flex items-center gap-3 h-12 px-4 border border-dashed border-slate-300 rounded-xl cursor-pointer hover:border-emerald-600 text-sm text-slate-600 min-w-0">
                                    <FileUp className="h-4 w-4 shrink-0" />
                                    <span className="truncate">{resume ? resume.name : 'Choose file'}</span>
                                </label>
                                <input id="resume" type="file" accept={RESUME_ACCEPT} className="sr-only" onChange={e => onResume(e.target.files?.[0] || null)} />
                            </div>
                            {/* Honeypot: hidden from people and screen readers; bots that fill it are dropped. */}
                            <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
                                <label htmlFor="homepage">Leave this field empty</label>
                                <input id="homepage" name="homepage" type="text" tabIndex={-1} autoComplete="off" value={homepage} onChange={e => setHomepage(e.target.value)} />
                            </div>
                        </section>

                        {position && position.requirements.length > 0 && (
                            <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
                                <h2 className="text-sm font-bold text-slate-900">Which of these do you meet?</h2>
                                <p className="text-xs text-slate-500 mb-3">Tick only what is true. HR will verify these against your resume and on the call.</p>
                                <ul className="space-y-2">
                                    {position.requirements.map(r => (
                                        <li key={r.id}>
                                            <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                                                <input type="checkbox" className="mt-0.5 h-5 w-5 sm:h-4 sm:w-4 shrink-0 accent-emerald-700" checked={claimed.has(r.id)} onChange={() => toggle(r.id)} />
                                                <span className="text-sm text-slate-800 break-words">
                                                    {r.label}
                                                    {r.mandatory && <span className="ml-2 text-[11px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded whitespace-nowrap">Required</span>}
                                                </span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}

                        {referrer && (
                            <section className="bg-white rounded-2xl border border-slate-200 border-l-4 border-l-emerald-600 p-4 sm:p-5" aria-labelledby="referral-heading">
                                <h2 id="referral-heading" className="flex items-center gap-2 text-sm font-bold text-slate-900">
                                    <UserCheck className="h-4 w-4 text-emerald-700" /> Referral details
                                </h2>
                                <p className="text-xs text-slate-500 mt-0.5 mb-3 flex items-center gap-1.5">
                                    <Lock className="h-3 w-3" /> Filled in from your referral link and attached to your application automatically.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className={labelCls} htmlFor="referrerName">Referred by</label>
                                        <input id="referrerName" className={`${inputCls} cursor-not-allowed`} value={referrer.name || referrer.firstName} readOnly />
                                    </div>
                                    <div>
                                        <label className={labelCls} htmlFor="referrerDesignation">Designation</label>
                                        <input id="referrerDesignation" className={`${inputCls} cursor-not-allowed`} value={referrer.designation || 'Paradigm employee'} readOnly />
                                    </div>
                                </div>
                            </section>
                        )}

                        {/* Privacy notice (DPDP Act, 2023). Its wording is versioned server-side as APPLY_CONSENT_VERSION. */}
                        <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 text-xs sm:text-[13px] leading-relaxed text-slate-600 space-y-2" aria-labelledby="privacy-heading">
                            <h2 id="privacy-heading" className="flex items-center gap-2 text-sm font-bold text-slate-900">
                                <ShieldCheck className="h-4 w-4 text-emerald-700" /> How we use your information
                            </h2>
                            <p><strong>What we collect:</strong> your name, mobile number, email, city, current role, your resume and your answers to the requirements above.</p>
                            <p><strong>Why:</strong> only to evaluate your application for this and similar openings, and to contact you about it.</p>
                            <p><strong>How long:</strong> if you are not selected, your details and resume are deleted 180 days after you apply.</p>
                            <p>
                                <strong>Your rights:</strong> to see, correct or delete your data, or to withdraw your consent, reply to the
                                confirmation email we send you or write to our HR team.{' '}
                                <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-emerald-700 underline">Privacy Policy</a>
                            </p>
                        </section>

                        <label className="flex items-start gap-3 text-sm text-slate-700">
                            <input type="checkbox" className="mt-0.5 h-5 w-5 sm:h-4 sm:w-4 shrink-0 accent-emerald-700" checked={consent} onChange={e => setConsent(e.target.checked)} />
                            <span>I confirm these details are true, I have read the notice above, and I agree that Paradigm may use them to process my application and contact me about it.</span>
                        </label>

                        <div className="flex justify-center sm:justify-start">
                            <altcha-widget
                                ref={altchaRef as any}
                                challenge={ALTCHA_CHALLENGE_URL}
                                configuration={JSON.stringify({ hideFooter: true })}
                            />
                        </div>

                        {error && (
                            <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 text-red-700 text-sm" role="alert">
                                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />{error}
                            </div>
                        )}

                        <button type="submit" disabled={submitting} className="w-full h-12 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800 disabled:opacity-60 flex items-center justify-center gap-2">
                            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                            {submitting ? 'Submitting…' : 'Submit application'}
                        </button>
                    </form>
                )}
            </main>
        </div>
    );
};

export default JobApply;
