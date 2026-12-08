import React, { createContext } from 'react';

/**
 * True inside the native app's mobile page area (MobileLayout provides it). LoadingScreen
 * then shows <PageSkeleton/> in place instead of taking over the whole screen, so the
 * header and tab bar stay put while a page loads its data.
 */
export const InPageLoadingContext = createContext(false);

/**
 * Placeholder shown inside the mobile layout while a page's code loads.
 * Native apps keep their header and tab bar on screen and show the rough shape of the
 * next screen; a full-screen spinner instead reads as a web page reloading.
 * Colours match the mobile layout's dark green surfaces.
 */
const Block: React.FC<{ className?: string }> = ({ className = '' }) => (
    <div className={`rounded-xl bg-emerald-900/30 animate-pulse ${className}`} />
);

const PageSkeleton: React.FC = () => (
    <div className="w-full px-4 pt-2 space-y-4" aria-busy="true" aria-label="Loading">
        {/* Page title + action */}
        <div className="flex items-center justify-between">
            <Block className="h-7 w-44" />
            <Block className="h-9 w-24 rounded-full" />
        </div>
        {/* Summary cards */}
        <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map(i => (
                <div key={i} className="rounded-3xl border border-emerald-900/40 p-4 space-y-3">
                    <Block className="h-10 w-10" />
                    <Block className="h-3 w-24" />
                    <Block className="h-6 w-16" />
                </div>
            ))}
        </div>
        {/* List rows */}
        {[0, 1, 2].map(i => (
            <div key={i} className="flex items-center gap-3 rounded-2xl border border-emerald-900/40 p-4">
                <Block className="h-11 w-11 rounded-full shrink-0" />
                <div className="flex-1 space-y-2">
                    <Block className="h-3.5 w-3/4" />
                    <Block className="h-3 w-1/2" />
                </div>
            </div>
        ))}
    </div>
);

export default PageSkeleton;
