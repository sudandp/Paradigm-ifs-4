import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { User, LogOut, Crosshair, ChevronDown, Menu, X, ArrowLeft, Bell, Plus, HelpCircle, Layers, LayoutList } from 'lucide-react';
import { motion } from 'framer-motion';
import { useAuthStore } from '../../store/authStore';
import { usePermissionsStore } from '../../store/permissionsStore';
import Logo from '../ui/Logo';
import NotificationBell from '../notifications/NotificationBell';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import SkyShotFireworks from '../ui/SkyShotFireworks';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useDevice } from '../../hooks/useDevice';
import { ProfilePlaceholder } from '../ui/ProfilePlaceholder';
import { isAdmin } from '../../utils/auth';
import { useUiSettingsStore } from '../../store/uiSettingsStore';
import HelpTicketModal from '../support/HelpTicketModal';
import FloatingBirthdayBanner from '../birthday/FloatingBirthdayBanner';
import { WeatherHeaderPill } from '../weather/WeatherHeaderPill';
import { SyncStatusBadge } from '../offline/SyncStatusBadge';

interface HeaderProps {
    setIsMobileMenuOpen?: (isOpen: boolean) => void;
}

const Header: React.FC<HeaderProps> = ({ setIsMobileMenuOpen }) => {
    const { user, logout } = useAuthStore();
    const { permissions } = usePermissionsStore();
    const navigate = useNavigate();
    const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
    const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
    const userMenuRef = useRef<HTMLDivElement>(null);
    const mobileUserMenuRef = useRef<HTMLDivElement>(null);
    const { isMobile } = useDevice();
    const { sidebarStyle, setSidebarStyle, setReferralModalOpen } = useUiSettingsStore();
    const location = useLocation();

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) &&
                (!mobileUserMenuRef.current || !mobileUserMenuRef.current.contains(event.target as Node))
            ) {
                setIsUserMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const getRoleName = (role: string) => {
        return role.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    }

    const handleLogoutClick = () => {
        setIsMobileMenuOpen?.(false);
        setIsUserMenuOpen(false);
        navigate('/auth/logout');
    };

    const handleMobileExit = () => {
        navigate('/profile');
    };

    return (
        <header
            className={`relative transition-all duration-300 flex-shrink-0 ${
                isMobile 
                ? 'bg-transparent' 
                : 'bg-white border-b border-gray-200/60 desktop-scaled'
            }`}
        >
            <div className={isMobile ? "w-full" : "px-4 w-full"}>
                <div className={`flex items-center w-full relative ${isMobile ? 'h-[52px]' : 'h-14 justify-between'}`}>
                    {isMobile ? (
                        <div className="w-full h-[50px] flex items-center gap-2 relative pointer-events-none">
                            {/* Left slot (birthday badge) — same width as the right slot so the logo stays centred */}
                            <div className="w-[88px] h-10 flex-shrink-0 flex items-center justify-start pointer-events-auto relative z-10">
                                <FloatingBirthdayBanner isMobileCompact />
                            </div>

                            {/* Logo — centred between the two slots; shrinks instead of running under the icons */}
                            <div className="flex-1 min-w-0 flex items-center justify-center pointer-events-none">
                                <Logo 
                                    className="border-0 h-[30px] sm:h-[34px] max-h-[34px] w-auto max-w-full sm:max-w-[220px] object-contain drop-shadow-sm transition-all duration-300 select-none pointer-events-none" 
                                    variant="original" 
                                />
                            </div>

                            {/* Right slot: sync badge & notification bell, right edge aligned with page content */}
                            <div id="tour-notification-bell" className="w-[88px] flex items-center justify-end gap-1.5 pointer-events-auto flex-shrink-0 relative z-10">
                                <SyncStatusBadge theme="dark" />
                                {user && (
                                    <span data-bell-anchor className="inline-flex">
                                        <NotificationBell theme="dark" />
                                    </span>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center justify-start gap-2.5">
                            {/* Modern / Classic Navigation Toggle (Desktop Web App Only) */}
                            <div 
                                className="inline-flex items-center p-0.5 rounded-lg bg-gray-100/90 border border-gray-200/80 shadow-2xs select-none"
                                role="group"
                                aria-label="Sidebar navigation layout mode"
                            >
                                <button
                                    type="button"
                                    onClick={() => setSidebarStyle('modern')}
                                    className={`relative flex items-center space-x-1.5 px-3 py-1 rounded-md text-xs transition-all duration-200 cursor-pointer ${
                                        sidebarStyle === 'modern'
                                            ? 'bg-white text-emerald-800 font-bold shadow-xs border border-gray-200/50'
                                            : 'text-gray-500 hover:text-gray-900 hover:bg-white/40 font-medium'
                                    }`}
                                    title="Modern View: Enterprise 2-Tier Pillar Sidebar"
                                >
                                    <Layers className={`w-3.5 h-3.5 ${sidebarStyle === 'modern' ? 'text-[#006B3F]' : 'text-gray-500'}`} />
                                    <span>Modern</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSidebarStyle('classic')}
                                    className={`relative flex items-center space-x-1.5 px-3 py-1 rounded-md text-xs transition-all duration-200 cursor-pointer ${
                                        sidebarStyle === 'classic'
                                            ? 'bg-white text-emerald-800 font-bold shadow-xs border border-gray-200/50'
                                            : 'text-gray-500 hover:text-gray-900 hover:bg-white/40 font-medium'
                                    }`}
                                    title="Classic View: Single-Tier Accordion Category Sidebar"
                                >
                                    <LayoutList className={`w-3.5 h-3.5 ${sidebarStyle === 'classic' ? 'text-[#006B3F]' : 'text-gray-500'}`} />
                                    <span>Classic</span>
                                </button>
                            </div>

                            {/* Windows-style Weather Indicator Pill */}
                            <WeatherHeaderPill />
                        </div>
                    )}

                    {/* Mathematically Dead-Centered Floating Happy Birthday Banner on Desktop */}
                    {!isMobile && (
                        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center pointer-events-auto z-20">
                            <FloatingBirthdayBanner />
                        </div>
                    )}

                    <div className={isMobile ? "hidden" : "flex-none flex items-center justify-end ml-auto"}>
                        <div className="flex items-center space-x-4">
                            <div className="relative">
                                  {/* Sky-Shot Firework Animation Effect */}
                                  <SkyShotFireworks />

                                <button
                                    onClick={() => setReferralModalOpen(true)}
                                    className="relative flex items-center group active:scale-95 transition-all"
                                    title="Referral Program"
                                >
                                    <div className="relative inline-flex items-center rounded-lg border border-white/80 overflow-hidden shadow-md group-hover:scale-105 transition-all duration-300">
                                        <div className="bg-black py-1 px-2.5 flex items-center">
                                            <span className="text-white font-[900] text-[11px] tracking-tighter italic">REFERRAL</span>
                                        </div>
                                        <div className="bg-[#ff0000] py-1 px-3 -ml-1 rounded-l-lg flex items-center relative z-10">
                                            <span className="text-white font-[900] text-[11px] tracking-tighter italic">PROGRAM</span>
                                        </div>
                                    </div>
                                </button>
                            </div>
                            <SyncStatusBadge />
                            {user && (
                                <div id="tour-notification-bell-desktop" className="relative flex items-center">
                                    <NotificationBell theme="light" />
                                </div>
                            )}
                            {user ? (
                                <div className="relative" ref={userMenuRef}>
                                    <button
                                        onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                                        className="flex items-center space-x-2 p-2 rounded-lg hover:bg-white/10 transition-colors"
                                        aria-expanded={isUserMenuOpen}
                                        aria-haspopup="true"
                                    >
                                        <div className="h-8 w-8 flex-shrink-0 rounded-full overflow-hidden shadow-sm flex items-center justify-center bg-gray-50">
                                            <ProfilePlaceholder photoUrl={user.photoUrl} seed={user.id} />
                                        </div>
                                        <div className="text-left hidden sm:block overflow-hidden ml-1">
                                            <span className="text-sm font-semibold truncate block whitespace-nowrap text-gray-900 leading-tight">{user.name}</span>
                                            <span className="text-[11px] truncate block whitespace-nowrap uppercase tracking-wider text-gray-500 leading-none mt-0.5">{getRoleName(user.role)}</span>
                                        </div>
                                        <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-gray-500" />
                                    </button>

                                    {isUserMenuOpen && (
                                        <div className="absolute right-0 mt-2 w-48 bg-card rounded-xl shadow-card border border-border py-1 z-40 animate-fade-in-down" role="menu">
                                            <Link
                                                to="/profile"
                                                onClick={() => setIsUserMenuOpen(false)}
                                                className="flex items-center px-4 py-2 text-sm text-primary-text hover:bg-page"
                                                role="menuitem"
                                            >
                                                <User className="mr-2 h-4 w-4" />
                                                Profile
                                            </Link>
                                            {user && (isAdmin(user.role) || permissions[user.role]?.includes('apply_for_leave')) && (
                                                <Link
                                                    to="/leaves/dashboard"
                                                    onClick={() => setIsUserMenuOpen(false)}
                                                    className="flex items-center px-4 py-2 text-sm text-primary-text hover:bg-page"
                                                    role="menuitem"
                                                >
                                                    <Crosshair className="mr-2 h-4 w-4" />
                                                    Tracker
                                                </Link>
                                            )}
                                            <button
                                                onClick={() => {
                                                    if (isMobile) {
                                                        setIsHelpModalOpen(true);
                                                    } else {
                                                        navigate('/support/ticket/new', { state: { from: location.pathname } });
                                                    }
                                                    setIsUserMenuOpen(false);
                                                }}
                                                className="flex items-center w-full text-left px-4 py-2 text-sm text-primary-text hover:bg-page"
                                                role="menuitem"
                                            >
                                                <HelpCircle className="mr-2 h-4 w-4" />
                                                Help
                                            </button>
                                            <button
                                                onClick={handleLogoutClick}
                                                className="flex items-center w-full text-left px-4 py-2 text-sm text-primary-text hover:bg-page"
                                                role="menuitem"
                                            >
                                                <LogOut className="mr-2 h-4 w-4" />
                                                Log Out
                                            </button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <button
                                    onClick={() => navigate('/auth/login')}
                                    className="flex items-center gap-2 px-4 py-1.5 rounded-lg text-white bg-emerald-600 hover:bg-emerald-700 transition-all font-bold text-sm shadow-md shadow-emerald-600/20 active:scale-95"
                                >
                                    <User className="h-4 w-4" />
                                    Sign In
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
            <HelpTicketModal isOpen={isHelpModalOpen} onClose={() => setIsHelpModalOpen(false)} />
        </header>
    );
};

export default Header;
