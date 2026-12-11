import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import { Briefcase, Plus, Trash2, Save, Copy, RefreshCw, FlaskConical, Share2, Mail, FileText, ExternalLink, Download, X } from 'lucide-react';
import Button from '../../components/ui/Button';
import { hrmApi, type HrmPosition, type HrmPositionInput } from '../../services/hrm.api';
import { safeCopyToClipboard } from '../../utils/clipboardHelper';
import {
    SHARE_CHANNELS, buildApplyLink, publicApplyBase, jobPostText,
    whatsappShareUrl, linkedinShareUrl, facebookShareUrl, mailtoShareUrl, canNativeShare, nativeShare, openShareUrl,
    type ShareChannel,
} from '../public/apply/shareLinks';

const emptyForm = (): HrmPositionInput => ({
    title: '',
    location: '',
    department: '',
    reportingManager: '',
    description: '',
    minScorePct: 60,
    isActive: true,
    isTest: false,
    requirements: [{ label: '', points: 10, mandatory: false }],
});

const toForm = (p: HrmPosition): HrmPositionInput => ({
    title: p.title,
    location: p.location || '',
    department: p.department || '',
    reportingManager: p.reportingManager || '',
    description: p.description || '',
    minScorePct: p.minScorePct,
    isActive: p.isActive,
    isTest: p.isTest,
    requirements: p.requirements.map(r => ({ label: r.label, points: r.points, mandatory: r.mandatory })),
});

const applyLink = (id: string, src?: ShareChannel) => buildApplyLink(publicApplyBase(), { positionId: id, src });

const copy = async (text: string, what: string) => {
    if (await safeCopyToClipboard(text)) toast.success(`${what} copied`);
    else toast.error('Could not copy — please copy it manually');
};

const chipCls = 'inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border bg-page text-xs font-semibold text-primary-text hover:border-accent hover:text-accent transition-colors';

