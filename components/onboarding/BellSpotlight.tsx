/**
 * One-time spotlight on the mobile header's notification bell.
 *
 * Blurs and dims the screen except for a ring around the bell, with a line down to a callout.
 * Shown once per user per device (localStorage). Tap the ring to open notifications; tap
 * anywhere else (or "Got it") to dismiss. Not shown while the Operations Guide tour runs; the
 * late-arrival gate (z-[9999]) sits above it.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useTutorialStore } from '../../store/tutorialStore';
import { useNotificationStore } from '../../store/notificationStore';

const SEEN_KEY = (userId: string) => `paradigm_bell_spotlight_seen:${userId}`;
const ANCHOR_SELECTOR = '[data-bell-anchor]';
const SHOW_DELAY_MS = 1500;
const RING_PAD = 6; // px of breathing room between the bell and the ring
const LINE = 44;    // connector length (px)
// Inline colours: the app's dark theme remaps Tailwind's white/slate utility classes.
const WHITE = '#ffffff';
const INK = '#0f172a';
const MUTED = '#475569';
const BRAND = '#047857';

interface Rect { cx: number; cy: number; r: number }

const readSeen = (userId: string) => {
  try { return localStorage.getItem(SEEN_KEY(userId)) === '1'; } catch { return true; }
};

const BellSpotlight: React.FC = () => {
  const userId = useAuthStore((s) => s.user?.id);
  const tourActive = useTutorialStore((s) => s.isActive);
  const setIsPanelOpen = useNotificationStore((s) => s.setIsPanelOpen);
  const [rect, setRect] = useState<Rect | null>(null);
  const [open, setOpen] = useState(false);

  const measure = useCallback((): Rect | null => {
    const el = document.querySelector(ANCHOR_SELECTOR) as HTMLElement | null;
    if (!el) return null;
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || b.bottom <= 0 || b.top >= window.innerHeight) return null; // header hidden
    return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, r: Math.max(b.width, b.height) / 2 + RING_PAD };
  }, []);

  // Wait until the bell is on screen, then show once.
  useEffect(() => {
    if (!userId || tourActive || readSeen(userId)) return;
    let cancelled = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      poll = setInterval(() => {
        const r = measure();
        if (cancelled || !r) return;
        clearInterval(poll);
        setRect(r);
        setOpen(true);
      }, 300);
    }, SHOW_DELAY_MS);
    return () => { cancelled = true; clearTimeout(start); if (poll) clearInterval(poll); };
  }, [userId, tourActive, measure]);

  // Follow the bell on resize / rotation.
  useEffect(() => {
    if (!open) return;
    const onResize = () => { const r = measure(); if (r) setRect(r); };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => { window.removeEventListener('resize', onResize); window.removeEventListener('orientationchange', onResize); };
  }, [open, measure]);

  const dismiss = useCallback((openPanel = false) => {
    if (userId) { try { localStorage.setItem(SEEN_KEY(userId), '1'); } catch { /* private mode */ } }
    setOpen(false);
    if (openPanel) setIsPanelOpen(true);
  }, [userId, setIsPanelOpen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, dismiss]);

  if (!open || !rect || tourActive) return null;

  const hole = `radial-gradient(circle at ${rect.cx}px ${rect.cy}px, transparent ${rect.r}px, #000 ${rect.r + 1}px)`;
  const lineTop = rect.cy + rect.r;
  const badgeTop = lineTop + LINE;
  // Keep the callout on screen: anchor it under the bell, clamped to the viewport edges.
  const cardWidth = Math.min(280, window.innerWidth - 32);
  const cardLeft = Math.max(16, Math.min(rect.cx - cardWidth + 28, window.innerWidth - cardWidth - 16));

  return (
    <div
      className="fixed inset-0 z-[9990]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bell-spotlight-title"
      onClick={() => dismiss()}
    >
      {/* Blur + dim everywhere except the hole around the bell */}
      <div
        className="absolute inset-0 bg-black/55 backdrop-blur-[3px]"
        style={{ WebkitMaskImage: hole, maskImage: hole }}
      />

      {/* Ring: tap to open notifications */}
      <button
        type="button"
        aria-label="Open notifications"
        onClick={(e) => { e.stopPropagation(); dismiss(true); }}
        className="absolute rounded-full border-2 shadow-[0_0_0_4px_rgba(255,255,255,0.15)] animate-[pulse_2s_ease-in-out_infinite]"
        style={{ left: rect.cx - rect.r, top: rect.cy - rect.r, width: rect.r * 2, height: rect.r * 2, borderColor: WHITE }}
      />

      {/* Connector line + bell badge */}
      <div className="absolute w-0.5" style={{ left: rect.cx - 1, top: lineTop, height: LINE, background: WHITE }} aria-hidden="true" />
      <div
        className="absolute w-10 h-10 -translate-x-1/2 rounded-full flex items-center justify-center shadow-lg"
        style={{ left: rect.cx, top: badgeTop, background: WHITE, color: INK }}
        aria-hidden="true"
      >
        <Bell className="w-5 h-5" fill="currentColor" />
      </div>

      {/* Callout */}
      <div
        className="absolute rounded-2xl shadow-2xl p-4"
        style={{ left: cardLeft, top: badgeTop + 52, width: cardWidth, background: WHITE, color: INK }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* div, not h2: index.css forces dark-theme heading colours with !important */}
        <div id="bell-spotlight-title" role="heading" aria-level={2} className="font-bold text-[15px]" style={{ color: INK }}>Your notifications live here</div>
        <p className="text-[13px] mt-1 leading-snug" style={{ color: MUTED }}>
          Leave approvals, late-arrival updates and alerts show up on the bell. Tap it anytime to see them.
        </p>
        <div className="flex justify-end gap-2 mt-3">
          <button type="button" onClick={() => dismiss(true)} className="px-3 py-1.5 rounded-lg text-[13px] font-semibold" style={{ color: BRAND }}>
            Open now
          </button>
          <button type="button" onClick={() => dismiss()} className="px-3 py-1.5 rounded-lg text-[13px] font-semibold" style={{ background: BRAND, color: WHITE }}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};

export default BellSpotlight;
