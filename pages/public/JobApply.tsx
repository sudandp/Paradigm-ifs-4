import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Briefcase, CheckCircle2, FileUp, Loader2, MapPin, AlertCircle } from 'lucide-react';
import Logo from '../../components/ui/Logo';
import { applyApi, type PublicPosition } from './apply/applyApi';

const RESUME_ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_RESUME_MB = 5;

const inputCls = 'w-full h-11 px-4 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 transition-all';
const labelCls = 'block text-xs font-semibold text-slate-600 mb-1.5';

/** Public job application: pick a position, upload a resume, tick the requirements you meet. */
const JobApply: React.FC = () => {
    const [params] = useSearchParams();
    const directPositionId = params.get('position');

    const [positions, setPositions] = useState<PublicPosition[]>([]);
    const [positionId, setPositionId] = useState<string>('');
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

    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // A direct link (?position=<id>) can open a position that isn't listed publicly.
                const [{ positions: list }, direct] = await Promise.all([
                    applyApi.listPositions(),
                    directPositionId ? applyApi.getPosition(directPositionId).catch(() => null) : Promise.resolve(null),
                ]);
                if (cancelled) return;
                const all = direct && !list.some(p => p.id === direct.position.id) ? [direct.position, ...list] : list;
                setPositions(all);
                setPositionId(direct?.position.id || (all.length === 1 ? all[0].id : ''));
            } catch (e) {
                if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Could not load open positions');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [directPositionId]);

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

    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        if (!position) return setError('Please choose the position you are applying for');
        if (!resume) return setError('Please upload your resume');
        if (!consent) return setError('Please confirm the details are true');
        setSubmitting(true);
        try {
            const resumePath = await applyApi.uploadResume(resume);
            await applyApi.submit({
                positionId: position.id,
                name, mobile, email, location, currentRole, resumePath,
                claimedRequirementIds: Array.from(claimed),
            });
            setDone(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not submit your application. Please try again.');
        } finally {
            setSubmitting(false);
        }
    };

    if (done) {
        return (
            <div className="min-h-screen bg-slate-50 flex items-center justify-center px-6">
                <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-8 text-center">
                    <CheckCircle2 className="h-14 w-14 text-emerald-600 mx-auto mb-4" />
                    <h1 className="text-2xl font-bold text-slate-900 mb-2">Application submitted</h1>
                    <p className="text-slate-600">
                        Thank you for applying{position ? ` for ${position.title}` : ''}. Our HR team will review your
                        application and call you. A confirmation has been sent to your email.
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50">
            <header className="bg-white border-b border-slate-200 h-20 flex items-center justify-center">
                <Logo className="h-8" />
            </header>

            <main className="max-w-2xl mx-auto px-5 py-8">
                <h1 className="text-2xl font-bold text-slate-900">Apply for a job</h1>
                <p className="text-sm text-slate-500 mt-1 mb-6">Fill in your details, upload your resume and tell us which requirements you meet.</p>

                {loading ? (
                    <div className="flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading open positions…</div>
                ) : loadError ? (
                    <div className="p-4 rounded-xl bg-red-50 text-red-700 text-sm">{loadError}</div>
                ) : positions.length === 0 ? (
                    <div className="p-6 rounded-xl bg-white border border-slate-200 text-slate-600">There are no open positions right now. Please check back later.</div>
                ) : (
                    <form onSubmit={onSubmit} className="space-y-6">
                        <section className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                            <div>
                                <label className={labelCls} htmlFor="position">Position</label>
                                <select id="position" className={inputCls} value={positionId} onChange={e => { setPositionId(e.target.value); setClaimed(new Set()); }} required>
                                    <option value="">Select a position</option>
                                    {positions.map(p => <option key={p.id} value={p.id}>{p.title}{p.location ? ` – ${p.location}` : ''}</option>)}
                                </select>
                            </div>
                            {position && (
                                <div className="text-sm text-slate-600 space-y-1">
                                    <p className="flex items-center gap-2 font-semibold text-slate-800"><Briefcase className="h-4 w-4" />{position.title}</p>
                                    {position.location && <p className="flex items-center gap-2"><MapPin className="h-4 w-4" />{position.location}</p>}
                                    {position.description && <p className="whitespace-pre-line pt-1">{position.description}</p>}
                                </div>
                            )}
                        </section>

                        <section className="bg-white rounded-2xl border border-slate-200 p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="sm:col-span-2">
                                <label className={labelCls} htmlFor="name">Full name</label>
                                <input id="name" className={inputCls} value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={120} autoComplete="name" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="mobile">Mobile number</label>
                                <input id="mobile" className={inputCls} value={mobile} onChange={e => setMobile(e.target.value)} required inputMode="numeric" pattern="(\+?91)?[\s-]?[6-9]\d{4}[\s-]?\d{5}" title="10-digit Indian mobile number" autoComplete="tel" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="email">Email</label>
                                <input id="email" type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)} required maxLength={200} autoComplete="email" />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="location">Current city</label>
                                <input id="location" className={inputCls} value={location} onChange={e => setLocation(e.target.value)} maxLength={120} />
                            </div>
                            <div>
                                <label className={labelCls} htmlFor="currentRole">Current / last role</label>
                                <input id="currentRole" className={inputCls} value={currentRole} onChange={e => setCurrentRole(e.target.value)} maxLength={200} />
                            </div>
                            <div className="sm:col-span-2">
                                <label className={labelCls} htmlFor="resume">Resume (PDF or Word, max {MAX_RESUME_MB} MB)</label>
                                <label htmlFor="resume" className="flex items-center gap-3 h-12 px-4 border border-dashed border-slate-300 rounded-xl cursor-pointer hover:border-emerald-600 text-sm text-slate-600">
                                    <FileUp className="h-4 w-4" />
                                    <span className="truncate">{resume ? resume.name : 'Choose file'}</span>
                                </label>
                                <input id="resume" type="file" accept={RESUME_ACCEPT} className="sr-only" onChange={e => onResume(e.target.files?.[0] || null)} />
                            </div>
                        </section>

                        {position && position.requirements.length > 0 && (
                            <section className="bg-white rounded-2xl border border-slate-200 p-5">
                                <h2 className="text-sm font-bold text-slate-900">Which of these do you meet?</h2>
                                <p className="text-xs text-slate-500 mb-3">Tick only what is true. HR will verify these against your resume and on the call.</p>
                                <ul className="space-y-2">
                                    {position.requirements.map(r => (
                                        <li key={r.id}>
                                            <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                                                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-emerald-700" checked={claimed.has(r.id)} onChange={() => toggle(r.id)} />
                                                <span className="text-sm text-slate-800">
                                                    {r.label}
                                                    {r.mandatory && <span className="ml-2 text-[11px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">Required</span>}
                                                </span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}

                        <label className="flex items-start gap-3 text-sm text-slate-700">
                            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-emerald-700" checked={consent} onChange={e => setConsent(e.target.checked)} />
                            I confirm these details are true and agree that Paradigm may contact me about this application.
                        </label>

                        {error && (
                            <div className="flex items-center gap-2 p-3 rounded-xl bg-red-50 text-red-700 text-sm" role="alert">
                                <AlertCircle className="h-4 w-4 shrink-0" />{error}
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