/** Per-position share panel: a tagged apply link per channel (?src=), free share URLs and a walk-in QR. */
const SharePanel: React.FC<{ position: HrmPosition; onClose: () => void }> = ({ position, onClose }) => {
    const [qr, setQr] = useState<string | null>(null);
    const walkInLink = applyLink(position.id, 'walk_in');

    useEffect(() => {
        let cancelled = false;
        QRCode.toDataURL(walkInLink, { width: 480, margin: 2 })
            .then(url => { if (!cancelled) setQr(url); })
            .catch(() => { if (!cancelled) setQr(null); });
        return () => { cancelled = true; };
    }, [walkInLink]);

    const post = (src: ShareChannel) => jobPostText(position, applyLink(position.id, src));

    return (
        <div className="mt-4 rounded-2xl border border-border bg-page/50 p-3 sm:p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="text-sm font-bold text-primary-text flex items-center gap-2"><Share2 className="h-4 w-4" />Share “{position.title}”</h3>
                    <p className="text-xs text-muted">Each link is tagged with its channel, so every application shows where it came from.</p>
                </div>
                <button type="button" className="p-1.5 text-muted hover:text-primary-text" aria-label="Close share panel" onClick={onClose}><X className="h-4 w-4" /></button>
            </div>
            {position.isTest && (
                <p className="text-xs text-purple-700 bg-purple-50 rounded-lg px-3 py-2">Test position: applications through these links are test records and alert only the test recipients.</p>
            )}
            {!position.isActive && (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">This position is closed; its links will show “no longer open” until you reopen it.</p>
            )}

            {canNativeShare() && (
                <button type="button" className={`${chipCls} w-full sm:w-auto justify-center`}
                    onClick={() => nativeShare({ title: position.title, text: `We're hiring: ${position.title}${position.location ? ` (${position.location})` : ''}. Apply online:`, url: applyLink(position.id, 'other') })
                        .catch(() => toast.error('Could not open the share sheet'))}>
                    <Share2 className="h-4 w-4" /> Share…
                </button>
            )}

            <ul className="divide-y divide-border rounded-xl border border-border bg-card">
                {SHARE_CHANNELS.map(ch => {
                    const link = applyLink(position.id, ch.id);
                    return (
                        <li key={ch.id} className="p-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                            <div className="min-w-0 sm:w-44 shrink-0">
                                <p className="text-sm font-semibold text-primary-text">{ch.label}</p>
                                <p className="text-[11px] text-muted leading-snug">{ch.hint}</p>
                            </div>
                            <div className="flex flex-wrap gap-2 sm:ml-auto sm:justify-end">
                                <button type="button" className={chipCls} onClick={() => copy(link, `${ch.label} link`)}><Copy className="h-3.5 w-3.5" />Copy link</button>
                                {(ch.id === 'naukri' || ch.id === 'indeed' || ch.id === 'linkedin' || ch.id === 'other') && (
                                    <button type="button" className={chipCls} onClick={() => copy(post(ch.id), 'Link + job description')}><FileText className="h-3.5 w-3.5" />Copy link + description</button>
                                )}
                                {ch.id === 'whatsapp' && (
                                    <button type="button" className={chipCls} onClick={() => openShareUrl(whatsappShareUrl(post('whatsapp')))}><ExternalLink className="h-3.5 w-3.5" />Share on WhatsApp</button>
                                )}
                                {ch.id === 'linkedin' && (
                                    <button type="button" className={chipCls} onClick={() => openShareUrl(linkedinShareUrl(link))}><ExternalLink className="h-3.5 w-3.5" />Share on LinkedIn</button>
                                )}
                                {ch.id === 'facebook' && (
                                    <button type="button" className={chipCls} onClick={() => openShareUrl(facebookShareUrl(link))}><ExternalLink className="h-3.5 w-3.5" />Share on Facebook</button>
                                )}
                                {ch.id === 'instagram' && (
                                    <button type="button" className={chipCls} onClick={() => copy(post('instagram'), 'Caption + link')}><FileText className="h-3.5 w-3.5" />Copy caption</button>
                                )}
                                {ch.id === 'other' && (
                                    <a className={chipCls} href={mailtoShareUrl(`Job opening: ${position.title}`, post('other'))}><Mail className="h-3.5 w-3.5" />Email</a>
                                )}
                            </div>
                            {ch.id === 'walk_in' && qr && (
                                <div className="flex items-center gap-3 sm:ml-2">
                                    <img src={qr} alt={`QR code to apply for ${position.title}`} className="h-24 w-24 rounded-lg border border-border bg-white" />
                                    <a className={chipCls} href={qr} download={`apply-${position.title.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-qr.png`}><Download className="h-3.5 w-3.5" />Download QR</a>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
};

const inputCls = 'w-full h-10 px-3 bg-page border border-border rounded-xl text-sm text-primary-text outline-none focus:ring-2 focus:ring-accent/20';
const labelCls = 'block text-[11px] font-bold uppercase tracking-wider text-muted mb-1';

/** HR: open positions and their ATS requirement checklist (points per requirement). */
const PositionsPage: React.FC = () => {
    const [positions, setPositions] = useState<HrmPosition[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [form, setForm] = useState<HrmPositionInput>(emptyForm());
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const savedPosition = useMemo(() => positions.find(p => p.id === selectedId) || null, [positions, selectedId]);

    const load = async (selectId?: string | null) => {
        setLoading(true);
        try {
            const { positions: list } = await hrmApi.getPositions();
            setPositions(list);
            const pick = list.find(p => p.id === (selectId ?? selectedId));
            if (pick) { setSelectedId(pick.id); setForm(toForm(pick)); }
        } catch (err: any) {
            toast.error(err.message || 'Failed to load positions');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const totalPoints = useMemo(
        () => form.requirements.reduce((sum, r) => sum + (Number(r.points) || 0), 0),
        [form.requirements],
    );

    const setReq = (i: number, patch: Partial<HrmPositionInput['requirements'][number]>) =>
        setForm(f => ({ ...f, requirements: f.requirements.map((r, idx) => (idx === i ? { ...r, ...patch } : r)) }));

    const save = async () => {
        setSaving(true);
        try {
            const { position } = await hrmApi.savePosition(
                { ...form, requirements: form.requirements.filter(r => r.label.trim()) },
                selectedId || undefined,
            );
            toast.success(selectedId ? 'Position updated' : 'Position created');
            await load(position.id);
        } catch (err: any) {
            toast.error(err.message || 'Failed to save position');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="p-3 sm:p-4 md:p-6 space-y-4 sm:space-y-6">
            <div className="flex items-start sm:items-center justify-between gap-3 sm:gap-4 flex-wrap">
                <div className="min-w-0">
                    <h1 className="text-xl sm:text-2xl font-bold text-primary-text">Positions & ATS</h1>
                    <p className="text-sm text-muted">Open positions, their requirement checklist and points. Applicants are scored against this list.</p>
                </div>
                <div className="flex gap-2 w-full sm:w-auto">
                    <Button variant="secondary" className="flex-1 sm:flex-none" onClick={() => load()}><RefreshCw className="h-4 w-4 mr-2" />Refresh</Button>
                    <Button className="flex-1 sm:flex-none" onClick={() => { setSelectedId(null); setForm(emptyForm()); setShareOpen(false); }}><Plus className="h-4 w-4 mr-2" />New position</Button>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4 sm:gap-6">
                <aside className="bg-card border border-border rounded-2xl p-3 space-y-2 h-fit max-h-72 overflow-y-auto lg:max-h-none lg:overflow-visible">
                    {loading && <p className="text-sm text-muted p-2">Loading…</p>}
                    {!loading && positions.length === 0 && <p className="text-sm text-muted p-2">No positions yet.</p>}
                    {positions.map(p => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => { setSelectedId(p.id); setForm(toForm(p)); setShareOpen(false); }}
                            className={`w-full text-left p-3 rounded-xl border transition-colors ${selectedId === p.id ? 'border-accent bg-accent/5' : 'border-transparent hover:bg-page'}`}
                        >
                            <div className="flex items-center gap-2 font-semibold text-primary-text text-sm">
                                <Briefcase className="h-4 w-4 shrink-0" />
                                <span className="truncate">{p.title}</span>
                            </div>
                            <div className="flex gap-2 mt-1 text-[11px] text-muted">
                                <span>{p.requirements.length} requirements</span>
                                <span>· pass {p.minScorePct}%</span>
                                {!p.isActive && <span className="text-amber-700">· closed</span>}
                                {p.isTest && <span className="text-purple-700">· test</span>}
                            </div>
                        </button>
                    ))}
                </aside>

                <section className="bg-card border border-border rounded-2xl p-4 sm:p-5 space-y-5 min-w-0">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="md:col-span-2">
                            <label className={labelCls}>Title</label>
                            <input className={inputCls} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Facility Manager" />
                        </div>
                        <div>
                            <label className={labelCls}>Location</label>
                            <input className={inputCls} value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} placeholder="e.g. Bangalore" />
                        </div>
                        <div>
                            <label className={labelCls}>Department</label>
                            <input className={inputCls} value={form.department} onChange={e => setForm({ ...form, department: e.target.value })} placeholder="e.g. Facility Operations" />
                        </div>
                        <div>
                            <label className={labelCls}>Reporting manager (printed on letters)</label>
                            <input className={inputCls} value={form.reportingManager} onChange={e => setForm({ ...form, reportingManager: e.target.value })} placeholder="e.g. Regional Operations Manager" />
                        </div>
                        <div>
                            <label className={labelCls}>Pass score (%)</label>
                            <input type="number" min={0} max={100} className={inputCls} value={form.minScorePct} onChange={e => setForm({ ...form, minScorePct: Number(e.target.value) })} />
                        </div>
                        <div className="md:col-span-2">
                            <label className={labelCls}>Description</label>
                            <textarea className={`${inputCls} h-24 py-2`} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
                        </div>
                        <label className="flex items-center gap-2 text-sm text-primary-text">
                            <input type="checkbox" checked={form.isActive} onChange={e => setForm({ ...form, isActive: e.target.checked })} />
                            Open for applications
                        </label>
                        <label className="flex items-center gap-2 text-sm text-primary-text" title="Test positions are hidden from the public list; applications to them alert only the test recipients.">
                            <input type="checkbox" checked={!!form.isTest} onChange={e => setForm({ ...form, isTest: e.target.checked })} />
                            <FlaskConical className="h-4 w-4" /> Test position
                        </label>
                    </div>

                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <h2 className="text-sm font-bold text-primary-text">ATS requirements</h2>
                            <span className="text-xs text-muted">Total: {totalPoints} points</span>
                        </div>
                        <div className="space-y-2">
                            {form.requirements.map((r, i) => (
                                <div key={i} className="grid grid-cols-[1fr_auto_auto] sm:grid-cols-[1fr_80px_auto_auto] gap-2 items-center pb-2 sm:pb-0 border-b border-border sm:border-0 last:border-0">
                                    <input className={`${inputCls} col-span-3 sm:col-span-1`} value={r.label} onChange={e => setReq(i, { label: e.target.value })} placeholder="e.g. 5+ years facility management" aria-label={`Requirement ${i + 1}`} />
                                    <input type="number" min={1} max={100} className={`${inputCls} w-20`} value={r.points} onChange={e => setReq(i, { points: Number(e.target.value) })} aria-label={`Points for requirement ${i + 1}`} />
                                    <label className="flex items-center gap-1 text-xs text-primary-text whitespace-nowrap">
                                        <input type="checkbox" checked={r.mandatory} onChange={e => setReq(i, { mandatory: e.target.checked })} /> Mandatory
                                    </label>
                                    <button type="button" className="p-2 text-muted hover:text-red-600" aria-label={`Remove requirement ${i + 1}`}
                                        onClick={() => setForm(f => ({ ...f, requirements: f.requirements.filter((_, idx) => idx !== i) }))}>
                                        <Trash2 className="h-4 w-4" />
                                    </button>
                                </div>
                            ))}
                        </div>
                        <button type="button" className="mt-2 text-sm font-semibold text-accent"
                            onClick={() => setForm(f => ({ ...f, requirements: [...f.requirements, { label: '', points: 10, mandatory: false }] }))}>
                            + Add requirement
                        </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-border">
                        {savedPosition ? (
                            <button type="button" className="text-sm font-semibold text-accent flex items-center gap-1"
                                onClick={() => setShareOpen(o => !o)} aria-expanded={shareOpen}>
                                <Share2 className="h-4 w-4" /> {shareOpen ? 'Hide share options' : 'Share / get apply links'}
                            </button>
                        ) : <span />}
                        <Button className="w-full sm:w-auto" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-2" />{saving ? 'Saving…' : 'Save position'}</Button>
                    </div>
                    {savedPosition && shareOpen && <SharePanel position={savedPosition} onClose={() => setShareOpen(false)} />}
                </section>
            </div>
        </div>
    );
};

export default PositionsPage;
