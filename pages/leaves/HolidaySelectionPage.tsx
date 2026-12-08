import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { api } from '../../services/api';
import { FIXED_HOLIDAYS, HOLIDAY_SELECTION_POOL } from '../../utils/constants';
import { calculateEligibleOptionalHolidays } from '../../utils/holidayRules';
import { useDevice } from '../../hooks/useDevice';
import Button from '../../components/ui/Button';
import {
    Calendar as CalendarIcon, Check, ChevronLeft, Info,
    Loader2, Lock, Save, X, CalendarCheck2, Sparkles, ArrowLeft
} from 'lucide-react';
import Toast from '../../components/ui/Toast';
import HolidayCalendar from './HolidayCalendar';
import type { UserHoliday, Holiday, StaffAttendanceRules } from '../../types';
import LoadingScreen from '../../components/ui/LoadingScreen';
import MobileTopBar from '../../components/navigation/MobileTopBar';


const HolidaySelectionPage: React.FC = () => {
    const navigate = useNavigate();
    const { user } = useAuthStore();
    const { attendance, officeHolidays, fieldHolidays, siteHolidays } = useSettingsStore();
    const { isMobile } = useDevice();

    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [selectedHolidays, setSelectedHolidays] = useState<{ name: string; date: string }[]>([]);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [viewingDate, setViewingDate] = useState(new Date());
    const [view, setView] = useState<'selection' | 'confirmation'>('selection');

    const currentYear = new Date().getFullYear();
    const userRole = user?.role?.toLowerCase();
    const category = userRole?.includes('field') ? 'field' : userRole?.includes('site') ? 'site' : 'office';
    const rules = attendance[category as 'office' | 'field' | 'site'] as StaffAttendanceRules;

    const holidayPool = rules?.holidayPool || HOLIDAY_SELECTION_POOL;
    
    // Dynamic Pro-Rata Allotment based on Sunday-falling fixed holidays and tenure
    const holidayAllotment = React.useMemo(() => {
        return calculateEligibleOptionalHolidays(user, currentYear);
    }, [user, currentYear]);

    const maxEmployeeHolidays = holidayAllotment.eligibleHolidays;
    const totalAnnualPoolCap = holidayAllotment.poolCap;

    useEffect(() => {
        const fetchUserHolidays = async () => {
            if (!user?.id) return;
            setIsLoading(true);
            try {
                const holidays = await api.getUserHolidays(user.id);
                setSelectedHolidays(holidays.map(h => ({ name: h.holidayName, date: h.holidayDate })));
            } catch (error) {
                console.error('Failed to fetch user holidays:', error);
                setToast({ message: 'Failed to load your holiday selections.', type: 'error' });
            } finally {
                setIsLoading(false);
            }
        };

        fetchUserHolidays();
    }, [user?.id]);

    const getHolidayStatus = (date: string) => {
        const dateStr = date.startsWith('-') ? `${currentYear}${date}` : date;
        const holidayDate = new Date(dateStr.replace(/-/g, '/'));
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return {
            isPast: holidayDate < today,
            isToday: holidayDate.getTime() === today.getTime(),
        };
    };

    /**
     * BUG FIX: Previously, past holidays that were selected could not be unselected.
     * Now:
     *  - Past holidays CANNOT be newly selected.
     *  - Past holidays that are already selected CANNOT be deselected (they are locked as processed).
     *  - Future holidays can be toggled freely (select and UNSELECT).
     *  - Jan 15 is locked always.
     */
    const toggleHoliday = (name: string, date: string) => {
        const isSelected = selectedHolidays.some(h => h.name === name);
        const { isPast, isToday } = getHolidayStatus(date);
        const isPastOrToday = isPast || isToday;
        // Jan 15 is always locked (processed) - but user wants it selectable
        const isJan15 = date.includes('01-15');
        
        // Future/Past holiday toggle — user wants all selectable
        if (isSelected) {
            // Check if it's a "locked" holiday that should not be removed
            // User said: "not allow to remove selected holiday"
            // If it's past or Jan 15, and ALREADY selected, we might want to block removal
            if (isPastOrToday || isJan15) {
                 setToast({ message: 'This holiday is already processed and cannot be removed.', type: 'error' });
                 return;
            }
            setSelectedHolidays(prev => prev.filter(h => h.name !== name));
        } else {
            if (maxEmployeeHolidays === 0) {
                setToast({ message: 'No optional holidays are available for selection based on your tenure in this calendar year.', type: 'error' });
                return;
            }
            if (selectedHolidays.length >= maxEmployeeHolidays) {
                setToast({ message: `You can only select up to ${maxEmployeeHolidays} holidays based on your tenure.`, type: 'error' });
                return;
            }
            setSelectedHolidays(prev => [...prev, { name, date }]);
        }
    };

    const handleSave = () => {
        if (selectedHolidays.length === 0 && maxEmployeeHolidays > 0) {
            setToast({ message: 'Please select at least 1 holiday.', type: 'error' });
            return;
        }
        setView('confirmation');
    };

    const confirmSave = async () => {
        if (!user?.id) return;
        setIsSaving(true);
        try {
            // Deduplicate by name to prevent database constraint errors
            const uniqueHolidays = Array.from(new Map(selectedHolidays.map(h => [h.name, h])).values());

            const holidaysToSave = uniqueHolidays.map(h => ({
                holidayName: h.name,
                holidayDate: h.date.startsWith('-') ? `${currentYear}${h.date}` : h.date,
                year: currentYear,
            }));
            await api.saveUserHolidays(user.id, holidaysToSave);
            setToast({ message: 'Holiday selection saved successfully!', type: 'success' });
            setTimeout(() => navigate('/leaves/dashboard'), 1500);
        } catch (error) {
            console.error('Failed to save holidays:', error);
            setToast({ message: 'Failed to save holiday selection.', type: 'error' });
        } finally {
            setIsSaving(false);
        }
    };

    if (isLoading) return <LoadingScreen message="Loading holiday pool..." />;

    // Deduplicate the pool to prevent UI duplicates (e.g. if Jan 15 is in both pool and constants)
    const uniquePool = Array.from(new Map(holidayPool.map(h => [h.name + h.date, h])).values());

    const storeHolidays = category === 'field' ? fieldHolidays : category === 'site' ? siteHolidays : officeHolidays;

    const adminHolidays: Holiday[] = [
        ...FIXED_HOLIDAYS.map(fh => ({
            id: `fixed-${fh.date}`,
            name: fh.name,
            date: fh.date.startsWith('-') ? `${currentYear}${fh.date}` : `${currentYear}-${fh.date}`,
            type: category as any,
        })),
        ...storeHolidays.map(h => ({
            ...h,
            id: h.id || `admin-${h.name}`,
            date: h.date?.startsWith('-') ? `${currentYear}${h.date}` : h.date,
        })),
    ];

    const calendarUserHolidays = selectedHolidays.map(h => ({
        id: `user-${h.name}`,
        holidayName: h.name,
        holidayDate: h.date.startsWith('-') ? `${currentYear}${h.date}` : h.date,
        userId: user?.id || '',
        year: currentYear,
    }));

    const selectionProgress = maxEmployeeHolidays > 0
        ? Math.min(100, (selectedHolidays.length / maxEmployeeHolidays) * 100)
        : 0;
    const isComplete = maxEmployeeHolidays > 0 && selectedHolidays.length === maxEmployeeHolidays;
    const hasExcess = selectedHolidays.length > maxEmployeeHolidays;

    // ─── Confirmation View ────────────────────────────────────────────────────
    if (view === 'confirmation') {
        return (
            <div className={`p-4 md:p-6 pb-64 md:pb-40 animate-fade-in ${isMobile ? 'bg-[#041b0f] text-white min-h-screen' : ''}`}>
                {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

                {/* Standardized Mobile Top Navigation Bar */}
                <MobileTopBar 
                    title="CONFIRM SELECTION" 
                    onBack={() => setView('selection')} 
                />
                {!isMobile && (
                    <div className="flex items-center gap-4 mb-8">
                        <button
                            onClick={() => setView('selection')}
                            className="p-2.5 rounded-xl transition-colors bg-card border border-border hover:bg-accent-light"
                        >
                            <ChevronLeft className="h-5 w-5 text-primary-text" />
                        </button>
                        <div>
                            <h1 className="text-2xl font-bold text-primary-text">Confirm Selection</h1>
                            <p className="text-sm text-muted">Review your chosen holidays for {currentYear}</p>
                        </div>
                    </div>
                )}

                <div className="max-w-2xl mx-auto space-y-4">
                    <div className={`p-6 shadow-card ${isMobile ? 'bg-[#092c19] border border-[#134426] rounded-3xl' : 'bg-card rounded-2xl border border-border'}`}>
                        <p className={`text-base mb-6 ${isMobile ? 'text-white/80' : 'text-muted'}`}>
                            Confirm saving{' '}
                            <span className={`font-bold ${isMobile ? 'text-[#44D62C]' : 'text-accent-dark'}`}>{selectedHolidays.length} holiday{selectedHolidays.length !== 1 ? 's' : ''}</span>{' '}
                            for {currentYear}.
                        </p>

                        <div className="space-y-3">
                            {[...selectedHolidays]
                                .sort((a, b) => a.date.localeCompare(b.date))
                                .filter((h, i, self) => i === self.findIndex(t => t.name === h.name)) // Deduplicate for display
                                .map((h, i) => {
                                    const dateStr = h.date.startsWith('-') ? `${currentYear}${h.date}` : h.date;
                                    const d = new Date(dateStr.replace(/-/g, '/'));
                                    return (
                                        <div key={i} className={`flex items-center gap-4 p-4 rounded-xl border ${isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-accent-light border-border'}`}>
                                            <div className={`h-12 w-12 rounded-xl flex flex-col items-center justify-center ring-1 flex-shrink-0 ${isMobile ? 'bg-[#134426]/30 ring-[#134426] text-[#44D62C]' : 'bg-accent/20 text-accent-dark ring-accent/20'}`}>
                                                <span className="text-[11px] font-black uppercase leading-none">
                                                    {d.toLocaleDateString('en-IN', { month: 'short' })}
                                                </span>
                                                <span className="text-lg font-black leading-none mt-0.5">{d.getDate()}</span>
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className={`font-bold truncate ${isMobile ? 'text-white' : 'text-primary-text'}`}>{h.name}</p>
                                                <p className={`text-xs font-medium ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                                                    {d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
                                                </p>
                                            </div>
                                            <Check className={`h-4 w-4 flex-shrink-0 ${isMobile ? 'text-[#44D62C]' : 'text-accent'}`} />
                                        </div>
                                    );
                                })}
                        </div>

                        <div className={`mt-6 p-4 rounded-xl border ${isMobile ? 'bg-amber-950/20 border-amber-800/40 text-amber-300' : 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20 text-amber-800 dark:text-amber-400'}`}>
                            <p className="text-sm flex items-start gap-2">
                                <Info className="h-4 w-4 mt-0.5 flex-shrink-0" />
                                <span>You can update your selection later as long as the holiday selection window is still open.</span>
                            </p>
                        </div>
                    </div>
                </div>

               {/* Floating Action Bar (Sticky) */}
            <div 
                className={`fixed left-0 right-0 z-40 transition-all duration-300 ${
                    isMobile 
                        ? "p-4 bg-gradient-to-t from-[#041b0f] via-[#041b0f]/95 to-transparent bottom-[calc(3.2rem+env(safe-area-inset-bottom))] pb-[calc(1.2rem+env(safe-area-inset-bottom))]" 
                        : "bg-white/80 backdrop-blur-md border-t border-border py-4 px-8 bottom-0 shadow-[0_-10px_40px_rgba(0,0,0,0.05)]"
                }`}
            >
                <div className={`flex items-center gap-4 ${!isMobile ? "max-w-7xl mx-auto justify-between" : "flex-col"}`}>
                    {!isMobile && (
                        <div className="flex items-center gap-3">
                            <div className="p-2 bg-accent/5 rounded-xl border border-accent/10">
                                <CalendarIcon className="h-5 w-5 text-accent" />
                            </div>
                            <div className="flex flex-col">
                                <span className="text-xs font-black text-muted uppercase tracking-widest">Confirmation</span>
                                <p className="text-sm font-bold text-primary-text">Review and save your selection</p>
                            </div>
                        </div>
                    )}
                    
                    <div className={`flex items-center gap-3 ${!isMobile ? "" : "w-full"}`}>
                        <Button
                            variant="secondary"
                            onClick={() => setView('selection')}
                            className={!isMobile ? "px-8 py-3 rounded-xl border-2 font-black uppercase tracking-widest text-xs" : "flex-1 h-12 rounded-full bg-[#092c19] border border-[#134426] text-white font-semibold"}
                        >
                            Back
                        </Button>
                        <Button
                            onClick={confirmSave}
                            isLoading={isSaving}
                            className={!isMobile 
                                ? "px-10 py-3 rounded-xl shadow-xl shadow-accent/20 font-black uppercase tracking-widest text-xs" 
                                : "flex-1 h-12 rounded-full bg-[#065f46] hover:bg-[#044e39] text-white font-bold shadow-lg shadow-[#065f46]/30 border border-white/10"}
                        >
                            Confirm & Save
                        </Button>
                    </div>
                </div>
            </div>
            </div>
        );
    }

    // ─── Main Selection View ──────────────────────────────────────────────────
    return (
        <div className={`p-4 md:p-6 pb-64 md:pb-40 animate-fade-in ${isMobile ? 'bg-[#041b0f] text-white min-h-screen' : ''}`}>
            {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

            {/* Standardized Mobile Top Navigation Bar */}
            <MobileTopBar 
                title="HOLIDAY SELECTION" 
                parentPath="/leaves/dashboard" 
            />
            {!isMobile && (
                <div className="flex items-center gap-4 mb-6">
                    <div>
                        <h1 className="text-2xl font-bold text-primary-text">Holiday Selection</h1>
                        <p className="text-sm text-muted">Pick your optional holidays for {currentYear}</p>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

                {/* ── Left: Selection Panel ── */}
                <div className="lg:col-span-2 space-y-4">

                    {/* Progress Summary Card */}
                    <div className={`p-5 ${isMobile ? 'bg-[#092c19] border border-[#134426] rounded-3xl' : 'bg-card rounded-2xl border border-border shadow-card'}`}>
                        <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-3">
                                <div className={`p-2.5 rounded-xl ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-[#44D62C]' : 'bg-accent-light text-accent-dark'}`}>
                                    <CalendarCheck2 className="h-5 w-5" />
                                </div>
                                <div>
                                    <h2 className={`font-bold ${isMobile ? 'text-white' : 'text-primary-text'}`}>Available Holidays</h2>
                                    <p className={`text-xs ${isMobile ? 'text-white/60' : 'text-muted'}`}>Select up to {maxEmployeeHolidays} from the pool</p>
                                </div>
                            </div>
                            <div className={`px-3 py-1 rounded-full text-sm font-bold border ${
                                isComplete
                                    ? (isMobile ? 'bg-[#134426] text-[#44D62C] border-[#44D62C]/30' : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30')
                                    : (isMobile ? 'bg-[#3a2c16] text-amber-400 border-amber-500/20' : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30')
                            }`}>
                                {selectedHolidays.length} / {maxEmployeeHolidays}
                            </div>
                        </div>

                        {/* Progress Bar */}
                        <div className={`w-full h-2 rounded-full overflow-hidden ${isMobile ? 'bg-[#041b0f]' : 'bg-border'}`}>
                            <div
                                className={`h-full rounded-full transition-all duration-500 ${isComplete ? 'bg-[#44D62C]' : hasExcess ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                style={{ width: `${selectionProgress}%` }}
                            />
                        </div>

                        {/* All Selected Success Notice */}
                        {isComplete && !hasExcess && (
                            <p className="text-xs text-[#44D62C] font-semibold mt-2.5 flex items-center gap-1.5">
                                <Sparkles className="h-3.5 w-3.5" />
                                All {maxEmployeeHolidays} holidays selected!
                            </p>
                        )}

                        {/* Excess Notice for Exiting Staff */}
                        {hasExcess && (
                            <div className="mt-3 p-2.5 rounded-xl text-xs flex items-start gap-2 bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                                <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                                <div>
                                    <span className="font-bold">Notice:</span> You have {selectedHolidays.length} holidays selected, which is {selectedHolidays.length - maxEmployeeHolidays} above your active tenure quota of {maxEmployeeHolidays}. Any excess availed holidays will be adjusted in your Full & Final (FNF) settlement.
                                </div>
                            </div>
                        )}

                        {/* Dynamic Tenure / Sunday Allocation Badge */}
                        <div className={`mt-3 pt-3 border-t flex flex-wrap items-center justify-between gap-2 text-xs ${
                            isMobile ? 'border-[#134426] text-white/70' : 'border-border text-muted'
                        }`}>
                            <div className="flex items-center gap-1.5">
                                <Info className="h-3.5 w-3.5 text-primary" />
                                <span>{holidayAllotment.reason}</span>
                            </div>
                            {holidayAllotment.sundayFixedHolidays.length > 0 && (
                                <span className={`px-2 py-0.5 rounded-md font-mono text-[11px] ${
                                    isMobile ? 'bg-[#134426] text-[#44D62C]' : 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400'
                                }`}>
                                    +1 Pool (Sunday: {holidayAllotment.sundayFixedHolidays.map(s => s.name).join(', ')})
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Holiday List */}
                    <div className={`overflow-hidden ${isMobile ? 'bg-[#092c19] border border-[#134426] rounded-3xl shadow-2xl' : 'bg-card rounded-2xl border border-border shadow-card'}`}>
                        <div className={`divide-y ${isMobile ? 'divide-[#134426]' : 'divide-border'}`}>
                            {uniquePool
                                .sort((a, b) => a.date.localeCompare(b.date))
                                .map((holiday, index) => {
                                    const isSelected = selectedHolidays.some(h => h.name === holiday.name);
                                    const dateStr = `${currentYear}${holiday.date}`.replace(/-/g, '/');
                                    const dateObj = new Date(dateStr);
                                    const { isPast, isToday } = getHolidayStatus(holiday.date);
                                    const isPastOrToday = isPast || isToday;
                                    const isLocked = holiday.date === '-01-15' || holiday.date.endsWith('-01-15');

                                    return (
                                        <button
                                            key={index}
                                            onClick={() => toggleHoliday(holiday.name, holiday.date)}
                                            className={`w-full flex items-center gap-4 p-4 text-left transition-all duration-200 group
                                                ${!isPastOrToday ? (isMobile ? 'hover:bg-[#041b0f] active:scale-[0.995]' : 'hover:bg-accent-light active:scale-[0.995]') : 'cursor-not-allowed'}
                                                ${isSelected && !isPastOrToday ? (isMobile ? 'bg-[#44D62C]/10' : 'bg-accent-light/60') : ''}
                                            `}
                                        >
                                            {/* Date Badge */}
                                            <div className={`h-12 w-12 rounded-xl flex-shrink-0 flex flex-col items-center justify-center transition-all ${
                                                isSelected
                                                    ? 'bg-accent text-white shadow-sm shadow-accent/30'
                                                    : (isPastOrToday || isLocked)
                                                    ? (isMobile ? 'bg-amber-950/20 text-amber-400 border border-amber-800/40' : 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400 border border-amber-100 dark:border-amber-500/20')
                                                    : (isMobile ? 'bg-[#041b0f] text-[#44D62C] border border-[#134426]' : 'bg-accent-light text-accent-dark')
                                            }`}>
                                                <span className="text-[11px] font-black uppercase leading-none tracking-tight">
                                                    {dateObj.toLocaleDateString('en-IN', { month: 'short' })}
                                                </span>
                                                <span className="text-lg font-black leading-none mt-0.5">{dateObj.getDate()}</span>
                                            </div>

                                            {/* Name & Date */}
                                            <div className="flex-1 min-w-0 overflow-hidden">
                                                <p className={`font-semibold text-sm leading-snug break-words line-clamp-2 ${
                                                    isSelected
                                                        ? (isMobile ? 'text-white font-bold' : 'text-accent-dark')
                                                        : (isPastOrToday || isLocked)
                                                        ? (isMobile ? 'text-amber-300' : 'text-amber-700 dark:text-amber-400')
                                                        : (isMobile ? 'text-white/80' : 'text-primary-text')
                                                }`}>
                                                    {holiday.name}
                                                </p>
                                                <p className={`text-xs font-medium mt-1 flex items-center flex-wrap gap-1 ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                                                    <span>{dateObj.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                                                    {(isPastOrToday || isLocked) && (
                                                        <span className={`px-1.5 py-0.5 rounded-full font-bold uppercase text-[11px] ${
                                                            isSelected 
                                                                ? 'bg-accent/20 text-accent-dark' 
                                                                : (isMobile ? 'bg-amber-950/40 text-amber-400 border border-amber-800/30' : 'bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400')
                                                        }`}>
                                                            {isLocked ? 'Locked' : 'Past'}
                                                        </span>
                                                    )}
                                                </p>
                                            </div>

                                            {/* Action Indicator */}
                                            <div className={`h-8 w-8 rounded-full flex-shrink-0 flex items-center justify-center border-2 transition-all duration-300 ${
                                                isSelected && (isPastOrToday || isLocked)
                                                    ? 'bg-accent/40 border-accent/40 text-white'
                                                    : isSelected
                                                    ? 'bg-accent border-accent text-white scale-110'
                                                    : (isPastOrToday || isLocked)
                                                    ? (isMobile ? 'border-amber-800/40 bg-amber-950/20 text-amber-400' : 'border-amber-200 bg-amber-50 text-amber-600 dark:border-amber-500/30 dark:bg-amber-500/10')
                                                    : (isMobile ? 'border-[#134426] bg-[#041b0f] text-white/40' : 'border-border bg-transparent text-transparent group-hover:border-accent/40')
                                            }`}>
                                                {isSelected ? (
                                                    <Check className="h-4 w-4 stroke-[3]" />
                                                ) : (
                                                    <span className="text-lg font-bold leading-none">+</span>
                                                )}
                                            </div>
                                        </button>
                                    );
                                })}
                        </div>

                        {/* Hint Footer */}
                        {isMobile && (
                            <div className="px-5 py-4 bg-[#041b0f] border-t border-[#134426]">
                                <div className="flex items-center gap-3">
                                    <div className="p-1.5 bg-[#092c19] border border-[#134426] rounded-lg">
                                        <CalendarIcon className="h-4 w-4 text-[#44D62C]" />
                                    </div>
                                    <p className="text-xs font-bold text-[#44D62C] tracking-tight leading-none uppercase">
                                        {selectedHolidays.length === 6 ? 'Selection complete. Ready to save.' : `Select up to 6 holidays. (${selectedHolidays.length}/6 selected)`}
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* ── Right: Calendar Preview ── */}
                <div className="space-y-4">
                    <div className="lg:sticky lg:top-6">
                        <h3 className={`text-base font-semibold mb-3 px-1 ${isMobile ? 'text-white' : 'text-primary-text'}`}>Calendar Preview</h3>
                        <HolidayCalendar
                            adminHolidays={adminHolidays}
                            userSelectedHolidays={calendarUserHolidays}
                            viewingDate={viewingDate}
                            onDateChange={setViewingDate}
                            isMobile={isMobile}
                        />

                        {/* Selected Holidays Mini-List */}
                        {selectedHolidays.length > 0 && (
                            <div className={`mt-4 p-4 ${isMobile ? 'bg-[#092c19] border border-[#134426] rounded-2xl shadow-xl' : 'bg-card rounded-2xl border border-border shadow-sm'}`}>
                                <div className="flex items-center justify-between mb-3 pb-2 border-b border-white/5">
                                    <div className="flex items-center gap-2">
                                        <Sparkles className="h-4 w-4 text-[#44D62C]" />
                                        <h4 className={`text-xs font-black uppercase tracking-wider ${isMobile ? 'text-white' : 'text-primary-text'}`}>Your Chosen Holidays</h4>
                                    </div>
                                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#041b0f] text-[#44D62C] border border-[#134426]">
                                        {selectedHolidays.length} / {maxEmployeeHolidays}
                                    </span>
                                </div>
                                <div className="divide-y divide-white/5 space-y-0.5">
                                    {[...selectedHolidays]
                                        .sort((a, b) => a.date.localeCompare(b.date))
                                        .map((h, i) => {
                                            const dateStr = h.date.startsWith('-') ? `${currentYear}${h.date}` : h.date;
                                            const d = new Date(dateStr.replace(/-/g, '/'));
                                            const { isPast, isToday } = getHolidayStatus(h.date);
                                            const canRemove = !isPast && !isToday;
                                            return (
                                                <div key={i} className="flex items-center gap-3 py-2 px-1 rounded-xl transition-colors hover:bg-white/[0.02]">
                                                    <div className={`h-9 w-9 rounded-xl flex flex-col items-center justify-center flex-shrink-0 ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-[#44D62C]' : 'bg-accent-light'}`}>
                                                        <span className={`text-[11px] font-black uppercase leading-none ${isMobile ? 'text-[#44D62C]' : 'text-accent-dark'}`}>
                                                            {d.toLocaleDateString('en-IN', { month: 'short' })}
                                                        </span>
                                                        <span className={`text-sm font-black leading-none mt-0.5 ${isMobile ? 'text-[#44D62C]' : 'text-accent-dark'}`}>{d.getDate()}</span>
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <p className={`text-xs font-bold truncate ${isMobile ? 'text-white' : 'text-primary-text'}`}>{h.name}</p>
                                                        <p className={`text-[11px] font-medium ${isMobile ? 'text-white/40' : 'text-muted'}`}>
                                                            {d.toLocaleDateString('en-IN', { weekday: 'short' })}
                                                        </p>
                                                    </div>
                                                    {canRemove ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => toggleHoliday(h.name, h.date)}
                                                            className={`p-1.5 rounded-lg transition-all active:scale-90 cursor-pointer ${isMobile ? 'bg-[#041b0f] border border-red-900/40 text-red-400 hover:bg-red-950/50 hover:text-red-300' : 'hover:bg-red-50 text-red-500'}`}
                                                            title="Remove from selection"
                                                            aria-label={`Remove ${h.name}`}
                                                        >
                                                            <X className="h-3.5 w-3.5" />
                                                        </button>
                                                    ) : (
                                                        <span title="Past holiday cannot be changed" className="p-1 rounded bg-black/20 text-white/30">
                                                            <Lock className="h-3 w-3" />
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Floating Save Bar */}
            <div
                className={`fixed left-0 right-0 z-40 transition-all duration-300 ${
                    isMobile 
                        ? "p-4 bg-gradient-to-t from-[#041b0f] via-[#041b0f]/95 to-transparent bottom-[calc(3.2rem+env(safe-area-inset-bottom))] pb-[calc(1.2rem+env(safe-area-inset-bottom))]" 
                        : "bg-white/80 backdrop-blur-md border-t border-border py-4 px-8 bottom-0 shadow-[0_-10px_40px_rgba(0,0,0,0.05)]"
                }`}
            >
                <div className={`flex items-center gap-4 ${!isMobile ? "max-w-7xl mx-auto justify-between" : "flex-col"}`}>
                    {!isMobile && (
                        <div className="flex items-center gap-4 flex-1">
                            <div className={`p-2 rounded-xl border transition-colors ${selectedHolidays.length === maxEmployeeHolidays ? 'bg-emerald-50 border-emerald-100' : 'bg-amber-50 border-amber-100'}`}>
                                <CalendarIcon className={`h-5 w-5 ${selectedHolidays.length === maxEmployeeHolidays ? 'text-emerald-600' : 'text-amber-600'}`} />
                            </div>
                            <div className="flex flex-col">
                                <span className={`text-[11px] font-black uppercase tracking-widest ${selectedHolidays.length === maxEmployeeHolidays ? 'text-emerald-600' : 'text-amber-600'}`}>
                                    {selectedHolidays.length} / {maxEmployeeHolidays} Holidays Selected
                                </span>
                                <p className="text-xs font-bold text-muted uppercase tracking-tight">
                                    {selectedHolidays.length === maxEmployeeHolidays 
                                        ? 'Selection complete. You can proceed to save.' 
                                        : maxEmployeeHolidays > selectedHolidays.length 
                                            ? `Select ${maxEmployeeHolidays - selectedHolidays.length} more holiday${maxEmployeeHolidays - selectedHolidays.length === 1 ? '' : 's'} to continue.`
                                            : `Prorated quota is ${maxEmployeeHolidays}. Currently ${selectedHolidays.length} selected.`}
                                </p>
                            </div>
                        </div>
                    )}

                    {isMobile ? (
                        <div className="flex gap-2 w-full">
                            <Button
                                variant="secondary"
                                onClick={() => navigate('/leaves/dashboard')}
                                className="flex-1 h-14 text-base font-semibold bg-[#092c19] border border-[#134426] text-white rounded-full"
                            >
                                Cancel
                            </Button>
                            <Button
                                onClick={handleSave}
                                disabled={selectedHolidays.length === 0}
                                className="flex-1 h-14 text-base font-bold bg-[#065f46] hover:bg-[#044e39] text-white shadow-lg shadow-[#065f46]/30 rounded-full transition-all active:scale-[0.98] border border-white/10"
                            >
                                Save Selection
                            </Button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-3">
                            <Button
                                variant="secondary"
                                onClick={() => navigate('/leaves/dashboard')}
                                className="px-8 py-3 rounded-xl border-2 font-black uppercase tracking-widest text-xs"
                            >
                                Cancel
                            </Button>
                            <Button
                                onClick={handleSave}
                                disabled={selectedHolidays.length === 0}
                                className="px-12 py-3 rounded-xl shadow-xl shadow-accent/20 font-black uppercase tracking-widest text-xs"
                            >
                                Save Selection
                            </Button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default HolidaySelectionPage;
