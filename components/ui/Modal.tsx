import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import Button from './Button';
import { useDialog } from '../../hooks/useDialog';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm?: () => void;
    title: string;
    children: React.ReactNode;
    confirmButtonVariant?: 'primary' | 'secondary' | 'outline' | 'danger' | 'icon';
    confirmButtonText?: string;
    isConfirming?: boolean;
    isLoading?: boolean; // Alias for isConfirming
    maxWidth?: string; // Optional custom max-width
    extraActions?: React.ReactNode; // Optional extra buttons
    footer?: React.ReactNode; // Optional full footer override
    hideFooter?: boolean;
    containerClassName?: string;
    headerClassName?: string;
    titleClassName?: string;
    contentClassName?: string;
    backdropClassName?: string;
}

const Modal: React.FC<ModalProps> = ({ 
    isOpen, 
    onClose, 
    onConfirm, 
    title, 
    children, 
    confirmButtonVariant = 'danger', 
    confirmButtonText = 'Confirm', 
    isConfirming = false, 
    isLoading, 
    maxWidth = 'md:max-w-md', 
    extraActions, 
    footer, 
    hideFooter = false,
    containerClassName,
    headerClassName,
    titleClassName,
    contentClassName,
    backdropClassName
}) => {
    // Use isLoading if provided, otherwise fall back to isConfirming
    const loading = isLoading !== undefined ? isLoading : isConfirming;
    const titleId = useId();
    // Escape / Android back / focus trap / scroll lock. Don't allow dismissal mid-submit.
    const dialogRef = useDialog(isOpen, loading ? undefined : onClose);

    // In the Android/iOS app on a phone, show as a bottom sheet: slides up from the bottom,
    // has a grab handle, and closes on a downward swipe or a tap outside. Tablets and the
    // website keep the existing layout.
    const asSheet = Capacitor.isNativePlatform() && typeof window !== 'undefined' && window.innerWidth < 768;
    const sheetRef = useRef<HTMLDivElement>(null);
    const dragStartY = useRef<number | null>(null);
    const dragOffset = useRef(0);
    const canDismiss = !loading;

    const onDragStart = (e: React.TouchEvent) => {
        if (!asSheet || !canDismiss) return;
        dragStartY.current = e.touches[0].clientY;
        dragOffset.current = 0;
        if (sheetRef.current) sheetRef.current.style.transition = 'none';
    };
    const onDragMove = (e: React.TouchEvent) => {
        if (dragStartY.current === null || !sheetRef.current) return;
        dragOffset.current = Math.max(0, e.touches[0].clientY - dragStartY.current);
        sheetRef.current.style.transform = `translateY(${dragOffset.current}px)`;
    };
    const onDragEnd = () => {
        if (dragStartY.current === null || !sheetRef.current) return;
        dragStartY.current = null;
        const el = sheetRef.current;
        el.style.transition = 'transform 200ms ease-out';
        if (dragOffset.current > 110) {
            el.style.transform = 'translateY(100%)';
            setTimeout(onClose, 180);
        } else {
            el.style.transform = '';
        }
    };

    if (!isOpen) return null;

    return createPortal(
        <div
            ref={dialogRef}
            className={`fixed inset-0 z-[999] flex justify-center ${asSheet ? 'items-end animate-sheet-backdrop' : 'items-center'} ${backdropClassName || 'bg-black/50'}`}
            aria-modal="true"
            role="dialog"
            aria-labelledby={titleId}
            onClick={asSheet && canDismiss ? (e) => { if (e.target === e.currentTarget) onClose(); } : undefined}
        >
            {/* Bottom sheet in the phone app; full screen on mobile web; centered modal on desktop */}
            <div
                ref={sheetRef}
                className={`shadow-card flex flex-col overflow-hidden w-full max-w-full ${asSheet ? 'h-auto max-h-[92dvh] rounded-t-[22px] animate-sheet-up' : 'h-full'} md:w-full md:h-auto ${maxWidth} md:max-h-[90vh] md:rounded-xl md:animate-fade-in-scale ${containerClassName || 'bg-card'}`}
            >
                {asSheet && (
                    <div
                        className="flex-shrink-0 flex justify-center pt-2.5 pb-1 touch-none"
                        onTouchStart={onDragStart}
                        onTouchMove={onDragMove}
                        onTouchEnd={onDragEnd}
                        aria-hidden="true"
                    >
                        <div className="h-1.5 w-10 rounded-full bg-slate-400/50" />
                    </div>
                )}
                {/* Header */}
                <div
                    className={`flex-shrink-0 px-5 ${asSheet ? 'pt-2' : 'modal-header-safe'} pb-4 md:px-6 md:py-4 flex items-center justify-between ${headerClassName || 'border-b border-border'}`}
                    onTouchStart={onDragStart}
                    onTouchMove={onDragMove}
                    onTouchEnd={onDragEnd}
                >
                    <h3 id={titleId} className={`text-lg font-bold ${titleClassName || 'text-primary-text'}`}>{title}</h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ml-3"
                        aria-label="Close"
                    >
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                {/* Scrollable Content */}
                <div className={`flex-1 overflow-y-auto p-4 md:p-6 ${hideFooter ? 'modal-content-safe-bottom' : ''}`}>
                    <div className={`text-sm ${contentClassName || 'text-muted'}`}>
                        {children}
                    </div>
                </div>

                {/* Footer with Buttons */}
                {!hideFooter && (
                <div className="flex-shrink-0 px-5 pt-4 modal-footer-safe md:px-6 md:py-4 border-t border-border bg-card">
                    {footer ? footer : (
                        <div className="flex justify-end space-x-3">
                            {extraActions}
                            <Button
                                onClick={onClose}
                                variant="secondary"
                                disabled={loading}
                            >
                                Cancel
                            </Button>
                            {onConfirm && (
                                <Button
                                    onClick={onConfirm}
                                    variant={confirmButtonVariant}
                                    isLoading={loading}
                                >
                                    {confirmButtonText}
                                </Button>
                            )}
                        </div>
                    )}
                </div>
                )}
            </div>
        </div>,
        document.body
    );
};

export default Modal;
