import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FileText, Gauge, CheckCircle2, PauseCircle, XCircle, Loader2, Star } from 'lucide-react';
import { hrmApi, type CandidateAts, type FeedbackOutcome } from '../../services/hrm.api';

interface Props {
    candidateId: string;
    refreshTrigger?: number;
    /** Called after anything that may have moved the stage, so the page reloads the candidate. */
    onChanged?: () => void;
}

const OUTCOMES: { value: FeedbackOutcome; label: string; icon: React.ElementType; cls: string }[] = [
    { value: 'selected', label: 'Selected', icon: CheckCircle2, cls: 'border-emerald-600 bg-emerald-50 text-emerald-800' },
    { value: 'hold', label: 'Hold', icon: PauseCircle, cls: 'border-amber-500 bg-amber-50 text-amber-800' },
    { value: 'not_selected', label: 'Not Selected', icon: XCircle, cls: 'border-red-500 bg-red-50 text-red-700' },
];

const ROUNDS: { round: 1 | 2; title: string; hint: string }[] = [
    { round: 1, title: 'Round 1 · HR call', hint: 'Selected → Screened · Not Selected → Rejected' },
    { round: 2, title: 'Round 2 · Interview', hint: 'Selected → Shortlisted (offer letter draft created) · Not Selected → Rejected' },
];

const scoreTone = (pct: number, pass: number, missing: number) =>
    missing > 0 ? 'text-red-600' : pct >= pass ? 'text-emerald-700' : 'text-amber-700';

const FeedbackRound: React.FC<{
    candidateId: string;
    round: 1 | 2;
    title: string;
    hint: string;
    existing?: CandidateAts['feedback'][number];
    locked: string | null;
    onSaved: () => void;
}> = ({ candidateId, round, title, hint, existing, locked, onSaved }) => {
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
            toast.success(res.moved.length ? `Feedback saved · moved to ${res.moved[res.moved.length - 1]}` : 'Feedback saved');
            onSaved();
        } catch (err: any) {
            toast.error(err.message || 'Failed to save feedback');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className={`border border-border rounded-2xl p-4 space-y-3 ${locked ? 'opacity-60' : ''}`}>
            <div className="flex items-start justify-between gap-3">
                <div>
                    <h4 className="font-bold text-primary-text text-sm">{title}</h4>
                    <p className="text-[11px] text-muted">{hint}</p>
                </div>
                {existing && (
                    <span className="text-[11px] text-muted text-right">
                        {existing.recordedBy || 'HR'}<br />{new Date(existing.updatedAt).toLocaleString('en-IN')}
                    </span>
                )}
            </div>
            {locked ? (
                <p className="text-xs text-muted">{locked}</p>
            ) : (
                <>
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={`${title} outcome`}>
                        {OUTCOMES.map(o => {
                            const Icon = o.icon;
                            const active = outcome === o.value;
                            return (
                                <button key={o.value} type="button" role="radio" aria-checked={active}
                                    onClick={() => setOutcome(o.value)}
                                    className={`flex items-center gap-1.5 px-3 h-9 rounded-xl border text-sm font-semibold transition-colors ${active ? o.cls : 'border-border text-muted hover:bg-page'}`}>
                                    <Icon className="h-4 w-4" />{o.label}
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex items-center gap-1" aria-label="Rating">
                        <span className="text-xs text-muted mr-2">Rating</span>
                        {[1, 2, 3, 4, 5].map(n => (
                            <button key={n} type="button" aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setRating(rating === n ? null : n)}>
                                <Star className={`h-5 w-5 ${rating && n <= rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} />
                            </button>
                        ))}
                    </div>
                    <textarea
                        className="w-full min-h-[80px] p-3 bg-page border border-border rounded-xl text-sm text-primary-text outline-none focus:ring-2 focus:ring-accent/20"
                        placeholder={outcome && outcome !== 'selected' ? 'Notes (required for Hold / Not Selected)' : 'Notes'}
                        value={notes}
                        maxLength={4000}
                        onChange={e => setNotes(e.target.value)}
                    />
                    <button type="button" onClick={save} disabled={saving}
                        className="h-10 px-4 rounded-xl bg-accent text-white text-sm font-semibold disabled:opacity-60 flex items-center gap-2">
                        {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                        {existing ? 'Update feedback' : 'Save feedback'}
                    </button>
                </>
            )}
        </div>
    );
};

/** ATS score (HR-verifiable requirement checklist), resume, and the two HR feedback rounds. */
const AtsFeedbackTab: React.FC<Props> = ({ candidateId, refreshTrigger, onChanged }) => {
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

    if (loading) return <div className="p-6 text-sm text-muted flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>;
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
        <div className="space-y-6">
            <section className="bg-card border border-border rounded-2xl p-5 space-y-4">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="flex items-center gap-3">
                        <Gauge className="h-6 w-6 text-accent" />
                        <div>
                            <h3 className="font-bold text-primary-text">ATS score{position ? ` · ${position.title}` : ''}</h3>
                            <p className="text-xs text-muted">
                                {data.score?.verifiedAt
                                    ? `Verified by ${data.score.verifiedBy || 'HR'} on ${new Date(data.score.verifiedAt).toLocaleString('en-IN')}`
                                    : data.score ? 'Self-declared by the candidate — not yet verified by HR' : 'Not scored yet'}
                                {data.isTest && ' · TEST RECORD'}
                            </p>
                        </div>
                    </div>
                    {data.score && position && (
                        <div className="text-right">
                            <div className={`text-3xl font-extrabold ${scoreTone(data.score.pct, position.minScorePct, data.score.mandatoryMissing)}`}>{data.score.pct}%</div>
                            <div className="text-xs text-muted">{data.score.points}/{data.score.total} pts · pass {position.minScorePct}%{data.score.mandatoryMissing ? ` · ${data.score.mandatoryMissing} mandatory missing` : ''}</div>
                        </div>
                    )}
                </div>

                {data.resumeUrl && (
                    <a href={data.resumeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-sm font-semibold text-accent">
                        <FileText className="h-4 w-4" /> Open resume
                    </a>
                )}

                {!position ? (
                    <p className="text-sm text-muted">This candidate came in without a position (e.g. an employee referral). Create a position under HRM → Positions & ATS to score them.</p>
                ) : (
                    <>
                        <ul className="space-y-2">
                            {checklist.map(r => (
                                <li key={r.id}>
                                    <label className="flex items-center gap-3 p-3 rounded-xl border border-border cursor-pointer hover:bg-page">
                                        <input type="checkbox" checked={met.has(r.id)}
                                            onChange={() => setMet(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                                        <span className="flex-1 text-sm text-primary-text">
                                            {r.label}
                                            {r.mandatory && <span className="ml-2 text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">MANDATORY</span>}
                                        </span>
                                        {'claimed' in r && r.claimed && <span className="text-[10px] font-semibold text-sky-700 bg-sky-50 px-1.5 py-0.5 rounded">Candidate ticked</span>}
                                        <span className="text-xs font-mono text-muted w-14 text-right">{r.points} pts</span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                        <button type="button" onClick={verify} disabled={verifying}
                            className="h-10 px-4 rounded-xl bg-accent text-white text-sm font-semibold disabled:opacity-60 flex items-center gap-2">
                            {verifying && <Loader2 className="h-4 w-4 animate-spin" />}
                            Save verified score
                        </button>
                    </>
                )}
            </section>

            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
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
                    />
                ))}
            </section>
        </div>
    );
};

export default AtsFeedbackTab;
