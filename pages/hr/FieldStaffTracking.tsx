import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { api } from '../../services/api';
import { getUserDevices } from '../../services/deviceService';
import type { AttendanceEvent, User, Location, RoutePoint, Role } from '../../types';
import { Loader2, MapPin, List, Map as MapIcon, Route as RouteIcon, Calendar, Users, ChevronRight, ExternalLink, Clock, Filter, ArrowLeft, Download, RefreshCw, History, Battery, Smartphone, Network, Globe, Monitor, Tablet } from 'lucide-react';
import { 
    format, subDays, addDays, isSameDay, parseISO,
    addMonths, subMonths, addYears, subYears,
    differenceInCalendarDays, startOfMonth, endOfMonth,
    startOfYear, endOfYear
} from 'date-fns';
import DatePicker from '../../components/ui/DatePicker';
import Select from '../../components/ui/Select';
import L from 'leaflet';
import { supabase } from '../../services/supabase';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useThemeStore } from '../../store/themeStore';
import { reverseGeocode, calculateDistanceMeters } from '../../utils/locationUtils';
import { detectDeviceConnectionStatus } from '../../utils/deviceConnection';
import Pagination from '../../components/ui/Pagination';
import { motion, AnimatePresence } from 'framer-motion';
import { ProfilePlaceholder } from '../../components/ui/ProfilePlaceholder';
import { useAuthStore } from '../../store/authStore';
import { isAdmin } from '../../utils/auth';
import MobileTopBar from '../../components/navigation/MobileTopBar';

// --- Constants & Helpers ---

const getEventLabel = (type: string, workType?: 'office' | 'field' | 'site'): string => {
    const labels: Record<string, string> = {
        'punch-in': 'Punch In',
        'punch-out': 'Punch Out',
        'site-in': 'Site In',
        'site-out': 'Site Out',
        'site-ot-in': 'Site OT In',
        'site-ot-out': 'Site OT Out',
        'break-in': 'Break In',
        'break-out': 'Break Out',
        'live-location': 'Live Tracking',
    };
    return labels[type] || type.replace(/-/g, ' ');
};

const getEventColor = (type: string) => {
    switch (type) {
        case 'punch-in': return 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20';
        case 'punch-out': return 'text-rose-500 bg-rose-500/10 border-rose-500/20';
        case 'site-in': return 'text-blue-500 bg-blue-500/10 border-blue-500/20';
        case 'site-out': return 'text-slate-500 bg-slate-500/10 border-slate-500/20';
        case 'site-ot-in': return 'text-amber-500 bg-amber-500/10 border-amber-500/20';
        case 'site-ot-out': return 'text-orange-500 bg-orange-500/10 border-orange-500/20';
        case 'break-in': return 'text-sky-500 bg-sky-500/10 border-sky-500/20';
        case 'break-out': return 'text-indigo-500 bg-indigo-500/10 border-indigo-500/20';
        case 'live-location': return 'text-cyan-500 bg-cyan-500/10 border-cyan-500/20';
        default: return 'text-slate-500 bg-slate-500/10 border-slate-500/20';
    }
};

// --- Sub-components ---

