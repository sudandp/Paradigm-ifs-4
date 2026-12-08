import React, { useContext, useEffect, useState } from 'react';
import PageSkeleton, { InPageLoadingContext } from './PageSkeleton';
import { createPortal } from 'react-dom';
import { useLoadingScreenStore } from '../../store/loadingScreenStore';
import { useThemeStore } from '../../store/themeStore';
import { useAuthStore } from '../../store/authStore';
import { isSecurityEmployee } from '../../utils/reportLogos';

interface LoadingScreenProps {
    message?: string;
    fullScreen?: boolean;
}

// In the native app's page area, a page loading its data shows a skeleton in place (the
// header and tab bar stay); everywhere else the branded loading screen is unchanged.
const LoadingScreen: React.FC<LoadingScreenProps> = (props) => {
    const inPage = useContext(InPageLoadingContext);
    return inPage ? <PageSkeleton /> : <BrandedLoadingScreen {...props} />;
};

const BrandedLoadingScreen: React.FC<LoadingScreenProps> = ({ message = 'Loading...', fullScreen = true }) => {
    const setFullScreenLoading = useLoadingScreenStore((s) => s.setFullScreenLoading);
    const { theme } = useThemeStore();
    
    // Auth Store for branding
    const user = useAuthStore((state) => state.user);
    const lastCompany = useAuthStore((state) => state.lastCompany);

    // Fast synchronous lookup in localStorage for cached session if store is hydrating or on cold start
    let cachedCompany = '';
    let cachedIsSecurity = false;
    try {
        if (typeof window !== 'undefined') {
            const storedAuth = localStorage.getItem('paradigm-auth-storage');
            if (storedAuth) {
                const parsed = JSON.parse(storedAuth);
                const u = parsed?.state?.user;
                const lastComp = parsed?.state?.lastCompany;
                if (lastComp) {
                    cachedCompany = lastComp;
                    const lComp = lastComp.toLowerCase();
                    if (lComp.includes('southwall') || lComp.includes('south wall') || lComp.includes('south-wall') || lComp.includes('swllp')) {
                        cachedIsSecurity = true;
                    }
                }
                if (u) {
                    const isSec = isSecurityEmployee({
                        role: u.role,
                        department: u.department,
                        empCode: u.biometricId || u.empCode,
                        company: u.societyName || u.organizationName || u.company
                    });
                    if (isSec) cachedIsSecurity = true;
                    cachedCompany = u.societyName || u.organizationName || u.company || cachedCompany || '';
                }
            }
            if (!cachedCompany) {
                cachedCompany = localStorage.getItem('paradigm_last_company') || '';
            }
            if (cachedCompany) {
                const lComp = cachedCompany.toLowerCase();
                if (lComp.includes('southwall') || lComp.includes('south wall') || lComp.includes('south-wall') || lComp.includes('swllp')) {
                    cachedIsSecurity = true;
                }
            }
        }
    } catch {
        // Fallback gracefully
    }

    const effectiveCompany = user?.societyName || user?.organizationName || (user as any)?.company || lastCompany || cachedCompany || '';
    const isExplicitParadigm = effectiveCompany.toLowerCase().includes('paradigm');

    // Check if the user belongs to Southwall by company name OR by security role / department / biometric ID (32xxx)
    const userIsSecurity = isSecurityEmployee({
        role: user?.role,
        department: user?.department,
        empCode: user?.biometricId || (user as any)?.empCode,
        company: effectiveCompany,
        designation: (user as any)?.designation
    }) || (!isExplicitParadigm && cachedIsSecurity);

    const lowerComp = effectiveCompany.toLowerCase();
    const isSouthWall = !isExplicitParadigm && (userIsSecurity ||
                        lowerComp.includes('south wall') || 
                        lowerComp.includes('southwall') || 
                        lowerComp.includes('south-wall') ||
                        lowerComp.includes('swllp') ||
                        lowerComp.startsWith('sw-') ||
                        lowerComp === 'sw');

    const brandName = isSouthWall ? "SOUTHWALL" : "PARADIGM";
    const subBrandName = isSouthWall ? "SECURITY" : "SERVICES";
    const logoSrc = isSouthWall ? "/South-Wall-Logo.png?v=1.0.3" : "/favicon.png";

    // Detect mobile breakpoint reactively
    const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 767);
    useEffect(() => {
        const mq = window.matchMedia('(max-width: 767px)');
        const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);

    // Signal MobileLayout to hide header/footer during fullscreen loading
    useEffect(() => {
        if (fullScreen) {
            setFullScreenLoading(true);
            return () => setFullScreenLoading(false);
        }
    }, [fullScreen, setFullScreenLoading]);

    const isDark = theme === 'dark';

    // Bottle green background for mobile, clean white background for web app
    const bgStyle: React.CSSProperties = isMobile
        ? { background: 'radial-gradient(circle at center, #0a3d23 0%, #041b0f 100%)' }
        : { background: isDark ? '#0f172a' : '#ffffff' };

    const textPrimary = isMobile
        ? 'text-white'
        : (isDark ? 'text-white' : 'text-slate-900');

    const textSub = isMobile
        ? (isSouthWall ? 'text-amber-300/90' : 'text-emerald-200/80')
        : (isDark ? (isSouthWall ? 'text-amber-400' : 'text-slate-500') : (isSouthWall ? 'text-blue-800' : 'text-slate-500'));

    const statusText = isMobile
        ? (isSouthWall ? 'text-blue-300' : 'text-emerald-400')
        : (isDark ? (isSouthWall ? 'text-blue-400' : 'text-emerald-400') : (isSouthWall ? 'text-blue-600' : 'text-emerald-600'));

    const barBg = isMobile
        ? (isSouthWall ? 'bg-[#051a2e] border border-blue-900/50' : 'bg-[#041b0f] border border-emerald-900/40')
        : (isDark ? 'bg-slate-800 border border-slate-700' : 'bg-slate-100 border border-slate-200');

    const barFill = isSouthWall
        ? 'bg-gradient-to-r from-[#2563eb] via-[#fbbf24] to-[#2563eb]'
        : 'bg-gradient-to-r from-[#22c55e] via-[#16a34a] to-[#22c55e]';
    const dotColor = isSouthWall ? 'bg-[#38bdf8]' : 'bg-[#16a34a]';

    const containerClass = fullScreen
        ? `fixed inset-0 overflow-hidden flex items-center justify-center font-['Inter',_sans-serif] desktop-scaled ls-container-animate`
        : `relative overflow-hidden flex flex-col items-center justify-center min-h-[400px] w-full font-['Inter',_sans-serif] rounded-xl shadow-2xl transition-all duration-300 desktop-scaled ls-container-animate`;

    const content = (
        <div className={containerClass} style={{ ...bgStyle, zIndex: 999999 }}>
            <style>{`
                @keyframes ls-fade-in-container {
                    from { opacity: 0; transform: scale(0.99); }
                    to { opacity: 1; transform: scale(1); }
                }
                .ls-container-animate {
                    animation: ls-fade-in-container 0.7s cubic-bezier(0.16, 1, 0.3, 1) forwards;
                }

                @keyframes ls-breathe {
                    0%, 100% { transform: scale(1); filter: drop-shadow(0 4px 20px rgba(34, 197, 94, 0.06)); }
                    50%       { transform: scale(1.15); filter: drop-shadow(0 12px 28px rgba(34, 197, 94, 0.25)); }
                }
                .ls-breathe-wrapper {
                    animation: ls-breathe 2.5s ease-in-out infinite;
                }

                @keyframes ls-spin-clockwise {
                    from { transform: rotate(0deg); }
                    to   { transform: rotate(360deg); }
                }
                .ls-logo-spin {
                    animation: ls-spin-clockwise 18s linear infinite;
                }

                @keyframes ls-fade-up {
                    0%   { opacity: 0; transform: translateY(12px); filter: blur(2px); }
                    100% { opacity: 1; transform: translateY(0);    filter: blur(0); }
                }
                .ls-animate-fade-up {
                    opacity: 0;
                    animation: ls-fade-up 0.8s cubic-bezier(0.16, 1, 0.3, 1) forwards;
                }
                .ls-delay-1 { animation-delay: 0.15s; }
                .ls-delay-2 { animation-delay: 0.35s; }

                @keyframes ls-fill-bar {
                    0%   { width: 0%; }
                    10%  { width: 15%; }
                    25%  { width: 45%; }
                    45%  { width: 68%; }
                    70%  { width: 85%; }
                    92%  { width: 96%; }
                    100% { width: 100%; }
                }
                @keyframes ls-shimmer {
                    0%   { background-position: 200% 0; }
                    100% { background-position: -200% 0; }
                }
                .ls-progress-bar-fill {
                    animation: ls-fill-bar 4s cubic-bezier(0.1, 0.8, 0.1, 1) forwards,
                               ls-shimmer 2.5s linear infinite;
                }

                @keyframes ls-dot {
                    0%, 80%, 100% { transform: scale(0.6); opacity: 0.35; }
                    40%           { transform: scale(1.15); opacity: 1; }
                }
                .ls-dot-1 { animation: ls-dot 1.4s 0s    infinite ease-in-out; }
                .ls-dot-2 { animation: ls-dot 1.4s 0.16s infinite ease-in-out; }
                .ls-dot-3 { animation: ls-dot 1.4s 0.32s infinite ease-in-out; }

                .ls-logo-container {
                    background: transparent;
                    border-radius: 9999px;
                    padding: 2.2rem;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    position: relative;
                }
            `}</style>

            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 flex flex-col items-center text-center">
                <div className={`${fullScreen ? 'mb-8' : 'mb-4'} relative flex flex-col justify-center items-center`}>
                    <div className="relative mb-6 ls-breathe-wrapper">
                        <div className={`ls-logo-container ${fullScreen ? (isSouthWall ? 'w-72 h-36' : 'w-60 h-60') : (isSouthWall ? 'w-56 h-28' : 'w-44 h-44')} relative z-10`}>
                            <div className={`${!isSouthWall ? 'ls-logo-spin' : ''} w-full h-full flex items-center justify-center`}>
                                <img
                                    src={logoSrc}
                                    alt={`${brandName} Logo`}
                                    className="w-full h-full object-contain p-2"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="company-text flex flex-col items-center ls-animate-fade-up ls-delay-1">
                        <h2 className={`${fullScreen ? 'text-4xl' : 'text-2xl'} font-black ${textPrimary} tracking-[0.2em] uppercase mb-1`}>
                            {brandName}
                        </h2>
                        <h3 className={`${fullScreen ? 'text-xl' : 'text-base'} font-bold ${textSub} tracking-[0.4em] uppercase opacity-90`}>
                            {subBrandName}
                        </h3>
                    </div>
                </div>

                <div className={`${fullScreen ? 'px-6' : 'px-4'} relative z-30 ls-animate-fade-up ls-delay-2`}>
                    {/* Dot loader + status text */}
                    <div className="flex items-center justify-center gap-2 mb-4">
                        <div className="flex gap-1.5">
                            <span className={`inline-block w-1.5 h-1.5 rounded-full ls-dot-1 ${dotColor}`} />
                            <span className={`inline-block w-1.5 h-1.5 rounded-full ls-dot-2 ${dotColor}`} />
                            <span className={`inline-block w-1.5 h-1.5 rounded-full ls-dot-3 ${dotColor}`} />
                        </div>
                        <p className={`${statusText} text-xs font-mono tracking-widest font-semibold`}>
                            {message === 'Loading...' ? 'Initializing System...' : message}
                        </p>
                    </div>
                    <div className={`${fullScreen ? 'w-72' : 'w-48'} h-1.5 ${barBg} rounded-full overflow-hidden`}>
                        <div className={`h-full ${barFill} rounded-full ls-progress-bar-fill bg-[length:200%_100%]`}></div>
                    </div>
                </div>
            </div>
        </div>
    );

    if (fullScreen) {
        return createPortal(content, document.body);
    }

    return content;
};

export default LoadingScreen;
