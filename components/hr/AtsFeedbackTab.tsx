import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
    FileText, Gauge, CheckCircle2, PauseCircle, XCircle, Loader2, Star, CalendarClock, MapPin, Video, Phone, User, Ban, UserX,
} from 'lucide-react';
import {
    hrmApi, type CandidateAts, type FeedbackOutcome, type HrmInterview, type HrmInterviewer, type InterviewMode,
} from '../../services/hrm.api';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import SearchableSelect from '../ui/SearchableSelect';

interface Props {
    candidateId: string;
    refreshTrigger?: number;
    /** Called after anything that may have moved the stage, so the page reloads the candidate. */
    onChanged?: () => void;
}

/** Theme tokens: CandidateDetailPage renders a dark green theme below 768px. */
const useTheme = () => {
    const dark = useMediaQuery('(max-width: 767px)');
    return {
        dark,
        card: dark ? 'bg-[#182a20] border border-[#2a4536] rounded-[24px] p-4' : 'bg-card border border-border rounded-2xl p-5',
        inner: dark ? 'border border-[#2a4536] rounded-2xl p-4' : 'border border-border rounded-2xl p-4',
        title: dark ? 'text-white' : 'text-primary-text',
        text: dark ? 'text-white/90' : 'text-primary-text',
        muted: dark ? 'text-white/50' : 'text-muted',
        border: dark ? 'border-[#2a4536]' : 'border-border',
        hover: dark ? 'hover:bg-white/5' : 'hover:bg-page',
        input: dark
            ? 'bg-[#121f17] border border-[#2a4536] text-white placeholder:text-white/40'
            : 'bg-page border border-border text-primary-text',
        accentText: dark ? 'text-emerald-400' : 'text-accent',
        ghostBtn: dark ? 'border border-[#2a4536] text-white/80 hover:bg-white/5' : 'border border-border text-primary-text hover:bg-page',
    };
};
type Theme = ReturnType<typeof useTheme>;

const OUTCOMES: { value: FeedbackOutcome; label: string; icon: React.ElementType; cls: string; darkCls: string }[] = [
    { value: 'selected', label: 'Selected', icon: CheckCircle2, cls: 'border-emerald-600 bg-emerald-50 text-emerald-800', darkCls: 'border-emerald-400 bg-emerald-500/20 text-emerald-300' },
    { value: 'hold', label: 'Hold', icon: PauseCircle, cls: 'border-amber-500 bg-amber-50 text-amber-800', darkCls: 'border-amber-400 bg-amber-500/20 text-amber-300' },
    { value: 'not_selected', label: 'Not Selected', icon: XCircle, cls: 'border-red-500 bg-red-50 text-red-700', darkCls: 'border-red-400 bg-red-500/20 text-red-300' },
];

const ROUNDS: { round: 1 | 2; title: string; hint: string }[] = [
    { round: 1, title: 'Round 1 · HR call', hint: 'Selected → Screened · Not Selected → Rejected' },
    { round: 2, title: 'Round 2 · Interview', hint: 'Selected → Shortlisted (offer letter draft created) · Not Selected → Rejected' },
];

const MODES: { value: InterviewMode; label: string; icon: React.ElementType }[] = [
    { value: 'in_person', label: 'In person', icon: MapPin },
    { value: 'video', label: 'Video', icon: Video },
    { value: 'phone', label: 'Phone', icon: Phone },
];

const scoreTone = (pct: number, pass: number, missing: number, dark: boolean) =>
    missing > 0 ? (dark ? 'text-red-400' : 'text-red-600')
        : pct >= pass ? (dark ? 'text-emerald-400' : 'text-emerald-700')
            : (dark ? 'text-amber-300' : 'text-amber-700');

const formatIst = (iso: string) =>
    new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
    }) + ' IST';

