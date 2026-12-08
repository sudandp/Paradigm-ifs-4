import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';

/**
 * Shared dialog behaviour for any modal / popup / bottom sheet.
 *
 *   const dialogRef = useDialog(isOpen, onClose);
 *   <div ref={dialogRef} className="fixed inset-0 ...">...</div>
 *
 * While open:
 *  - Escape closes the top-most dialog only (nested dialogs close one at a time).
 *  - Android hardware back closes the top-most dialog (see closeTopDialog, wired in App.tsx).
 *  - Tab / Shift+Tab focus stays inside the dialog.
 *  - Page scroll behind the dialog is locked (ref-counted across nested dialogs).
 *  - role="dialog" and aria-modal="true" are set if missing.
 * On close, focus returns to the element that opened it.
 *
 * Pass `onClose` as undefined for a dialog that must not be dismissed (forced update, etc.).
 */

type Entry = { close: () => boolean };

const stack: Entry[] = [];
let scrollLocks = 0;
let savedOverflow = '';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const focusableIn = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );

/** Closes the top-most open dialog. Returns true if one was open (so callers can stop there). */
export function closeTopDialog(): boolean {
  const top = stack[stack.length - 1];
  return top ? top.close() : false;
}

export function hasOpenDialog(): boolean {
  return stack.length > 0;
}

export function useDialog<T extends HTMLElement = HTMLDivElement>(
  isOpen: boolean | undefined,
  onClose?: () => void,
) {
  const ref = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    const entry: Entry = {
      close: () => {
        if (!closeRef.current) return true; // non-dismissable: swallow back/escape
        closeRef.current();
        return true;
      },
    };
    stack.push(entry);

    if (scrollLocks++ === 0) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    const opener = document.activeElement as HTMLElement | null;

    // Move focus into the dialog without popping the mobile keyboard:
    // focus the container itself unless something inside (e.g. autoFocus) already has it.
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      if (!el.hasAttribute('role')) el.setAttribute('role', 'dialog');
      if (!el.hasAttribute('aria-modal')) el.setAttribute('aria-modal', 'true');
      if (el.contains(document.activeElement)) return;
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.style.outline = 'none';
      el.focus({ preventScroll: true });
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== entry) return;
      if (e.key === 'Escape') {
        if (closeRef.current) {
          e.stopPropagation();
          closeRef.current();
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const el = ref.current;
      if (!el) return;
      const items = focusableIn(el);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !el.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    // Bottom sheets (data-sheet + data-sheet-panel, phone, native app): drag down from the
    // top of the sheet to close it. Starts only within the top 64px (handle + header) and
    // only when the sheet is scrolled to the top, so form fields and scrolling still work.
    let detachSwipe: (() => void) | undefined;
    const swipeRaf = requestAnimationFrame(() => {
      const root = ref.current;
      if (!root || !root.hasAttribute('data-sheet') || !Capacitor.isNativePlatform() || window.innerWidth >= 768) return;
      const panel = root.querySelector<HTMLElement>(':scope > [data-sheet-panel]');
      if (!panel) return;
      let startY: number | null = null;
      let offset = 0;
      const onStart = (e: TouchEvent) => {
        if (!closeRef.current || panel.scrollTop > 0) return;
        if (e.touches[0].clientY - panel.getBoundingClientRect().top > 64) return;
        startY = e.touches[0].clientY;
        offset = 0;
        panel.style.transition = 'none';
      };
      const onMove = (e: TouchEvent) => {
        if (startY === null) return;
        offset = Math.max(0, e.touches[0].clientY - startY);
        panel.style.transform = `translateY(${offset}px)`;
      };
      const onEnd = () => {
        if (startY === null) return;
        startY = null;
        panel.style.transition = 'transform 200ms ease-out';
        if (offset > 110 && closeRef.current) {
          panel.style.transform = 'translateY(100%)';
          const close = closeRef.current;
          setTimeout(() => close(), 180);
        } else {
          panel.style.transform = '';
        }
      };
      panel.addEventListener('touchstart', onStart, { passive: true });
      panel.addEventListener('touchmove', onMove, { passive: true });
      panel.addEventListener('touchend', onEnd, { passive: true });
      detachSwipe = () => {
        panel.removeEventListener('touchstart', onStart);
        panel.removeEventListener('touchmove', onMove);
        panel.removeEventListener('touchend', onEnd);
      };
    });

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(swipeRaf);
      detachSwipe?.();
      document.removeEventListener('keydown', onKeyDown);
      const i = stack.lastIndexOf(entry);
      if (i !== -1) stack.splice(i, 1);
      if (--scrollLocks === 0) document.body.style.overflow = savedOverflow;
      if (opener && document.contains(opener) && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  return ref;
}

export default useDialog;
