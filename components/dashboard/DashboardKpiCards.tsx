import React from 'react';
import { Users, UserCheck, UserX, Clock, AlertTriangle, CheckCircle2, Ban } from 'lucide-react';
import { TrendingUp, TrendingDown } from 'lucide-react';
import type { TodayMetrics } from '../../hooks/useDashboardData';

export type KpiCardKey = 'total' | 'present' | 'absent' | 'late' | 'leaves';

interface DashboardKpiCardsProps {
    todayMetrics: TodayMetrics;
    pendingLeaves: number;
    approvedLeaves: number;
    onCardClick?: (card: KpiCardKey) => void;
    activeCard?: KpiCardKey | null;
}

const KpiCard: React.FC<{
    label: string;
    value: number;
    icon: React.ReactNode;
    iconBgClass: string;
    subtitle: string;
    onClick?: () => void;
    isActive?: boolean;
}> = ({ label, value, icon, iconBgClass, subtitle, onClick, isActive }) => (
    <div
        onClick={onClick}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick ? 0 : undefined}
        onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
        className={`bg-white rounded-2xl p-4 sm:p-5 border shadow-2xs transition-all duration-200 group flex flex-col justify-between ${
            onClick ? 'cursor-pointer hover:shadow-md hover:border-emerald-300/80' : 'hover:shadow-md hover:border-slate-300/80'
        } ${
            isActive ? 'border-emerald-500 ring-2 ring-emerald-500/20' : 'border-slate-200/90'
        }`}
    >
        <div className="flex items-center justify-between gap-2 mb-3">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">{label}</span>
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform duration-200 ${iconBgClass}`}>
                {icon}
            </div>
        </div>
        <div>
            <p className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight tabular-nums leading-none">{value}</p>
            <p className="text-xs text-slate-500 font-medium mt-2">{subtitle}</p>
        </div>
    </div>
);

const DashboardKpiCards: React.FC<DashboardKpiCardsProps> = ({ todayMetrics, pendingLeaves, approvedLeaves, onCardClick, activeCard }) => {
    const presentPct = todayMetrics.total > 0 ? Math.round((todayMetrics.present / todayMetrics.total) * 100) : 0;
    const absentPct = todayMetrics.total > 0 ? Math.round((todayMetrics.absent / todayMetrics.total) * 100) : 0;

    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3.5">
            <KpiCard
                label="Total Staff"
                value={todayMetrics.total}
                icon={<Users className="h-4 w-4 text-[#006B3F]" />}
                iconBgClass="bg-emerald-50 border border-emerald-200/70"
                subtitle="Allocated"
                onClick={onCardClick ? () => onCardClick('total') : undefined}
                isActive={activeCard === 'total'}
            />
            <KpiCard
                label="Present Today"
                value={todayMetrics.present}
                icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
                iconBgClass="bg-emerald-50 border border-emerald-200/70"
                subtitle={`${presentPct}% attendance`}
                onClick={onCardClick ? () => onCardClick('present') : undefined}
                isActive={activeCard === 'present'}
            />
            <KpiCard
                label="Absent Today"
                value={todayMetrics.absent}
                icon={<UserX className="h-4 w-4 text-rose-600" />}
                iconBgClass="bg-rose-50 border border-rose-200/70"
                subtitle={`${absentPct}% of staff`}
                onClick={onCardClick ? () => onCardClick('absent') : undefined}
                isActive={activeCard === 'absent'}
            />
            <KpiCard
                label="Late Arrivals"
                value={todayMetrics.late}
                icon={<Clock className="h-4 w-4 text-amber-600" />}
                iconBgClass="bg-amber-50 border border-amber-200/70"
                subtitle="After 09:30 AM"
                onClick={onCardClick ? () => onCardClick('late') : undefined}
                isActive={activeCard === 'late'}
            />
            <KpiCard
                label="Pending Leaves"
                value={pendingLeaves}
                icon={<AlertTriangle className="h-4 w-4 text-cyan-600" />}
                iconBgClass="bg-cyan-50 border border-cyan-200/70"
                subtitle={`${approvedLeaves} approved`}
                onClick={onCardClick ? () => onCardClick('leaves') : undefined}
                isActive={activeCard === 'leaves'}
            />
        </div>
    );
};

export default DashboardKpiCards;
