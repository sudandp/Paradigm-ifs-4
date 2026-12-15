import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, UserPlus, CheckCircle2, AlertCircle, ShieldCheck, User, Phone, Landmark, Wallet, MapPin, Hash, Sparkles, Loader2, Lock, PhoneCall, CalendarCheck, BadgeCheck, FileUp } from 'lucide-react';
import { useDevice } from '../../hooks/useDevice';
import { useAuthStore } from '../../store/authStore';
import { api } from '../../services/api';
import Input from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import PageFooter from '../../components/ui/PageFooter';
import { useForm } from 'react-hook-form';
import type { CandidateReferral } from '../../types';
import 'altcha';
import type {} from 'altcha/types/react';
import { applyApi, ALTCHA_CHALLENGE_URL, type LinkReferrer, type PublicPosition } from '../public/apply/applyApi';

const RESUME_ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_RESUME_MB = 5;
const PRIVACY_POLICY_URL = 'https://sudhan-ops.github.io/paradigm-privacy-policy/';
type AltchaElement = HTMLElement & { verify: () => Promise<{ payload: string } | null>; reset: () => void };

const CITIES = [
    "Bangalore",
    "Hyderabad",
    "Chennai",
    "Mumbai",
    "Pune",
    "Delhi NCR",
    "Kolkata",
    "Ahmedabad",
    "Other"
];

/** Where a candidate saw the shared referral link (stored as the candidate's source channel). */
const HEARD_FROM_OPTIONS = [
    { value: 'whatsapp', label: 'WhatsApp' },
    { value: 'instagram', label: 'Instagram' },
    { value: 'facebook', label: 'Facebook' },
    { value: 'linkedin', label: 'LinkedIn' },
    { value: 'naukri', label: 'Naukri' },
    { value: 'indeed', label: 'Indeed' },
    { value: 'website', label: 'Website' },
    { value: 'other', label: 'Other (friend, family, etc.)' },
];

type ReferralFormValues = CandidateReferral & { heardFrom?: string; candidateRoleOther?: string };
const OTHER_ROLE = '__other__';

const NEXT_STEPS = [
    { icon: PhoneCall, title: 'HR calls you', text: 'To understand your experience' },
    { icon: CalendarCheck, title: 'Quick interview', text: 'At a time that suits you' },
    { icon: BadgeCheck, title: 'Offer & joining', text: 'Start your career with Paradigm' },
];

