import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import Header from './Header';
import BottomNav from './BottomNav';
import { NotificationPanel } from '../notifications/NotificationPanel';
import { useNotificationStore } from '../../store/notificationStore';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useLoadingScreenStore } from '../../store/loadingScreenStore';
import ReferralModal from '../modals/ReferralModal';
import { SpotlightTutorialOverlay } from '../tutorial/SpotlightTutorialOverlay';
import { InteractiveTutorialSimulator } from '../tutorial/InteractiveTutorialSimulator';
import { APP_VERSION } from '../../src/config/appVersion';
import { OfflineStatusBanner } from '../offline/OfflineStatusBanner';
import FloatingChatbotWidget from '../assist/FloatingChatbotWidget';

const MobileLayout: React.FC = () => {
    const store = useSettingsStore();
    const appVersion = APP_VERSION || store.apiSettings.appVersion || '20.3.0';
    const location = useLocation();
    const navigate = useNavigate();
    const tapCountRef = useRef(0);
    const tapTimerRef = useRef<NodeJS.Timeout | null>(null);

    const handleVersionTap = () => {
        tapCountRef.current += 1;
        if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
        if (tapCountRef.current >= 5) {
            tapCountRef.current = 0;
            navigate('/settings/offline-diagnostics');
        } else {
            tapTimerRef.current = setTimeout(() => {
                tapCountRef.current = 0;
            }, 1500);
        }
    };
    const { fetchNotifications, isPanelOpen, setIsPanelOpen } = useNotificationStore();
    const panelDialogRef = useDialog(isPanelOpen, () => setIsPanelOpen(false));
    const { user } = useAuthStore();
    const isMobileHome = location.pathname === '/mobile-home' || location.pathname === '/';
    const [isHeaderVisible, setIsHeaderVisible] = useState(!isMobileHome);
    const lastScrollY = useRef(0);
    const ticking = useRef(false);
    const isFullScreenLoading = useLoadingScreenStore((s) => s.isFullScreenLoading);
    const mainRef = useRef<HTMLDivElement>(null);
    const touchStartY = useRef<number | null>(null);
    const touchStartX = useRef<number | null>(null);
    const autoHideTimerRef = useRef<NodeJS.Timeout | null>(null);

    // Initial state per route: On MobileHome, start hidden as Image 1. On other pages, start visible.
    useEffect(() => {
        if (isMobileHome) {
            setIsHeaderVisible(false);
        } else {
            setIsHeaderVisible(true);
        }
        lastScrollY.current = 0;
        if (autoHideTimerRef.current) {
            clearTimeout(autoHideTimerRef.current);
            autoHideTimerRef.current = null;
        }
    }, [location.pathname, isMobileHome]);

    // Keep header visible if notification panel is open; auto-hide when closed if on MobileHome
    useEffect(() => {
        if (isPanelOpen) {
            if (autoHideTimerRef.current) {
                clearTimeout(autoHideTimerRef.current);
                autoHideTimerRef.current = null;
            }
            setIsHeaderVisible(true);
        } else if (isMobileHome && isHeaderVisible) {
            if (autoHideTimerRef.current) clearTimeout(autoHideTimerRef.current);
            autoHideTimerRef.current = setTimeout(() => {
                setIsHeaderVisible(false);
            }, 2000);
        }
    }, [isPanelOpen, isMobileHome]);

    // Pull-down reveal handler
    const triggerPullReveal = React.useCallback(() => {
        setIsHeaderVisible(true);
        fetchNotifications();
        if (isMobileHome) {
            if (autoHideTimerRef.current) clearTimeout(autoHideTimerRef.current);
            autoHideTimerRef.current = setTimeout(() => {
                if (!useNotificationStore.getState().isPanelOpen) {
                    setIsHeaderVisible(false);
                }
            }, 2600);
        }
    }, [isMobileHome, fetchNotifications]);

    // Pull-down gesture detection (Touch, Mouse drag, and Wheel)
    useEffect(() => {
        const el = mainRef.current;
        if (!el) return;

        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length === 1) {
                touchStartY.current = e.touches[0].clientY;
                touchStartX.current = e.touches[0].clientX;
            }
        };

        const onTouchMove = (e: TouchEvent) => {
            if (touchStartY.current === null || touchStartX.current === null) return;
            const currentY = e.touches[0].clientY;
            const currentX = e.touches[0].clientX;
            const diffY = currentY - touchStartY.current;
            const diffX = Math.abs(currentX - touchStartX.current);

            // If at the very top and pulling down vertically
            if (el.scrollTop <= 5 && diffY > 30 && diffY > diffX * 1.2) {
                triggerPullReveal();
            }
        };

        const onTouchEnd = () => {
            touchStartY.current = null;
            touchStartX.current = null;
        };

        // Mouse drag support for DevTools emulation
        let isMouseDown = false;
        const onMouseDown = (e: MouseEvent) => {
            if (el.scrollTop <= 5) {
                isMouseDown = true;
                touchStartY.current = e.clientY;
            }
        };

        const onMouseMove = (e: MouseEvent) => {
            if (!isMouseDown || touchStartY.current === null) return;
            const diffY = e.clientY - touchStartY.current;
            if (el.scrollTop <= 5 && diffY > 30) {
                triggerPullReveal();
            }
        };

        const onMouseUp = () => {
            isMouseDown = false;
            touchStartY.current = null;
        };

        // Wheel event support when at top
        const onWheel = (e: WheelEvent) => {
            if (el.scrollTop <= 0 && e.deltaY < -20) {
                triggerPullReveal();
            }
        };

        el.addEventListener('touchstart', onTouchStart, { passive: true });
        el.addEventListener('touchmove', onTouchMove, { passive: true });
        el.addEventListener('touchend', onTouchEnd, { passive: true });
        el.addEventListener('mousedown', onMouseDown);
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        el.addEventListener('wheel', onWheel, { passive: true });

        return () => {
            el.removeEventListener('touchstart', onTouchStart);
            el.removeEventListener('touchmove', onTouchMove);
            el.removeEventListener('touchend', onTouchEnd);
            el.removeEventListener('mousedown', onMouseDown);
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            el.removeEventListener('wheel', onWheel);
        };
    }, [triggerPullReveal]);

    // Scroll listener for auto-hiding
    useEffect(() => {
        const handleScroll = () => {
            if (!ticking.current && mainRef.current) {
                window.requestAnimationFrame(() => {
                    if (!mainRef.current) {
                        ticking.current = false;
                        return;
                    }
                    const currentScrollY = mainRef.current.scrollTop;
                    
                    if (isMobileHome) {
                        // On MobileHome, hide header as soon as user scrolls down
                        if (currentScrollY > 15) {
                            setIsHeaderVisible(false);
                            if (autoHideTimerRef.current) {
                                clearTimeout(autoHideTimerRef.current);
                                autoHideTimerRef.current = null;
                            }
                        }
                    } else {
                        // On other pages, show when at the top, hide when scrolling down
                        if (currentScrollY <= 20) {
                            setIsHeaderVisible(true);
                        } else {
                            setIsHeaderVisible(false);
                        }
                    }

                    lastScrollY.current = currentScrollY;
                    ticking.current = false;
                });
                ticking.current = true;
            }
        };

        const mainElement = mainRef.current;
        if (mainElement) {
            mainElement.addEventListener('scroll', handleScroll, { passive: true });
        }
        return () => {
            if (mainElement) {
                mainElement.removeEventListener('scroll', handleScroll);
            }
        };
    }, [isMobileHome]);

    useEffect(() => {
        if (user) {
            fetchNotifications();
        }
    }, [user, fetchNotifications]);

    return (
        <div className="flex flex-col h-screen overflow-hidden bg-[#041b0f]">

            {/* Mobile Header - Auto-hide on scroll & pull-down reveal */}
             {!isFullScreenLoading &&
              !location.pathname.startsWith('/onboarding/') && 
              !location.pathname.startsWith('/finance/attendance/add') && 
              !location.pathname.startsWith('/finance/attendance/edit') && 
              !location.pathname.startsWith('/finance/site-tracker/add') && 
              !location.pathname.startsWith('/finance/site-tracker/edit') && 
              !location.pathname.startsWith('/referral/') && (
                <div
                    className={`fixed top-0 left-0 right-0 z-50 transition-transform duration-300 ease-out pointer-events-none ${
                        isHeaderVisible ? 'translate-y-0' : '-translate-y-full'
                    }`}
                >
                    <div 
                        className="bg-[#041b0f]/95 backdrop-blur-md border-b border-emerald-900/30 pb-1.5 px-3 sm:px-4 max-w-lg mx-auto"
                        style={{
                            paddingTop: 'max(calc(var(--pt-safe, 0px) + 0.375rem), 0.625rem)'
                        }}
                    >
                        <Header />
                    </div>
                </div>
            )}

            <main
                ref={mainRef}
                className={`flex-1 flex flex-col min-h-0 overflow-y-auto transition-[padding] duration-300 ease-out ${
                    location.pathname.startsWith('/referral/') 
                        ? 'px-0 pt-0' 
                        : (location.pathname.startsWith('/onboarding/') || location.pathname.startsWith('/finance/attendance/add') || location.pathname.startsWith('/finance/attendance/edit') || location.pathname.startsWith('/finance/site-tracker/add') || location.pathname.startsWith('/finance/site-tracker/edit'))
                            ? 'px-0 pt-0'
                            : isMobileHome
                                ? (isHeaderVisible ? 'px-0 pt-[calc(3.75rem+env(safe-area-inset-top))]' : 'px-0 pt-0')
                                : 'px-0 pt-[calc(4.75rem+env(safe-area-inset-top))]'
                }`}
                style={{ 
                    paddingTop: (location.pathname.startsWith('/onboarding/') || location.pathname.startsWith('/finance/attendance/add') || location.pathname.startsWith('/finance/attendance/edit') || location.pathname.startsWith('/finance/site-tracker/add') || location.pathname.startsWith('/finance/site-tracker/edit'))
                        ? 'calc(0.75rem + max(var(--safe-area-inset-top, 0px), env(safe-area-inset-top, 0px)))'
                        : undefined,
                    paddingBottom: (location.pathname.includes('/add') || location.pathname.includes('/edit') || location.pathname.startsWith('/referral/') || location.pathname.startsWith('/onboarding/'))
                        ? 'calc(2.5rem + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)))' 
                        : 'calc(8.5rem + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)))' 
                }}
            >
                <OfflineStatusBanner variant="card" />
                <div className="w-full flex-1 flex flex-col">
                    <Outlet />
                </div>
                
                {/* App Version Footer - Shown only on Mobile Home at the bottom of the feed */}
                {!isFullScreenLoading && isMobileHome && (
                <div className="mt-auto shrink-0 pt-4 pb-2 flex flex-col items-center justify-center opacity-30 select-none text-center">
                    <div className="h-[1px] w-8 bg-gradient-to-r from-transparent via-white/40 to-transparent mb-1.5" />
                    <p 
                        onClick={handleVersionTap}
                        className="text-[11px] text-white font-semibold tracking-[0.1em] uppercase mb-0.5 cursor-pointer active:scale-95 transition-transform"
                        title="App version (tap 5 times for offline diagnostics)"
                    >
                        Paradigm FMS Services v{appVersion}
                    </p>
                    <p className="text-[11px] text-white/70 tracking-normal leading-relaxed">
                        © All rights reserved. Developed by Sudhan<br />
                        <a href="mailto:sudhan@paradigmfms.com" className="active:text-emerald-400">sudhan@paradigmfms.com</a>
                    </p>
                </div>
                )}

                {/* Safe Bottom Clearance Spacer: ensures content & footer scroll completely above BottomNav, FAB & Refer badge */}
                {!isFullScreenLoading && (
                    <div 
                        className="shrink-0 w-full pointer-events-none"
                        style={{ 
                            height: (location.pathname.includes('/add') || location.pathname.includes('/edit') || location.pathname.startsWith('/referral/') || location.pathname.startsWith('/onboarding/'))
                                ? 'calc(2.5rem + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)))'
                                : 'calc(9.5rem + max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px)))'
                        }} 
                    />
                )}
            </main>

            {/* Bottom Navigation */}
            {!isFullScreenLoading &&
             !location.pathname.includes('/add') && 
             !location.pathname.includes('/edit') && 
             !location.pathname.startsWith('/referral/') && 
             !location.pathname.startsWith('/onboarding/') && (
                <BottomNav />
            )}

            {/* Paradigm Assist 3D Floating Robot Companion for Mobile */}
            {!isFullScreenLoading && 
             location.pathname !== '/assist' && 
             !location.pathname.includes('/add') && 
             !location.pathname.includes('/edit') && 
             !location.pathname.startsWith('/referral/') && 
             !location.pathname.startsWith('/onboarding/') && (
                <FloatingChatbotWidget isMobile={true} />
            )}



            {/* Notification Panel Overlay */}
            {isPanelOpen && (
                <div ref={panelDialogRef} className="fixed inset-0 z-[100] animate-slide-in-right">
                    <NotificationPanel isOpen={isPanelOpen} onClose={() => setIsPanelOpen(false)} isMobile={true} />
                </div>
            )}

            {/* Referral Modal, Spotlight Tutorial & Interactive Simulation Lab */}
            <ReferralModal />
            <SpotlightTutorialOverlay />
            <InteractiveTutorialSimulator />
        </div>
    );
};

export default MobileLayout;