/** ISO → value for <input type="datetime-local"> in the browser's local time. */
const toLocalInput = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const emailedToast = (emailed: { candidate: boolean; interviewer: boolean }, verb: string) => {
    const who = [emailed.candidate && 'candidate', emailed.interviewer && 'interviewer'].filter(Boolean).join(' and ');
    toast.success(who ? `Interview ${verb} · invite emailed to ${who}` : `Interview ${verb}`);
    if (!emailed.candidate) toast('The candidate was not emailed (no email address or sending failed).', { icon: '⚠️' });
};

// ─── Feedback round ──────────────────────────────────────────────────────────

const FeedbackRound: React.FC<{
    candidateId: string;
    round: 1 | 2;
    title: string;
    hint: string;
    existing?: CandidateAts['feedback'][number];
    locked: string | null;
    onSaved: () => void;
    t: Theme;
    children?: React.ReactNode;
}> = ({ candidateId, round, title, hint, existing, locked, onSaved, t, children }) => {
    const [outcome, setOutcome] = useState<FeedbackOutcome | ''>(existing?.outcome || '');
    const [rating, setRating] = useState<number | null>(existing?.rating ?? null);
    const [notes, setNotes] = useState(existing?.notes || '');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        setOutcome(existing?.outcome || '');
        setRating(existing?.rating ?? null);
        setNotes(existing?.notes || '');
    }, [existing?.outcome, existing?.rating, existing?.notes]);

    const save = async () => {
        if (!outcome) return toast.error('Choose an outcome');
        setSaving(true);
        try {
            const res = await hrmApi.saveFeedback(candidateId, round, { outcome, rating, notes });
            if (res.warning) toast(res.warning, { icon: '⚠️' });
            if (res.emailKind && res.candidateEmailed === false) {
                toast('Saved, but the email to the candidate could not be sent. Please inform them directly.', { icon: '📧' });
            }
            toast.success(res.moved.length ? `Feedback saved · moved to ${res.moved[res.moved.length - 1]}` : 'Feedback saved');
            onSaved();
        } catch (err: any) {
            toast.error(err.message || 'Failed to save feedback');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className={`${t.inner} space-y-3 min-w-0`}>
            <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                    <h4 className={`font-bold text-sm ${t.title}`}>{title}</h4>
                    <p className={`text-[11px] ${t.muted}`}>{hint}</p>
                </div>
                {existing && (
                    <span className={`text-[11px] ${t.muted} sm:text-right`}>
                        {existing.recordedBy || 'HR'}<br />{new Date(existing.updatedAt).toLocaleString('en-IN')}
                    </span>
                )}
            </div>
            {children}
            {locked ? (
                <p className={`text-xs ${t.muted} ${locked ? 'opacity-80' : ''}`}>{locked}</p>
            ) : (
                <>
                    <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-2" role="radiogroup" aria-label={`${title} outcome`}>
                        {OUTCOMES.map(o => {
                            const Icon = o.icon;
                            const active = outcome === o.value;
                            return (
                                <button key={o.value} type="button" role="radio" aria-checked={active}
                                    onClick={() => setOutcome(o.value)}
                                    className={`flex items-center justify-center gap-1.5 px-2 sm:px-3 min-h-[40px] rounded-xl border text-xs sm:text-sm font-semibold transition-colors ${active ? (t.dark ? o.darkCls : o.cls) : `${t.border} ${t.muted} ${t.hover}`}`}>
                                    <Icon className="h-4 w-4 shrink-0" /><span className="truncate">{o.label}</span>
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex items-center gap-1" aria-label="Rating">
                        <span className={`text-xs ${t.muted} mr-2`}>Rating</span>
                        {[1, 2, 3, 4, 5].map(n => (
                            <button key={n} type="button" className="p-1" aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setRating(rating === n ? null : n)}>
                                <Star className={`h-5 w-5 ${rating && n <= rating ? 'fill-amber-400 text-amber-400' : t.dark ? 'text-white/25' : 'text-slate-300'}`} />
                            </button>
                        ))}
                    </div>
                    <textarea
                        className={`w-full min-h-[80px] p-3 rounded-xl text-sm outline-none focus:ring-2 focus:ring-accent/20 ${t.input}`}
                        placeholder={outcome && outcome !== 'selected' ? 'Notes (required for Hold / Not Selected)' : 'Notes'}
                        value={notes}
                        maxLength={4000}
                        onChange={e => setNotes(e.target.value)}
                    />
                    <button type="button" onClick={save} disabled={saving}
                        className="h-10 px-4 w-full sm:w-auto rounded-xl bg-accent text-white text-sm font-semibold disabled:opacity-60 flex items-center justify-center gap-2">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                        {existing ? 'Update feedback' : 'Save feedback'}
                    </button>
                </>
            )}
        </div>
    );
};

// ─── Interview scheduling ────────────────────────────────────────────────────

const InterviewForm: React.FC<{
    initial?: HrmInterview;
    interviewers: HrmInterviewer[];
    t: Theme;
    busy: boolean;
    submitLabel: string;
    onSubmit: (v: { scheduledAt: string; durationMins: number; mode: InterviewMode; location: string; interviewerUserId?: string; interviewerName?: string; notes: string }) => void;
    onCancel: () => void;
}> = ({ initial, interviewers, t, busy, submitLabel, onSubmit, onCancel }) => {
    const [when, setWhen] = useState(toLocalInput(initial?.scheduledAt));
    const [duration, setDuration] = useState(initial?.durationMins ?? 30);
    const [mode, setMode] = useState<InterviewMode>(initial?.mode || 'in_person');
    const [location, setLocation] = useState(initial?.location || '');
    // A user id when picked from the list, otherwise the typed free-text name.
    const [interviewer, setInterviewer] = useState(initial?.interviewerUserId || initial?.interviewerName || '');
    const [notes, setNotes] = useState(initial?.notes || '');

    const options = useMemo(() => interviewers.map(u => ({ id: u.id, name: u.name, subtitle: u.role || undefined })), [interviewers]);
    const label = `block text-[11px] font-bold uppercase tracking-wider mb-1.5 ${t.muted}`;
    const field = `w-full h-11 px-3 rounded-xl text-sm outline-none focus:ring-2 focus:ring-accent/20 ${t.input}`;

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const d = new Date(when);
        if (!when || isNaN(d.getTime())) return toast.error('Choose the interview date and time');
        if (d.getTime() <= Date.now()) return toast.error('The interview time must be in the future');
        if (mode === 'in_person' && !location.trim()) return toast.error('Enter the interview address');
        if (mode === 'video' && !/^https:\/\/\S+$/i.test(location.trim())) return toast.error('Enter the video meeting link (https://…)');
        const picked = interviewers.find(u => u.id === interviewer);
        if (!picked && interviewer.trim().length < 2) return toast.error('Choose or type the interviewer');
        onSubmit({
            scheduledAt: d.toISOString(),
            durationMins: duration,
            mode,
            location: location.trim(),
            ...(picked ? { interviewerUserId: picked.id, interviewerName: picked.name } : { interviewerUserId: '', interviewerName: interviewer.trim() }),
            notes: notes.trim(),
        });
    };

    return (
        <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
                <div>
                    <label className={label} htmlFor="iv-when">Date &amp; time</label>
                    <input id="iv-when" type="datetime-local" className={`${field} ${t.dark ? '[color-scheme:dark]' : ''}`} value={when}
                        min={toLocalInput(new Date().toISOString())} onChange={e => setWhen(e.target.value)} required />
                </div>
                <div>
                    <label className={label} htmlFor="iv-dur">Duration</label>
                    <select id="iv-dur" className={field} value={duration} onChange={e => setDuration(Number(e.target.value))}>
                        {[15, 30, 45, 60, 90, 120].map(m => <option key={m} value={m}>{m} min</option>)}
                    </select>
                </div>
            </div>
            <div>
                <span className={label}>Mode</span>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Interview mode">
                    {MODES.map(m => {
                        const Icon = m.icon;
                        const active = mode === m.value;
                        return (
                            <button key={m.value} type="button" role="radio" aria-checked={active} onClick={() => setMode(m.value)}
                                className={`flex items-center justify-center gap-1.5 min-h-[40px] rounded-xl border text-sm font-semibold ${active
                                    ? (t.dark ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-emerald-600 bg-emerald-50 text-emerald-800')
                                    : `${t.border} ${t.muted} ${t.hover}`}`}>
                                <Icon className="h-4 w-4" />{m.label}
                            </button>
                        );
                    })}
                </div>
            </div>
            <div>
                <label className={label} htmlFor="iv-loc">{mode === 'video' ? 'Meeting link' : mode === 'phone' ? 'Phone details (optional)' : 'Address'}</label>
                <input id="iv-loc" className={field} value={location} maxLength={500} onChange={e => setLocation(e.target.value)}
                    placeholder={mode === 'video' ? 'https://meet.google.com/…' : mode === 'phone' ? 'e.g. HR will call the candidate' : 'Office address'} />
            </div>
            <SearchableSelect
                label="Interviewer"
                labelClassName={`!text-[11px] !font-bold uppercase tracking-wider !mb-1.5 ${t.muted}`}
                placeholder="Choose a user or type a name"
                options={options}
                value={interviewer}
                onChange={setInterviewer}
                allowCustom
                isMobile={t.dark}
            />
            <div>
                <label className={label} htmlFor="iv-notes">Notes for the interviewer (internal)</label>
                <textarea id="iv-notes" className={`w-full min-h-[64px] p-3 rounded-xl text-sm outline-none ${t.input}`} value={notes}
                    maxLength={2000} onChange={e => setNotes(e.target.value)} />
            </div>
            <div className="flex flex-col-reverse sm:flex-row gap-2">
                <button type="button" onClick={onCancel} disabled={busy} className={`h-10 px-4 rounded-xl text-sm font-semibold ${t.ghostBtn}`}>Back</button>
                <button type="submit" disabled={busy}
                    className="h-10 px-4 rounded-xl bg-accent text-white text-sm font-semibold disabled:opacity-60 flex items-center justify-center gap-2">
                    {busy && <Loader2 className="h-4 w-4 animate-spin" />}{submitLabel}
                </button>
            </div>
            <p className={`text-[11px] ${t.muted}`}>The candidate and the interviewer get an email with a calendar invite. Times are shown in IST.</p>
        </form>
    );
};

const STATUS_BADGE: Record<string, { label: string; light: string; dark: string }> = {
    scheduled: { label: 'Scheduled', light: 'bg-sky-50 text-sky-700', dark: 'bg-sky-500/20 text-sky-300' },
    completed: { label: 'Completed', light: 'bg-emerald-50 text-emerald-700', dark: 'bg-emerald-500/20 text-emerald-300' },
    cancelled: { label: 'Cancelled', light: 'bg-slate-100 text-slate-600', dark: 'bg-white/10 text-white/60' },
    no_show: { label: 'No-show', light: 'bg-red-50 text-red-700', dark: 'bg-red-500/20 text-red-300' },
};

const InterviewSection: React.FC<{ candidateId: string; canSchedule: boolean; closed: boolean; t: Theme; onChanged: () => void }> = ({ candidateId, canSchedule, closed, t, onChanged }) => {
    const [interviews, setInterviews] = useState<HrmInterview[]>([]);
    const [interviewers, setInterviewers] = useState<HrmInterviewer[]>([]);
    const [loading, setLoading] = useState(true);
    const [editing, setEditing] = useState<'new' | 'reschedule' | null>(null);
    const [busy, setBusy] = useState(false);

    const load = async () => {
        try {
            const res = await hrmApi.getInterviews(candidateId);
            setInterviews(res.interviews);
            setInterviewers(res.interviewers);
        } catch (err: any) {
            toast.error(err.message || 'Failed to load interviews');
        } finally {
            setLoading(false);
        }
    };
    useEffect(() => { load(); }, [candidateId]); // eslint-disable-line react-hooks/exhaustive-deps

    const open = interviews.find(i => i.status === 'scheduled');
    const history = interviews.filter(i => i !== open).slice(0, 5);

    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        try { await fn(); await load(); onChanged(); } catch (err: any) { toast.error(err.message || 'Something went wrong'); } finally { setBusy(false); }
    };

    const schedule = (v: Parameters<React.ComponentProps<typeof InterviewForm>['onSubmit']>[0]) => run(async () => {
        if (editing === 'reschedule' && open) {
            const res = await hrmApi.updateInterview(open.id, { action: 'reschedule', ...v });
            emailedToast(res.emailed, 'rescheduled');
        } else {
            const res = await hrmApi.scheduleInterview(candidateId, { ...v, interviewerUserId: v.interviewerUserId || undefined });
            emailedToast(res.emailed, 'scheduled');
        }
        setEditing(null);
    });

    const act = (action: 'cancel' | 'complete' | 'no_show') => {
        if (!open) return;
        if (action === 'cancel' && !window.confirm('Cancel this interview? The candidate and interviewer will be emailed.')) return;
        run(async () => {
            const res = await hrmApi.updateInterview(open.id, { action });
            if (action === 'cancel') emailedToast(res.emailed, 'cancelled');
            else toast.success(action === 'complete' ? 'Interview marked completed' : 'Marked as no-show');
        });
    };

    if (loading) return <div className={`text-xs ${t.muted} flex items-center gap-2`}><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading interview…</div>;

    const ModeIcon = open ? (MODES.find(m => m.value === open.mode)?.icon || CalendarClock) : CalendarClock;

    return (
        <div className={`rounded-xl p-3 space-y-3 ${t.dark ? 'bg-white/[0.03] border border-[#2a4536]' : 'bg-page border border-border'}`}>
            <div className="flex items-center gap-2">
                <CalendarClock className={`h-4 w-4 ${t.accentText}`} />
                <h5 className={`text-xs font-bold uppercase tracking-wider ${t.title}`}>Interview</h5>
            </div>

            {editing ? (
                <InterviewForm
                    initial={editing === 'reschedule' ? open : undefined}
                    interviewers={interviewers}
                    t={t}
                    busy={busy}
                    submitLabel={editing === 'reschedule' ? 'Reschedule & notify' : 'Schedule & send invite'}
                    onSubmit={schedule}
                    onCancel={() => setEditing(null)}
                />
            ) : open ? (
                <div className="space-y-3">
                    <div className="space-y-1.5 text-sm min-w-0">
                        <div className={`font-semibold ${t.text}`}>{formatIst(open.scheduledAt)} · {open.durationMins} min</div>
                        <div className={`flex items-start gap-2 ${t.muted} min-w-0`}>
                            <ModeIcon className="h-4 w-4 shrink-0 mt-0.5" />
                            {open.mode === 'video' && open.location
                                ? <a href={open.location} target="_blank" rel="noopener noreferrer" className={`${t.accentText} break-all`}>{open.location}</a>
                                : <span className="break-words min-w-0">{open.location || MODES.find(m => m.value === open.mode)?.label}</span>}
                        </div>
                        <div className={`flex items-center gap-2 ${t.muted}`}><User className="h-4 w-4 shrink-0" /><span className="truncate">{open.interviewerName || '—'}</span></div>
                        {open.notes && <p className={`text-xs ${t.muted} whitespace-pre-wrap break-words`}>{open.notes}</p>}
                    </div>
                    {!closed && (
                        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
                            <button type="button" disabled={busy} onClick={() => setEditing('reschedule')} className={`h-9 px-3 rounded-xl text-xs font-semibold ${t.ghostBtn}`}>Reschedule</button>
                            <button type="button" disabled={busy} onClick={() => act('complete')} className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 ${t.ghostBtn}`}><CheckCircle2 className="h-3.5 w-3.5" />Completed</button>
                            <button type="button" disabled={busy} onClick={() => act('no_show')} className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 ${t.ghostBtn}`}><UserX className="h-3.5 w-3.5" />No-show</button>
                            <button type="button" disabled={busy} onClick={() => act('cancel')} className={`h-9 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 ${t.dark ? 'border border-red-400/40 text-red-300 hover:bg-red-500/10' : 'border border-red-200 text-red-700 hover:bg-red-50'}`}><Ban className="h-3.5 w-3.5" />Cancel</button>
                        </div>
                    )}
                    {closed && (
                        <button type="button" disabled={busy} onClick={() => act('cancel')} className={`h-9 px-3 rounded-xl text-xs font-semibold ${t.ghostBtn}`}>Cancel interview</button>
                    )}
                </div>
            ) : canSchedule && !closed ? (
                <button type="button" onClick={() => setEditing('new')}
                    className="h-10 px-4 w-full sm:w-auto rounded-xl bg-accent text-white text-sm font-semibold flex items-center justify-center gap-2">
                    <CalendarClock className="h-4 w-4" />Schedule interview
                </button>
            ) : (
                <p className={`text-xs ${t.muted}`}>{closed ? 'No open interview.' : 'Schedule the interview once Round 1 is Selected.'}</p>
            )}

            {history.length > 0 && !editing && (
                <ul className={`pt-2 border-t ${t.border} space-y-1`}>
                    {history.map(i => {
                        const b = STATUS_BADGE[i.status] || STATUS_BADGE.cancelled;
                        return (
                            <li key={i.id} className={`flex items-center justify-between gap-2 text-[11px] ${t.muted}`}>
                                <span className="truncate">{formatIst(i.scheduledAt)} · {i.interviewerName || '—'}</span>
                                <span className={`shrink-0 px-1.5 py-0.5 rounded font-semibold ${t.dark ? b.dark : b.light}`}>{b.label}</span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
};

// ─── Tab ─────────────────────────────────────────────────────────────────────

/** ATS score (HR-verifiable requirement checklist), resume, the two HR feedback rounds and interview scheduling. */
const AtsFeedbackTab: React.FC<Props> = ({ candidateId, refreshTrigger, onChanged }) => {
    const t = useTheme();
    const [data, setData] = useState<CandidateAts | null>(null);
    const [loading, setLoading] = useState(true);
    const [met, setMet] = useState<Set<string>>(new Set());
    const [verifying, setVerifying] = useState(false);

    const load = async () => {
        try {
            const res = await hrmApi.getCandidateAts(candidateId);
            setData(res);
            setMet(new Set((res.score?.detail || []).filter(d => d.met).map(d => d.id)));
        } catch (err: any) {
            toast.error(err.message || 'Failed to load ATS details');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { load(); }, [candidateId, refreshTrigger]); // eslint-disable-line react-hooks/exhaustive-deps

    if (loading) return <div className={`p-6 text-sm ${t.muted} flex items-center gap-2`}><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>;
    if (!data) return null;

    const position = data.position;
    // The checklist follows the stored snapshot when present (requirements may have been edited since).
    const checklist = data.score?.detail?.length
        ? data.score.detail
        : (position?.requirements || []).map(r => ({ ...r, claimed: false, met: false }));

    const verify = async () => {
        setVerifying(true);
        try {
            await hrmApi.verifyCandidateAts(candidateId, Array.from(met), position?.id);
            toast.success('ATS score verified');
            await load();
            onChanged?.();
        } catch (err: any) {
            toast.error(err.message || 'Failed to verify score');
        } finally {
            setVerifying(false);
        }
    };

    const r1 = data.feedback.find(f => f.round === 1);
    const r2 = data.feedback.find(f => f.round === 2);
    const closed = data.stage === 'rejected' || data.stage === 'joined' ? `Candidate is ${data.stage}.` : null;

    return (
        <div className="space-y-4 md:space-y-6 min-w-0">
            <section className={`${t.card} space-y-4 min-w-0`}>
                <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="flex items-start gap-3 min-w-0">
                        <Gauge className={`h-6 w-6 shrink-0 ${t.accentText}`} />
                        <div className="min-w-0">
                            <h3 className={`font-bold break-words ${t.title}`}>ATS score{position ? ` · ${position.title}` : ''}</h3>
                            <p className={`text-xs ${t.muted}`}>
                                {data.score?.verifiedAt
                                    ? `Verified by ${data.score.verifiedBy || 'HR'} on ${new Date(data.score.verifiedAt).toLocaleString('en-IN')}`
                                    : data.score ? 'Self-declared by the candidate — not yet verified by HR' : 'Not scored yet'}
                                {data.isTest && ' · TEST RECORD'}
                            </p>
                        </div>
                    </div>
                    {data.score && position && (
                        <div className="sm:text-right">
                            <div className={`text-3xl font-extrabold ${scoreTone(data.score.pct, position.minScorePct, data.score.mandatoryMissing, t.dark)}`}>{data.score.pct}%</div>
                            <div className={`text-xs ${t.muted}`}>{data.score.points}/{data.score.total} pts · pass {position.minScorePct}%{data.score.mandatoryMissing ? ` · ${data.score.mandatoryMissing} mandatory missing` : ''}</div>
                        </div>
                    )}
                </div>

                {data.resumeUrl && (
                    <a href={data.resumeUrl} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-2 text-sm font-semibold ${t.accentText}`}>
                        <FileText className="h-4 w-4" /> Open resume
                    </a>
                )}

                {!position ? (
                    <p className={`text-sm ${t.muted}`}>This candidate came in without a position (e.g. an employee referral). Create a position under HRM → Positions & ATS to score them.</p>
                ) : (
                    <>
                        <ul className="space-y-2">
                            {checklist.map(r => (
                                <li key={r.id}>
                                    <label className={`flex items-start sm:items-center gap-3 p-3 rounded-xl border cursor-pointer ${t.border} ${t.hover}`}>
                                        <input type="checkbox" className="mt-0.5 sm:mt-0 h-4 w-4 shrink-0 accent-emerald-600" checked={met.has(r.id)}
                                            onChange={() => setMet(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                                        <span className={`flex-1 min-w-0 text-sm break-words ${t.text}`}>
                                            {r.label}
                                            {r.mandatory && <span className={`ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${t.dark ? 'text-amber-300 bg-amber-500/20' : 'text-amber-700 bg-amber-50'}`}>MANDATORY</span>}
                                            {'claimed' in r && r.claimed && <span className={`ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded whitespace-nowrap ${t.dark ? 'text-sky-300 bg-sky-500/20' : 'text-sky-700 bg-sky-50'}`}>Candidate ticked</span>}
                                        </span>
                                        <span className={`text-xs font-mono shrink-0 text-right ${t.muted}`}>{r.points} pts</span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                        <button type="button" onClick={verify} disabled={verifying}
                            className="h-10 px-4 w-full sm:w-auto rounded-xl bg-accent text-white text-sm font-semibold disabled:opacity-60 flex items-center justify-center gap-2">
                            {verifying && <Loader2 className="h-4 w-4 animate-spin" />}
                            Save verified score
                        </button>
                    </>
                )}
            </section>

            <section className={`grid grid-cols-1 lg:grid-cols-2 gap-4 ${t.dark ? t.card : ''}`}>
                {ROUNDS.map(({ round, title, hint }) => (
                    <FeedbackRound
                        key={round}
                        candidateId={candidateId}
                        round={round}
                        title={title}
                        hint={hint}
                        existing={round === 1 ? r1 : r2}
                        locked={closed || (round === 2 && r1?.outcome !== 'selected' ? 'Available after Round 1 is Selected.' : null)}
                        onSaved={() => { load(); onChanged?.(); }}
                        t={t}
                    >
                        {round === 2 && (r1?.outcome === 'selected') && (
                            <InterviewSection
                                candidateId={candidateId}
                                canSchedule={r1?.outcome === 'selected'}
                                closed={!!closed}
                                t={t}
                                onChanged={() => onChanged?.()}
                            />
                        )}
                    </FeedbackRound>
                ))}
            </section>
        </div>
    );
};

export default AtsFeedbackTab;