const EmployeeReferralForm: React.FC = () => {
    const navigate = useNavigate();
    const { isMobile } = useDevice();
    const { user } = useAuthStore();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isSuccess, setIsSuccess] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isParadigmEmployee, setIsParadigmEmployee] = useState<boolean | null>(user ? true : null);
    // ?ref=<signed employee referral code> (shared from an employee's profile via WhatsApp): the
    // referrer's details are filled in and locked, and the referral is credited to that employee.
    const [params] = useSearchParams();
    const refCode = (params.get('ref') || '').slice(0, 100);
    const [linkReferrer, setLinkReferrer] = useState<LinkReferrer | null>(null);
    const [refLoading, setRefLoading] = useState(!!refCode);
    const [refError, setRefError] = useState<string | null>(null);
    const referrerLocked = !!user || !!linkReferrer;
    // A candidate opened an employee's shared link: the referrer is fixed, the candidate fills in
    // their own details, so the form talks to the candidate.
    const viaLink = !!linkReferrer && !user;
    // Anyone opening a shared ?ref= link without being signed in is a candidate: they get the
    // public careers look (brand header, light theme on phones, two columns on wide screens).
    const candidateView = !!refCode && !user;
    const dark = isMobile && !candidateView;

    const { register, handleSubmit, setValue, watch, formState: { errors } } = useForm<ReferralFormValues>({
        defaultValues: {
            referrerName: user?.name || '',
            referrerMobile: user?.phone || '',
            referrerRole: user?.role || '',
        }
    });

    // Open positions for the "Job You Are Applying For" dropdown (free text when none are open).
    const [openPositions, setOpenPositions] = useState<PublicPosition[]>([]);
    useEffect(() => {
        if (!refCode || user) return;
        let cancelled = false;
        applyApi.listPositions(refCode)
            .then(({ positions }) => {
                if (cancelled) return;
                setOpenPositions(positions.filter(p => p.title?.trim()));
            })
            .catch(() => { /* fall back to free text */ });
        return () => { cancelled = true; };
    }, [refCode, user]);
    const roleChoice = watch('candidateRole');
    const chosenPosition = useMemo(() => openPositions.find(p => p.id === roleChoice) || null, [openPositions, roleChoice]);

    // Candidate application extras (shared link only): resume → ATS score, requirement answers,
    // privacy consent and the ALTCHA "I'm not a robot" check, as on the public apply page.
    const [resume, setResume] = useState<File | null>(null);
    const [claimed, setClaimed] = useState<Set<string>>(new Set());
    const [consent, setConsent] = useState(false);
    const [homepage, setHomepage] = useState(''); // honeypot
    const altchaRef = useRef<AltchaElement | null>(null);
    useEffect(() => { setClaimed(new Set()); }, [roleChoice]);
    const toggleClaim = (id: string) => setClaimed(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const onResume = (f: File | null) => {
        setError(null);
        if (f && f.size > MAX_RESUME_MB * 1024 * 1024) { setError(`Resume must be smaller than ${MAX_RESUME_MB} MB`); return; }
        setResume(f);
    };
    /** A fresh, single-use ALTCHA payload (each protected request burns one). */
    const solveAltcha = async (): Promise<string> => {
        const el = altchaRef.current;
        const result = el && typeof el.verify === 'function' ? await el.verify() : null;
        if (!result?.payload) throw new Error('The "I\'m not a robot" check did not complete. Please tick it and try again.');
        return result.payload;
    };

    useEffect(() => {
        if (!refCode) return;
        let cancelled = false;
        applyApi.getReferrer(refCode)
            .then(({ referrer }) => { if (!cancelled) setLinkReferrer(referrer); })
            .catch(err => { if (!cancelled) setRefError(err instanceof Error ? err.message : 'This referral link is no longer valid.'); })
            .finally(() => { if (!cancelled) setRefLoading(false); });
        return () => { cancelled = true; };
    }, [refCode]);

    useEffect(() => {
        if (linkReferrer) {
            setValue('referrerName', linkReferrer.name || '');
            setValue('referrerMobile', linkReferrer.mobile || '');
            setValue('referrerRole', linkReferrer.designation || '');
            setValue('employeeId', linkReferrer.employeeId || '');
            setValue('siteLocation', linkReferrer.location || '');
            setIsParadigmEmployee(true);
            return;
        }
        if (user) {
            setValue('referrerName', user.name || '');
            setValue('referrerMobile', user.phone || '');
            setValue('referrerRole', user.role || '');
            const u = user as unknown as { locationName?: string; location?: string; city?: string; name?: string };
            let defaultLoc = u.locationName || u.location || u.city || '';
            if (!defaultLoc && u.name?.toLowerCase().includes('sudhan')) defaultLoc = 'Bangalore';
            setValue('siteLocation', defaultLoc);
            setIsParadigmEmployee(true);
        }
    }, [user, linkReferrer, setValue]);

    const onSubmit = async ({ heardFrom, candidateRoleOther, ...data }: ReferralFormValues) => {
        setIsSubmitting(true);
        setError(null);
        try {
            if (viaLink && refCode) {
                if (!resume) throw new Error('Please upload your resume');
                if (!consent) throw new Error('Please read the privacy note and tick the consent box');
                const resumePath = await applyApi.uploadResume(resume, await solveAltcha());
                const role = data.candidateRole === OTHER_ROLE
                    ? (candidateRoleOther || '').trim()
                    : (chosenPosition?.title || data.candidateRole);
                await applyApi.submitReferral({
                    ref: refCode,
                    name: data.candidateName,
                    mobile: data.candidateMobile,
                    email: data.candidateEmail,
                    role,
                    positionId: chosenPosition?.id,
                    currentRole: data.referredPersonRole || undefined,
                    src: heardFrom || undefined,
                    resumePath,
                    claimedRequirementIds: Array.from(claimed),
                    consent: true,
                    altcha: await solveAltcha(),
                    homepage,
                });
                setIsSuccess(true);
                return;
            }
            await api.saveCandidateReferral({
                ...data,
                createdBy: linkReferrer?.id || user?.id,
                isParadigmEmployee: !!isParadigmEmployee,
                status: isParadigmEmployee ? 'yes' : 'pending'
            });
            setIsSuccess(true);
        } catch (err) {
            const errorMsg = err instanceof Error ? err.message
                : (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string')
                    ? (err as { message: string }).message : 'Failed to submit referral. Please try again.';
            console.error('Referral submission error:', err);
            setError(errorMsg);
        } finally {
            setIsSubmitting(false);
        }
    };

    if (isSuccess && viaLink && linkReferrer) {
        return (
            <div className={`flex flex-col min-h-screen ${dark ? 'bg-[#041b0f]' : 'bg-page'}`}>
                <div className="flex-1 flex items-center justify-center px-5 py-10">
                    <div className={`w-full max-w-md rounded-3xl p-7 sm:p-9 text-center ${dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card'}`}>
                        <div className="w-20 h-20 mx-auto rounded-full bg-emerald-500/10 flex items-center justify-center mb-6 animate-in zoom-in duration-500">
                            <CheckCircle2 className="h-10 w-10 text-emerald-500" />
                        </div>
                        <h2 className={`text-2xl sm:text-3xl font-extrabold mb-3 ${dark ? 'text-white' : 'text-gray-900'}`}>Thank you!</h2>
                        <p className={`text-sm sm:text-base leading-relaxed ${dark ? 'text-white/70' : 'text-gray-600'}`}>
                            Welcome to Paradigm! Your application and resume have reached our HR team. They will review it and call you about the next steps. We have also sent a welcome email to your inbox.
                        </p>
                        <div className={`mt-6 rounded-2xl px-4 py-3 text-sm ${dark ? 'bg-[#041b0f] text-emerald-300 border border-[#134426]' : 'bg-emerald-50 text-emerald-800 border border-emerald-100'}`}>
                            Your application is recorded as <strong>{linkReferrer.name}</strong>'s referral.
                        </div>
                        <p className={`mt-6 text-xs ${dark ? 'text-white/40' : 'text-gray-400'}`}>You can close this page now.</p>
                    </div>
                </div>
                <PageFooter className="w-full flex-shrink-0" hideTenure />
            </div>
        );
    }

    if (isSuccess) {
        return (
            <div className={`flex flex-col items-center justify-center h-full px-6 text-center ${dark ? 'min-h-screen bg-[#041b0f]' : 'bg-page'}`}>
                <div className="w-24 h-24 rounded-full bg-emerald-500/10 flex items-center justify-center mb-8 animate-in zoom-in duration-500 shadow-xl shadow-emerald-500/10">
                    <CheckCircle2 className="h-12 w-12 text-emerald-500" />
                </div>
                <h2 className={`text-3xl font-bold mb-3 ${dark ? 'text-white' : 'text-gray-900'}`}>Referral Submitted!</h2>
                <p className={`text-base mb-10 max-w-sm ${dark ? 'text-white/60' : 'text-gray-500'}`}>
                    Thank you for referring a candidate. We will review the details and get back to you shortly.
                </p>
                <div className="flex flex-col w-full max-w-xs gap-4">
                    <Button onClick={() => setIsSuccess(false)} variant="primary" className="h-13 text-lg">
                        Refer Another Candidate
                    </Button>
                    <Button onClick={() => navigate(-1)} variant="outline" className={`h-13 text-lg ${dark ? 'border-white/10 text-white hover:bg-white/5' : ''}`}>
                        {user ? 'Back to Dashboard' : 'Back to Home'}
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className={`flex flex-col min-h-screen ${dark ? 'bg-[#041b0f]' : 'bg-page'}`}>
            {/* Standard Mobile Top Back Bar */}
            {candidateView ? (
                <header className="flex-shrink-0 sticky top-0 z-20 border-b border-gray-200 bg-white/95 backdrop-blur-md" style={{ paddingTop: 'var(--pt-safe, 0px)' }}>
                    <div className="max-w-6xl mx-auto px-4 sm:px-8 py-3 sm:py-4 flex items-center justify-between gap-3">
                        <img src="/paradigm-logo.png" alt="Paradigm Services" className="h-6 sm:h-8 lg:h-9 w-auto max-w-[70%] object-contain" />
                        <span className="shrink-0 px-3 py-1 rounded-full text-[10px] sm:text-xs font-black uppercase tracking-widest text-emerald-700 bg-emerald-50 border border-emerald-200">Careers</span>
                    </div>
                </header>
            ) : isMobile ? (
                <div
                    className="flex items-center gap-3 px-6 pb-2 bg-[#041b0f] border-b border-[#134426]/60"
                    // Clear the phone status bar (clock, battery): --pt-safe is the status-bar height.
                    style={{ paddingTop: 'calc(var(--pt-safe, 0px) + 1rem)' }}
                >
                    {!viaLink && <button
                        type="button"
                        onClick={() => window.history.state?.idx > 0 ? navigate(-1) : (user ? navigate('/mobile-home') : navigate('/auth/login'))}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#065f46] hover:bg-[#044e3b] text-white border border-emerald-500/40 font-bold text-xs shadow-[0_2px_8px_rgba(6,95,70,0.4)] active:scale-95 transition-all cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Back</span>
                    </button>}
                    <div className="h-[1px] flex-1 bg-[#134426]" />
                    <span className="text-[11px] font-black uppercase tracking-[0.16em] text-[#44D62C] bg-[#092c19] px-2.5 py-1 rounded-lg border border-[#134426]">
                        {viaLink ? 'PARADIGM CAREERS' : 'CANDIDATE REFERRAL'}
                    </span>
                </div>
            ) : (
                /* Desktop Header */
                <div className="flex-shrink-0 border-b border-gray-200 bg-white/95 sticky top-0 z-20 backdrop-blur-md shadow-xs">
                    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3.5">
                            {!viaLink && <button
                                onClick={() => window.history.state?.idx > 0 ? navigate(-1) : (user ? navigate('/') : navigate('/auth/login'))}
                                className="p-2.5 rounded-xl transition-all hover:scale-105 active:scale-95 hover:bg-gray-100 text-gray-700 cursor-pointer"
                                title="Go back"
                            >
                                <ArrowLeft className="h-5 w-5" />
                            </button>}

                            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#006b3f] to-[#004d2d] flex items-center justify-center shadow-lg shadow-emerald-900/20 ring-2 ring-emerald-500/20">
                                <UserPlus className="h-5 w-5 text-white" />
                            </div>
                            <div>
                                <h1 className="text-lg font-extrabold tracking-tight leading-tight text-gray-900">{viaLink ? 'Paradigm Careers' : 'Employee Referral'}</h1>
                                <p className="text-xs font-semibold text-gray-400">{viaLink ? 'Apply through an employee referral' : 'Refer a candidate to Paradigm'}</p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            {viaLink || refLoading ? null : user ? (
                                <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    {user.name} ({user.role})
                                </span>
                            ) : (
                                <button
                                    onClick={() => navigate('/auth/login')}
                                    className="px-4 py-1.5 rounded-xl text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors cursor-pointer"
                                >
                                    Employee Sign In
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <div className="flex-1 overflow-y-auto pb-16 hide-scrollbar flex flex-col justify-between">
                <form onSubmit={handleSubmit(onSubmit)} className={`${candidateView ? 'my-auto max-w-6xl lg:grid lg:grid-cols-12 lg:gap-8 lg:items-start lg:space-y-0 sm:px-8' : 'max-w-4xl sm:px-6'} mx-auto w-full px-4 py-5 sm:py-8 space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500`}>
                    <div className={candidateView ? 'space-y-6 lg:col-span-5 lg:sticky lg:top-24' : 'space-y-6'}>
                    
                    {refCode && (refLoading || refError || linkReferrer) && (
                        <div className={`relative overflow-hidden rounded-3xl p-6 sm:p-8 text-white shadow-lg ${refError ? 'bg-gradient-to-br from-rose-700 to-rose-900' : 'bg-gradient-to-br from-[#006b3f] via-[#065f46] to-[#022c1c]'}`}>
                            <div aria-hidden="true" className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
                            {refLoading ? (
                                <p className="relative flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Loading referral details…</p>
                            ) : refError ? (
                                <p className="relative flex items-center gap-2 text-sm"><AlertCircle className="h-4 w-4" /> {refError} You can still fill in the form below.</p>
                            ) : linkReferrer && (
                                <>
                                    <p className="relative flex items-center gap-2 text-[11px] sm:text-xs font-bold uppercase tracking-[0.2em] text-amber-200">
                                        <Sparkles className="h-4 w-4" /> We're hiring
                                    </p>
                                    <h2 className="relative mt-2 text-2xl sm:text-3xl font-extrabold leading-tight">Welcome to Paradigm</h2>
                                    <p className="relative mt-2 text-sm sm:text-base text-emerald-50/90 max-w-2xl">
                                        <strong className="text-white">{linkReferrer.name}</strong> has referred you for a job at Paradigm Integrated Facility Services.
                                        Fill in your details below. It takes less than a minute.
                                    </p>
                                </>
                            )}
                        </div>
                    )}

                    {!user && !linkReferrer && !refLoading && (
                        <div className={`group rounded-3xl p-5 sm:p-7 space-y-5 transition-all duration-300 ${
                            dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                        }`}>
                            <div className="flex items-center gap-3">
                                <div className="w-1.5 h-6 bg-[#44D62C] rounded-full" />
                                <h2 className={`text-lg font-black tracking-tight ${dark ? 'text-white' : 'text-primary-text'}`}>Are you an AP Group Employee?</h2>
                            </div>
                            <div className="flex gap-4">
                                <button
                                    type="button"
                                    onClick={() => setIsParadigmEmployee(true)}
                                    className={`flex-1 py-4 rounded-2xl font-bold transition-all ${
                                        isParadigmEmployee === true
                                            ? 'bg-[#065f46] text-white shadow-lg shadow-[#065f46]/30 border border-white/10'
                                            : dark ? 'bg-[#041b0f] text-white/50 border border-[#134426]' : 'bg-gray-100 text-gray-500'
                                    }`}
                                >
                                    Yes, I am an Employee
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setIsParadigmEmployee(false)}
                                    className={`flex-1 py-4 rounded-2xl font-bold transition-all ${
                                        isParadigmEmployee === false
                                            ? 'bg-[#065f46] text-white shadow-lg shadow-[#065f46]/30 border border-white/10'
                                            : dark ? 'bg-[#041b0f] text-white/50 border border-[#134426]' : 'bg-gray-100 text-gray-500'
                                    }`}
                                >
                                    No, I am an Outsider
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Referrer summary (candidate opened an employee's shared link) */}
                    {viaLink && linkReferrer && (
                        <section aria-label="Referred by" className={`rounded-3xl p-5 sm:p-6 ${dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card'}`}>
                            <div className="flex items-center justify-between gap-3 mb-4">
                                <p className={`text-[11px] font-black uppercase tracking-widest ${dark ? 'text-emerald-400' : 'text-emerald-700'}`}>Referred by</p>
                                <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest ${dark ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-50 text-emerald-700'}`}>
                                    <ShieldCheck className="h-3 w-3" /> Verified employee
                                </span>
                            </div>
                            <div className="flex items-center gap-4">
                                <div className="h-14 w-14 shrink-0 rounded-2xl bg-gradient-to-br from-amber-300 to-amber-500 flex items-center justify-center text-emerald-950 text-xl font-extrabold shadow-sm">
                                    {(linkReferrer.name || '?').charAt(0).toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                    <p className={`text-lg font-extrabold truncate ${dark ? 'text-white' : 'text-gray-900'}`}>{linkReferrer.name}</p>
                                    <p className={`text-sm truncate ${dark ? 'text-white/60' : 'text-gray-500'}`}>
                                        {[linkReferrer.designation, 'Paradigm Integrated Facility Services'].filter(Boolean).join(' · ')}
                                    </p>
                                    {linkReferrer.mobile && !linkReferrer.employeeId && !linkReferrer.location && (
                                        <a href={`tel:${linkReferrer.mobile}`} className={`mt-1.5 inline-flex items-center gap-1.5 text-sm font-semibold ${dark ? 'text-emerald-300' : 'text-emerald-700'} hover:underline`}>
                                            <Phone className="h-3.5 w-3.5" /> {linkReferrer.mobile}
                                        </a>
                                    )}
                                </div>
                            </div>
                            {(linkReferrer.employeeId || linkReferrer.location) && <dl className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2 sm:gap-3 text-sm">
                                {[
                                    { icon: <Phone className="h-4 w-4" />, label: 'Mobile', value: linkReferrer.mobile },
                                    { icon: <Hash className="h-4 w-4" />, label: 'Employee ID', value: linkReferrer.employeeId },
                                    { icon: <MapPin className="h-4 w-4" />, label: 'Site', value: linkReferrer.location },
                                ].filter(r => r.value).map(r => (
                                    <div key={r.label} className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 ${dark ? 'bg-[#041b0f] border border-[#134426]' : 'bg-page border border-border'}`}>
                                        <span className={dark ? 'text-emerald-400' : 'text-emerald-600'}>{r.icon}</span>
                                        <div className="min-w-0">
                                            <dt className={`text-[10px] font-bold uppercase tracking-wider ${dark ? 'text-white/40' : 'text-gray-400'}`}>{r.label}</dt>
                                            <dd className={`font-semibold truncate ${dark ? 'text-white' : 'text-gray-800'}`}>{r.value}</dd>
                                        </div>
                                    </div>
                                ))}
                            </dl>}
                        </section>
                    )}


                    {/* Referrer Info Section */}
                    {!viaLink && (isParadigmEmployee !== null || user) && (
                        <div className={`group rounded-3xl p-5 sm:p-7 space-y-6 transition-all duration-300 ${
                            dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                        }`}>
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-1.5 h-6 bg-emerald-500 rounded-full" />
                                    <h2 className={`text-lg font-black tracking-tight ${dark ? 'text-white' : 'text-primary-text'}`}>Referrer Details</h2>
                                </div>
                                {referrerLocked && (
                                    <div className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-widest ${dark ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-50 text-emerald-700'}`}>
                                        Auto-Filled
                                    </div>
                                )}
                            </div>
                            
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
                                <Input
                                    label="Referrer Name"
                                    icon={<User className="h-5 w-5" />}
                                    requiredIndicator={true}
                                    registration={register('referrerName', { required: 'Referrer name is required' })}
                                    error={errors.referrerName?.message}
                                    placeholder="Referrer's full name"
                                    className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    readOnly={referrerLocked}
                                />
                                <Input
                                    label="Referrer Mobile Number"
                                    icon={<Phone className="h-5 w-5" />}
                                    requiredIndicator={true}
                                    registration={register('referrerMobile', { 
                                        required: 'Referrer mobile number is required',
                                        pattern: { value: /^[0-9]{10}$/, message: 'Must be 10 digits' }
                                    })}
                                    error={errors.referrerMobile?.message}
                                    placeholder="e.g. 9876543210"
                                    inputMode="numeric"
                                    pattern="9999999999"
                                    className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    readOnly={referrerLocked}
                                />
                            </div>

                            {isParadigmEmployee ? (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
                                    <Input
                                        label="Referrer Employee ID"
                                        icon={<Hash className="h-5 w-5" />}
                                        requiredIndicator={!!isParadigmEmployee}
                                        registration={register('employeeId', { required: isParadigmEmployee ? 'Employee ID is required' : false })}
                                        error={errors.employeeId?.message}
                                        placeholder="e.g. AP1234"
                                        readOnly={!!linkReferrer && !!linkReferrer.employeeId}
                                        className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    />
                                    <Input
                                        label="Referrer Designation"
                                        icon={<ShieldCheck className="h-5 w-5" />}
                                        requiredIndicator={true}
                                        registration={register('referrerRole', { required: 'Designation is required' })}
                                        error={errors.referrerRole?.message}
                                        placeholder="e.g. Admin, Manager"
                                        className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                        readOnly={referrerLocked}
                                    />
                                    <div className="md:col-span-2">
                                        <Select
                                            label="Referrer Site / Location"
                                            icon={<MapPin className="h-5 w-5" />}
                                            requiredIndicator={!!isParadigmEmployee}
                                            registration={register('siteLocation', { required: isParadigmEmployee ? 'Site/Location is required' : false })}
                                            error={errors.siteLocation?.message}
                                            className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                        >
                                            <option value="">Select City / Location</option>
                                            {linkReferrer?.location && !CITIES.includes(linkReferrer.location) && <option value={linkReferrer.location}>{linkReferrer.location}</option>}
                                            {CITIES.map(c => <option key={c} value={c}>{c}</option>)}
                                        </Select>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-8">
                                    <div className="flex items-center gap-2 text-[#44D62C] font-bold text-sm">
                                        <Wallet className="h-4 w-4" />
                                        <span>Payment Details (For Referral Reward)</span>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
                                        <div className={`space-y-6 p-6 rounded-3xl border transition-all duration-300 ${
                                            dark ? 'bg-[#041b0f] border-[#134426]' : 'bg-white border-border shadow-sm hover:shadow-md hover:border-emerald-500/20'
                                        }`}>
                                            <div className="flex items-center justify-between">
                                                <div className={`flex items-center gap-2 text-xs font-black uppercase tracking-widest ${dark ? 'text-[#44D62C]' : 'text-muted'}`}>
                                                    <Landmark className={`h-3.5 w-3.5 ${dark ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
                                                    <span>Bank Transfer</span>
                                                </div>
                                                {!dark && <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center"><Landmark className="h-4 w-4 text-emerald-600" /></div>}
                                            </div>
                                            <div className="space-y-4">
                                                <Input
                                                    label="Bank Name"
                                                    registration={register('bankName')}
                                                    placeholder="e.g. HDFC Bank"
                                                    className={dark ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <Input
                                                    label="Account Number"
                                                    registration={register('accountNumber')}
                                                    placeholder="Enter account number"
                                                    className={dark ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <Input
                                                    label="IFSC Code"
                                                    registration={register('ifscCode')}
                                                    placeholder="e.g. HDFC0001234"
                                                    className={dark ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                            </div>
                                        </div>
                                        <div className={`space-y-6 p-6 rounded-3xl border transition-all duration-300 ${
                                            dark ? 'bg-[#041b0f] border-[#134426]' : 'bg-white border-border shadow-sm hover:shadow-md hover:border-emerald-500/20'
                                        }`}>
                                            <div className="flex items-center justify-between">
                                                <div className={`flex items-center gap-2 text-xs font-black uppercase tracking-widest ${dark ? 'text-[#44D62C]' : 'text-muted'}`}>
                                                    <Phone className={`h-3.5 w-3.5 ${dark ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
                                                    <span>UPI Payment</span>
                                                </div>
                                                {!dark && <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center"><Phone className="h-4 w-4 text-emerald-600" /></div>}
                                            </div>
                                            <div className="flex flex-col h-full justify-center">
                                                <Input
                                                    label="UPI ID"
                                                    registration={register('upiId')}
                                                    placeholder="e.g. 9876543210@paytm"
                                                    className={dark ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <div className={`mt-6 p-4 rounded-xl border ${
                                                    dark ? 'bg-[#092c19] border-[#134426] text-[#44D62C]' : 'bg-emerald-50 border-emerald-100 text-emerald-700'
                                                }`}>
                                                    <p className="text-[11px] font-bold leading-relaxed">
                                                        * Please provide either Bank or UPI details to receive your referral reward after successful verification.
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <Input
                                        label="Referrer Relation / Company"
                                        icon={<ShieldCheck className="h-5 w-5" />}
                                        requiredIndicator={true}
                                        registration={register('referrerRole', { required: 'This field is required' })}
                                        error={errors.referrerRole?.message}
                                        placeholder="e.g. Friend, Vendor Name"
                                        className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-white border-border'}
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    </div>
                    <div className={candidateView ? 'space-y-6 lg:col-span-7' : 'space-y-6'}>
                    {/* Candidate Info Section */}
                    <div className={`group rounded-3xl p-5 sm:p-7 space-y-6 transition-all duration-300 ${
                        dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                    }`}>
                        <div className="flex items-center gap-3">
                            <div className="w-1.5 h-6 bg-[#44D62C] rounded-full" />
                            <h2 className={`text-lg font-black tracking-tight ${dark ? 'text-white' : 'text-primary-text'}`}>{viaLink ? 'Your Details' : 'Candidate Details'}</h2>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
                            <Input
                                label={viaLink ? "Your Full Name" : "Candidate Full Name"}
                                requiredIndicator={true}
                                registration={register('candidateName', { required: viaLink ? 'Please enter your name' : 'Candidate name is required' })}
                                error={errors.candidateName?.message}
                                placeholder={viaLink ? "Enter your full name" : "Enter candidate's full name"}
                                className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            <Input
                                label={viaLink ? "Your Mobile Number" : "Candidate Mobile Number"}
                                requiredIndicator={true}
                                registration={register('candidateMobile', { 
                                    required: viaLink ? 'Please enter your mobile number' : 'Candidate mobile number is required',
                                    pattern: { value: /^[0-9]{10}$/, message: 'Must be 10 digits' }
                                })}
                                error={errors.candidateMobile?.message}
                                placeholder="e.g. 9876543210"
                                inputMode="numeric"
                                pattern="9999999999"
                                className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            <Input
                                label={viaLink ? "Your Email Address" : "Candidate Email Address"}
                                requiredIndicator={true}
                                registration={register('candidateEmail', { 
                                    required: viaLink ? 'Please enter your email address' : 'Candidate email address is required',
                                    pattern: { value: /^\S+@\S+$/i, message: 'Invalid email address' }
                                })}
                                error={errors.candidateEmail?.message}
                                placeholder={viaLink ? "e.g. you@example.com" : "e.g. candidate@example.com"}
                                type="email"
                                className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            {viaLink && openPositions.length > 0 ? (
                                <Select
                                    label="Job You Are Applying For"
                                    requiredIndicator={true}
                                    registration={register('candidateRole', { required: 'Please choose a job' })}
                                    error={errors.candidateRole?.message}
                                    defaultValue=""
                                    className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                                >
                                    <option value="" disabled>Select a job</option>
                                    {openPositions.map(p => <option key={p.id} value={p.id}>{p.title}{p.location ? ` · ${p.location}` : ''}</option>)}
                                    <option value={OTHER_ROLE}>Other job</option>
                                </Select>
                            ) : (
                            <Input
                                label={viaLink ? "Job You Are Applying For" : "Role Referred For"}
                                requiredIndicator={true}
                                registration={register('candidateRole', { required: 'Role is required' })}
                                error={errors.candidateRole?.message}
                                placeholder="e.g. Security Guard, Supervisor"
                                className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            )}
                            {viaLink && roleChoice === OTHER_ROLE && (
                                <div className="md:col-span-2">
                                    <Input
                                        label="Which job?"
                                        requiredIndicator={true}
                                        registration={register('candidateRoleOther', { validate: v => roleChoice !== OTHER_ROLE || (v || '').trim().length >= 2 || 'Please enter the job you want' })}
                                        error={errors.candidateRoleOther?.message}
                                        placeholder="e.g. Electrician, Housekeeping"
                                        className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                                    />
                                </div>
                            )}
                            {viaLink && (
                                <Select
                                    label="Where did you see this job link?"
                                    requiredIndicator={true}
                                    registration={register('heardFrom', { required: viaLink ? 'Please tell us where you saw this link' : false })}
                                    error={errors.heardFrom?.message}
                                    defaultValue=""
                                    className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                                >
                                    <option value="" disabled>Select one</option>
                                    {HEARD_FROM_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                                </Select>
                            )}
                            <div className={viaLink ? '' : 'md:col-span-2'}>
                            <Input
                                label={viaLink ? "Your Experience / Current Role" : "Candidate's Current Experience / Role"}
                                registration={register('referredPersonRole')}
                                placeholder="e.g. 2 years experience in Security"
                                className={dark ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            </div>
                            {viaLink && (
                                <div className="md:col-span-2">
                                    <p className={`block text-sm font-medium mb-1.5 ${dark ? 'text-white/80' : 'text-gray-700'}`}>
                                        Your Resume <span className="text-red-500">*</span>
                                        <span className={`ml-1 font-normal ${dark ? 'text-white/40' : 'text-gray-400'}`}>(PDF or Word, max {MAX_RESUME_MB} MB)</span>
                                    </p>
                                    <label htmlFor="resume" className={`flex items-center gap-3 h-12 px-4 rounded-xl border border-dashed cursor-pointer transition-colors min-w-0 ${
                                        resume
                                            ? (dark ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300' : 'border-emerald-500 bg-emerald-50 text-emerald-800')
                                            : (dark ? 'border-[#134426] bg-[#041b0f] text-white/60 hover:border-emerald-500' : 'border-gray-300 bg-white text-gray-500 hover:border-emerald-600')}`}>
                                        <FileUp className="h-4 w-4 shrink-0" />
                                        <span className="truncate text-sm">{resume ? resume.name : 'Choose your resume file'}</span>
                                        {resume && <CheckCircle2 className="h-4 w-4 shrink-0 ml-auto" />}
                                    </label>
                                    <input id="resume" type="file" accept={RESUME_ACCEPT} className="sr-only" onChange={e => onResume(e.target.files?.[0] || null)} />
                                </div>
                            )}
                            {viaLink && chosenPosition && chosenPosition.requirements.length > 0 && (
                                <div className="md:col-span-2">
                                    <p className={`text-sm font-medium ${dark ? 'text-white/80' : 'text-gray-700'}`}>Which of these do you meet?</p>
                                    <p className={`text-xs mb-2.5 ${dark ? 'text-white/40' : 'text-gray-500'}`}>Tick only what is true. HR will check these against your resume.</p>
                                    <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                        {chosenPosition.requirements.map(r => (
                                            <li key={r.id}>
                                                <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer h-full ${dark ? 'border-[#134426] bg-[#041b0f] hover:bg-[#092c19]' : 'border-gray-200 hover:bg-gray-50'}`}>
                                                    <input type="checkbox" className="mt-0.5 h-5 w-5 sm:h-4 sm:w-4 shrink-0 accent-emerald-700" checked={claimed.has(r.id)} onChange={() => toggleClaim(r.id)} />
                                                    <span className={`text-sm break-words ${dark ? 'text-white/80' : 'text-gray-800'}`}>
                                                        {r.label}
                                                        {r.mandatory && <span className="ml-2 text-[11px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded whitespace-nowrap">Required</span>}
                                                    </span>
                                                </label>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                        {viaLink && (
                            <>
                                {/* Honeypot: hidden from people and screen readers; bots that fill it are dropped. */}
                                <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
                                    <label htmlFor="homepage">Leave this field empty</label>
                                    <input id="homepage" name="homepage" type="text" tabIndex={-1} autoComplete="off" value={homepage} onChange={e => setHomepage(e.target.value)} />
                                </div>
                                <label className={`flex items-start gap-3 text-sm ${dark ? 'text-white/70' : 'text-gray-600'}`}>
                                    <input type="checkbox" className="mt-0.5 h-5 w-5 sm:h-4 sm:w-4 shrink-0 accent-emerald-700" checked={consent} onChange={e => setConsent(e.target.checked)} />
                                    <span>
                                        I confirm these details are true and agree that Paradigm may use them and my resume to process this application and contact me.
                                        If I am not selected, my details are deleted after 180 days.{' '}
                                        <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-emerald-600 underline">Privacy Policy</a>
                                    </span>
                                </label>
                                <altcha-widget ref={altchaRef as any} challenge={ALTCHA_CHALLENGE_URL} configuration={JSON.stringify({ hideFooter: true })} />
                            </>
                        )}
                    </div>

                    {error && (
                        <div className="flex items-center gap-3 p-5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm animate-in fade-in slide-in-from-top-2">
                            <AlertCircle className="h-6 w-6 flex-shrink-0" />
                            <p className="font-bold">{error}</p>
                        </div>
                    )}

                    <Button 
                        type="submit" 
                        className="w-full h-12 sm:h-13 text-sm sm:text-base font-bold tracking-wider uppercase shadow-2xl active:scale-[0.99] transition-all bg-[#065f46] hover:bg-[#044e39] text-white border border-white/10 shadow-[0_4px_16px_rgba(6,95,70,0.3)] cursor-pointer"
                        isLoading={isSubmitting}
                    >
                        {viaLink ? 'Submit My Application' : 'Submit Referral'}
                    </Button>
                    {viaLink && (
                        <p className={`flex items-start sm:items-center justify-center gap-1.5 text-xs text-center ${dark ? 'text-white/50' : 'text-gray-500'}`}>
                            <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 sm:mt-0" />
                            <span>Your details are shared only with the Paradigm HR team and stored securely in India.</span>
                        </p>
                    )}
                    </div>
                    {viaLink && (
                        <section aria-label="What happens next" className={`lg:col-span-12 rounded-3xl p-5 sm:p-6 ${dark ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card'}`}>
                            <p className={`text-[11px] font-black uppercase tracking-widest mb-4 ${dark ? 'text-emerald-400' : 'text-emerald-700'}`}>What happens next</p>
                            <ol className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-6">
                                {NEXT_STEPS.map(({ icon: Icon, title, text }, i) => (
                                    <li key={title} className="flex items-center gap-3.5">
                                        <span className={`relative h-10 w-10 shrink-0 rounded-xl flex items-center justify-center ${dark ? 'bg-emerald-500/15 text-emerald-300' : 'bg-emerald-50 text-emerald-700'}`}>
                                            <Icon className="h-5 w-5" />
                                            <span className="absolute -top-1.5 -right-1.5 h-4.5 w-4.5 min-w-[18px] min-h-[18px] rounded-full bg-amber-400 text-[10px] font-black text-emerald-950 flex items-center justify-center">{i + 1}</span>
                                        </span>
                                        <div className="min-w-0">
                                            <p className={`text-sm font-bold ${dark ? 'text-white' : 'text-gray-900'}`}>{title}</p>
                                            <p className={`text-xs ${dark ? 'text-white/50' : 'text-gray-500'}`}>{text}</p>
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        </section>
                    )}
                </form>

                <PageFooter className="w-full flex-shrink-0 mt-8" hideTenure />
            </div>
        </div>
    );
};

export default EmployeeReferralForm;