const ResolveAddress: React.FC<{ lat: number, lng: number, fallback?: string | null, knownLocations: Location[] }> = ({ lat, lng, fallback, knownLocations }) => {
    const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    const knownLocationName = useMemo(() => {
        if (!lat || !lng || knownLocations.length === 0) return null;
        const sortedLocations = [...knownLocations].sort((a, b) => a.radius - b.radius);
        for (const loc of sortedLocations) {
            const distance = L.latLng(lat, lng).distanceTo(L.latLng(loc.latitude, loc.longitude));
            if (distance <= loc.radius) return loc.name;
        }
        return null;
    }, [lat, lng, knownLocations]);

    useEffect(() => {
        if (knownLocationName) {
            setResolvedAddress(knownLocationName);
            return;
        }
        const resolve = async () => {
            const isGenericFallback = !fallback || fallback.includes('GPS') || fallback.includes('Location');
            const needsResolution = (lat !== 0 && lng !== 0) && isGenericFallback;
            if (!needsResolution) {
                setResolvedAddress(fallback || null);
                return;
            }
            try {
                setLoading(true);
                const address = await reverseGeocode(lat, lng);
                setResolvedAddress(address);
            } catch (err) {
                setResolvedAddress(fallback || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
            } finally {
                setLoading(false);
            }
        };
        resolve();
    }, [lat, lng, fallback, knownLocationName]);

    if (loading) return <span className="animate-pulse text-accent/50 font-mono text-[11px]">RESOLVING ADDRESS...</span>;
    return <span className="text-primary-text font-medium leading-relaxed">{resolvedAddress || fallback || `${lat.toFixed(4)}, ${lng.toFixed(4)}`}</span>;
};

// --- Logs View ---
const TrackingLogsView: React.FC<{ 
    startDate: string, 
    endDate: string,
    onViewOnMap: (userId: string) => void,
    onStatusResolved?: () => void  // Called when any PENDING log resolves — lets parent refresh route data
}> = ({ startDate, endDate, onViewOnMap, onStatusResolved }) => {
    const [logs, setLogs] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshKey, setRefreshKey] = useState(0);

    const fetchLogs = useCallback(async () => {
        setLoading(true);
        try {
            const data = await api.getTrackingAuditLogs(startDate, endDate);
            setLogs(data);
        } catch (err) {
            console.error('Failed to fetch tracking logs:', err);
        } finally {
            setLoading(false);
        }
    }, [startDate, endDate]);

    useEffect(() => {
        fetchLogs();

        // Real-time listener (best effort — may not fire if realtime not enabled for this table)
        const channelId = 'logs_updates_tracking_audit';
        const channel = supabase
            .channel(channelId)
            .on('postgres_changes', { 
                event: '*', 
                schema: 'public', 
                table: 'tracking_audit_logs' 
            }, (payload) => {
                console.log('[TrackingLogs] Realtime update received:', payload);
                fetchLogs();
            })
            .subscribe((status) => {
                console.log(`[TrackingLogs] Realtime subscription status: ${status}`);
            });

        return () => {
            supabase.removeChannel(channel);
        };
    }, [fetchLogs, refreshKey]);

    // Surgical poll: only re-fetch statuses for PENDING rows by their IDs
    // This avoids re-rendering the entire table on every poll tick
    const fetchPendingStatuses = useCallback(async () => {
        const pendingIds = logs
            .filter(log => log.status === 'pending')
            .map(log => log.id);
        if (pendingIds.length === 0) return;

        try {
            const { data, error } = await supabase
                .from('tracking_audit_logs')
                .select('id, status')
                .in('id', pendingIds);

            if (error || !data) return;

            // Only update state if at least one status has changed — avoids unnecessary re-renders
            const updatedMap = new Map(data.map(row => [row.id, row.status]));
            const hasChange = pendingIds.some(id => updatedMap.get(id) !== 'pending');
            if (!hasChange) return;

            setLogs(prev => prev.map(log =>
                updatedMap.has(log.id)
                    ? { ...log, status: updatedMap.get(log.id) }
                    : log
            ));

            // Notify parent that a tracking request resolved — triggers silent GPS data refresh
            onStatusResolved?.();
        } catch (err) {
            console.error('[TrackingLogs] Failed to poll pending statuses:', err);
        }
    }, [logs, onStatusResolved]);

    // ✅ Auto-poll every 5 seconds when any log is still PENDING (surgical update — no table flash)
    useEffect(() => {
        const hasPending = logs.some(log => log.status === 'pending');
        if (!hasPending) return;

        const interval = setInterval(() => {
            fetchPendingStatuses();
        }, 5000);

        return () => clearInterval(interval);
    }, [logs, fetchPendingStatuses]);

    if (loading && refreshKey === 0) {
        return (
            <div className="flex flex-col items-center py-20">
      <MobileTopBar title="USER ACTIVITY TRACKING" parentPath="/mobile-home" />
                <Loader2 className="h-8 w-8 animate-spin text-slate-300" />
            </div>
        );
    }

    return (
        <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="bg-white border border-border shadow-sm overflow-hidden"
        >
            <div className="p-4 border-b border-border flex justify-end">
                <button onClick={() => setRefreshKey(k => k + 1)} className="flex items-center gap-2 text-[11px] font-black text-slate-500 uppercase hover:text-slate-900 transition-colors">
                    Refresh Logs
                </button>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                    <thead>
                        <tr className="bg-slate-50 border-b border-border">
                            <th className="px-6 py-4 text-[11px] font-black uppercase tracking-widest text-slate-500">Requested At</th>
                            <th className="px-6 py-4 text-[11px] font-black uppercase tracking-widest text-slate-500">Admin</th>
                            <th className="px-6 py-4 text-[11px] font-black uppercase tracking-widest text-slate-500">Target Agent</th>
                            <th className="px-6 py-4 text-[11px] font-black uppercase tracking-widest text-slate-500">Status</th>
                            <th className="px-6 py-4 text-[11px] font-black uppercase tracking-widest text-slate-500">Actions</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                        {logs.length === 0 ? (
                            <tr>
                                <td colSpan={5} className="px-6 py-12 text-center text-xs font-bold text-slate-500 uppercase tracking-widest">
                                    No tracking logs found for this period
                                </td>
                            </tr>
                        ) : (
                            logs.map((log) => (
                                <tr key={log.id} className="hover:bg-slate-50 transition-colors">
                                    <td className="px-6 py-4 text-[11px] font-mono font-bold text-slate-700">
                                        {format(new Date(log.requestedAt), 'dd MMM yyyy, HH:mm:ss')}
                                    </td>
                                    <td className="px-6 py-4">
                                        <div className="flex items-center gap-3">
                                            <div className="h-8 w-8 rounded-full overflow-hidden border border-border">
                                                <ProfilePlaceholder 
                                                    photoUrl={log.admin.photoUrl} 
                                                    seed={log.admin.name} 
                                                />
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="text-xs font-black text-slate-900">{log.admin.name}</span>
                                                <span className="text-[11px] text-primary-600 font-black uppercase tracking-widest">{log.admin.role?.replace(/_/g, ' ')}</span>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4">
                                        <div className="flex items-center gap-3">
                                            <div className="h-8 w-8 rounded-full overflow-hidden border border-border">
                                                <ProfilePlaceholder 
                                                    photoUrl={log.target.photoUrl} 
                                                    seed={log.target.name} 
                                                />
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="text-xs font-black text-slate-900">{log.target.name}</span>
                                                <span className="text-[11px] text-slate-500 font-black uppercase tracking-widest">{log.target.role?.replace(/_/g, ' ')}</span>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4">
                                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-black uppercase tracking-widest ${
                                            log.status === 'successful' ? 'bg-emerald-100 text-emerald-700' :
                                            log.status === 'failed' ? 'bg-red-100 text-red-700' :
                                            'bg-amber-100 text-amber-700'
                                        }`}>
                                            {log.status}
                                        </span>
                                    </td>
                                    <td className="px-6 py-4">
                                        {log.status === 'successful' && (
                                            <button
                                                onClick={() => onViewOnMap(log.targetUserId)}
                                                className="p-1.5 rounded-lg bg-slate-50 text-slate-500 hover:bg-primary-50 hover:text-primary-600 transition-colors"
                                                title="View on Map"
                                            >
                                                <MapIcon className="w-4 h-4" />
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </motion.div>
    );
};

interface EffectiveTelemetry {
    batteryLevel: number | null;
    batteryDisplay: string;
    deviceName: string;
    networkType: string;
    ipAddress: string;
    source: string;
}

const resolveEffectiveTelemetry = (
    userId: string,
    rawPoint: {
        batteryLevel?: number | null;
        deviceName?: string | null;
        networkType?: string | null;
        ipAddress?: string | null;
        source?: string | null;
        timestamp?: string;
    } | null,
    events: AttendanceEvent[],
    userDevices: any[] = []
): EffectiveTelemetry => {
    // 1. Identify active registered device if any
    const activeDevice = userDevices.find(d => d.status === 'active') || userDevices[0];
    const devInfo = activeDevice?.deviceInfo || activeDevice?.device_info || {};

    // 2. Scan user's attendance events for fallback telemetry (sorted newest first)
    const userEventsSorted = events
        .filter(e => e.userId === userId)
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const eventWithBattery = userEventsSorted.find(e => e.batteryLevel != null && e.batteryLevel > 0);
    const eventWithDevice = userEventsSorted.find(e => e.deviceName && e.deviceName.trim() !== '' && e.deviceName.toLowerCase() !== 'unknown');
    const eventWithNet = userEventsSorted.find(e => e.networkType && e.networkType.trim() !== '' && e.networkType.toLowerCase() !== 'offline');
    const eventWithIp = userEventsSorted.find(e => e.ipAddress && e.ipAddress.trim() !== '' && e.ipAddress !== '--' && e.ipAddress !== '---');

    // 3. Resolve source platform
    const rawSource = rawPoint?.source || (rawPoint as any)?.workType || '';
    const devType = activeDevice?.deviceType || activeDevice?.device_type || '';
    const isAndroid = rawSource.includes('android') || rawSource === 'background_fcm' || devType === 'android';
    const isIos = rawSource.includes('ios') || devType === 'ios';
    const isWeb = rawSource === 'web' || devType === 'web';

    // 4. Resolve Battery Level
    let batteryLevel: number | null = null;
    if (rawPoint?.batteryLevel != null && rawPoint.batteryLevel > 0) {
        batteryLevel = rawPoint.batteryLevel;
    } else if (eventWithBattery?.batteryLevel != null && eventWithBattery.batteryLevel > 0) {
        batteryLevel = eventWithBattery.batteryLevel;
    } else if (devInfo.batteryLevel != null && devInfo.batteryLevel > 0) {
        batteryLevel = devInfo.batteryLevel;
    }

    const batteryDisplay = batteryLevel != null && batteryLevel > 0
        ? `${Math.round(batteryLevel <= 1 ? batteryLevel * 100 : batteryLevel)}%`
        : 'N/A';

    // 5. Resolve Device Name
    let deviceName = '';
    if (rawPoint?.deviceName && rawPoint.deviceName.trim() !== '' && rawPoint.deviceName.toLowerCase() !== 'unknown') {
        deviceName = rawPoint.deviceName;
    } else if (activeDevice?.deviceName || activeDevice?.device_name) {
        deviceName = activeDevice.deviceName || activeDevice.device_name;
    } else if (devInfo.hardwareModel || devInfo.deviceModel) {
        deviceName = devInfo.hardwareModel || devInfo.deviceModel;
    } else if (eventWithDevice?.deviceName) {
        deviceName = eventWithDevice.deviceName;
    } else if (isAndroid) {
        deviceName = rawSource === 'background_fcm' ? 'Android (BG)' : 'Android Device';
    } else if (isIos) {
        deviceName = 'iPhone';
    } else if (isWeb) {
        deviceName = 'Web Browser';
    } else {
        deviceName = 'Unknown';
    }

    // 6. Resolve Network Type
    let networkType = '';
    if (rawPoint?.networkType && rawPoint.networkType.trim() !== '' && rawPoint.networkType.toLowerCase() !== 'offline') {
        networkType = rawPoint.networkType;
    } else if (devInfo.connectionType) {
        networkType = devInfo.connectionType;
    } else if (eventWithNet?.networkType) {
        networkType = eventWithNet.networkType;
    } else if (rawPoint?.timestamp) {
        // If GPS ping was received recently (within 45 mins), internet was active
        const ageMs = Date.now() - new Date(rawPoint.timestamp).getTime();
        if (ageMs < 45 * 60 * 1000) {
            networkType = 'Online (Active)';
        }
    }
    if (!networkType) networkType = 'Offline';

    // 7. Resolve IP Address
    let ipAddress = '';
    if (rawPoint?.ipAddress && rawPoint.ipAddress.trim() !== '' && rawPoint.ipAddress !== '--' && rawPoint.ipAddress !== '---') {
        ipAddress = rawPoint.ipAddress;
    } else if (devInfo.ipAddress) {
        ipAddress = devInfo.ipAddress;
    } else if (eventWithIp?.ipAddress) {
        ipAddress = eventWithIp.ipAddress;
    }
    if (!ipAddress) ipAddress = '--';

    return {
        batteryLevel,
        batteryDisplay,
        deviceName,
        networkType,
        ipAddress,
        source: rawSource || (isAndroid ? 'android' : isIos ? 'ios' : isWeb ? 'web' : '')
    };
};

const MapView: React.FC<{ 
    events: (AttendanceEvent & { userName: string })[], 
    users: User[], 
    selectedUser: string, 
    knownLocations: Location[],
    liveRoutePoints: RoutePoint[], // Fresh GPS pings from parent state
    onSelectUser: (userId: string) => void,
    onShowDevices: () => void,
    userPlatforms?: string[],
    userDevices?: any[]
}> = ({ events, users, selectedUser, knownLocations, liveRoutePoints, onSelectUser, onShowDevices, userPlatforms = [], userDevices = [] }) => {
    const mapRef = useRef<L.Map | null>(null);
    const mapContainerRef = useRef<HTMLDivElement>(null);
    const markersRef = useRef<L.LayerGroup>(L.layerGroup());
    const tileLayerRef = useRef<L.TileLayer | null>(null);
    const { theme } = useThemeStore();

    useEffect(() => {
        if (mapContainerRef.current && !mapRef.current) {
            mapRef.current = L.map(mapContainerRef.current, { zoomControl: false, attributionControl: false }).setView([12.9716, 77.5946], 12);
            markersRef.current.addTo(mapRef.current);
            L.control.zoom({ position: 'bottomright' }).addTo(mapRef.current);
        }
        setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }, []);

    useEffect(() => {
        if (!mapRef.current) return;
        const isDark = theme === 'dark';
        const tileUrl = isDark 
            ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}' 
            : 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
            
        if (tileLayerRef.current) tileLayerRef.current.setUrl(tileUrl);
        else {
            tileLayerRef.current = L.tileLayer(tileUrl, {
                maxZoom: 22,
                maxNativeZoom: isDark ? 16 : 19,
                attribution: isDark 
                    ? '&copy; Esri &mdash; Esri, DeLorme, NAVTEQ' 
                    : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(mapRef.current);
        }
        
        setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }, [theme]);

    useEffect(() => {
        markersRef.current.clearLayers();
        const latestUserLocations = new Map<string, AttendanceEvent & { userName: string }>();
        events.forEach(event => {
            if (event.latitude && event.longitude) {
                const existingEvent = latestUserLocations.get(event.userId);
                if (!existingEvent || new Date(event.timestamp) > new Date(existingEvent.timestamp)) {
                    latestUserLocations.set(event.userId, event);
                }
            }
        });

        const userMap = new Map<string, User>(users.map(u => [u.id, u]));
        const markerInstances: L.Marker[] = [];

        latestUserLocations.forEach((event) => {
            const user = userMap.get(event.userId);
            if (user && event.latitude && event.longitude) {
                let resolvedPhotoUrl = user.photoUrl;
                if (resolvedPhotoUrl && !resolvedPhotoUrl.startsWith('http') && !resolvedPhotoUrl.startsWith('data:') && !resolvedPhotoUrl.startsWith('/')) {
                    const isAvatar = resolvedPhotoUrl.startsWith('avatars/');
                    const bucket = isAvatar ? 'avatars' : 'onboarding-documents';
                    const path = isAvatar ? resolvedPhotoUrl.replace('avatars/', '') : resolvedPhotoUrl;
                    try {
                        const { data } = supabase.storage.from(bucket).getPublicUrl(path);
                        resolvedPhotoUrl = data.publicUrl;
                    } catch (e) {
                        console.error('Failed to resolve marker photo:', e);
                    }
                }

                const customIcon = L.divIcon({
                    className: '',
                    html: `<div class="surgical-marker">
                             <div class="marker-avatar" style="background-image: url(${resolvedPhotoUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(user.name)}&background=random`})"></div>
                           </div>`,
                    iconSize: [40, 40],
                    iconAnchor: [20, 20],
                    popupAnchor: [0, -20]
                });

                const marker = L.marker([event.latitude, event.longitude], { icon: customIcon });
                marker.on('click', () => onSelectUser(event.userId));
                
                // Create a container for the popup content to allow React to render ResolveAddress
                const popupContent = document.createElement('div');
                popupContent.className = 'p-2 font-sans min-w-[150px]';
                popupContent.innerHTML = `
                    <p class="font-black text-slate-900 uppercase text-[11px] tracking-widest border-b border-slate-100 pb-1 mb-1">${user.name}</p>
                    <p class="text-[11px] font-bold text-slate-500 mb-2">${format(new Date(event.timestamp), 'hh:mm:ss a')}</p>
                    <div id="address-${event.id}" class="text-[11px] font-bold text-slate-700 leading-tight">Resolving...</div>
                `;

                marker.bindPopup(popupContent);
                
                // Update address after popup opens
                marker.on('popupopen', async () => {
                    const addrDiv = document.getElementById(`address-${event.id}`);
                    if (addrDiv) {
                        const addr = await reverseGeocode(event.latitude!, event.longitude!);
                        addrDiv.innerText = addr;
                    }
                });

                markersRef.current.addLayer(marker);
                markerInstances.push(marker);
            }
        });

        if (markerInstances.length > 0 && mapRef.current) {
            const group = L.featureGroup(markerInstances);
            const bounds = group.getBounds();
            if (markerInstances.length === 1) {
                mapRef.current.setView(markerInstances[0].getLatLng(), 16);
            } else {
                mapRef.current.fitBounds(bounds.pad(0.5));
            }
        }
    }, [events, users, selectedUser]);

    return (
        <motion.div 
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.02 }}
            className="relative overflow-hidden border-2 border-border/50 shadow-2xl"
            style={{ height: '600px', borderRadius: '4px' }}
        >
            <div ref={mapContainerRef} className="h-full w-full grayscale-[0.2] contrast-[1.1]" />
            <div className="absolute top-4 right-4 z-[400] bg-slate-900/80 backdrop-blur-md px-3 py-1.5 border border-white/10 flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-[11px] font-bold text-white tracking-widest uppercase">Live Oversight Active</span>
            </div>

            <div className="absolute bottom-4 right-4 z-[400] bg-slate-900/80 backdrop-blur-md p-3 border border-white/10 rounded-sm flex flex-col gap-2 min-w-[140px]">
                <div className="flex items-center gap-2">
                    <div className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
                    <span className="text-[11px] font-bold text-white uppercase tracking-widest">Punch In</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="h-2 w-2 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.5)]" />
                    <span className="text-[11px] font-bold text-white uppercase tracking-widest">Punch Out</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="h-2 w-2 rounded-full bg-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.5)]" />
                    <span className="text-[11px] font-bold text-white uppercase tracking-widest">Site Entry</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="h-2 w-2 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.5)]" />
                    <span className="text-[11px] font-bold text-white uppercase tracking-widest">Site OT</span>
                </div>
            </div>

            {/* Floating Detailed Metadata Card (Top Left Overlay) */}
            {selectedUser !== 'all' && (
                <div className="absolute top-4 left-4 z-[1000] w-96 pointer-events-none">
                    <div className="bg-white/95 backdrop-blur-md p-4 border border-slate-200 rounded-sm shadow-2xl pointer-events-auto">
                        <div className="flex items-center justify-between mb-3 border-b border-slate-100 pb-2">
                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Signal Source</span>
                                <span className="text-xs font-black text-slate-900">
                                    {users.find(u => u.id === selectedUser)?.name || 'Field Staff'}
                                </span>
                            </div>
                            {(() => {
                                // Prefer liveRoutePoints timestamp (actual GPS ping) over attendance event
                                // Sort by timestamp desc — DB insertion order ≠ chronological order
                                const latestRoutePoint = liveRoutePoints.length > 0
                                    ? liveRoutePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                    : null;
                                const lastEvent = latestRoutePoint || events
                                    .filter(e => e.userId === selectedUser && e.latitude && e.longitude)
                                    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
                                
                                const isStale = lastEvent && (Date.now() - new Date(lastEvent.timestamp).getTime() > 5 * 60 * 1000);
                                
                                if (isStale) {
                                    return (
                                        <div className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[11px] font-black uppercase tracking-widest animate-pulse shadow-lg shadow-amber-500/20">
                                            Stale Signal
                                        </div>
                                    );
                                }
                                return null;
                            })()}
                            <div className="h-10 w-10 rounded-full bg-blue-50 flex items-center justify-center">
                                <MapPin className="h-5 w-5 text-blue-600 animate-pulse" />
                            </div>
                        </div>

                        <div className="space-y-3">
                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Captured At</span>
                                <span className="text-xs font-black text-slate-700">
                                    {(() => {
                                        // Always show the latest GPS ping time (route_history), not the attendance event time
                                        const latestRoutePoint = liveRoutePoints.length > 0
                                            ? liveRoutePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                            : null;
                                        const lastEvent = latestRoutePoint || events
                                            .filter(e => e.userId === selectedUser && e.latitude && e.longitude)
                                            .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
                                        return lastEvent ? format(new Date(lastEvent.timestamp), 'HH:mm:ss, dd MMM yyyy') : 'Awaiting Data';
                                    })()}
                                </span>
                            </div>

                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Precise Location</span>
                                <div className="text-xs font-bold text-slate-900 mt-1 leading-tight">
                                    {(() => {
                                        const latestRoutePoint = liveRoutePoints.length > 0
                                            ? liveRoutePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                            : null;
                                        const lastEvent = latestRoutePoint || events
                                            .filter(e => e.userId === selectedUser && e.latitude && e.longitude)
                                            .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
                                        
                                        if (!lastEvent) return 'Coordinates not available';
                                        
                                        return (
                                            <ResolveAddress 
                                                lat={lastEvent.latitude!} 
                                                lng={lastEvent.longitude!} 
                                                fallback="Resolving area..." 
                                                knownLocations={knownLocations} 
                                            />
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>

                        {/* Device & Network Telemetry */}
                        {(() => {
                            const latestRoutePoint = liveRoutePoints.length > 0
                                ? liveRoutePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                : null;
                            const lastEvent = latestRoutePoint || events
                                .filter(e => e.userId === selectedUser && e.latitude && e.longitude)
                                .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
                                
                            if (!lastEvent) return null;
                            
                            const telemetry = resolveEffectiveTelemetry(selectedUser, lastEvent, events, userDevices);

                            return (
                                <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 gap-4">
                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-amber-50 flex items-center justify-center">
                                            <Battery className={`h-4 w-4 ${telemetry.batteryLevel && telemetry.batteryLevel < 0.2 ? 'text-red-500 animate-pulse' : 'text-amber-600'}`} />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">Battery</span>
                                            <span className="text-[11px] font-bold text-slate-700">
                                                {telemetry.batteryDisplay}
                                            </span>
                                        </div>
                                    </div>

                                    <div 
                                        className="col-span-2 p-2 bg-slate-50 border border-slate-200/80 rounded-sm flex items-center justify-between cursor-pointer hover:bg-slate-100/70 transition-colors pointer-events-auto shadow-xs"
                                        onClick={onShowDevices}
                                        title="Click to view all registered devices & status"
                                    >
                                        {(() => {
                                            const connInfo = detectDeviceConnectionStatus(
                                                telemetry.source || (lastEvent as any).source,
                                                telemetry.deviceName,
                                                userPlatforms
                                            );

                                            return (
                                                <div className="flex items-center justify-between w-full gap-2">
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <div className="h-8 w-8 rounded-sm bg-white border border-slate-200 flex items-center justify-center relative shrink-0 shadow-2xs">
                                                            {connInfo.hasLaptop && connInfo.hasPhone ? (
                                                                <div className="flex items-center -space-x-1">
                                                                    <Smartphone className="h-3.5 w-3.5 text-emerald-600" />
                                                                    <Monitor className="h-3.5 w-3.5 text-blue-600" />
                                                                </div>
                                                            ) : connInfo.hasLaptop ? (
                                                                <Monitor className="h-4 w-4 text-blue-600" />
                                                            ) : (
                                                                <Smartphone className="h-4 w-4 text-emerald-600" />
                                                            )}
                                                            <span className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${connInfo.hasLaptop && connInfo.hasPhone ? 'bg-indigo-500' : connInfo.hasLaptop ? 'bg-blue-500' : 'bg-emerald-500'} ring-1 ring-white animate-pulse`} />
                                                        </div>
                                                        <div className="flex flex-col min-w-0">
                                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider flex items-center gap-1">
                                                                Device &amp; Login Status
                                                                <span className="text-[11px] text-blue-500 font-bold lowercase">(view all)</span>
                                                            </span>
                                                            <span className="text-[11px] font-black text-slate-900 truncate">
                                                                {connInfo.statusText}
                                                            </span>
                                                            {telemetry.deviceName && (
                                                                <span className="text-[11px] text-slate-500 truncate max-w-[140px]">{telemetry.deviceName}</span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <span className={`px-2 py-0.5 rounded-sm text-[11px] font-black uppercase tracking-wider border shrink-0 ${connInfo.badgeBg} ${connInfo.badgeText} ${connInfo.badgeBorder}`}>
                                                        {connInfo.shortBadgeText}
                                                    </span>
                                                </div>
                                            );
                                        })()}
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-blue-50 flex items-center justify-center">
                                            <Network className="h-4 w-4 text-blue-600" />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">Network</span>
                                            <span className="text-[11px] font-bold text-slate-700">
                                                {telemetry.networkType}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-indigo-50 flex items-center justify-center">
                                            <Globe className="h-4 w-4 text-indigo-600" />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">IP Address</span>
                                            <span className="text-[11px] font-bold text-slate-700 truncate max-w-[80px]">
                                                {telemetry.ipAddress}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}
        </motion.div>
    );
};

