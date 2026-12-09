import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Briefcase, Plus, Trash2, Save, Copy, RefreshCw, FlaskConical } from 'lucide-react';
import Button from '../../components/ui/Button';
import { hrmApi, type HrmPosition, type HrmPositionInput } from '../../services/hrm.api';
import { safeCopyToClipboard } from '../../utils/clipboardHelper';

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

const applyLink = (id: string) => `${window.location.origin}${window.location.pathname}#/public/apply?position=${id}`;

const inputCls = 'w-full h-10 px-3 bg-page border border-border rounded-xl text-sm text-primary-text outline-none focus:ring-2 focus:ring-accent/20';
const labelCls = 'block text-[11px] font-bold uppercase tracking-wider text-muted mb-1';

/** HR: open positions and their ATS requirement checklist (points per requirement). */
const PositionsPage: React.FC = () => {
    const [positions, setPositions] = useState<HrmPosition[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [form, setForm] = useState<HrmPositionInput>(emptyForm());
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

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
        <div className="p-4 md:p-6 space-y-6">
            <div className="flex items-center justify-between gap-4 flex-wrap">
                <div>
                    <h1 className="text-2xl font-bold text-primary-text">Positions & ATS</h1>
                    <p className="text-sm text-muted">Open positions, their requirement checklist and points. Applicants are scored against this list.</p>
                </div>
                <div className="flex gap-2">
                    <Button variant="secondary" onClick={() => load()}><RefreshCw className="h-4 w-4 mr-2" />Refresh</Button>
                    <Button onClick={() => { setSelectedId(null); setForm(emptyForm()); }}><Plus className="h-4 w-4 mr-2" />New position</Button>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-6">
                <aside className="bg-card border border-border rounded-2xl p-3 space-y-2 h-fit">
                    {loading && <p className="text-sm text-muted p-2">Loading…</p>}
                    {!loading && positions.length === 0 && <p className="text-sm text-muted p-2">No positions yet.</p>}
                    {positions.map(p => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => { setSelectedId(p.id); setForm(toForm(p)); }}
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

                <section className="bg-card border border-border rounded-2xl p-5 space-y-5">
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
                                <div key={i} className="grid grid-cols-[1fr_80px_auto_auto] gap-2 items-center">
                                    <input className={inputCls} value={r.label} onChange={e => setReq(i, { label: e.target.value })} placeholder="e.g. 5+ years facility management" aria-label={`Requirement ${i + 1}`} />
                                    <input type="number" min={1} max={100} className={inputCls} value={r.points} onChange={e => setReq(i, { points: Number(e.target.value) })} aria-label={`Points for requirement ${i + 1}`} />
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
                        {selectedId ? (
                            <button type="button" className="text-sm text-accent flex items-center gap-1"
                                onClick={() => { safeCopyToClipboard(applyLink(selectedId)); toast.success('Apply link copied'); }}>
                                <Copy className="h-4 w-4" /> Copy apply link
                            </button>
                        ) : <span />}
                        <Button onClick={save} disabled={saving}><Save className="h-4 w-4 mr-2" />{saving ? 'Saving…' : 'Save position'}</Button>
                    </div>
                </section>
            </div>
        </div>
    );
};

export default PositionsPage;
