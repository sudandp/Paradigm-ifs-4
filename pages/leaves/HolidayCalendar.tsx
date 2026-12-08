import React, { useState, useMemo } from 'react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, addMonths, subMonths, getDay } from 'date-fns';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import type { UserHoliday, Holiday } from '../../types';
import { FIXED_HOLIDAYS } from '../../utils/constants';
import Button from '../../components/ui/Button';
import LoadingScreen from '../../components/ui/LoadingScreen';


interface HolidayCalendarProps {
    adminHolidays: Holiday[];
    userSelectedHolidays: UserHoliday[];
    isLoading?: boolean;
    viewingDate: Date;
    onDateChange: (date: Date) => void;
    isMobile?: boolean;
}

const HolidayCalendar: React.FC<HolidayCalendarProps> = ({ adminHolidays, userSelectedHolidays, isLoading = false, viewingDate, onDateChange, isMobile }) => {
    const currentYear = viewingDate.getFullYear();

    const daysInMonth = useMemo(() => {
        return eachDayOfInterval({
            start: startOfMonth(viewingDate),
            end: endOfMonth(viewingDate)
        });
    }, [viewingDate]);

    const getDayStatus = (date: Date) => {
        const dateStr = format(date, 'yyyy-MM-dd');

        // 1. Check Fixed Common Holidays
        const fixedHoliday = FIXED_HOLIDAYS.find(fh => {
            const datePart = fh.date.startsWith('-') ? fh.date : `-${fh.date}`;
            const fixedDateStr = `${currentYear}${datePart}`;
            return fixedDateStr === dateStr;
        });
        if (fixedHoliday) return { status: 'fixed', name: fixedHoliday.name };

        // 2. Check Admin/HR Allocated Holidays
        const adminHoliday = adminHolidays.find(h => {
            const hDate = h.date?.startsWith('-') ? `${currentYear}${h.date}` : h.date;
            return hDate === dateStr;
        });
        if (adminHoliday) return { status: 'admin', name: adminHoliday.name };

        // 3. Check User Selected Holidays
        const userHoliday = userSelectedHolidays.find(h => {
             const hDate = h.holidayDate?.startsWith('-') ? `${currentYear}${h.holidayDate}` : h.holidayDate;
             return hDate === dateStr;
        });
        if (userHoliday) return { status: 'user', name: userHoliday.holidayName };

        return { status: 'neutral', name: null };
    };

    const getStatusColor = (status: string) => {
        switch (status) {
            case 'fixed': return 'bg-emerald-500 text-white border-emerald-600 shadow-sm'; // Green for Gov/Common
            case 'admin': return 'bg-amber-500 text-white border-amber-600 shadow-sm'; // Amber for Admin
            case 'user': return 'bg-[#065f46] text-white font-bold border-white/20 shadow-sm'; // Bottle green for User
            default: return isMobile ? 'bg-white/[0.02] text-white/40 border-white/5' : 'bg-transparent text-muted/40 border-transparent'; // Neutral
        }
    };

    const weekDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const startDay = getDay(startOfMonth(viewingDate));



    return (
        <div className={`p-4 rounded-2xl shadow-card border w-full flex flex-col h-full ${isMobile ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-card border-border'}`}>
            <div className="flex items-center justify-between mb-4 flex-shrink-0">
                <h3 className={`text-sm font-semibold ${isMobile ? 'text-white' : 'text-primary-text'}`}>Holiday Calendar</h3>
                <div className="flex items-center gap-1">
                    <Button 
                        variant="secondary" 
                        size="sm" 
                        className={`btn-icon !p-1 h-6 w-6 cursor-pointer ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-white hover:bg-white/10' : ''}`}
                        onClick={() => onDateChange(subMonths(viewingDate, 1))}
                        aria-label="Previous month"
                    >
                        <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className={`font-medium min-w-[80px] text-center text-xs ${isMobile ? 'text-white' : 'text-primary-text'}`}>
                        {format(viewingDate, 'MMMM yyyy')}
                    </span>
                    <Button 
                        variant="secondary" 
                        size="sm" 
                        className={`btn-icon !p-1 h-6 w-6 cursor-pointer ${isMobile ? 'bg-[#041b0f] border border-[#134426] text-white hover:bg-white/10' : ''}`}
                        onClick={() => onDateChange(addMonths(viewingDate, 1))}
                        aria-label="Next month"
                    >
                        <ChevronRight className="h-4 w-4" />
                    </Button>
                </div>
            </div>

            {isLoading ? (
                <div className="flex-1 flex items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted" /></div>
            ) : (
                <div className="grid grid-cols-7 gap-1 flex-1">
                    {weekDays.map(d => (
                        <div key={d} className={`text-center text-[11px] font-bold uppercase tracking-wider py-1 ${isMobile ? 'text-white/50' : 'text-muted'}`}>{d}</div>
                    ))}
                    {Array.from({ length: startDay }).map((_, i) => (
                        <div key={`empty-${i}`} className="h-9" />
                    ))}
                    {daysInMonth.map(date => {
                        const holidayInfo = getDayStatus(date);
                        const colorClass = getStatusColor(holidayInfo.status);
                        return (
                            <div key={date.toISOString()} className={`h-9 rounded flex flex-col items-center justify-center ${colorClass} transition-colors group relative cursor-help border border-transparent hover:border-border/50`}>
                                <span className="text-xs font-bold">{format(date, 'd')}</span>
                                {holidayInfo.status !== 'neutral' && (
                                    <div className="absolute bottom-[-30px] left-1/2 -translate-x-1/2 bg-gray-900 text-white text-[11px] py-0.5 px-1.5 rounded opacity-0 group-hover:opacity-100 whitespace-nowrap z-20 pointer-events-none transition-opacity shadow-lg">
                                        {holidayInfo.name || (holidayInfo.status === 'fixed' ? 'Common Holiday' : holidayInfo.status === 'admin' ? 'Admin Allocated' : 'User Selected')}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            
            <div className={`mt-auto pt-3 border-t flex items-center justify-center gap-6 text-[11px] uppercase font-bold tracking-tight leading-tight ${isMobile ? 'border-white/10 text-white/70' : 'border-border/50 text-muted-foreground'}`}>
                <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 bg-emerald-500 rounded-full flex-shrink-0"></div> 
                    <span>Gov Holiday</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 bg-[#065f46] rounded-full flex-shrink-0 border border-white/20"></div> 
                    <span>Your Selection</span>
                </div>
            </div>
        </div>
    );
};

export default HolidayCalendar;