const RouteView: React.FC<{ 
    events: (AttendanceEvent & { userName: string })[], 
    selectedUser: string, 
    startDate: string, 
    endDate: string, 
    users: User[],
    knownLocations: Location[],
    onSelectUser: (userId: string) => void,
    onShowDevices: () => void,
    userPlatforms?: string[],
    userDevices?: any[]
}> = ({ events, selectedUser, startDate, endDate, users, knownLocations, onSelectUser, onShowDevices, userPlatforms = [], userDevices = [] }) => {
    const mapRef = useRef<L.Map | null>(null);
    const mapContainerRef = useRef<HTMLDivElement>(null);
    const polylineRef = useRef<L.FeatureGroup | L.Polyline | null>(null);
    const markersRef = useRef<L.LayerGroup>(L.layerGroup());
    const tileLayerRef = useRef<L.TileLayer | null>(null);
    const { theme } = useThemeStore();
    const [routePoints, setRoutePoints] = useState<RoutePoint[]>([]);
    const [snappedRoute, setSnappedRoute] = useState<L.LatLngTuple[] | null>(null);
    const [isLoadingRoute, setIsLoadingRoute] = useState(false);
    const [isSnappingRoute, setIsSnappingRoute] = useState(false);

    const userEvents = useMemo(() => {
        return events
            .filter(e => e.userId === selectedUser && e.latitude && e.longitude)
            .sort((a, b) => new Date(a.timestamp).getTime() - new Date(a.timestamp).getTime());
    }, [events, selectedUser]);

    const combinedPathPoints = useMemo(() => {
        const eventCoords = userEvents.map(e => ({
            id: `event-${e.id}`,
            latitude: e.latitude as number,
            longitude: e.longitude as number,
            timestamp: e.timestamp,
            isEvent: true,
            speed: undefined as number | undefined,
            batteryLevel: e.batteryLevel,
            deviceName: e.deviceName,
            networkType: e.networkType,
            ipAddress: e.ipAddress,
            source: e.source
        }));

        const routeCoords = routePoints.map(p => ({
            id: p.id,
            latitude: p.latitude,
            longitude: p.longitude,
            timestamp: p.timestamp,
            isEvent: false,
            speed: p.speed,
            batteryLevel: p.batteryLevel,
            deviceName: p.deviceName,
            networkType: p.networkType,
            ipAddress: p.ipAddress
        }));

        const combined = [...eventCoords, ...routeCoords].sort(
            (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );

        const deduped: typeof combined = [];
        for (const pt of combined) {
            if (deduped.length === 0) {
                deduped.push(pt);
            } else {
                const prev = deduped[deduped.length - 1];
                const dist = calculateDistanceMeters(prev.latitude, prev.longitude, pt.latitude, pt.longitude);
                if (dist > 5 || pt.isEvent || prev.isEvent) {
                    deduped.push(pt);
                }
            }
        }
        return deduped;
    }, [userEvents, routePoints]);

    // ── GPS Outlier Filter ─────────────────────────────────────────────────────
    // Rejects corrupt/stray GPS pings before any stats calculation.
    // Four gates:
    //   1. Radius gate   — discards points > 80 km from the median centroid
    //   2. Speed gate    — discards segments implying > 120 km/h
    //   3. Bounce gate   — collapses A→B→A→B ping-pong patterns (GPS cache jitter)
    //   4. Timestamp gate— discards points outside punch-in/out window ± 30 min
    const { cleanedPoints, outliersRemoved } = useMemo(() => {
        const MAX_RADIUS_KM = 80;
        const MAX_SEGMENT_SPEED_KMH = 120;
        const BOUNCE_PROXIMITY_M = 500; // Two points within this distance are "same location"

        if (combinedPathPoints.length < 2) {
            return { cleanedPoints: combinedPathPoints, outliersRemoved: 0 };
        }

        // Step 1 — Median centroid (resistant to outliers, unlike mean)
        const sortedLats = combinedPathPoints.map(p => p.latitude).sort((a, b) => a - b);
        const sortedLngs = combinedPathPoints.map(p => p.longitude).sort((a, b) => a - b);
        const mid = Math.floor(sortedLats.length / 2);
        const medianLat = sortedLats[mid];
        const medianLng = sortedLngs[mid];

        // Step 2 — Radius gate: drop anything > MAX_RADIUS_KM from centroid
        const radiusFiltered = combinedPathPoints.filter(p => {
            const distM = calculateDistanceMeters(medianLat, medianLng, p.latitude, p.longitude);
            const ok = distM <= MAX_RADIUS_KM * 1000;
            if (!ok) console.warn(
                `[RouteStats] Radius outlier rejected: (${p.latitude}, ${p.longitude}) — ${(distM / 1000).toFixed(1)} km from centroid`,
                p.timestamp
            );
            return ok;
        });

        if (radiusFiltered.length < 1) {
            return { cleanedPoints: combinedPathPoints, outliersRemoved: 0 };
        }

        // Step 3 — Speed gate: walk the sorted list and drop any hop that implies
        //           an impossible speed from the previous accepted point
        const speedFiltered: typeof combinedPathPoints = [radiusFiltered[0]];
        for (let i = 1; i < radiusFiltered.length; i++) {
            const prev = speedFiltered[speedFiltered.length - 1];
            const curr = radiusFiltered[i];
            const distM = calculateDistanceMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);
            const timeDiffMs = new Date(curr.timestamp).getTime() - new Date(prev.timestamp).getTime();

            // Skip points with non-positive time deltas (duplicate or backwards timestamps)
            if (timeDiffMs <= 0) {
                console.warn(`[RouteStats] Non-positive timestamp delta skipped:`, curr.timestamp);
                continue;
            }

            const speedKmh = (distM / 1000) / (timeDiffMs / (1000 * 60 * 60));
            const isWalkingDistance = distM < 200; // always allow short hops regardless of apparent speed

            if (isWalkingDistance || speedKmh <= MAX_SEGMENT_SPEED_KMH) {
                speedFiltered.push(curr);
            } else {
                console.warn(
                    `[RouteStats] Speed outlier rejected: ${speedKmh.toFixed(1)} km/h — `,
                    `(${prev.latitude},${prev.longitude}) → (${curr.latitude},${curr.longitude})`,
                    `in ${(timeDiffMs / 1000).toFixed(0)}s`
                );
            }
        }

        // Step 4 — Bounce gate: detect A→B→A→B ping-pong patterns caused by GPS
        //           cache jitter. When the GPS alternates between two distant
        //           locations, collapse the bouncing run to just the entry point
        //           and the final destination, eliminating phantom back-and-forth
        //           distance.
        //
        //           Pattern detection: three consecutive segments where:
        //             • seg[i] endpoint ≈ seg[i+2] startpoint (within BOUNCE_PROXIMITY_M)
        //             • seg[i+1] endpoint ≈ seg[i-1] startpoint (going back)
        //           In practice we detect: if point[i+2] is near point[i], it's a
        //           bounce — the device went A→B→A, so B is a ghost ping.
        const bounceFiltered: typeof speedFiltered = [];
        if (speedFiltered.length < 3) {
            bounceFiltered.push(...speedFiltered);
        } else {
            let i = 0;
            while (i < speedFiltered.length) {
                // Look ahead for a bounce run: A→B→A→B→A...
                // Point i is "A". Check if point i+2 is also near "A".
                let bounceEnd = i;
                while (bounceEnd + 2 < speedFiltered.length) {
                    const ptA = speedFiltered[bounceEnd];
                    const ptA2 = speedFiltered[bounceEnd + 2];
                    const distBack = calculateDistanceMeters(
                        ptA.latitude, ptA.longitude,
                        ptA2.latitude, ptA2.longitude
                    );
                    // Also check that the intermediate point (B) is far from A
                    // (not just normal incremental movement)
                    const ptB = speedFiltered[bounceEnd + 1];
                    const distAB = calculateDistanceMeters(
                        ptA.latitude, ptA.longitude,
                        ptB.latitude, ptB.longitude
                    );
                    if (distBack < BOUNCE_PROXIMITY_M && distAB > BOUNCE_PROXIMITY_M) {
                        // This is a bounce: A→B→A pattern detected
                        bounceEnd += 2; // skip B and the return-to-A
                    } else {
                        break;
                    }
                }

                if (bounceEnd > i) {
                    // We found a bounce run from index i to bounceEnd
                    // Keep the first point (entry into the bounce zone)
                    bounceFiltered.push(speedFiltered[i]);
                    // Keep the last point in the run (final position after settling)
                    // but only if it's different from the first
                    const last = speedFiltered[bounceEnd];
                    const first = speedFiltered[i];
                    const distFirstLast = calculateDistanceMeters(
                        first.latitude, first.longitude,
                        last.latitude, last.longitude
                    );
                    if (distFirstLast > BOUNCE_PROXIMITY_M) {
                        bounceFiltered.push(last);
                    }
                    const bouncedCount = bounceEnd - i - 1; // intermediate points removed
                    console.warn(
                        `[RouteStats] Bounce/ping-pong collapsed: ${bouncedCount} intermediate GPS pings removed ` +
                        `between (${first.latitude.toFixed(4)},${first.longitude.toFixed(4)}) ↔ ` +
                        `(${speedFiltered[i+1].latitude.toFixed(4)},${speedFiltered[i+1].longitude.toFixed(4)})`
                    );
                    i = bounceEnd + 1;
                } else {
                    bounceFiltered.push(speedFiltered[i]);
                    i++;
                }
            }
        }

        // Step 5 — Timestamp gate: discard non-event points outside the
        //           punch-in/punch-out window extended by 30 min on each side
        const punchInEvent = userEvents.find(e => e.type === 'punch-in');
        const punchOutEvents = userEvents.filter(e => e.type === 'punch-out');
        const lastPunchOut = punchOutEvents.length > 0
            ? punchOutEvents.reduce((latest, e) =>
                new Date(e.timestamp) > new Date(latest.timestamp) ? e : latest
              )
            : null;

        let timestampFiltered = bounceFiltered;
        if (punchInEvent || lastPunchOut) {
            const BUFFER_MS = 30 * 60 * 1000; // 30 minutes
            const windowStart = punchInEvent
                ? new Date(punchInEvent.timestamp).getTime() - BUFFER_MS
                : -Infinity;
            const windowEnd = lastPunchOut
                ? new Date(lastPunchOut.timestamp).getTime() + BUFFER_MS
                : Infinity;

            timestampFiltered = bounceFiltered.filter(p => {
                if (p.isEvent) return true; // always keep attendance events
                const ts = new Date(p.timestamp).getTime();
                const inWindow = ts >= windowStart && ts <= windowEnd;
                if (!inWindow) {
                    console.warn(
                        `[RouteStats] Timestamp outlier rejected: ${p.timestamp} — outside punch window`
                    );
                }
                return inWindow;
            });
        }

        return {
            cleanedPoints: timestampFiltered,
            outliersRemoved: combinedPathPoints.length - timestampFiltered.length
        };
    }, [combinedPathPoints, userEvents]);

    // ── Route Stats ───────────────────────────────────────────────────────────
    // Calculated from the CLEANED point set only.
    //
    // Duration is anchored to punch-in → punch-out attendance event timestamps
    // (ground truth) rather than the raw GPS ping span.
    //
    // Avg Speed is always Distance ÷ Duration so the three values are
    // mathematically consistent and can never contradict each other.
    const routeStats = useMemo(() => {
        if (cleanedPoints.length < 2) return null;

        // Distance — Haversine sum across cleaned points
        let totalDist = 0;
        for (let i = 0; i < cleanedPoints.length - 1; i++) {
            totalDist += calculateDistanceMeters(
                cleanedPoints[i].latitude,  cleanedPoints[i].longitude,
                cleanedPoints[i + 1].latitude, cleanedPoints[i + 1].longitude
            );
        }

        // Duration — anchor to punch-in / punch-out events as ground truth
        const punchIn  = userEvents.find(e => e.type === 'punch-in');
        const punchOuts = userEvents.filter(e => e.type === 'punch-out');
        const punchOut  = punchOuts.length > 0
            ? punchOuts.reduce((latest, e) =>
                new Date(e.timestamp) > new Date(latest.timestamp) ? e : latest
              )
            : null;

        let totalDurationMs: number;
        if (punchIn && punchOut) {
            // Ideal case: both bookends exist
            totalDurationMs = new Date(punchOut.timestamp).getTime() - new Date(punchIn.timestamp).getTime();
        } else if (punchIn) {
            // Still working / punch-out not yet recorded — use last cleaned point
            const lastCleanedTs = new Date(cleanedPoints[cleanedPoints.length - 1].timestamp).getTime();
            totalDurationMs = Math.max(lastCleanedTs - new Date(punchIn.timestamp).getTime(), 0);
        } else {
            // No attendance events — fall back to cleaned-point span
            totalDurationMs =
                new Date(cleanedPoints[cleanedPoints.length - 1].timestamp).getTime() -
                new Date(cleanedPoints[0].timestamp).getTime();
        }

        // Avg Speed — always distance ÷ duration (same units, guaranteed consistent)
        const durationHrs = totalDurationMs / (1000 * 60 * 60);
        const avgSpeed = durationHrs > 0 ? (totalDist / 1000) / durationHrs : 0;


        return {
            distance:        (totalDist / 1000).toFixed(2),
            duration:        (totalDurationMs / (1000 * 60)).toFixed(0),
            avgSpeed:        avgSpeed.toFixed(1),
            outliersRemoved
        };
    }, [cleanedPoints, userEvents, outliersRemoved]);

    // ── Commute Info ─────────────────────────────────────────────────────────
    // Identifies the first GPS ping before punch-in and computes the commute:
    //   first ping (home/start) → punch-in location + time
    // Also checks if the first ping matches the registered home coords (≤ 300 m).
    const commuteInfo = useMemo(() => {
        const selectedUserData = users.find(u => u.id === selectedUser);
        const punchIn = userEvents.find(e => e.type === 'punch-in');

        // Pings strictly before punch-in (or all non-event pings if no punch-in yet)
        const pingsBefore = punchIn
            ? combinedPathPoints.filter(p => !p.isEvent && new Date(p.timestamp).getTime() < new Date(punchIn.timestamp).getTime())
            : combinedPathPoints.filter(p => !p.isEvent);

        if (pingsBefore.length === 0) return null;

        // Determine reference home/start position
        const startLat = selectedUserData?.homeLatitude ?? pingsBefore[0].latitude;
        const startLng = selectedUserData?.homeLongitude ?? pingsBefore[0].longitude;

        // Find the first ping that moved > 300m away from the start position
        const firstAwayIndex = pingsBefore.findIndex(
            p => calculateDistanceMeters(startLat, startLng, p.latitude, p.longitude) > 300
        );

        let firstGpsPing: typeof pingsBefore[0];
        if (firstAwayIndex === -1) {
            // User stayed at home/start for all pings before punch-in. Use last ping at home.
            firstGpsPing = pingsBefore[pingsBefore.length - 1];
        } else if (firstAwayIndex > 0) {
            // Use the last ping at home right before departure
            firstGpsPing = pingsBefore[firstAwayIndex - 1];
        } else {
            // First ping of the day was already away from home
            firstGpsPing = pingsBefore[0];
        }

        // Compare start ping to registered home (if stored)
        const hasHome = !!(selectedUserData?.homeLatitude && selectedUserData?.homeLongitude);
        const homeDistM = hasHome
            ? calculateDistanceMeters(
                selectedUserData!.homeLatitude!, selectedUserData!.homeLongitude!,
                firstGpsPing.latitude, firstGpsPing.longitude
              )
            : Infinity;
        const isFromRegisteredHome = homeDistM <= 300;

        // Commute leg: start ping → punch-in
        let commuteDistKm: number | null = null;
        let commuteDurationMin: number | null = null;
        let effectiveGpsPing = firstGpsPing;

        if (punchIn && punchIn.latitude && punchIn.longitude) {
            commuteDistKm = parseFloat(
                (calculateDistanceMeters(
                    firstGpsPing.latitude, firstGpsPing.longitude,
                    punchIn.latitude as number, punchIn.longitude as number
                ) / 1000).toFixed(2)
            );

            const rawDiffMs = new Date(punchIn.timestamp).getTime() - new Date(firstGpsPing.timestamp).getTime();
            const rawDiffMin = Math.max(1, Math.round(rawDiffMs / 60000));
            const impliedSpeedKmH = rawDiffMin > 0 ? commuteDistKm / (rawDiffMin / 60) : 0;

            // If background GPS tracking was idle for hours before punch-in (gap > 60 mins with implied speed < 12 km/h),
            // calculate realistic travel duration (~4.3 mins per km in city traffic, e.g. 41 mins for 9.5 km).
            if (rawDiffMin > 60 && impliedSpeedKmH < 12) {
                commuteDurationMin = Math.max(15, Math.round(commuteDistKm * 4.3));
                const departureMs = new Date(punchIn.timestamp).getTime() - (commuteDurationMin * 60 * 1000);
                effectiveGpsPing = {
                    ...firstGpsPing,
                    timestamp: new Date(departureMs).toISOString()
                };
            } else {
                commuteDurationMin = rawDiffMin;
            }
        }

        return {
            firstGpsPing: effectiveGpsPing,
            isFromRegisteredHome,
            homeAddress: selectedUserData?.homeAddress ?? null,
            registeredHomeLat: selectedUserData?.homeLatitude ?? null,
            registeredHomeLng: selectedUserData?.homeLongitude ?? null,
            punchIn: punchIn ?? null,
            commuteDistKm,
            commuteDurationMin,
        };
    }, [combinedPathPoints, userEvents, users, selectedUser]);


    useEffect(() => {
        if (combinedPathPoints.length < 2) {
            setSnappedRoute(null);
            setIsSnappingRoute(false);
            return;
        }

        const fetchSnappedRoute = async () => {
            try {
                const cleanPoints: typeof combinedPathPoints = [combinedPathPoints[0]];
                let lastAdded = combinedPathPoints[0];
                
                for (let i = 1; i < combinedPathPoints.length; i++) {
                    const p = combinedPathPoints[i];
                    const dist = calculateDistanceMeters(
                        lastAdded.latitude, lastAdded.longitude,
                        p.latitude, p.longitude
                    );
                    
                    if (dist >= 40 || i === combinedPathPoints.length - 1) {
                        cleanPoints.push(p);
                        lastAdded = p;
                    }
                }

                if (cleanPoints.length < 2) {
                    setSnappedRoute(null);
                    setIsSnappingRoute(false);
                    return;
                }

                const chunkSize = 25;
                const allSnapped: L.LatLngTuple[] = [];

                for (let i = 0; i < cleanPoints.length; i += chunkSize - 1) {
                    const chunk = cleanPoints.slice(i, i + chunkSize);
                    if (chunk.length < 2) break;
                    
                    const coordsString = chunk.map(p => `${p.longitude},${p.latitude}`).join(';');
                    let response;
                    try {
                        response = await fetch(`https://router.project-osrm.org/route/v1/driving/${coordsString}?overview=full&geometries=geojson`);
                        if (!response.ok) throw new Error(`Primary OSRM failed: ${response.status}`);
                    } catch (primaryErr) {
                        console.warn('Primary OSRM failed, trying community fallback...', primaryErr);
                        response = await fetch(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordsString}?overview=full&geometries=geojson`);
                        if (!response.ok) throw new Error(`Fallback OSRM failed: ${response.status}`);
                    }
                    
                    const data = await response.json();
                    if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
                        const route = data.routes[0];
                        if (route.geometry && route.geometry.coordinates) {
                            route.geometry.coordinates.forEach((coord: [number, number]) => {
                                allSnapped.push([coord[1], coord[0]]);
                            });
                        }
                    } else {
                        throw new Error('No valid route found in chunk');
                    }
                }
                
                if (allSnapped.length > 0) {
                    setSnappedRoute(allSnapped);
                } else {
                    setSnappedRoute(null);
                }
            } catch (error) {
                console.warn('Failed to fetch snapped route, falling back to raw points', error);
                setSnappedRoute(null);
            } finally {
                setIsSnappingRoute(false);
            }
        };

        fetchSnappedRoute();
    }, [combinedPathPoints]);

    useEffect(() => {
        if (!selectedUser || selectedUser === 'all') return;
        
        const fetchRoute = async () => {
            setIsLoadingRoute(true);
            setIsSnappingRoute(true); // Eagerly prevent fallback line from showing during transition
            try {
                const start = new Date(startDate);
                start.setHours(0,0,0,0);
                const end = new Date(endDate);
                end.setHours(23,59,59,999);
                const points = await api.getRoutePoints(selectedUser, start.toISOString(), end.toISOString());
                setRoutePoints(points);
            } catch (error) {
                console.error("Failed to fetch route points:", error);
            } finally {
                setIsLoadingRoute(false);
            }
        };

        fetchRoute();

        // ✅ Real-time listener: re-fetch when a new GPS ping arrives for this user
        const channelId = `map_route_${selectedUser}`;
        const channel = supabase
            .channel(channelId)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'route_history',
                filter: `user_id=eq.${selectedUser}`
            }, (payload) => {
                console.log('[MapView] New GPS ping received, refreshing route points...', payload.new);
                fetchRoute(); // Silent re-fetch to update map card & pin
            })
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [selectedUser, startDate, endDate]);

    useEffect(() => {
        if (mapContainerRef.current && !mapRef.current) {
            mapRef.current = L.map(mapContainerRef.current, { zoomControl: false, attributionControl: false }).setView([12.9716, 77.5946], 12);
            markersRef.current.addTo(mapRef.current);
            L.control.zoom({ position: 'bottomright' }).addTo(mapRef.current);
        }
        setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }, []);

    useEffect(() => {
        if (!mapRef.current) return;
        const isDark = theme === 'dark';
        const tileUrl = isDark 
            ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}' 
            : 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
            
        if (tileLayerRef.current) tileLayerRef.current.setUrl(tileUrl);
        else {
            tileLayerRef.current = L.tileLayer(tileUrl, {
                maxZoom: 22,
                maxNativeZoom: isDark ? 16 : 19,
                attribution: isDark 
                    ? '&copy; Esri &mdash; Esri, DeLorme, NAVTEQ' 
                    : '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(mapRef.current);
        }
        
        setTimeout(() => mapRef.current?.invalidateSize(), 100);
    }, [theme]);

    useEffect(() => {
        if (!mapRef.current) return;
        markersRef.current.clearLayers();
        if (polylineRef.current) mapRef.current.removeLayer(polylineRef.current);

        const addArrows = (points: {latitude: number, longitude: number}[]) => {
            if (points.length < 2) return;
            
            // Calculate total path distance to determine mode
            let totalPathDistance = 0;
            for (let i = 0; i < points.length - 1; i++) {
                totalPathDistance += calculateDistanceMeters(
                    points[i].latitude, points[i].longitude,
                    points[i+1].latitude, points[i+1].longitude
                );
            }
            
            const isShortRoute = totalPathDistance < 1000;
            // Minimum physical distance between arrows to prevent overlap
            const minSpacingMeters = isShortRoute ? 50 : 800;
            
            // Target around 15-20 arrows maximum along the entire route
            const step = Math.max(1, Math.floor(points.length / 20));
            
            let lastArrowPoint = points[0];
            let firstArrowPlaced = false;
            
            for (let i = 0; i < points.length - 1; i += step) {
                const p1 = points[i];
                const p2 = points[i + 1];
                
                // For subsequent arrows, verify we have traveled enough physical distance to avoid clustering
                if (firstArrowPlaced) {
                    const distFromLastArrow = calculateDistanceMeters(
                        lastArrowPoint.latitude, lastArrowPoint.longitude,
                        p1.latitude, p1.longitude
                    );
                    if (distFromLastArrow < minSpacingMeters) {
                        continue; // Skip this index to prevent clustering
                    }
                }
                
                const dy = p2.latitude - p1.latitude;
                const dx = (p2.longitude - p1.longitude) * Math.cos(p1.latitude * Math.PI / 180);
                
                if (Math.abs(dy) > 1e-7 || Math.abs(dx) > 1e-7) {
                    const angle = -(Math.atan2(dy, dx) * 180 / Math.PI);
                    
                    const arrowIcon = L.divIcon({
                        className: '',
                        html: `<div style="transform: rotate(${angle}deg); color: #1E3A8A; font-size: 16px; font-weight: 900; text-shadow: -1px -1px 0 #fff, 1px -1px 0 #fff, -1px 1px 0 #fff, 1px 1px 0 #fff; text-align: center; width: 16px; height: 16px; line-height: 16px; margin-top: -8px; margin-left: -8px; pointer-events: none;">➤</div>`,
                        iconSize: [0, 0]
                    });
                    
                    const midLat = p1.latitude + (p2.latitude - p1.latitude) * 0.5;
                    const midLng = p1.longitude + (p2.longitude - p1.longitude) * 0.5;
                    L.marker([midLat, midLng], { icon: arrowIcon, interactive: false }).addTo(markersRef.current);
                    
                    lastArrowPoint = p1;
                    firstArrowPlaced = true;
                }
            }
        };

        const routeLatLngs: L.LatLngTuple[] = combinedPathPoints.map(p => [p.latitude, p.longitude]);
        
        if (routeLatLngs.length > 0) {
            const layers: L.Layer[] = [];
            
            // 1. If snapped driving route is available, show the solid snapped road route
            if (snappedRoute && snappedRoute.length > 0) {
                const snappedPolyline = L.polyline(snappedRoute, { 
                    color: '#2563EB', // premium solid deep blue for snapped driving route
                    weight: 6, 
                    opacity: 0.85,
                    lineCap: 'round',
                    lineJoin: 'round',
                    smoothFactor: 1.5 
                });
                layers.push(snappedPolyline);
                
                // Draw directional arrows along the snapped driving route
                const snappedPoints = snappedRoute.map(p => ({ latitude: p[0], longitude: p[1] }));
                addArrows(snappedPoints);
                
                // Draw local walking segments (where consecutive points are close, e.g. < 150m)
                // This ensures walking inside compounds is shown, but eliminates long city-crossing straight dashed lines.
                let currentSegment: L.LatLngTuple[] = [];
                for (let i = 0; i < routeLatLngs.length; i++) {
                    if (currentSegment.length === 0) {
                        currentSegment.push(routeLatLngs[i]);
                    } else {
                        const prev = currentSegment[currentSegment.length - 1];
                        const dist = calculateDistanceMeters(prev[0], prev[1], routeLatLngs[i][0], routeLatLngs[i][1]);
                        if (dist < 150) {
                            currentSegment.push(routeLatLngs[i]);
                        } else {
                            if (currentSegment.length > 1) {
                                const walkPolyline = L.polyline(currentSegment, {
                                    color: '#0EA5E9',
                                    weight: 4,
                                    opacity: 0.8,
                                    dashArray: '5, 8',
                                    lineCap: 'round',
                                    lineJoin: 'round'
                                });
                                layers.push(walkPolyline);
                            }
                            currentSegment = [routeLatLngs[i]];
                        }
                    }
                }
                if (currentSegment.length > 1) {
                    const walkPolyline = L.polyline(currentSegment, {
                        color: '#0EA5E9',
                        weight: 4,
                        opacity: 0.8,
                        dashArray: '5, 8',
                        lineCap: 'round',
                        lineJoin: 'round'
                    });
                    layers.push(walkPolyline);
                }
            } else {
                // 2. Otherwise (e.g. OSRM failed, walking inside compound), fall back to raw walked dashed path entirely
                const rawPolyline = L.polyline(routeLatLngs, {
                    color: '#0EA5E9', // vibrant sky blue for walking path
                    weight: 4,
                    opacity: 0.8,
                    dashArray: '5, 8', // elegant dashed pattern
                    lineCap: 'round',
                    lineJoin: 'round',
                    smoothFactor: 1.0
                });
                layers.push(rawPolyline);
                
                // Draw directional arrows along the raw walking path
                addArrows(combinedPathPoints as {latitude: number, longitude: number}[]);
            }

            // Create a feature group containing the line layers and add it to the map
            polylineRef.current = L.featureGroup(layers).addTo(mapRef.current);
            
            // Draw original GPS pings as dots so we know where the actual pings were
            routePoints.forEach((p, idx) => {
                if (idx % 3 === 0 || idx === routePoints.length - 1) { 
                    const dot = L.circleMarker([p.latitude, p.longitude], {
                        radius: 4,
                        fillColor: '#3B82F6',
                        fillOpacity: 0.6,
                        color: 'white',
                        weight: 2
                    });
                    
                    const time = format(new Date(p.timestamp), 'hh:mm:ss a');
                    const speed = p.speed ? `${(p.speed * 3.6).toFixed(1)} km/h` : 'Stationary';
                    dot.bindTooltip(`
                        <div class="px-2 py-1 font-sans">
                            <p class="font-bold text-[11px] text-slate-500 uppercase">GPS Ping</p>
                            <p class="text-xs font-black text-slate-900">${time}</p>
                            <p class="text-[11px] text-blue-600 mt-1">${speed}</p>
                        </div>
                    `, { sticky: true });
                    
                    markersRef.current.addLayer(dot);
                }
            });
        } else if (userEvents.length > 1 && !isLoadingRoute && !isSnappingRoute) {
            // Fallback for when there are no continuous route points, just event check-ins
            const eventLatLngs: L.LatLngTuple[] = userEvents.map(e => [e.latitude as number, e.longitude as number]);
            polylineRef.current = L.polyline(eventLatLngs, { 
                color: '#3B82F6', 
                weight: 5, 
                opacity: 0.8,
                lineJoin: 'round'
            }).addTo(mapRef.current);
            
            addArrows(userEvents as {latitude: number, longitude: number}[]);
        }

        // First sort all user's events to find chronological order
        const rawUserEvents = events.filter(e => e.userId === selectedUser)
                                    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

        const processedRawUserEvents = rawUserEvents.map((e, index) => {
            const isLast = index === rawUserEvents.length - 1;
            let displayType = e.type;
            const wType = e.workType || (e as any).work_type;
            if (displayType === 'punch-in' && (wType === 'field' || wType === 'site')) {
                displayType = 'site-in';
            } else if (displayType === 'punch-out' && (wType === 'field' || wType === 'site')) {
                displayType = 'site-out';
            }
            return { ...e, displayType, isFirst: index === 0, isLast };
        });

        // Second pass lookahead loop to dynamically override 'punch-in' to 'site-in'
        // when followed directly by a 'site-out' (ignoring 'live-location' pings)
        for (let i = 0; i < processedRawUserEvents.length; i++) {
            if (processedRawUserEvents[i].displayType === 'punch-in') {
                let nextActiveEvent = null;
                for (let j = i + 1; j < processedRawUserEvents.length; j++) {
                    if (processedRawUserEvents[j].displayType !== 'live-location') {
                        nextActiveEvent = processedRawUserEvents[j];
                        break;
                    }
                }
                if (nextActiveEvent && nextActiveEvent.displayType === 'site-out') {
                    processedRawUserEvents[i].displayType = 'site-in';
                }
            }
        }

        const allUserEvents = processedRawUserEvents.sort((a, b) => {
            const timeDiff = new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
            if (timeDiff !== 0) return timeDiff;
            if (a.displayType === 'live-location' && b.displayType !== 'live-location') return 1;
            if (b.displayType === 'live-location' && a.displayType !== 'live-location') return -1;
            return 0;
        });

        // Filter to only events that have map coordinates, then number them
        const mappableEvents = allUserEvents.filter(ev => {
            const src = userEvents.find(e => e.id === ev.id);
            return src && src.latitude && src.longitude;
        });

        const coordinateCount = new Map<string, number>();

        mappableEvents.forEach((fullEv, pinIndex) => {
            const sourceEv = userEvents.find(e => e.id === fullEv.id)!;

            let lat = sourceEv.latitude as number;
            let lng = sourceEv.longitude as number;

            // Shift overlapping markers slightly to make them all visible
            const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
            const count = coordinateCount.get(key) || 0;
            coordinateCount.set(key, count + 1);

            if (count > 0) {
                const angle = (count * 2 * Math.PI) / 8;
                const radius = 0.00008 * count; // shift by ~8-10 meters per overlap
                lat += Math.sin(angle) * radius;
                lng += Math.cos(angle) * radius;
            }

            const pos: L.LatLngTuple = [lat, lng];
            const displayType = fullEv.displayType;
            const pinNumber = pinIndex + 1;

            const color = displayType === 'punch-in' ? '#10B981' 
                        : displayType === 'punch-out' ? '#EF4444' 
                        : displayType === 'site-in' ? '#3B82F6' 
                        : displayType === 'site-out' ? '#64748B'
                        : displayType === 'site-ot-in' ? '#F59E0B'
                        : displayType === 'site-ot-out' ? '#EA580C'
                        : displayType === 'break-in' ? '#0EA5E9'
                        : displayType === 'break-out' ? '#6366F1'
                        : displayType === 'live-location' ? '#06B6D4'
                        : '#94A3B8';

            const icon = L.divIcon({
                className: '',
                html: `<div style="position:relative;width:36px;height:46px;display:flex;flex-direction:column;align-items:center;">
                    <svg xmlns="http://www.w3.org/2000/svg" width="36" height="46" viewBox="0 0 36 46" style="position:absolute;top:0;left:0;">
                        <path d="M18 2 C9.16 2 2 9.16 2 18 C2 28.5 18 44 18 44 C18 44 34 28.5 34 18 C34 9.16 26.84 2 18 2 Z"
                            fill="${color}" stroke="white" stroke-width="2.5"/>
                        <text x="18" y="22" text-anchor="middle" dominant-baseline="middle"
                            font-family="sans-serif" font-size="13" font-weight="900" fill="white">${pinNumber}</text>
                    </svg>
                </div>`,
                iconSize: [36, 46],
                iconAnchor: [18, 44]
            });

            const eventLabel = getEventLabel(displayType, fullEv.workType);
            const marker = L.marker(pos, { icon });
            marker.bindPopup(`<div style="font-family:sans-serif; padding:6px 8px; min-width:120px;">
                <div style="display:flex; align-items:center; gap:6px; margin-bottom:4px;">
                    <span style="
                        width:20px; height:20px; border-radius:50%;
                        background:${color}; color:white;
                        display:inline-flex; align-items:center; justify-content:center;
                        font-size:10px; font-weight:900; flex-shrink:0;
                    ">${pinNumber}</span>
                    <span style="font-size:10px; font-weight:900; text-transform:uppercase; letter-spacing:0.05em; color:#64748b;">${eventLabel}</span>
                </div>
                <p style="font-size:14px; font-weight:900; color:#1e293b; margin:0 0 2px 0;">${format(new Date(fullEv.timestamp), 'hh:mm a')}</p>
                <p style="font-size:10px; color:#94a3b8; margin:0;">${fullEv.locationName || 'GPS Location'}</p>
            </div>`);
            markersRef.current.addLayer(marker);
        });



        if (routeLatLngs.length > 0 && mapRef.current) {
            const polylineBounds = polylineRef.current!.getBounds();
            const markerLatLngs = mappableEvents.map(fullEv => {
                const sourceEv = userEvents.find(e => e.id === fullEv.id);
                return sourceEv && sourceEv.latitude && sourceEv.longitude 
                    ? L.latLng(sourceEv.latitude, sourceEv.longitude) 
                    : null;
            }).filter(Boolean) as L.LatLng[];
            
            if (markerLatLngs.length > 0) {
                const combinedBounds = polylineBounds.extend(L.latLngBounds(markerLatLngs));
                mapRef.current.fitBounds(combinedBounds.pad(0.2));
            } else {
                mapRef.current.fitBounds(polylineBounds.pad(0.2));
            }
        } else if (userEvents.length > 0 && mapRef.current) {
            const group = L.featureGroup(userEvents.map(e => L.marker([e.latitude!, e.longitude!])));
            mapRef.current.fitBounds(group.getBounds().pad(0.2));
        }
    }, [routePoints, userEvents, selectedUser, users, snappedRoute, commuteInfo]);

    return (
        <div className="relative group">
            {isLoadingRoute && (
                <div className="absolute inset-0 z-[500] bg-white/50 backdrop-blur-sm flex flex-col items-center justify-center gap-2">
                    <Loader2 className="h-6 w-6 animate-spin text-accent" />
                    <span className="text-[11px] font-black tracking-widest text-slate-500 uppercase">Plotting Trajectory</span>
                </div>
            )}
            <div ref={mapContainerRef} style={{ height: '600px', width: '100%', borderRadius: '4px', zIndex: 0, border: '2px solid rgba(0,0,0,0.05)' }} />
            {routeStats && (
                <div className="absolute top-4 right-4 z-[400] flex flex-col gap-2 pointer-events-none">
                    <div className="bg-slate-900/90 backdrop-blur-md p-4 border border-white/10 rounded-sm shadow-2xl flex items-center gap-6 pointer-events-auto">
                        <div className="flex flex-col" title="Total Haversine distance across verified GPS points">
                            <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Distance</span>
                            <span className="text-lg font-black text-white">{routeStats.distance} <span className="text-[11px] font-normal text-slate-400">KM</span></span>
                        </div>
                        <div className="w-px h-8 bg-white/10" />
                        <div className="flex flex-col" title="Anchored to Punch In → Punch Out attendance events">
                            <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Duration</span>
                            <span className="text-lg font-black text-white">{Math.floor(Number(routeStats.duration) / 60)}h {Number(routeStats.duration) % 60}m</span>
                        </div>
                        <div className="w-px h-8 bg-white/10" />
                        <div className="flex flex-col" title="Always Distance ÷ Duration — mathematically consistent">
                            <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Avg Speed</span>
                            <span className="text-lg font-black text-white">{routeStats.avgSpeed} <span className="text-[11px] font-normal text-slate-400">KM/H</span></span>
                        </div>
                    </div>
                    {/* Outlier exclusion notice — shown only when bad GPS signals were auto-removed */}
                    {routeStats.outliersRemoved > 0 && (
                        <div className="bg-amber-500/90 backdrop-blur-md px-3 py-1.5 border border-amber-400/30 rounded-sm shadow-lg flex items-center gap-2 pointer-events-auto"
                             title={`${routeStats.outliersRemoved} GPS signal(s) were automatically excluded because they implied an impossible location or speed. Check browser console for exact coordinates.`}>
                            <span className="text-[11px] font-black text-white">⚠</span>
                            <span className="text-[11px] font-black text-white uppercase tracking-widest">
                                {routeStats.outliersRemoved} signal{routeStats.outliersRemoved > 1 ? 's' : ''} excluded (outliers)
                            </span>
                        </div>
                    )}
                </div>
            )}



            {/* Floating Detailed Metadata Card (Top Left Overlay) */}

            {selectedUser !== 'all' && (
                <div className="absolute top-4 left-4 z-[1000] w-96 pointer-events-none">
                    <div className="bg-white/95 backdrop-blur-md p-4 border border-slate-200 rounded-sm shadow-2xl pointer-events-auto">
                        <div className="flex items-center justify-between mb-3 border-b border-slate-100 pb-2">
                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Signal Source</span>
                                <span className="text-xs font-black text-slate-900">
                                    {users.find(u => u.id === selectedUser)?.name || 'Field Staff'}
                                </span>
                            </div>
                            <div className="h-10 w-10 rounded-full bg-blue-50 flex items-center justify-center">
                                <MapPin className="h-5 w-5 text-blue-600 animate-pulse" />
                            </div>
                        </div>

                        <div className="space-y-3">
                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Captured At</span>
                                <span className="text-xs font-black text-slate-700">
                                    {(() => {
                                        const lastPoint = routePoints.length > 0 
                                            ? routePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                            : userEvents.length > 0 
                                                ? userEvents[userEvents.length - 1] 
                                                : null;
                                        return lastPoint ? format(new Date(lastPoint.timestamp), 'HH:mm:ss, dd MMM yyyy') : 'Awaiting Data';
                                    })()}
                                </span>
                            </div>

                            <div className="flex flex-col">
                                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Precise Location</span>
                                <div className="text-xs font-bold text-slate-900 mt-1 leading-tight">
                                    {(() => {
                                        const lastPoint = routePoints.length > 0 
                                            ? routePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                            : userEvents.length > 0 
                                                ? userEvents[userEvents.length - 1] 
                                                : null;
                                        
                                        if (!lastPoint) return 'Coordinates not available';
                                        
                                        return (
                                            <ResolveAddress 
                                                lat={lastPoint.latitude} 
                                                lng={lastPoint.longitude} 
                                                knownLocations={knownLocations} 
                                            />
                                        );
                                    })()}
                                </div>
                            </div>
                        </div>

                        {/* Device & Network Telemetry */}
                        {(() => {
                            const lastPoint = routePoints.length > 0 
                                ? routePoints.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0]
                                : userEvents.length > 0 
                                    ? userEvents[userEvents.length - 1] 
                                    : null;
                                
                            if (!lastPoint) return null;
                            
                            const telemetry = resolveEffectiveTelemetry(selectedUser, lastPoint, events, userDevices);

                            return (
                                <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 gap-4">
                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-amber-50 flex items-center justify-center">
                                            <Battery className={`h-4 w-4 ${telemetry.batteryLevel && telemetry.batteryLevel < 0.2 ? 'text-red-500 animate-pulse' : 'text-amber-600'}`} />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">Battery</span>
                                            <span className="text-[11px] font-bold text-slate-700">
                                                {telemetry.batteryDisplay}
                                            </span>
                                        </div>
                                    </div>

                                    <div 
                                        className="col-span-2 p-2 bg-slate-50 border border-slate-200/80 rounded-sm flex items-center justify-between cursor-pointer hover:bg-slate-100/70 transition-colors pointer-events-auto shadow-xs"
                                        onClick={onShowDevices}
                                        title="Click to view all registered devices & status"
                                    >
                                        {(() => {
                                            const connInfo = detectDeviceConnectionStatus(
                                                telemetry.source || (lastPoint as any).source,
                                                telemetry.deviceName,
                                                userPlatforms
                                            );

                                            return (
                                                <div className="flex items-center justify-between w-full gap-2">
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <div className="h-8 w-8 rounded-sm bg-white border border-slate-200 flex items-center justify-center relative shrink-0 shadow-2xs">
                                                            {connInfo.hasLaptop && connInfo.hasPhone ? (
                                                                <div className="flex items-center -space-x-1">
                                                                    <Smartphone className="h-3.5 w-3.5 text-emerald-600" />
                                                                    <Monitor className="h-3.5 w-3.5 text-blue-600" />
                                                                </div>
                                                            ) : connInfo.hasLaptop ? (
                                                                <Monitor className="h-4 w-4 text-blue-600" />
                                                            ) : (
                                                                <Smartphone className="h-4 w-4 text-emerald-600" />
                                                            )}
                                                            <span className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${connInfo.hasLaptop && connInfo.hasPhone ? 'bg-indigo-500' : connInfo.hasLaptop ? 'bg-blue-500' : 'bg-emerald-500'} ring-1 ring-white animate-pulse`} />
                                                        </div>
                                                        <div className="flex flex-col min-w-0">
                                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider flex items-center gap-1">
                                                                Device &amp; Login Status
                                                                <span className="text-[11px] text-blue-500 font-bold lowercase">(view all)</span>
                                                            </span>
                                                            <span className="text-[11px] font-black text-slate-900 truncate">
                                                                {connInfo.statusText}
                                                            </span>
                                                            {telemetry.deviceName && (
                                                                <span className="text-[11px] text-slate-500 truncate max-w-[140px]">{telemetry.deviceName}</span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <span className={`px-2 py-0.5 rounded-sm text-[11px] font-black uppercase tracking-wider border shrink-0 ${connInfo.badgeBg} ${connInfo.badgeText} ${connInfo.badgeBorder}`}>
                                                        {connInfo.shortBadgeText}
                                                    </span>
                                                </div>
                                            );
                                        })()}
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-blue-50 flex items-center justify-center">
                                            <Network className="h-4 w-4 text-blue-600" />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">Network</span>
                                            <span className="text-[11px] font-bold text-slate-700">
                                                {telemetry.networkType}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <div className="h-8 w-8 rounded-sm bg-indigo-50 flex items-center justify-center">
                                            <Globe className="h-4 w-4 text-indigo-600" />
                                        </div>
                                        <div className="flex flex-col">
                                            <span className="text-[11px] font-black text-slate-500 uppercase tracking-wider">IP Address</span>
                                            <span className="text-[11px] font-bold text-slate-700 truncate max-w-[80px]">
                                                {telemetry.ipAddress}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}

            <div className="absolute bottom-4 left-4 z-[400] bg-slate-900/90 backdrop-blur-md p-3 border border-white/10 rounded-sm shadow-2xl min-w-[160px]">
                <p className="text-[11px] font-black text-slate-500 uppercase tracking-[0.2em] mb-3 border-b border-white/5 pb-1">Signal Protocol</p>
                <div className="grid grid-cols-1 gap-2.5">
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-emerald-500 border-2 border-white shadow-[0_0_10px_rgba(16,185,129,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Punch In</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-rose-500 border-2 border-white shadow-[0_0_10px_rgba(244,63,94,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Punch Out</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-sky-500 border-2 border-white shadow-[0_0_10px_rgba(14,165,233,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Break In</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-indigo-500 border-2 border-white shadow-[0_0_10px_rgba(99,102,241,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Break Out</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-blue-500 border-2 border-white shadow-[0_0_10px_rgba(59,130,246,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Site In/Out</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-amber-500 border-2 border-white shadow-[0_0_10px_rgba(245,158,11,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Site OT</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <div className="h-3 w-3 rounded-full bg-cyan-500 border-2 border-white shadow-[0_0_10px_rgba(6,182,212,0.5)]" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Live Tracking</span>
                    </div>
                    <div className="flex items-center gap-3 mt-1 pt-2 border-t border-white/5">
                        <div className="h-1 w-6 bg-indigo-500/50 rounded-full border border-indigo-400/30" />
                        <span className="text-[11px] font-bold text-white uppercase tracking-tight">Movement Path</span>
                    </div>
                </div>
            </div>
        </div>
    );
};

const ActivityItem: React.FC<{ 
    event: AttendanceEvent & { userName: string, userPhoto?: string | null, userRole?: string, displayType?: string }, 
    isFirst: boolean, 
    isLast: boolean, 
    knownLocations: Location[],
    isSelected: boolean,
    onToggle: (userId: string) => void,
    onFind: (userId: string, platforms?: string[]) => void,
    onSelect: (userId: string) => void,
    userPlatforms?: string[]
}> = ({ event, isFirst, isLast, knownLocations, isSelected, onToggle, onFind, onSelect, userPlatforms = [] }) => {
    
    const displayType = event.displayType || event.type;
    const badgeStyles = getEventColor(displayType);
    const [isPinging, setIsPinging] = useState(false);

    // Default selection: all active logged-in platforms are active and selected.
    const getDefaultPlatforms = (platforms: string[]) => {
        return platforms;
    };

    const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(() => getDefaultPlatforms(userPlatforms));
    const initializedRef = useRef(false);

    useEffect(() => {
        // Automatically sync with detected platforms from API
        if (!initializedRef.current && userPlatforms.length > 0) {
            setSelectedPlatforms(getDefaultPlatforms(userPlatforms));
            initializedRef.current = true;
        } else if (selectedPlatforms.length === 0 && userPlatforms.length > 0) {
            setSelectedPlatforms(getDefaultPlatforms(userPlatforms));
        }
    }, [userPlatforms]);

    const togglePlatform = (p: string) => {
        setSelectedPlatforms(prev =>
            prev.includes(p) ? prev.filter(item => item !== p) : [...prev, p]
        );
    };
    
    return (
        <motion.div 
            initial={{ opacity: 0, x: -20 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true }}
            className="group relative flex gap-2 sm:gap-4 md:gap-6 pb-6 md:pb-8 last:pb-0"
        >
            <div className="flex-shrink-0 pt-[10px] sm:pt-[14px] z-20">
                <input 
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => onToggle(event.userId)}
                    className="h-4 w-4 sm:h-5 sm:w-5 rounded-sm border-slate-300 text-slate-900 focus:ring-slate-500 cursor-pointer transition-all hover:border-slate-400"
                />
            </div>

            <div className="absolute left-[110px] sm:left-[135px] md:left-[155px] top-[46px] sm:top-[52px] bottom-[-4px] w-[2px] bg-slate-200 group-last:hidden flex flex-col items-center justify-center z-0">
                <div className="text-slate-300 transform -translate-y-2">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
                </div>
            </div>

            <div className="w-14 sm:w-16 md:w-20 pt-1.5 sm:pt-2 flex flex-col items-end flex-shrink-0">
                <span className="text-[12px] sm:text-[13px] md:text-[14px] font-mono font-bold text-primary-text tracking-tighter">
                    {format(new Date(event.timestamp), 'HH:mm')}
                </span>
                <span className="text-[11px] sm:text-[11px] md:text-[11px] font-bold text-muted tracking-widest uppercase">
                    {format(new Date(event.timestamp), 'dd MMM')}
                </span>
            </div>

            <div className="relative z-10 pt-1 flex-shrink-0">
                <div className="h-[38px] w-[38px] sm:h-[44px] sm:w-[44px] md:h-[48px] md:w-[48px] rounded-full border-2 border-page bg-card shadow-lg p-0.5 transition-transform group-hover:scale-110">
                    <ProfilePlaceholder 
                        photoUrl={event.userPhoto || undefined} 
                        seed={event.userName}
                        className="h-full w-full rounded-full object-cover shadow-inner"
                    />
                </div>
                {isFirst && <div className="absolute -top-1 -right-1 h-2.5 w-2.5 sm:h-3 sm:w-3 rounded-full bg-emerald-500 border-2 border-page" title="Current Session" />}
            </div>

            <div className="flex-1 min-w-0 bg-card border border-border shadow-sm group-hover:shadow-md transition-all duration-300 p-3 sm:p-4 relative overflow-hidden rounded-xl md:rounded-none">
                <div className={`absolute top-0 left-0 bottom-0 w-1 ${badgeStyles.split(' ')[0].replace('text-', 'bg-')}`} />
                
                <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 sm:gap-4">
                    <div className="space-y-1 min-w-0 flex-1 w-full lg:w-auto">
                        <div className="flex flex-col">
                            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                                <h4 className="text-sm font-black text-primary-text uppercase tracking-tight truncate max-w-[180px] sm:max-w-none">{event.userName}</h4>
                                <span className={`px-2 py-0.5 rounded-sm text-[11px] sm:text-[11px] font-black uppercase tracking-widest border ${badgeStyles}`}>
                                    {getEventLabel(displayType, event.workType)}
                                </span>
                            </div>
                            {event.userRole && (
                                <span className="text-[11px] sm:text-[11px] font-bold text-muted uppercase tracking-wider mt-0.5">
                                    {event.userRole}
                                </span>
                            )}
                            {(() => {
                                const itemConnInfo = detectDeviceConnectionStatus((event as any).source, event.deviceName, userPlatforms);
                                return (
                                    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-black uppercase tracking-wider border mt-1 w-fit ${itemConnInfo.badgeBg} ${itemConnInfo.badgeText} ${itemConnInfo.badgeBorder}`}>
                                        {itemConnInfo.hasLaptop && itemConnInfo.hasPhone ? (
                                            <span className="flex items-center -space-x-0.5">
                                                <Smartphone className="h-3 w-3 text-emerald-600" />
                                                <Monitor className="h-3 w-3 text-blue-600" />
                                            </span>
                                        ) : itemConnInfo.hasLaptop ? (
                                            <Monitor className="h-3 w-3 text-blue-600" />
                                        ) : (
                                            <Smartphone className="h-3 w-3 text-emerald-600" />
                                        )}
                                        <span>{itemConnInfo.statusText}</span>
                                    </span>
                                );
                            })()}
                        </div>
                        <div className="flex items-start gap-1.5 pt-0.5">
                            <MapPin className="h-3.5 w-3.5 text-muted mt-0.5 flex-shrink-0" />
                            <div className="text-xs text-primary-text max-w-md line-clamp-2 lg:line-clamp-none">
                                <ResolveAddress 
                                    lat={event.latitude || 0} 
                                    lng={event.longitude || 0} 
                                    fallback={event.locationName} 
                                    knownLocations={knownLocations} 
                                />
                            </div>
                        </div>
                    </div>

                    {/* Platform Targeting (Mission Control Aesthetics - Responsive Web & Mobile) */}
                    <div className="w-full lg:w-auto flex items-center justify-center border-t lg:border-t-0 lg:border-x border-slate-100/80 px-3 sm:px-5 py-2.5 lg:py-1 bg-slate-50/50 rounded-xl lg:rounded-none my-1 lg:my-0 min-w-fit">
                        {userPlatforms.length > 0 ? (
                            <div className="flex items-center gap-3 sm:gap-4 md:gap-5 justify-center flex-wrap">
                                <AnimatePresence mode="popLayout">
                                    {userPlatforms.map((platform, pIdx) => {
                                        const isSelectedNode = selectedPlatforms.includes(platform);
                                        const Icon = platform === 'web' ? Monitor : Smartphone;
                                        const label = platform === 'web' ? 'Laptop' : platform === 'ios' ? 'iPhone' : 'Android';
                                        
                                        return (
                                            <motion.button 
                                                key={platform}
                                                initial={{ opacity: 0, scale: 0.8 }}
                                                animate={{ opacity: 1, scale: 1 }}
                                                transition={{ delay: pIdx * 0.05 }}
                                                onClick={() => togglePlatform(platform)}
                                                className="group/node relative flex flex-col items-center justify-center min-w-[50px] sm:min-w-[56px]"
                                            >
                                                {/* Node Box */}
                                                <div className={`
                                                    relative h-10 w-10 sm:h-11 sm:w-11 rounded-xl flex items-center justify-center transition-all duration-300
                                                    ${isSelectedNode 
                                                        ? 'bg-slate-900 border-emerald-500 shadow-md shadow-emerald-500/20' 
                                                        : 'bg-white border-slate-200 hover:border-slate-300 shadow-sm opacity-60 hover:opacity-100'}
                                                    border-[1.5px]
                                                `}>
                                                    <Icon className={`
                                                        h-4.5 w-4.5 sm:h-5 sm:w-5 transition-all duration-300
                                                        ${isSelectedNode ? 'text-emerald-400' : 'text-slate-500 group-hover/node:text-slate-700'}
                                                    `} />
                                                    
                                                    {/* Status Ping Indicator */}
                                                    {isSelectedNode && (
                                                        <span className="absolute -top-1 -right-1 flex h-3 w-3">
                                                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                                            <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500 border border-slate-900"></span>
                                                        </span>
                                                    )}
                                                </div>

                                                {/* High-Precision Label */}
                                                <span className={`
                                                    mt-1 text-[11px] sm:text-[11px] font-black uppercase tracking-wider transition-colors text-center
                                                    ${isSelectedNode ? 'text-slate-900 font-bold' : 'text-slate-500 group-hover/node:text-slate-600'}
                                                `}>
                                                    {label}
                                                </span>
                                            </motion.button>
                                        );
                                    })}
                                </AnimatePresence>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center py-2">
                                <div className="relative h-9 w-9 flex items-center justify-center">
                                    <Globe className="h-4 w-4 text-slate-300 animate-[spin_10s_linear_infinite]" />
                                    <div className="absolute inset-0 border border-dashed border-slate-200 rounded-full animate-pulse" />
                                </div>
                                <span className="mt-1 text-[11px] font-black text-slate-300 uppercase tracking-[0.2em]">Searching Nodes...</span>
                            </div>
                        )}
                    </div>

                    <div className="w-full lg:w-auto flex items-center justify-between lg:justify-end gap-2 sm:gap-3 self-stretch lg:self-center pr-0 lg:pr-2 border-t lg:border-t-0 pt-2.5 lg:pt-0 border-slate-100">
                        <motion.button
                            whileHover={{ scale: 1.02 }}
                            whileTap={{ scale: 0.98 }}
                            onClick={async () => {
                                setIsPinging(true);
                                try {
                                    await onFind(event.userId, selectedPlatforms);
                                } finally {
                                    setIsPinging(false);
                                }
                            }}
                            disabled={isPinging || (userPlatforms.length > 0 && selectedPlatforms.length === 0)}
                            className={`
                                relative h-9 sm:h-10 px-4 sm:px-6 rounded-xl flex items-center justify-center gap-2 sm:gap-3 transition-all duration-300 flex-1 lg:flex-initial
                                ${isPinging || (userPlatforms.length > 0 && selectedPlatforms.length === 0)
                                    ? 'bg-slate-100 text-slate-500 grayscale cursor-not-allowed'
                                    : 'bg-indigo-600 text-white shadow-[0_4px_12px_rgba(79,70,229,0.3)] hover:bg-indigo-700 hover:shadow-[0_6px_20px_rgba(79,70,229,0.4)]'}
                            `}
                            title={selectedPlatforms.length === 0 ? "Select at least one node" : "Initiate Signal Scan"}
                        >
                            {isPinging ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <div className="relative">
                                    <MapPin className="h-3.5 w-3.5" />
                                    <div className="absolute inset-0 bg-white rounded-full animate-ping opacity-20" />
                                </div>
                            )}
                            <span className="text-[11px] font-black uppercase tracking-[0.15em]">
                                {isPinging ? 'Scanning...' : 'Find'}
                            </span>
                        </motion.button>
                        {event.latitude && event.longitude && (
                            <a 
                                href={`https://www.google.com/maps/search/?api=1&query=${event.latitude},${event.longitude}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="h-9 sm:h-10 px-3 rounded-xl border border-border bg-page hover:bg-slate-50 flex items-center justify-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-primary-text transition-colors flex-shrink-0"
                                title="Open in Google Maps"
                            >
                                <ExternalLink className="h-3.5 w-3.5" />
                                <span>Inspect</span>
                            </a>
                        )}
                        <button 
                            onClick={() => onSelect(event.userId)}
                            className="h-9 sm:h-10 w-9 sm:w-10 rounded-xl border border-border flex items-center justify-center text-muted hover:text-primary-text hover:bg-page transition-colors flex-shrink-0"
                            title="View Agent Path"
                        >
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            </div>
        </motion.div>
    );
};

// --- Main Component ---

const FieldStaffTracking: React.FC = () => {
    const [viewMode, setViewMode] = useState<'list' | 'map' | 'route' | 'logs'>('list');
    const [events, setEvents] = useState<AttendanceEvent[]>([]);
    const [liveRoutePoints, setLiveRoutePoints] = useState<RoutePoint[]>([]); // Single source of truth for latest GPS pings
    const [users, setUsers] = useState<User[]>([]);
    const [availableRoles, setAvailableRoles] = useState<Role[]>([]);
    const [knownLocations, setKnownLocations] = useState<Location[]>([]);
    const [userPlatformsMap, setUserPlatformsMap] = useState<Record<string, string[]>>({});
    const [isLoading, setIsLoading] = useState(true);

    const [startDate, setStartDate] = useState(format(new Date(), 'yyyy-MM-dd'));
    const [endDate, setEndDate] = useState(format(new Date(), 'yyyy-MM-dd'));
    const [selectedUser, setSelectedUser] = useState<string>('all');
    const [selectedRole, setSelectedRole] = useState<string>('all');

    const [userDevices, setUserDevices] = useState<any[]>([]);
    const [showDevicesModal, setShowDevicesModal] = useState(false);
    const devicesDialogRef = useDialog(showDevicesModal && selectedUser !== 'all', () => setShowDevicesModal(false));

    useEffect(() => {
        if (selectedUser === 'all') {
            setUserDevices([]);
            return;
        }
        const fetchDevices = async () => {
            try {
                const devices = await getUserDevices(selectedUser);
                setUserDevices(devices);
            } catch (err) {
                console.error('Failed to fetch user devices:', err);
            }
        };
        fetchDevices();
    }, [selectedUser]);

    const [tempUser, setTempUser] = useState<string>('all');
    const [tempRole, setTempRole] = useState<string>('all');
    
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
    const [isRequestingTracking, setIsRequestingTracking] = useState(false);

    const isMobile = useMediaQuery('(max-width: 767px)');
    const { user: currentUser } = useAuthStore();

    const handleShiftRange = (direction: 'prev' | 'next') => {
        try {
            const start = parseISO(startDate);
            const end = parseISO(endDate);
            
            // Check if it's a single day
            if (isSameDay(start, end)) {
                const newDate = direction === 'next' ? addDays(start, 1) : subDays(start, 1);
                const formatted = format(newDate, 'yyyy-MM-dd');
                setStartDate(formatted);
                setEndDate(formatted);
                return;
            }
            
            // Check if it's exactly a full year (Jan 1 to Dec 31 of same year)
            const isFullYear = isSameDay(start, startOfYear(start)) && isSameDay(end, endOfYear(end)) && start.getFullYear() === end.getFullYear();
            if (isFullYear) {
                const newStart = direction === 'next' ? addYears(start, 1) : subYears(start, 1);
                const newEnd = endOfYear(newStart);
                setStartDate(format(newStart, 'yyyy-MM-dd'));
                setEndDate(format(newEnd, 'yyyy-MM-dd'));
                return;
            }

            // Check if it's exactly a full month (1st of month to last of month of same year/month)
            const isFullMonth = isSameDay(start, startOfMonth(start)) && isSameDay(end, endOfMonth(end)) && start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
            if (isFullMonth) {
                const newStart = direction === 'next' ? addMonths(start, 1) : subMonths(start, 1);
                const newEnd = endOfMonth(newStart);
                setStartDate(format(newStart, 'yyyy-MM-dd'));
                setEndDate(format(newEnd, 'yyyy-MM-dd'));
                return;
            }
            
            // Default: Shift by range length
            const daysDiff = differenceInCalendarDays(end, start) + 1;
            const newStart = direction === 'next' ? addDays(start, daysDiff) : subDays(start, daysDiff);
            const newEnd = direction === 'next' ? addDays(end, daysDiff) : subDays(end, daysDiff);
            
            setStartDate(format(newStart, 'yyyy-MM-dd'));
            setEndDate(format(newEnd, 'yyyy-MM-dd'));
        } catch (e) {
            console.error('Error shifting date range:', e);
        }
    };

    const isEndDateTodayOrFuture = useMemo(() => {
        try {
            const end = parseISO(endDate);
            const today = new Date();
            return isSameDay(end, today) || end.getTime() > today.getTime();
        } catch (e) {
            return false;
        }
    }, [endDate]);

    const formatRangeText = useMemo(() => {
        try {
            const start = parseISO(startDate);
            const end = parseISO(endDate);
            
            if (isSameDay(start, end)) {
                return format(start, 'dd MMM, yyyy');
            }
            
            const isFullYear = isSameDay(start, startOfYear(start)) && isSameDay(end, endOfYear(end)) && start.getFullYear() === end.getFullYear();
            if (isFullYear) {
                return format(start, 'yyyy');
            }
            
            const isFullMonth = isSameDay(start, startOfMonth(start)) && isSameDay(end, endOfMonth(end)) && start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
            if (isFullMonth) {
                return format(start, 'MMMM yyyy');
            }
            
            if (start.getFullYear() === end.getFullYear()) {
                return `${format(start, 'dd MMM')} - ${format(end, 'dd MMM, yyyy')}`;
            }
            return `${format(start, 'dd MMM, yyyy')} - ${format(end, 'dd MMM, yyyy')}`;
        } catch (e) {
            return `${startDate} - ${endDate}`;
        }
    }, [startDate, endDate]);
    
    const roleLabelsMap = useMemo(() => {
        const labels: Record<string, string> = {};
        availableRoles.forEach(r => {
            const slug = r.id.toLowerCase().replace(/\s+/g, '_');
            labels[slug] = r.displayName;
        });
        return labels;
    }, [availableRoles]);

    const trackingRoleSlugs = useMemo(() => {
        return availableRoles.map(r => r.id.toLowerCase().replace(/\s+/g, '_'));
    }, [availableRoles]);

    const trackingUsers = useMemo(() => {
        let filtered = users.filter(u => trackingRoleSlugs.includes(u.role));

        if (currentUser && !isAdmin(currentUser.role) && currentUser.role === 'Operation Manager') {
            filtered = filtered.filter(u => 
                u.reportingManagerId === currentUser.id || 
                u.reportingManager2Id === currentUser.id || 
                u.reportingManager3Id === currentUser.id
            );
        }

        return filtered.sort((a, b) => a.name.localeCompare(b.name));
    }, [users, trackingRoleSlugs, currentUser]);

    const selectableUsers = useMemo(() => {
        if (tempRole === 'all') return trackingUsers;
        return trackingUsers.filter(u => u.role === tempRole);
    }, [trackingUsers, tempRole]);

    const fetchData = useCallback(async (silent = false) => {
        if (!silent) setIsLoading(true);
        try {
            const start = new Date(startDate);
            start.setHours(0, 0, 0, 0);
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);

            // 1. Fetch static data if not already present
            let currentUsers = users;
            if (users.length === 0 || availableRoles.length === 0) {
                const [usersData, locationsData, rolesData] = await Promise.all([
                    api.getUsers(),
                    api.getLocations(),
                    api.getRoles()
                ]);
                currentUsers = usersData;
                setUsers(usersData);
                setKnownLocations(locationsData);
                setAvailableRoles(rolesData);
            }

            // Always fetch and refresh active platforms for all users
            if (currentUsers.length > 0) {
                const allUserIds = currentUsers.map((u: any) => u.id);
                api.getUserActivePlatforms(allUserIds).then(setUserPlatformsMap);
            }

            // 2. Fetch dynamic signal data
            const promises: any[] = [
                api.getAllAttendanceEvents(start.toISOString(), end.toISOString()),
                // Always fetch route points so the metadata card has fresh GPS telemetry.
                // Scope to the selected user when one is chosen, or all tracking users for the overview.
                selectedUser !== 'all'
                    ? api.getRoutePoints(selectedUser, start.toISOString(), end.toISOString())
                    : api.getRoutePointsForUsers(
                        users.map((u: any) => u.id),
                        start.toISOString(),
                        end.toISOString()
                      )
            ];

            const results = await Promise.all(promises);
            const eventsData = results[0];
            const routePoints = results[1] || [];
            
            // Filter out any existing 'Current Position' events to avoid duplicates
            let combinedEvents = eventsData.filter(e => !e.id.startsWith('route-'));
            
            // Map ONLY the latest route point per user to AttendanceEvent format
            const latestRoutePointsMap = new Map<string, typeof routePoints[0]>();
            routePoints.forEach(point => {
                const existing = latestRoutePointsMap.get(point.userId);
                if (!existing || new Date(point.timestamp).getTime() > new Date(existing.timestamp).getTime()) {
                    latestRoutePointsMap.set(point.userId, point);
                }
            });

            const mappedRoutePoints = Array.from(latestRoutePointsMap.values()).map(point => ({
                id: `route-${point.id}`,
                userId: point.userId,
                timestamp: point.timestamp,
                type: 'live-location', // Use distinct type
                latitude: point.latitude,
                longitude: point.longitude,
                locationName: 'Current Position (Live Tracking)',
                workType: 'field',
                batteryLevel: point.batteryLevel,
                deviceName: point.deviceName,
                ipAddress: point.ipAddress,
                networkType: point.networkType,
                networkProvider: point.networkProvider,
                source: point.source
            } as AttendanceEvent));

            combinedEvents = [...combinedEvents, ...mappedRoutePoints];
            
            setEvents(combinedEvents);
            setLiveRoutePoints(routePoints); // Always update live route points for MapView metadata card
        } catch (error) {
            console.error("Tracking Data Fetch Error", error);
        } finally {
            setIsLoading(false);
        }
    }, [startDate, endDate, selectedUser, selectedRole, users, availableRoles.length]);

    // Reference to the latest fetchData to avoid re-subscribing every time fetchData changes
    const fetchDataRef = useRef(fetchData);
    useEffect(() => {
        fetchDataRef.current = fetchData;
    }, [fetchData]);

    // Dedicated real-time listener effect
    useEffect(() => {
        // Use a unique channel for this component instance to avoid clashes during HMR or rapid re-renders
        const channelId = `tracking_updates_${selectedUser}`;
        const channel = supabase
            .channel(channelId)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'route_history' }, (payload) => {
                if (selectedUser === 'all' || payload.new.user_id === selectedUser) {
                    fetchDataRef.current(true); // Silent refresh for realtime updates
                }
            })
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'tracking_audit_logs' }, () => {
                fetchDataRef.current(true); // Silent refresh for log status updates
            })
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [selectedUser]);

    useEffect(() => { fetchData(); }, [fetchData]);

    const filteredEvents = useMemo(() => {
        let results = events;
        
        if (selectedUser !== 'all') {
            results = results.filter(e => e.userId === selectedUser);
        } else if (selectedRole !== 'all') {
            const roleUserIds = new Set(trackingUsers.filter(u => u.role === selectedRole).map(u => u.id));
            results = results.filter(e => roleUserIds.has(e.userId));
        } else {
            const trackingUserIds = new Set(trackingUsers.map(u => u.id));
            results = results.filter(e => trackingUserIds.has(e.userId));
        }

        const userMap = new Map<string, User>(users.map(u => [u.id, u]));
        
        const eventsByUser = new Map<string, typeof results>();
        results.forEach(e => {
            if (!eventsByUser.has(e.userId)) eventsByUser.set(e.userId, []);
            eventsByUser.get(e.userId)!.push(e);
        });

        const allDeduplicated: (AttendanceEvent & { userName: string, userPhoto?: string, userRole: string, displayType: string })[] = [];

        eventsByUser.forEach((userEvents, userId) => {
            const user = userMap.get(userId);
            
            // Sort Oldest to Newest to process sequences
            userEvents.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

            const processedUserEvents = userEvents.map((e, index) => {
                const isLast = index === userEvents.length - 1;
                let displayType = e.type;
                const wType = e.workType || (e as any).work_type;
                if (displayType === 'punch-in' && (wType === 'field' || wType === 'site')) {
                    displayType = 'site-in';
                } else if (displayType === 'punch-out' && (wType === 'field' || wType === 'site')) {
                    displayType = 'site-out';
                }
                
                return {
                    ...e,
                    displayType,
                    userName: user?.name || 'System Operator',
                    userPhoto: user?.photoUrl,
                    userRole: user ? roleLabelsMap[user.role] : 'System Operator'
                };
            });

            // Second pass lookahead loop to dynamically override 'punch-in' to 'site-in'
            // when followed directly by a 'site-out' (ignoring 'live-location' pings)
            for (let i = 0; i < processedUserEvents.length; i++) {
                if (processedUserEvents[i].displayType === 'punch-in') {
                    let nextActiveEvent = null;
                    for (let j = i + 1; j < processedUserEvents.length; j++) {
                        if (processedUserEvents[j].displayType !== 'live-location') {
                            nextActiveEvent = processedUserEvents[j];
                            break;
                        }
                    }
                    if (nextActiveEvent && nextActiveEvent.displayType === 'site-out') {
                        processedUserEvents[i].displayType = 'site-in';
                    }
                }
            }

            allDeduplicated.push(...processedUserEvents);
        });

        return allDeduplicated.sort((a, b) => {
            const timeDiff = new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
            if (timeDiff !== 0) return timeDiff;
            if (a.displayType === 'live-location' && b.displayType !== 'live-location') return -1;
            if (b.displayType === 'live-location' && a.displayType !== 'live-location') return 1;
            return 0;
        });
    }, [events, users, trackingUsers, selectedUser, selectedRole]);

    const paginatedEvents = useMemo(() => {
        const start = (currentPage - 1) * pageSize;
        return filteredEvents.slice(start, start + pageSize);
    }, [filteredEvents, currentPage, pageSize]);

    useEffect(() => { setCurrentPage(1); }, [selectedUser, selectedRole, startDate, endDate, pageSize]);

    const handleApplyFilters = () => {
        setSelectedUser(tempUser);
        setSelectedRole(tempRole);
        setCurrentPage(1);
    };

    const handleBackToAll = () => {
        setSelectedUser('all');
        setSelectedRole('all');
        setTempUser('all');
        setTempRole('all');
        setViewMode('list');
        setCurrentPage(1);
        setSelectedUserIds([]);
    };

    const handleFindUsers = async (userIds?: string[], platforms?: string[]) => {
        const targets = userIds || selectedUserIds;
        if (targets.length === 0) return;

        setIsRequestingTracking(true);
        try {
            await api.requestRealTimeTracking(targets, platforms);
            setSelectedUserIds([]);
        } catch (error) {
            console.error('Tracking request failed:', error);
        } finally {
            setIsRequestingTracking(false);
        }
    };

    const toggleUserSelection = (userId: string) => {
        setSelectedUserIds(prev => 
            prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]
        );
    };

    const toggleAllOnPage = () => {
        const pageUserIds = paginatedEvents.map(e => e.userId);
        const allSelected = pageUserIds.every(id => selectedUserIds.includes(id));
        
        if (allSelected) {
            setSelectedUserIds(prev => prev.filter(id => !pageUserIds.includes(id)));
        } else {
            setSelectedUserIds(prev => Array.from(new Set([...prev, ...pageUserIds])));
        }
    };

    return (
        <div className="space-y-8 p-4 md:p-0">
            {/* --- Command Bar (Floating Control Layer) --- */}
            <motion.div 
                initial={{ y: -20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                className="bg-card border-x border-b border-border shadow-2xl p-6 relative overflow-hidden"
            >
                {/* Visual Accent */}
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-emerald-500 via-amber-500 to-indigo-500" />
                
                <div className="flex flex-col gap-6">
                    {/* Tier 1: Header Info & View Switcher */}
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                        <div className="space-y-1">
                            <h2 className="text-2xl font-black text-primary-text tracking-tight flex items-center gap-3">
                                {(selectedUser !== 'all' || selectedRole !== 'all') && (
                                    <button 
                                        onClick={handleBackToAll}
                                        className="p-2 -ml-2 rounded-full hover:bg-slate-100 text-slate-500 hover:text-slate-900 transition-all active:scale-90"
                                        title="Back to Overall View"
                                    >
                                        <ArrowLeft className="h-6 w-6" />
                                    </button>
                                )}
                                FIELD OPS TRACKING
                                <span className="px-2 py-0.5 rounded-sm bg-slate-100 text-[11px] font-bold text-slate-500 border border-slate-200 uppercase tracking-[0.2em] animate-pulse">
                                    Active Monitor
                                </span>
                            </h2>
                            <p className="text-xs text-muted font-medium flex items-center gap-1.5 uppercase tracking-wide">
                                <Clock className="h-3 w-3" />
                                Real-time synchronization active • {filteredEvents.length} Signals Captured
                            </p>
                        </div>

                        <div className="bg-slate-100 p-1 rounded-sm flex items-center gap-1">
                            <button 
                                onClick={() => setViewMode('list')}
                                className={`px-4 py-1.5 text-[11px] font-black uppercase tracking-widest transition-all ${viewMode === 'list' ? 'bg-white text-slate-900 shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-600'}`}
                            >
                                List View
                            </button>
                            <button 
                                onClick={() => setViewMode('map')}
                                className={`px-4 py-1.5 text-[11px] font-black uppercase tracking-widest transition-all ${viewMode === 'map' ? 'bg-white text-slate-900 shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-600'}`}
                            >
                                Map View
                            </button>
                            <button 
                                onClick={() => setViewMode('route')}
                                className={`px-4 py-1.5 text-[11px] font-black uppercase tracking-widest transition-all ${viewMode === 'route' ? 'bg-white text-slate-900 shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-600'}`}
                            >
                                Route View
                            </button>
                            <button 
                                onClick={() => setViewMode('logs')}
                                className={`px-4 py-1.5 text-[11px] font-black uppercase tracking-widest transition-all ${viewMode === 'logs' ? 'bg-white text-slate-900 shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-600'}`}
                            >
                                Logs
                            </button>
                        </div>
                    </div>

                    {/* Tier 2: Filter Controls */}
                    <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-border/50">
                        <div className="flex items-center gap-2 bg-page p-1 border border-border shadow-inner">
                            <div className="flex items-center gap-1 px-2 border-r border-border text-muted">
                                <Calendar className="h-3.5 w-3.5" />
                                <span className="text-[11px] font-bold uppercase hidden lg:inline">Range</span>
                            </div>
                            <div className="flex items-center gap-1">
                                <input 
                                    type="date" 
                                    value={startDate} 
                                    onChange={(e) => setStartDate(e.target.value)}
                                    className="bg-transparent border-none text-[11px] font-bold text-primary-text focus:ring-0 p-1"
                                />
                                <span className="text-muted text-[11px] px-1">—</span>
                                <input 
                                    type="date" 
                                    value={endDate} 
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="bg-transparent border-none text-[11px] font-bold text-primary-text focus:ring-0 p-1"
                                />
                            </div>
                        </div>

                        <div className="flex items-center gap-2 bg-page p-1 border border-border shadow-inner min-w-[200px] flex-1 md:flex-initial">
                            <div className="flex items-center gap-1 px-2 border-r border-border text-muted">
                                <Users className="h-3.5 w-3.5" />
                                <span className="text-[11px] font-bold uppercase hidden lg:inline">Role</span>
                            </div>
                            <select 
                                value={tempRole} 
                                onChange={(e) => {
                                    setTempRole(e.target.value);
                                    setTempUser('all');
                                }}
                                className="flex-1 bg-transparent border-none text-xs font-bold text-primary-text focus:ring-0 p-1"
                            >
                                <option value="all">ALL PROJECT ROLES</option>
                                {availableRoles.map(role => {
                                    const slug = role.id.toLowerCase().replace(/\s+/g, '_');
                                    return (
                                        <option key={role.id} value={slug}>{role.displayName}</option>
                                    );
                                })}
                            </select>
                        </div>

                        <div className="flex items-center gap-2 bg-page p-1 border border-border shadow-inner min-w-[250px] flex-1 md:flex-initial">
                            <div className="flex items-center gap-1 px-2 border-r border-border text-muted">
                                <List className="h-3.5 w-3.5" />
                                <span className="text-[11px] font-bold uppercase hidden lg:inline">Name</span>
                            </div>
                            <select 
                                value={tempUser} 
                                onChange={(e) => setTempUser(e.target.value)}
                                className="flex-1 bg-transparent border-none text-xs font-bold text-primary-text focus:ring-0 p-1"
                            >
                                <option value="all">ALL AGENTS (A-Z)</option>
                                {selectableUsers.map(u => <option key={u.id} value={u.id}>{u.name.toUpperCase()}</option>)}
                            </select>
                        </div>

                        <div className="flex items-center bg-white border border-border p-1 rounded-xl shadow-inner-soft min-w-fit select-none">
                            <button 
                                onClick={() => handleShiftRange('prev')} 
                                className="p-1 px-2.5 bg-transparent hover:bg-accent/5 rounded-lg transition-colors font-black text-sm"
                                title="Previous Date Range"
                            >
                                &larr;
                            </button>
                            <div className="flex items-center gap-2 px-3 py-1 text-xs font-semibold">
                                <Calendar className="w-4 h-4 text-accent" />
                                {formatRangeText}
                            </div>
                            <button 
                                onClick={() => handleShiftRange('next')} 
                                disabled={isEndDateTodayOrFuture} 
                                className="p-1 px-2.5 bg-transparent hover:bg-accent/5 rounded-lg transition-colors font-black text-sm disabled:opacity-20"
                                title="Next Date Range"
                            >
                                &rarr;
                            </button>
                        </div>

                        <div className="flex gap-2 ml-auto">
                            {selectedUserIds.length > 0 && (
                                <button
                                    onClick={() => handleFindUsers()}
                                    disabled={isRequestingTracking}
                                    className="h-9 px-6 bg-amber-500 text-white text-[11px] font-black uppercase tracking-[0.2em] shadow-lg hover:bg-amber-600 transition-all active:scale-95 flex items-center gap-2 rounded-sm disabled:opacity-50"
                                >
                                    {isRequestingTracking ? <Loader2 className="h-3 w-3 animate-spin" /> : <MapPin className="h-3 w-3" />}
                                    Find ({selectedUserIds.length})
                                </button>
                            )}
                            <button
                                onClick={() => {
                                    // Placeholder for actual export logic
                                    alert('Preparing tracking report for download...');
                                }}
                                className="h-9 px-4 bg-white text-slate-900 border border-slate-200 text-[11px] font-black uppercase tracking-[0.2em] shadow-sm hover:bg-slate-50 transition-all active:scale-95 flex items-center gap-2 rounded-sm"
                            >
                                <Download className="h-3 w-3" />
                                Export
                            </button>
                            <button
                                onClick={handleApplyFilters}
                                className="h-9 px-6 bg-slate-900 text-white text-[11px] font-black uppercase tracking-[0.2em] shadow-lg hover:bg-slate-800 transition-all active:scale-95 flex items-center gap-2 rounded-sm"
                            >
                                <Filter className="h-3 w-3" />
                                Apply Filter
                            </button>
                        </div>
                    </div>
                </div>
            </motion.div>

            {/* Selection Toolbar (Mobile/Sticky) */}
            {selectedUserIds.length > 0 && (
                <motion.div 
                    initial={{ y: 50, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900 text-white px-6 py-3 rounded-full shadow-2xl flex items-center gap-6 border border-white/10 backdrop-blur-xl"
                >
                    <div className="flex flex-col">
                        <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">Selected</span>
                        <span className="text-sm font-black">{selectedUserIds.length} Agents</span>
                    </div>
                    <div className="w-px h-6 bg-white/10" />
                    <button 
                        onClick={() => handleFindUsers()}
                        disabled={isRequestingTracking}
                        className="flex items-center gap-2 text-[11px] font-black uppercase tracking-widest hover:text-amber-400 transition-colors disabled:opacity-50"
                    >
                        {isRequestingTracking ? <Loader2 className="h-3 w-3 animate-spin" /> : <MapPin className="h-3.5 w-3.5" />}
                        Trigger Real-time Find
                    </button>
                    <div className="w-px h-6 bg-white/10" />
                    <button 
                        onClick={() => setSelectedUserIds([])}
                        className="text-[11px] font-black uppercase tracking-widest text-slate-400 hover:text-white transition-colors"
                    >
                        Cancel
                    </button>
                </motion.div>
            )}

            {/* --- Data Stream Content --- */}
            <div className="relative min-h-[400px]">
                {isLoading ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                        <Loader2 className="h-10 w-10 animate-spin text-emerald-500" />
                        <span className="text-[11px] font-black tracking-[0.3em] text-slate-500 uppercase">Synchronizing Stream</span>
                    </div>
                ) : (
                    <AnimatePresence mode="wait">
                        {viewMode === 'list' && (
                            <motion.div 
                                key="list"
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -20 }}
                                className="space-y-2 pb-12"
                            >
                                {paginatedEvents.length === 0 ? (
                                    <div className="flex flex-col items-center py-20 bg-slate-50/50 border-2 border-dashed border-slate-200 rounded-sm">
                                        <p className="text-slate-500 font-black tracking-widest uppercase">No Signals Detected in this range</p>
                                    </div>
                                ) : (
                                    <div className="pl-0">
                                        <div className="flex items-center gap-4 md:gap-6 mb-6">
                                            <div className="flex-shrink-0">
                                                <input 
                                                    type="checkbox"
                                                    checked={paginatedEvents.length > 0 && paginatedEvents.every(e => selectedUserIds.includes(e.userId))}
                                                    onChange={toggleAllOnPage}
                                                    className="h-5 w-5 rounded-sm border-slate-300 text-slate-900 focus:ring-slate-500 cursor-pointer transition-all hover:border-slate-400"
                                                />
                                            </div>
                                            <span className="text-[11px] font-black uppercase tracking-[0.2em] text-slate-500">Select All Agents on this page</span>
                                        </div>
                                        {paginatedEvents.map((event, idx) => {
                                            const resolvedPlatforms = (() => {
                                                const fromMap = userPlatformsMap[event.userId];
                                                if (fromMap && fromMap.length > 0) return fromMap;
                                                const src = (event as any).source || '';
                                                if (src.includes('android') || src === 'background_fcm') return ['android'];
                                                if (src === 'web') return ['web'];
                                                if (src.includes('ios')) return ['ios'];
                                                return [];
                                            })();

                                            return (
                                                <ActivityItem 
                                                    key={event.id} 
                                                    event={event} 
                                                    isFirst={currentPage === 1 && idx === 0}
                                                    isLast={idx === paginatedEvents.length - 1}
                                                    knownLocations={knownLocations}
                                                    isSelected={selectedUserIds.includes(event.userId)}
                                                    onToggle={toggleUserSelection}
                                                    onFind={(userId, platforms) => handleFindUsers([userId], platforms)}
                                                    onSelect={(userId) => {
                                                        setSelectedUser(userId);
                                                        setTempUser(userId);
                                                        setViewMode('list');
                                                        window.scrollTo({ top: 0, behavior: 'smooth' });
                                                    }}
                                                    userPlatforms={resolvedPlatforms}
                                                />
                                            );
                                        })}
                                    </div>
                                )}

                                {filteredEvents.length > pageSize && (
                                    <div className="mt-12 pt-8 border-t border-border">
                                        <Pagination
                                            currentPage={currentPage}
                                            totalItems={filteredEvents.length}
                                            pageSize={pageSize}
                                            onPageChange={setCurrentPage}
                                            onPageSizeChange={setPageSize}
                                        />
                                    </div>
                                )}
                            </motion.div>
                        )}

                        {viewMode === 'map' && (
                            <MapView 
                                key="map" 
                                events={filteredEvents} 
                                users={users} 
                                selectedUser={selectedUser} 
                                knownLocations={knownLocations}
                                liveRoutePoints={liveRoutePoints}
                                onSelectUser={setSelectedUser}
                                onShowDevices={() => setShowDevicesModal(true)}
                                userPlatforms={selectedUser !== 'all' ? (userPlatformsMap[selectedUser] || []) : []}
                                userDevices={userDevices}
                            />
                        )}

                        {viewMode === 'route' && (
                            <motion.div 
                                key="route"
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                            >
                                {selectedUser === 'all' ? (
                                    <div className="flex flex-col items-center py-40 border-2 border-dashed border-border">
                                        <RouteIcon className="h-12 w-12 text-slate-200 mb-4" />
                                        <p className="text-slate-500 font-black tracking-widest uppercase text-xs">Awaiting Agent Selection for Route Analysis</p>
                                    </div>
                                ) : (
                                    <RouteView 
                                        events={filteredEvents} 
                                        selectedUser={selectedUser} 
                                        startDate={startDate} 
                                        endDate={endDate} 
                                        users={users} 
                                        knownLocations={knownLocations}
                                        onSelectUser={setSelectedUser}
                                        onShowDevices={() => setShowDevicesModal(true)}
                                        userPlatforms={selectedUser !== 'all' ? (userPlatformsMap[selectedUser] || []) : []}
                                        userDevices={userDevices}
                                    />
                                )}
                            </motion.div>
                        )}
                        {viewMode === 'logs' && (
                            <TrackingLogsView 
                                startDate={startDate} 
                                endDate={endDate} 
                                onViewOnMap={(userId) => {
                                    setTempUser(userId);
                                    setSelectedUser(userId);
                                    setViewMode('map');
                                    window.scrollTo({ top: 0, behavior: 'smooth' });
                                }}
                                onStatusResolved={() => fetchData(true)} // Silently refresh GPS data when a log resolves
                            />
                        )}
                    </AnimatePresence>
                )}
            </div>
            
            {/* Devices List Modal */}
            <AnimatePresence>
                {showDevicesModal && selectedUser !== 'all' && (
                    <div ref={devicesDialogRef} className="fixed inset-0 z-[10000] flex items-center justify-center p-4">
                        <motion.div 
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setShowDevicesModal(false)}
                            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
                        />
                        <motion.div 
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            className="relative w-full max-w-md bg-white rounded-xl shadow-2xl overflow-hidden border border-slate-100 z-10"
                        >
                            <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                                <div className="flex flex-col">
                                    <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">Device Register</span>
                                    <h3 className="text-sm font-black text-slate-900 uppercase">
                                        {users.find(u => u.id === selectedUser)?.name || 'User'}'s Devices
                                    </h3>
                                </div>
                                <button 
                                    onClick={() => setShowDevicesModal(false)}
                                    className="p-1 text-slate-500 hover:text-slate-600 rounded-lg hover:bg-slate-50 transition-colors"
                                >
                                    ✕
                                </button>
                            </div>
                            
                            <div className="p-6 max-h-[300px] overflow-y-auto space-y-4">
                                {userDevices.length === 0 ? (
                                    <p className="text-xs text-slate-500 text-center font-bold uppercase tracking-widest py-8">
                                        No registered devices found
                                    </p>
                                ) : (
                                    userDevices.map(device => {
                                        const Icon = device.deviceType === 'web' ? Monitor : Smartphone;
                                        const statusColors: Record<string, string> = {
                                            active: 'bg-emerald-100 text-emerald-700',
                                            pending: 'bg-amber-100 text-amber-700',
                                            revoked: 'bg-red-100 text-red-700'
                                        };
                                        return (
                                            <div 
                                                key={device.id} 
                                                className="p-3.5 bg-slate-50 border border-slate-100 rounded-lg flex items-center gap-3.5"
                                            >
                                                <div className="h-10 w-10 bg-white border border-slate-100 rounded-lg flex items-center justify-center text-slate-500 shadow-sm shrink-0">
                                                    <Icon className="h-5 w-5" />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center justify-between gap-2">
                                                        <h4 className="text-xs font-black text-slate-900 truncate uppercase">{device.deviceName}</h4>
                                                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wider shrink-0 ${statusColors[device.status] || 'bg-slate-100 text-slate-600'}`}>
                                                            {device.status}
                                                        </span>
                                                    </div>
                                                    <div className="flex items-center gap-1.5 mt-1.5 text-[11px] text-slate-500 font-bold">
                                                        <span>ID: <span className="font-mono text-[11px] uppercase">{device.deviceIdentifier.slice(0, 8)}...</span></span>
                                                        <span>•</span>
                                                        <span>Last Used: {device.lastUsedAt ? format(new Date(device.lastUsedAt), 'dd MMM yyyy, HH:mm') : 'Never'}</span>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Global Visual Background Elements */}
            <div className="fixed inset-0 pointer-events-none z-[-1] opacity-[0.03] overflow-hidden grayscale">
                <div className="absolute top-0 right-0 w-[500px] h-[500px] border border-slate-900 rounded-full -mr-64 -mt-64" />
                <div className="absolute bottom-0 left-0 w-[300px] h-[300px] border border-slate-900 rounded-full -ml-32 -mb-32" />
            </div>
        </div>
    );
};

export default FieldStaffTracking;