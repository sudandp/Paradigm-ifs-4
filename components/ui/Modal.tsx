import React, { useId } from 'react';
import { createPortal } from 'react-dom';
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

    if (!isOpen) return null;

    return createPortal(
        <div ref={dialogRef} className={`fixed inset-0 z-[999] flex items-center justify-center ${backdropClassName || 'bg-black bg-opacity-50'}`} aria-modal="true" role="dialog" aria-labelledby={titleId}>
            {/* Full screen on mobile, centered modal on desktop */}
            <div className={`shadow-card flex flex-col overflow-hidden w-full max-w-full h-full md:w-full md:h-auto ${maxWidth} md:max-h-[90vh] md:rounded-xl md:animate-fade-in-scale ${containerClassName || 'bg-card'}`}>
                {/* Header */}
                <div className={`flex-shrink-0 px-5 modal-header-safe pb-4 md:px-6 md:py-4 flex items-center justify-between ${headerClassName || 'border-b border-border'}`}>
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
