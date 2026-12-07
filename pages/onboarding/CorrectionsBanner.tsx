import React, { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { OnboardingStep } from '../../types';
import { useRouteStepComments } from '../../contexts/OnboardingDataSourceContext';
import type { ReviewComment } from '../../services/onboardingDataSource';

const HIGHLIGHT_CLASSES = ['ring-2', 'ring-amber-400', 'ring-offset-1', 'rounded-md'];

const humanizeFieldKey = (fieldKey: string): string => {
    const last = fieldKey.split('.').pop() || fieldKey;
    return last
        .replace(/([A-Z])/g, ' $1')
        .replace(/[_-]+/g, ' ')
        .replace(/^./, s => s.toUpperCase())
        .trim();
};

/** Find the input for a comment's fieldKey ("ifscCode", "bank.ifscCode", "family.0.name" …). */
const findFieldElement = (root: ParentNode, fieldKey: string): HTMLElement | null => {
    const candidates = Array.from(new Set([fieldKey, fieldKey.split('.').slice(1).join('.'), fieldKey.split('.').pop() || '']))
        .filter(Boolean);
    const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&'));
    for (const key of candidates) {
        const el = root.querySelector<HTMLElement>(`#${esc(key)}`) || root.querySelector<HTMLElement>(`[name="${esc(key)}"]`);
        if (el) return el;
    }
    return null;
};

/**
 * Corrections banner shown at the top of a step when HR requested changes (candidate mode).
 * Renders nothing when there are no open comments (always the case in internal mode).
 * Also highlights the inputs whose id/name matches a comment's fieldKey.
 */
const CorrectionsBanner: React.FC<{ step: OnboardingStep; className?: string }> = ({ step, className = '' }) => {
    const comments = useRouteStepComments(step);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (comments.length === 0) return;
        const highlighted: HTMLElement[] = [];
        const apply = () => {
            const root: ParentNode = ref.current?.closest('form') || document;
            comments.forEach((c: ReviewComment) => {
                if (!c.fieldKey) return;
                const el = findFieldElement(root, c.fieldKey);
                if (el && !highlighted.includes(el)) {
                    el.classList.add(...HIGHLIGHT_CLASSES);
                    el.setAttribute('data-hr-comment', c.comment);
                    el.title = `HR: ${c.comment}`;
                    highlighted.push(el);
                }
            });
        };
        apply();
        // Inputs inside conditional sections can mount slightly later.
        const timer = window.setTimeout(apply, 400);
        return () => {
            clearTimeout(timer);
            highlighted.forEach(el => {
                el.classList.remove(...HIGHLIGHT_CLASSES);
                el.removeAttribute('data-hr-comment');
                el.removeAttribute('title');
            });
        };
    }, [comments]);

    if (comments.length === 0) return null;

    const focusField = (fieldKey?: string | null) => {
        if (!fieldKey) return;
        const root: ParentNode = ref.current?.closest('form') || document;
        const el = findFieldElement(root, fieldKey);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            (el as HTMLInputElement).focus?.();
        }
    };

    return (
        <div
            ref={ref}
            role="alert"
            className={`mb-6 p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 dark:bg-amber-950/30 dark:border-amber-700 dark:text-amber-100 ${className}`}
        >
            <div className="flex items-start gap-3">
                <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold">HR has requested changes in this section</h4>
                    <ul className="mt-2 space-y-1.5 text-sm">
                        {comments.map(c => (
                            <li key={c.id} className="flex flex-wrap gap-1">
                                {c.fieldKey && (
                                    <button
                                        type="button"
                                        onClick={() => focusField(c.fieldKey)}
                                        className="font-semibold underline decoration-dotted underline-offset-2 hover:text-amber-700"
                                    >
                                        {humanizeFieldKey(c.fieldKey)}:
                                    </button>
                                )}
                                <span>{c.comment}</span>
                            </li>
                        ))}
                    </ul>
                    <p className="mt-2 text-xs opacity-80">Update the highlighted details and continue.</p>
                </div>
            </div>
        </div>
    );
};

export default CorrectionsBanner;
