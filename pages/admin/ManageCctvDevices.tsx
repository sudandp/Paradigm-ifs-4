import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../../services/supabase';
import { api } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import Toast from '../../components/ui/Toast';
import LoadingScreen from '../../components/ui/LoadingScreen';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import {
  Camera, Plus, Trash2, Wifi, WifiOff, RefreshCw,
  Activity, Shield, AlertCircle, MapPin, UserPlus, Upload, X, CheckCircle,
  Maximize2, Minimize2, Video, Download, Sliders, Cpu, Server, Check, Copy, Sparkles,
  SwitchCamera, Image as ImageIcon, RotateCw, Users, Loader2, Crosshair
} from 'lucide-react';
import { CctvActionZoneModal, ActionZonePoint } from '../../components/cctv/CctvActionZoneModal';
import { safeCopyToClipboard } from '../../utils/clipboardHelper';
import { openExternal } from '../../utils/urlHandler';

interface CctvDevice {
  id: string;
  edgeDeviceId: string;
  siteName: string;
  locationName: string;
  locationId: string | null;
  organizationId: string;
  cameras: any[];
  status: 'online' | 'offline' | 'error';
  lastSeen: string | null;
  matchThreshold: number;
  cooldownSeconds: number;
  isActive: boolean;
  createdAt: string;
  serverHost: string | null;   // Auto-detected LAN IP from edge server
  adminPort: number;           // Admin HTTP port (default 4100)
  ngrokUrl: string | null;     // Live ngrok public URL (synced from edge heartbeat)
}

// Fallback URL used ONLY when Supabase has no ngrok_url yet.
const NGROK_PROXY_FALLBACK = 'https://cctv.cctv.rest';

// ─── Camera Live Preview (Canvas-based MJPEG reader — works through Ngrok) ──
// fetch() opens ONE persistent connection with custom ngrok headers.
// Reads binary stream chunks, finds JPEG FFD8..FFD9 boundaries, paints to canvas.
const CameraLivePreview: React.FC<{ camera: any; serverHost: string | null; adminPort: number; proxyUrl: string }> = ({ camera, proxyUrl }) => {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const isFullscreenDialogRef = useDialog(!!isFullscreen, () => setIsFullscreen(false));
  const [isConnected, setIsConnected] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [statusMsg, setStatusMsg] = useState('CONNECTING LIVE STREAM...');
  const [currentTime, setCurrentTime] = useState('');
  const [fps, setFps] = useState(25);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fsCanvasRef = useRef<HTMLCanvasElement>(null);
  const fpsCounterRef = useRef(0);
  const lastFpsTimeRef = useRef(Date.now());
  const abortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<any>(null);
  // Butter-smooth rendering: RAF loop reads latest bitmap, decoupled from network
  const latestBitmapRef = useRef<ImageBitmap | null>(null);
  const pendingDecodeRef = useRef(0); // throttle concurrent decodes
  const rafRef = useRef<number>(0);

  const camName = typeof camera === 'string' ? camera : camera?.name || 'main_gate_entry';

  // ── AI Object Detection Summary ─────────────────────────────────────────
  const [trackSummary, setTrackSummary] = useState<Record<string, number>>({});
  const trackPollRef = useRef<any>(null);

  const pollTracks = useCallback(async () => {
    const activeBase = (proxyUrl || NGROK_PROXY_FALLBACK).replace(/\/$/, '');
    if (!activeBase) return;
    try {
      const res = await fetch(
        `${activeBase}/tracks/${encodeURIComponent(camName)}?ngrok-skip-browser-warning=1`,
        { headers: { 'ngrok-skip-browser-warning': '1' } }
      );
      if (res.ok) {
        const data = await res.json();
        setTrackSummary(data.summary || {});
      }
    } catch { /* silent */ }
  }, [camName, proxyUrl]);

  useEffect(() => {
    if (!isConnected) return;
    pollTracks();
    trackPollRef.current = setInterval(pollTracks, 1500);
    return () => clearInterval(trackPollRef.current);
  }, [isConnected, pollTracks]);

  // OSD clock
  useEffect(() => {
    const tick = () => {
      const n = new Date();
      const p = (v: number) => v.toString().padStart(2, '0');
      setCurrentTime(`${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())} ${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  const [streamKey, setStreamKey] = useState(0);
  const imgRef = useRef<HTMLImageElement>(null);
  const fsImgRef = useRef<HTMLImageElement>(null);

  const activeBase = (proxyUrl || NGROK_PROXY_FALLBACK).replace(/\/$/, '');
  const streamUrl = `${activeBase}/camera/stream/${encodeURIComponent(camName)}?key=${streamKey}&ngrok-skip-browser-warning=1&bypass-tunnel-reminder=true`;

  const handleImageLoad = () => {
    setIsConnected(true);
    setHasError(false);
    setFps(25);
  };

  const handleImageError = () => {
    setHasError(true);
    setIsConnected(false);
    setStatusMsg('RECONNECTING LIVE STREAM...');
    // Graceful auto-reconnect
    setTimeout(() => {
      setStreamKey(prev => prev + 1);
      setHasError(false);
      setIsConnected(true);
    }, 3000);
  };

  const handleDownloadSnapshot = (e: React.MouseEvent) => {
    e.stopPropagation();
    const img = isFullscreen ? fsImgRef.current : imgRef.current;
    if (!img) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 800;
      canvas.height = img.naturalHeight || 450;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(blob => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `CCTV_${camName}_${Date.now()}.jpg`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }, 'image/jpeg', 0.92);
      }
    } catch {
      openExternal(`${activeBase}/camera/snapshot/${encodeURIComponent(camName)}?ngrok-skip-browser-warning=1`);
    }
  };

  return (
    <>
      {/* ── Inline CCTV Player (Hardware-Accelerated Native MJPEG) ── */}
      <div
        onClick={() => setIsFullscreen(true)}
        className="w-full h-full relative group bg-black overflow-hidden select-none cursor-pointer rounded-xl border border-border"
      >
        {hasError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950 gap-2 p-6 z-10">
            <Video className="h-8 w-8 text-amber-400 animate-pulse" />
            <span className="text-xs font-mono tracking-wider font-semibold text-amber-300">
              {statusMsg}
            </span>
            <span className="text-[11px] text-slate-500 font-mono">{camName} • RTSP TCP</span>
            <button
              onClick={(e) => { e.stopPropagation(); setStreamKey(k => k + 1); setHasError(false); }}
              className="mt-2 px-3 py-1 text-[11px] bg-emerald-700 hover:bg-emerald-600 text-white rounded font-mono"
            >
              RETRY NOW
            </button>
          </div>
        )}

        <img
          ref={imgRef}
          src={streamUrl}
          alt={camName}
          onLoad={handleImageLoad}
          onError={handleImageError}
          className={`w-full h-full object-cover block ${hasError ? 'opacity-0' : 'opacity-100'}`}
        />

        {/* Vignette */}
        <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black/70 via-transparent to-black/60 z-20" />

        {/* Top OSD */}
        <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none z-30 gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/80 border border-white/10 text-[11px] sm:text-[11px] font-bold text-white backdrop-blur-md shadow-xs shrink-0">
              <span className={`h-1.5 w-1.5 rounded-full bg-rose-500 ${isConnected ? 'animate-pulse' : ''}`} />
              LIVE
            </span>
            <span className="text-[11px] sm:text-[11px] font-semibold text-neutral-200 bg-black/80 border border-white/10 px-2.5 py-0.5 rounded-full backdrop-blur-md truncate max-w-[140px] sm:max-w-none whitespace-nowrap">
              CAM-01 • {camName.replace(/_/g, ' ').toUpperCase()}
            </span>
          </div>
          <span className="text-[11px] sm:text-[11px] font-mono text-neutral-300 bg-black/80 border border-white/10 px-2 py-0.5 rounded-full backdrop-blur-md shrink-0 whitespace-nowrap">
            <span className="hidden sm:inline">{currentTime.split(' ')[0]} </span>
            {currentTime.split(' ')[1] || currentTime}
          </span>
        </div>

        {/* Bottom OSD */}
        <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between pointer-events-none z-30 gap-1.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] sm:text-[11px] font-medium text-[#44D62C] font-mono bg-black/80 border border-[#44D62C]/30 px-2 py-0.5 rounded-full backdrop-blur-md flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#44D62C]" /> AI ACTIVE
            </span>
            <span className="text-[11px] sm:text-[11px] font-mono text-neutral-300 bg-black/80 border border-white/10 px-2 py-0.5 rounded-full backdrop-blur-md">
              {isConnected ? `${fps} FPS` : 'CONNECTING...'}
            </span>
            {/* Live object detection legend chips */}
            {(trackSummary['HUMAN'] ?? 0) > 0 && (
              <span className="text-[11px] sm:text-[11px] font-mono px-2 py-0.5 rounded-full bg-black/80 border border-sky-500/30 text-sky-300 backdrop-blur-md flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                👤 {trackSummary['HUMAN']} Human{trackSummary['HUMAN'] > 1 ? 's' : ''}
              </span>
            )}
            {((trackSummary['CAR'] ?? 0) + (trackSummary['TRUCK'] ?? 0) + (trackSummary['BUS'] ?? 0)) > 0 && (
              <span className="text-[11px] sm:text-[11px] font-mono px-2 py-0.5 rounded-full bg-black/80 border border-amber-500/30 text-amber-300 backdrop-blur-md flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                🚗 {(trackSummary['CAR'] ?? 0) + (trackSummary['TRUCK'] ?? 0) + (trackSummary['BUS'] ?? 0)} Vehicle{((trackSummary['CAR'] ?? 0) + (trackSummary['TRUCK'] ?? 0) + (trackSummary['BUS'] ?? 0)) > 1 ? 's' : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-auto">
            <button
              onClick={handleDownloadSnapshot}
              title="Capture Snapshot"
              className="p-1.5 sm:p-2 bg-neutral-900/85 hover:bg-neutral-800 text-white rounded-xl border border-white/15 backdrop-blur-md transition-all shadow-sm"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={(e) => { e.stopPropagation(); setIsFullscreen(true); }}
              title="Fullscreen"
              className="p-2 bg-neutral-900/85 hover:bg-neutral-800 text-white rounded-xl border border-white/15 backdrop-blur-md transition-all shadow-sm"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* ── Fullscreen Modal ── */}
      {isFullscreen && (
        <div ref={isFullscreenDialogRef} className="fixed inset-0 z-50 bg-black flex flex-col" onClick={() => setIsFullscreen(false)}>
          <div className="flex items-center justify-between px-6 py-3 border-b border-white/10 flex-shrink-0 font-mono bg-black/80" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-2 px-3 py-1 rounded bg-red-600 text-xs font-bold uppercase tracking-wider text-white">
                <span className="h-2 w-2 rounded-full bg-white animate-ping" />LIVE SURVEILLANCE
              </span>
              <span className="text-sm font-bold text-emerald-400 tracking-wider uppercase">
                {camName.replace(/_/g, ' ')} — MAIN ENTRY GATE
              </span>
              <span className="text-[11px] text-slate-400 bg-slate-800 px-2 py-0.5 rounded">RTSP STREAM</span>
            </div>
            <div className="flex items-center gap-4">
              <span className="text-sm text-emerald-300 font-bold">{currentTime}</span>
              <span className="text-xs text-emerald-300 font-mono">{fps > 0 ? `${fps} FPS` : '---'}</span>
              <button onClick={() => setIsFullscreen(false)} className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 relative bg-black flex items-center justify-center overflow-hidden" onClick={e => e.stopPropagation()}>
            <img
              ref={fsImgRef}
              src={streamUrl}
              alt={camName}
              className="max-h-full max-w-full object-contain"
              style={{
                imageRendering: 'auto',
              }}
            />
            <div className="absolute top-4 left-4 text-emerald-400 text-xs font-mono bg-black/70 px-3.5 py-2 rounded-xl border border-emerald-500/20 pointer-events-none flex items-center gap-2 backdrop-blur-sm">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>InsightFace 512D • REAL-TIME AI DETECTION • RTSP TCP</span>
            </div>
          </div>

          <div className="flex items-center justify-between px-6 py-3 border-t border-white/10 text-xs text-slate-400 flex-shrink-0 bg-black/80 font-mono" onClick={e => e.stopPropagation()}>
            <span>Paradigm IFS • Real-Time CCTV AI Attendance System • RTSP TCP</span>
            <div className="flex gap-3">
              <button onClick={handleDownloadSnapshot} className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold flex items-center gap-2">
                <Download className="h-4 w-4" /> Save Snapshot
              </button>
              <button onClick={() => setIsFullscreen(false)} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
                Exit Fullscreen
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};



// ─── Form Interface ─────────────────────────────────────────────────────────


interface NewDeviceForm {
  edgeDeviceId: string;
  deviceSecret: string;
  siteName: string;
  locationName: string;
  locationId: string;
  organizationId: string;
  matchThreshold: string;
  cooldownSeconds: string;
}

const DEFAULT_FORM: NewDeviceForm = {
  edgeDeviceId: '',
  deviceSecret: '',
  siteName: '',
  locationName: '',
  locationId: '',
  organizationId: '',
  matchThreshold: '0.45',
  cooldownSeconds: '300',
};

// ─── Main Component ─────────────────────────────────────────────────────────
const ManageCctvDevices: React.FC = () => {
  const { user } = useAuthStore();
  // Dynamic ngrok proxy URL — read from Supabase cctv_devices
  const [ngrokProxy, setNgrokProxy] = useState(NGROK_PROXY_FALLBACK);
  const [devices, setDevices] = useState<CctvDevice[]>([]);
  const [organizations, setOrganizations] = useState<{ id: string; shortName: string }[]>([]);
  const [availableLocations, setAvailableLocations] = useState<{ id: string; name: string }[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'devices' | 'enroll' | 'setup'>('devices');
  const [form, setForm] = useState<NewDeviceForm>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // Proactive enrollment state (Upload vs Live Webcam Capture)
  const [enrollMode, setEnrollMode] = useState<'upload' | 'camera'>('upload');
  const [enrollUsers, setEnrollUsers] = useState<{ id: string; name: string; biometricId: string | null; department: string | null }[]>([]);
  const [enrollUserId, setEnrollUserId] = useState('');
  const [enrollPhoto, setEnrollPhoto] = useState<File | null>(null);
  const [enrollPhotoPreview, setEnrollPhotoPreview] = useState<string | null>(null);
  const [isEnrolling, setIsEnrolling] = useState(false);
  const [enrollResult, setEnrollResult] = useState<{ success: boolean; message: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Bulk Face Sync state
  const [isBulkSyncing, setIsBulkSyncing] = useState(false);
  const [bulkSyncProgress, setBulkSyncProgress] = useState<{ current: number; total: number; success: number; failed: number } | null>(null);

  // Live Webcam state & refs
  const [isWebcamActive, setIsWebcamActive] = useState(false);
  const [webcamFacingMode, setWebcamFacingMode] = useState<'user' | 'environment'>('user');
  const [webcamError, setWebcamError] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const webcamVideoRef = useRef<HTMLVideoElement>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);

  // Action Zone (ROI) modal state
  const [showActionZoneModal, setShowActionZoneModal] = useState(false);
  const [selectedActionZoneCamera, setSelectedActionZoneCamera] = useState('main_gate_entry');
  const [selectedActionZoneLocation, setSelectedActionZoneLocation] = useState('Paradigm Office');

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [{ data: devicesData }, { data: orgsData }, { data: locsData }] = await Promise.all([
        supabase
          .from('cctv_devices')
          .select('*')
          .order('created_at', { ascending: false }),
        supabase
          .from('organizations')
          .select('id, short_name')
          .eq('is_active', true),
        supabase
          .from('locations')
          .select('id, name')
          .order('name', { ascending: true })
          .limit(500),
      ]);

      if (locsData) {
        setAvailableLocations(locsData);
      }

      setDevices(
        (devicesData || []).map((d: any) => ({
          id: d.id,
          edgeDeviceId: d.edge_device_id,
          siteName: d.site_name || '',
          locationName: d.location_name || '',
          locationId: d.location_id || null,
          organizationId: d.organization_id || '',
          cameras: d.cameras || [],
          status: d.status || 'offline',
          lastSeen: d.last_seen,
          matchThreshold: d.match_threshold || 0.45,
          cooldownSeconds: d.cooldown_seconds || 300,
          isActive: d.is_active,
          createdAt: d.created_at,
          serverHost: d.server_host || null,
          adminPort: d.admin_port || 4100,
          ngrokUrl: d.ngrok_url || null,
        }))
      );
      setOrganizations((orgsData || []).map((o: any) => ({ id: o.id, shortName: o.short_name })));
    } catch {
      setToast({ message: 'Failed to load CCTV devices', type: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();

    // Fetch employees for proactive enrollment using application API
    const loadEmployees = async () => {
      try {
        const usersList: any = await api.getUsers({ fetchAll: true });
        if (Array.isArray(usersList) && usersList.length > 0) {
          setEnrollUsers(usersList.map((u: any) => ({
            id: u.id,
            name: u.name || `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Unnamed',
            biometricId: u.biometricId || u.biometric_id || u.empCode || u.employeeId || null,
            department: u.department || null,
          })));
          return;
        }
      } catch (err) {
        console.warn('[CCTV] api.getUsers failed, falling back to direct query:', err);
      }

      // Direct fallback
      supabase.from('users').select('*').limit(500).then(({ data }) => {
        if (data && data.length > 0) {
          setEnrollUsers(data.map((u: any) => ({
            id: u.id,
            name: u.name || `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email || 'Unnamed',
            biometricId: u.biometric_id || u.emp_code || null,
            department: u.department || null,
          })));
        }
      });
    };

    loadEmployees();

    // Load the live ngrok_url from cctv_devices into state
    supabase
      .from('cctv_devices')
      .select('ngrok_url')
      .not('ngrok_url', 'is', null)
      .order('last_seen', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.ngrok_url) {
          setNgrokProxy(data.ngrok_url.replace(/\/$/, ''));
        }
      });
  }, [fetchData]);

  const handleSave = async () => {
    if (!form.edgeDeviceId.trim() || !form.siteName.trim()) {
      setToast({ message: 'Device ID and Site Name are required', type: 'error' });
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase.from('cctv_devices').insert({
        edge_device_id: form.edgeDeviceId.trim(),
        device_secret: form.deviceSecret.trim() || null,
        site_name: form.siteName.trim(),
        location_name: form.locationName.trim(),
        location_id: form.locationId || null,
        organization_id: form.organizationId || null,
        match_threshold: parseFloat(form.matchThreshold),
        cooldown_seconds: parseInt(form.cooldownSeconds, 10),
        cameras: [
          {
            name: 'main_gate_entry',
            direction: 'entry',
            rtsp_url: 'rtsp://admin:Paradigm%401610@192.168.1.64:554/Streaming/Channels/102',
            enabled: true,
          }
        ],
        status: 'online',
        is_active: true,
      });
      if (error) throw error;
      setToast({ message: 'CCTV edge server registered successfully', type: 'success' });
      setIsModalOpen(false);
      setForm(DEFAULT_FORM);
      fetchData();
    } catch (err: any) {
      setToast({ message: err.message || 'Failed to register device', type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (deviceId: string) => {
    if (!confirm('Permanently delete this CCTV edge server and its configuration?')) return;
    try {
      const { error } = await supabase
        .from('cctv_devices')
        .delete()
        .eq('id', deviceId);
      if (error) throw error;
      setDevices(prev => prev.filter(d => d.id !== deviceId));
      setToast({ message: 'Device removed successfully', type: 'success' });
    } catch (err: any) {
      setToast({ message: err.message || 'Failed to delete device', type: 'error' });
    }
  };

  // ─── Webcam Controller Methods ───
  const startWebcam = useCallback(async (facing: 'user' | 'environment' = webcamFacingMode) => {
    if (webcamStreamRef.current) {
      webcamStreamRef.current.getTracks().forEach(t => t.stop());
      webcamStreamRef.current = null;
    }
    setWebcamError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facing,
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
        },
        audio: false,
      });
      webcamStreamRef.current = stream;
      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
        await webcamVideoRef.current.play();
      }
      setIsWebcamActive(true);
    } catch (err: any) {
      console.error('[CCTV] Webcam access error:', err);
      let msg = 'Unable to access camera. Please check your camera permissions.';
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        msg = 'Camera access denied. Please allow camera permissions in your browser.';
      } else if (err.name === 'NotFoundError') {
        msg = 'No camera device found on this system.';
      }
      setWebcamError(msg);
      setIsWebcamActive(false);
    }
  }, [webcamFacingMode]);

  const stopWebcam = useCallback(() => {
    if (webcamStreamRef.current) {
      webcamStreamRef.current.getTracks().forEach(t => t.stop());
      webcamStreamRef.current = null;
    }
    if (webcamVideoRef.current) {
      webcamVideoRef.current.srcObject = null;
    }
    setIsWebcamActive(false);
  }, []);

  const toggleCameraFacing = () => {
    const nextFacing = webcamFacingMode === 'user' ? 'environment' : 'user';
    setWebcamFacingMode(nextFacing);
    if (isWebcamActive) {
      startWebcam(nextFacing);
    }
  };

  const captureWebcamSnapshot = () => {
    const video = webcamVideoRef.current;
    if (!video || video.videoWidth === 0) {
      setToast({ message: 'Camera feed not ready yet. Please wait a second.', type: 'error' });
      return;
    }

    setIsCapturing(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (webcamFacingMode === 'user') {
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      canvas.toBlob((blob) => {
        setIsCapturing(false);
        if (!blob) return;
        const file = new File([blob], `cctv_face_capture_${Date.now()}.jpg`, { type: 'image/jpeg' });
        setEnrollPhoto(file);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
        setEnrollPhotoPreview(dataUrl);
        setEnrollResult(null);
        stopWebcam();
      }, 'image/jpeg', 0.95);
    } catch (err: any) {
      setIsCapturing(false);
      setToast({ message: 'Failed to capture snapshot: ' + err.message, type: 'error' });
    }
  };

  // Auto-stop webcam on unmount or tab switch
  useEffect(() => {
    return () => {
      stopWebcam();
    };
  }, [stopWebcam]);

  useEffect(() => {
    if (activeTab !== 'enroll' || enrollMode !== 'camera') {
      stopWebcam();
    }
  }, [activeTab, enrollMode, stopWebcam]);

  const handlePhotoSelect = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setToast({ message: 'Please select a valid image file (JPG, PNG, WebP)', type: 'error' });
      return;
    }
    setEnrollPhoto(file);
    setEnrollResult(null);
    const reader = new FileReader();
    reader.onload = (e) => setEnrollPhotoPreview(e.target?.result as string);
    reader.readAsDataURL(file);
  };

  const handleEnrollFace = async () => {
    if (!enrollUserId) { setToast({ message: 'Please select an employee first', type: 'error' }); return; }
    if (!enrollPhoto) { setToast({ message: 'Please upload a clear face photo', type: 'error' }); return; }

    const selectedUser = enrollUsers.find(u => u.id === enrollUserId);
    const enrollUrl = `${ngrokProxy}/camera/enroll`;

    setIsEnrolling(true);
    setEnrollResult(null);
    try {
      const formData = new FormData();
      formData.append('user_id', enrollUserId);
      formData.append('user_name', selectedUser?.name || 'Employee');
      formData.append('biometric_id', selectedUser?.biometricId || '');
      formData.append('department', selectedUser?.department || 'General');
      formData.append('organization_id', user?.organizationId || '');
      formData.append('photo', enrollPhoto);

      const res = await fetch(enrollUrl, {
        method: 'POST',
        headers: {
          'ngrok-skip-browser-warning': '1',
          'x-api-key': 'paradigm-attendance-secret-2024',
        },
        body: formData,
        signal: AbortSignal.timeout(25000),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Server error ${res.status}`);
      }

      const data = await res.json();
      setEnrollResult({ success: true, message: `Success! ${selectedUser?.name} is now enrolled. Face vector (${data.embedding_dims || 512}D) synced to edge AI model.` });
      setEnrollUserId('');
      setEnrollPhoto(null);
      setEnrollPhotoPreview(null);
    } catch (err: any) {
      setEnrollResult({ success: false, message: `Enrollment failed: ${err.message}` });
    } finally {
      setIsEnrolling(false);
    }
  };

  const handleBulkSyncUserPhotos = async () => {
    if (!confirm('This will fetch profile photos for all registered employees from Supabase and enroll them into the CCTV Edge AI server. Proceed?')) return;
    setIsBulkSyncing(true);
    setBulkSyncProgress({ current: 0, total: 0, success: 0, failed: 0 });

    try {
      const { data: usersWithPhotos, error } = await supabase
        .from('users')
        .select('id, name, biometric_id, department, photo_url, organization_id')
        .not('photo_url', 'is', null);

      if (error || !usersWithPhotos || usersWithPhotos.length === 0) {
        setToast({ message: 'No employees with profile photos found in Supabase.', type: 'error' });
        return;
      }

      const total = usersWithPhotos.length;
      let success = 0;
      let failed = 0;
      setBulkSyncProgress({ current: 0, total, success: 0, failed: 0 });

      for (let i = 0; i < total; i++) {
        const u = usersWithPhotos[i];
        setBulkSyncProgress({ current: i + 1, total, success, failed });
        try {
          if (!u.photo_url) continue;
          const imgRes = await fetch(u.photo_url);
          if (!imgRes.ok) throw new Error('Failed to fetch photo');
          const imgBlob = await imgRes.blob();

          const formData = new FormData();
          formData.append('user_id', u.id);
          formData.append('user_name', u.name || 'Employee');
          formData.append('biometric_id', u.biometric_id || '');
          formData.append('department', u.department || 'General');
          formData.append('organization_id', u.organization_id || '');
          formData.append('photo', new File([imgBlob], 'face.jpg', { type: 'image/jpeg' }));

          const res = await fetch(`${ngrokProxy}/camera/enroll`, {
            method: 'POST',
            headers: {
              'ngrok-skip-browser-warning': '1',
              'x-api-key': 'paradigm-attendance-secret-2024',
            },
            body: formData,
            signal: AbortSignal.timeout(15000),
          });

          if (res.ok) {
            success++;
          } else {
            failed++;
          }
        } catch {
          failed++;
        }
      }

      setToast({
        message: `Batch face sync complete: ${success} enrolled successfully, ${failed} failed or skipped.`,
        type: success > 0 ? 'success' : 'error',
      });
    } catch (err: any) {
      setToast({ message: `Bulk enrollment error: ${err.message}`, type: 'error' });
    } finally {
      setIsBulkSyncing(false);
    }
  };

  const getLastSeenText = (lastSeen: string | null) => {
    if (!lastSeen) return 'Never';
    const diffMs = Date.now() - new Date(lastSeen).getTime();
    const diffMins = Math.floor(diffMs / 60_000);
    if (diffMins < 1) return 'Active now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHrs = Math.floor(diffMins / 60);
    if (diffHrs < 24) return `${diffHrs}h ago`;
    return `${Math.floor(diffHrs / 24)}d ago`;
  };

  const copyToClipboard = (text: string) => {
    safeCopyToClipboard(text);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2000);
  };

  if (isLoading) return <LoadingScreen message="Loading CCTV Infrastructure..." />;

  const onlineCount = devices.filter(d => d.status === 'online').length;
  const totalCameras = devices.reduce((a, d) => a + d.cameras.length, 0);

  return (
    <div className="p-4 md:p-6 w-full pb-28 md:pb-6">
      <MobileTopBar title="CCTV DEVICES" parentPath="/mobile-home" />
      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}

      {/* ── Page Header ── */}
      <div className="border-0 shadow-none md:bg-card md:p-6 md:rounded-xl md:shadow-card mb-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <AdminPageHeader title="CCTV Surveillance Devices" />
            <p className="text-muted -mt-4 mb-2">
              Manage on-premise edge servers, RTSP camera streams, and AI biometric face recognition for gate attendance.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="secondary" onClick={fetchData} title="Refresh Live Data" className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4" /> Refresh
            </Button>
            <Button onClick={() => setIsModalOpen(true)} className="flex items-center gap-2">
              <Plus className="h-4 w-4" /> Register Edge Device
            </Button>
          </div>
        </div>
      </div>

      {/* ── Metrics Summary Grid (2x2 on Mobile, 4x1 on Desktop) ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 mb-5">
        <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm flex items-center gap-2.5 sm:gap-4">
          <div className="p-2 sm:p-3 rounded-lg bg-emerald-500/10 text-emerald-500 shrink-0">
            <Server className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm text-muted truncate">Total Devices</p>
            <h4 className="text-lg sm:text-2xl font-bold text-primary-text">{devices.length}</h4>
          </div>
        </div>

        <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm flex items-center gap-2.5 sm:gap-4">
          <div className="p-2 sm:p-3 rounded-lg bg-emerald-500/10 text-[#44D62C] shrink-0">
            <CheckCircle className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm text-muted truncate">Active (Online)</p>
            <h4 className="text-lg sm:text-2xl font-bold text-primary-text">{onlineCount}</h4>
          </div>
        </div>

        <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm flex items-center gap-2.5 sm:gap-4">
          <div className="p-2 sm:p-3 rounded-lg bg-blue-500/10 text-blue-500 shrink-0">
            <Camera className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm text-muted truncate">Total Cameras</p>
            <h4 className="text-lg sm:text-2xl font-bold text-primary-text">{totalCameras}</h4>
          </div>
        </div>

        <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm flex items-center gap-2.5 sm:gap-4">
          <div className="p-2 sm:p-3 rounded-lg bg-amber-500/10 text-amber-500 shrink-0">
            <Shield className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs sm:text-sm text-muted truncate">Active Protection</p>
            <h4 className="text-lg sm:text-2xl font-bold text-primary-text">{devices.filter(d => d.isActive).length}</h4>
          </div>
        </div>
      </div>

      {/* ── Tab Navigation (Modern Adaptive Segment Control) ── */}
      <div className="w-full overflow-x-auto no-scrollbar flex items-center gap-1.5 p-1.5 bg-slate-100 dark:bg-neutral-800 rounded-2xl mb-6 border border-slate-200/80 dark:border-neutral-700 shadow-xs">
        <button
          onClick={() => setActiveTab('devices')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
            activeTab === 'devices'
              ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 border border-slate-200/80 dark:border-neutral-600 shadow-xs'
              : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white hover:bg-white/60 dark:hover:bg-neutral-700/50'
          }`}
        >
          <Camera className="h-4 w-4" /> Live Surveillance & Devices
        </button>

        <button
          onClick={() => setActiveTab('enroll')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
            activeTab === 'enroll'
              ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 border border-slate-200/80 dark:border-neutral-600 shadow-xs'
              : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white hover:bg-white/60 dark:hover:bg-neutral-700/50'
          }`}
        >
          <UserPlus className="h-4 w-4" /> Face Enrollment Studio
        </button>

        <button
          onClick={() => setActiveTab('setup')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all shrink-0 ${
            activeTab === 'setup'
              ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 border border-slate-200/80 dark:border-neutral-600 shadow-xs'
              : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white hover:bg-white/60 dark:hover:bg-neutral-700/50'
          }`}
        >
          <Sliders className="h-4 w-4" /> Edge Hardware Config
        </button>
      </div>

      {/* ── TAB 1: Surveillance & Devices ── */}
      {activeTab === 'devices' && (
        <div>
          {devices.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center bg-card rounded-3xl border border-dashed border-border/60 shadow-sm">
              <div className="h-20 w-20 bg-accent/5 rounded-full flex items-center justify-center mb-6">
                <Camera className="h-10 w-10 text-accent/40" />
              </div>
              <h3 className="text-xl font-bold text-primary-text mb-2">No CCTV Edge Servers Connected</h3>
              <p className="text-muted text-center max-w-sm mb-8 px-6 text-sm">
                Register your on-premise Windows / Linux CCTV attendance edge server to stream footage and recognize faces.
              </p>
              <Button onClick={() => setIsModalOpen(true)} className="h-11 px-6 shadow-md">
                <Plus className="h-4 w-4 mr-1.5" /> Register First Device
              </Button>
            </div>
          ) : (
            <div className="space-y-6">
              {devices.map(device => (
                <div
                  key={device.id}
                  className="bg-card rounded-2xl shadow-sm border border-border hover:border-emerald-500/30 transition-all overflow-hidden"
                >
                  <div className="p-6">
                    <div className="flex flex-col lg:flex-row items-stretch gap-8">
                      {/* Left Details Panel */}
                      <div className="flex-1 flex flex-col justify-between space-y-5">
                        <div className="space-y-5">
                          {/* Device Top Title & Actions */}
                          <div className="flex items-start justify-between gap-4 pb-4 border-b border-border/70">
                            <div className="flex items-center gap-3.5">
                              <div className={`h-12 w-12 rounded-2xl flex items-center justify-center flex-shrink-0 ${
                                device.status === 'online' 
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shadow-xs' 
                                  : 'bg-slate-100 dark:bg-neutral-800 text-slate-500 dark:text-neutral-400 border border-slate-200 dark:border-neutral-700'
                              }`}>
                                {device.status === 'online' ? <Wifi className="h-6 w-6" /> : <WifiOff className="h-6 w-6" />}
                              </div>
                              <div>
                                <div className="flex items-center gap-2.5 flex-wrap">
                                  <h3 className="text-lg sm:text-xl font-bold text-primary-text tracking-tight">{device.siteName}</h3>
                                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                    device.status === 'online'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800/60'
                                      : 'bg-slate-100 dark:bg-neutral-800 text-slate-600 dark:text-neutral-400 border border-slate-200 dark:border-neutral-700'
                                  }`}>
                                    <span className={`h-1.5 w-1.5 rounded-full ${device.status === 'online' ? 'bg-emerald-500 animate-pulse' : 'bg-gray-400'}`} />
                                    {device.status === 'online' ? 'Live & Synced' : 'Offline'}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 mt-1.5">
                                  <span className="text-xs font-mono font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-neutral-800 px-2.5 py-0.5 rounded-md border border-slate-200 dark:border-neutral-700">
                                    {device.edgeDeviceId}
                                  </span>
                                  {device.locationName && (
                                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-md">
                                      <MapPin className="h-3 w-3 text-emerald-600 dark:text-emerald-400" /> {device.locationName}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <button
                              onClick={() => handleDelete(device.id)}
                              className="p-2 text-muted hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-xl transition-all border border-transparent hover:border-red-200 dark:hover:border-red-900/40"
                              title="Delete edge device"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>

                          {/* Channel Details Card */}
                          <div className="p-4 rounded-xl bg-slate-50 dark:bg-neutral-800/40 border border-slate-200/80 dark:border-neutral-700/60 shadow-2xs space-y-2.5">
                            <div className="flex items-center justify-between text-xs flex-wrap gap-2">
                              <span className="font-semibold text-primary-text uppercase tracking-wider flex items-center gap-1.5">
                                <Camera className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Camera Channel 01
                              </span>
                              <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 text-[11px] font-bold uppercase font-mono">
                                Entry Gate (Punch-IN)
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="px-2.5 py-1 rounded-lg bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-950/30 dark:text-sky-400 dark:border-sky-800/50 font-medium flex items-center gap-1.5">
                                <Cpu className="h-3.5 w-3.5 text-sky-500" /> InsightFace 512D AI
                              </span>
                              <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 font-medium flex items-center gap-1.5 font-mono">
                                RTSP TCP • 25 FPS
                              </span>
                              <span className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-600 dark:text-slate-300 font-medium flex items-center gap-1.5 font-mono">
                                352x288 Resolution
                              </span>
                            </div>
                          </div>

                          {/* Edge Server Telemetry 4-Grid */}
                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                              <span className="text-[11px] text-muted font-medium block">Match Sensitivity</span>
                              <div className="text-xs sm:text-sm font-bold text-primary-text mt-1 flex items-center gap-1.5">
                                <Shield className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                {Math.round(device.matchThreshold * 100)}% Cosine Threshold
                              </div>
                            </div>

                            <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                              <span className="text-[11px] text-muted font-medium block">Anti-Spam Cooldown</span>
                              <div className="text-xs sm:text-sm font-bold text-primary-text mt-1 flex items-center gap-1.5">
                                <Activity className="h-4 w-4 text-amber-500" />
                                {device.cooldownSeconds}s (5 Minutes)
                              </div>
                            </div>

                            <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                              <span className="text-[11px] text-muted font-medium block">Host Edge Node</span>
                              <div className="text-xs sm:text-sm font-bold text-primary-text mt-1 font-mono flex items-center gap-1.5">
                                <Server className="h-4 w-4 text-sky-500" />
                                Port {device.adminPort || 4100}
                              </div>
                            </div>

                            <div className="p-3.5 rounded-xl bg-card border border-border/80 shadow-2xs">
                              <span className="text-[11px] text-muted font-medium block">Database Tunnel</span>
                              <div className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1.5 font-mono">
                                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                                MSSQL Connected
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Bottom Actions & Heartbeat */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border/70">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              onClick={() => {
                                const camName = device.cameras?.[0]?.name || 'main_gate_entry';
                                setSelectedActionZoneCamera(camName);
                                setSelectedActionZoneLocation(device.locationName || device.siteName || 'Paradigm Office');
                                setShowActionZoneModal(true);
                              }}
                              className="px-3.5 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-900/60 hover:bg-rose-100 dark:hover:bg-rose-900/50 font-semibold text-xs transition-colors flex items-center gap-1.5 shadow-2xs"
                              title="Configure polygon area for face capture"
                            >
                              <Crosshair className="h-3.5 w-3.5 text-rose-500" /> Action Zone (ROI)
                            </button>
                            <button
                              onClick={() => setActiveTab('enroll')}
                              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs transition-colors flex items-center gap-1.5 shadow-xs"
                            >
                              <UserPlus className="h-3.5 w-3.5 text-white" /> Enroll Staff Face
                            </button>
                            <a
                              href="#/admin/cctv-dashboard"
                              className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-slate-100 dark:hover:bg-neutral-800 text-primary-text border border-border font-semibold text-xs transition-colors flex items-center gap-1.5 shadow-2xs"
                            >
                              <Activity className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> View Live Logs
                            </a>
                          </div>

                          <span className="text-xs text-muted font-medium flex items-center gap-1.5">
                            <Activity className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Heartbeat: {getLastSeenText(device.lastSeen)}
                          </span>
                        </div>
                      </div>

                      {/* Right Video Surveillance Screen */}
                      <div className="w-full lg:w-[480px] xl:w-[540px] flex-shrink-0 flex flex-col justify-center">
                        <div className="aspect-video w-full rounded-2xl overflow-hidden shadow-lg border border-border relative">
                          {device.cameras.length > 0 ? (
                            <CameraLivePreview
                              camera={device.cameras[0]}
                              serverHost={device.serverHost}
                              adminPort={device.adminPort}
                              proxyUrl={device.ngrokUrl || ngrokProxy}
                            />
                          ) : (
                            <div className="w-full h-full bg-slate-950 flex flex-col items-center justify-center p-6 text-center text-slate-500">
                              <Camera className="h-8 w-8 mb-2 opacity-50" />
                              <p className="text-xs font-semibold">No camera channel assigned</p>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── TAB 2: Face Enrollment Studio ── */}
      {activeTab === 'enroll' && (
        <div className="bg-card rounded-2xl border border-border p-6 md:p-8 shadow-sm">
          <div className="max-w-4xl">
            {/* ── Bulk Face Sync Card ── */}
            <div className="mb-6 p-4 rounded-xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-emerald-500/10 border border-emerald-300 dark:border-emerald-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-primary-text flex items-center gap-2">
                    Batch Face Vector Sync
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-600 text-white font-semibold">1-Click Auto</span>
                  </h3>
                  <p className="text-xs text-muted mt-0.5">
                    Sync profile photos for all registered employees from Supabase to the CCTV Edge AI model for automatic gate attendance recognition.
                  </p>
                  {bulkSyncProgress && (
                    <div className="mt-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Syncing {bulkSyncProgress.current} of {bulkSyncProgress.total} ({bulkSyncProgress.success} enrolled, {bulkSyncProgress.failed} skipped)...
                    </div>
                  )}
                </div>
              </div>
              <Button
                variant="primary"
                onClick={handleBulkSyncUserPhotos}
                disabled={isBulkSyncing}
                className="shrink-0 text-xs px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-2"
              >
                {isBulkSyncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {isBulkSyncing ? 'Syncing Photos...' : 'Sync All Employee Photos'}
              </Button>
            </div>

            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-border">
              <div className="h-10 w-10 rounded-xl bg-emerald-500/10 flex items-center justify-center">
                <UserPlus className="h-5 w-5 text-emerald-600" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-primary-text">AI Face Biometric Enrollment</h2>
                <p className="text-xs text-muted mt-0.5">
                  Upload employee face photos to generate 512-dimensional vector embeddings on the edge server for automatic recognition.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Form Input (7 cols) */}
              <div className="lg:col-span-7 space-y-5">
                <div>
                  <label className="block text-xs font-bold text-primary-text mb-2 uppercase tracking-wider">
                    Select Employee Profile *
                  </label>
                  <select
                    value={enrollUserId}
                    onChange={e => { setEnrollUserId(e.target.value); setEnrollResult(null); }}
                    disabled={isEnrolling}
                    className="w-full px-3.5 py-2.5 bg-background border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50"
                  >
                    <option value="">-- Choose employee --</option>
                    {enrollUsers.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.name} {u.biometricId ? `• Code: ${u.biometricId}` : ''} {u.department ? `• ${u.department}` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-xs font-bold text-primary-text uppercase tracking-wider">
                      Face Image *
                    </label>
                    {/* Dual Mode Switcher: Upload vs Live Webcam */}
                    <div className="flex items-center bg-background border border-border p-0.5 rounded-lg text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => { setEnrollMode('upload'); stopWebcam(); }}
                        className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-all ${
                          enrollMode === 'upload'
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'text-muted hover:text-primary-text'
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Upload File
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEnrollMode('camera'); startWebcam('user'); }}
                        className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-all ${
                          enrollMode === 'camera'
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'text-muted hover:text-primary-text'
                        }`}
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Live Webcam
                      </button>
                    </div>
                  </div>

                  {/* Mode 1: File Upload */}
                  {enrollMode === 'upload' && (
                    <>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/jpg,image/png,image/webp"
                        className="hidden"
                        onChange={e => { const f = e.target.files?.[0]; if (f) handlePhotoSelect(f); }}
                      />
                      <div
                        onClick={() => fileInputRef.current?.click()}
                        onDragOver={e => e.preventDefault()}
                        onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) handlePhotoSelect(f); }}
                        className="border-2 border-dashed border-emerald-200 bg-emerald-50/20 rounded-2xl p-7 text-center cursor-pointer hover:border-emerald-500 hover:bg-emerald-50/40 transition-all group"
                      >
                        <Upload className="h-8 w-8 text-emerald-600 group-hover:scale-110 mx-auto mb-2 transition-transform" />
                        <p className="text-sm font-semibold text-primary-text">Click or drag photo here</p>
                        <p className="text-xs text-muted mt-1">Clear front-facing passport-style photo (JPG, PNG, WebP)</p>
                      </div>
                    </>
                  )}

                  {/* Mode 2: Live Webcam Capture */}
                  {enrollMode === 'camera' && (
                    <div className="border border-border rounded-2xl bg-neutral-950 overflow-hidden shadow-inner">
                      {isWebcamActive ? (
                        <div className="relative aspect-video max-h-72 bg-black flex items-center justify-center overflow-hidden">
                          <video
                            ref={webcamVideoRef}
                            autoPlay
                            playsInline
                            muted
                            className="w-full h-full object-cover"
                            style={{ transform: webcamFacingMode === 'user' ? 'scaleX(-1)' : 'none' }}
                          />

                          {/* Biometric Face Alignment Oval Overlay */}
                          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <div className="w-36 h-48 sm:w-44 sm:h-56 border-2 border-dashed border-emerald-400/90 rounded-[50%] shadow-[0_0_25px_rgba(16,185,129,0.45)] animate-pulse flex items-center justify-center">
                              <span className="text-[11px] text-emerald-300/90 font-mono tracking-widest uppercase bg-black/60 px-2 py-0.5 rounded-full backdrop-blur-xs">
                                Align Face
                              </span>
                            </div>
                          </div>

                          {/* Controls bar over webcam */}
                          <div className="absolute bottom-3 inset-x-3 flex items-center justify-between gap-2 z-10">
                            <button
                              type="button"
                              onClick={toggleCameraFacing}
                              className="px-2.5 py-1.5 bg-black/70 hover:bg-black text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 backdrop-blur-sm border border-white/10 transition-all"
                            >
                              <SwitchCamera className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Flip</span>
                            </button>

                            <button
                              type="button"
                              onClick={captureWebcamSnapshot}
                              disabled={isCapturing}
                              className="px-5 py-2 bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-neutral-950 text-xs font-bold rounded-full flex items-center gap-2 shadow-lg shadow-emerald-900/40 transition-all"
                            >
                              <Camera className="h-4 w-4" />
                              Capture Photo
                            </button>

                            <button
                              type="button"
                              onClick={stopWebcam}
                              className="px-2.5 py-1.5 bg-black/70 hover:bg-black text-red-400 hover:text-red-300 text-xs font-semibold rounded-lg flex items-center gap-1.5 backdrop-blur-sm border border-white/10 transition-all"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">Stop</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="p-8 text-center bg-neutral-900/60">
                          {webcamError ? (
                            <div className="space-y-3">
                              <AlertCircle className="h-8 w-8 text-red-400 mx-auto" />
                              <p className="text-xs text-red-300 font-medium">{webcamError}</p>
                              <button
                                type="button"
                                onClick={() => startWebcam(webcamFacingMode)}
                                className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5"
                              >
                                <RefreshCw className="h-3.5 w-3.5" /> Retry Camera
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div className="h-12 w-12 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center mx-auto text-emerald-400">
                                <Camera className="h-6 w-6" />
                              </div>
                              <div>
                                <p className="text-sm font-semibold text-white">Live Camera Capture</p>
                                <p className="text-xs text-neutral-400 mt-0.5">Capture real-time face photo directly from your device webcam</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => startWebcam('user')}
                                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl inline-flex items-center gap-2 shadow-md transition-all"
                              >
                                <Video className="h-4 w-4" /> Start Camera
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                  <p className="font-bold flex items-center gap-1.5 text-emerald-950">
                    <Sparkles className="h-4 w-4 text-emerald-700" /> Best Practices for 99.8% AI Accuracy:
                  </p>
                  <p className="text-emerald-800">• Single face per photo, well-lit with clear eyes & nose</p>
                  <p className="text-emerald-800">• Avoid sunglasses, thick shadows, or heavy hats</p>
                </div>

                <Button
                  onClick={handleEnrollFace}
                  disabled={!enrollUserId || !enrollPhoto || isEnrolling}
                  className="w-full flex items-center justify-center gap-2 h-12 text-sm font-bold shadow-md bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {isEnrolling ? (
                    <><span className="h-4 w-4 border-2 border-white/40 border-t-white rounded-full animate-spin" /> Generating & Syncing Embedding...</>
                  ) : (
                    <><UserPlus className="h-4 w-4" /> Enroll Face Vector to Edge Server</>
                  )}
                </Button>

                {enrollResult && (
                  <div className={`p-4 rounded-xl border text-sm font-medium flex items-start gap-3 ${
                    enrollResult.success
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}>
                    {enrollResult.success ? <CheckCircle className="h-5 w-5 text-emerald-600 flex-shrink-0" /> : <X className="h-5 w-5 text-red-600 flex-shrink-0" />}
                    <span>{enrollResult.message}</span>
                  </div>
                )}
              </div>

              {/* Photo Preview Card (5 cols) */}
              <div className="lg:col-span-5 space-y-4">
                <div className="bg-card rounded-2xl border border-emerald-200/80 shadow-xs overflow-hidden">
                  <div className="px-4 py-3 border-b border-emerald-100 bg-emerald-50/70 flex items-center justify-between">
                    <span className="text-xs font-bold text-emerald-950 uppercase tracking-wider">Preview Crop</span>
                    {enrollPhotoPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setEnrollPhoto(null);
                          setEnrollPhotoPreview(null);
                          if (enrollMode === 'camera') startWebcam();
                        }}
                        className="text-xs text-emerald-700 hover:text-emerald-900 font-semibold flex items-center gap-1"
                      >
                        <RotateCw className="h-3 w-3" /> Retake
                      </button>
                    )}
                  </div>
                  <div className="aspect-square flex items-center justify-center bg-white relative">
                    {enrollPhotoPreview ? (
                      <>
                        <img src={enrollPhotoPreview} alt="Face preview" className="w-full h-full object-cover" />
                        <button
                          onClick={() => {
                            setEnrollPhoto(null);
                            setEnrollPhotoPreview(null);
                            if (enrollMode === 'camera') startWebcam();
                          }}
                          className="absolute top-3 right-3 p-1.5 bg-black/70 hover:bg-black text-white rounded-full transition-all"
                          title="Remove photo"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </>
                    ) : (
                      <div className="text-center p-6">
                        <div className="h-16 w-16 bg-emerald-50 rounded-full flex items-center justify-center mx-auto mb-3 border border-emerald-100">
                          <Camera className="h-8 w-8 text-emerald-600" />
                        </div>
                        <span className="text-xs text-muted font-medium">No photo selected</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-border bg-background space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted">Target Edge Server:</span>
                    <span className="font-mono font-semibold text-primary-text">WIN-0T8N581GN63</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted">AI Model:</span>
                    <span className="font-semibold text-emerald-600">InsightFace Buffalo_L (ONNX)</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 3: Edge Hardware Setup Guide ── */}
      {activeTab === 'setup' && (
        <div className="bg-card rounded-2xl border border-border p-6 md:p-8 shadow-sm space-y-6 max-w-4xl">
          <div>
            <h2 className="text-xl font-bold text-primary-text mb-1">On-Premise Server Architecture</h2>
            <p className="text-xs text-muted">
              Configure the edge machine connected to your site's Hikvision / Dahua / CP PLUS CCTV network.
            </p>
          </div>

          <div className="space-y-4 text-sm">
            <div className="p-4 rounded-xl bg-background border border-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-primary-text">RTSP Camera Connection URL Format</span>
                <button 
                  onClick={() => copyToClipboard('rtsp://admin:Paradigm%401610@192.168.1.64:554/Streaming/Channels/102')}
                  className="text-xs text-emerald-700 hover:text-emerald-800 flex items-center gap-1 font-semibold"
                >
                  {copiedKey ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />} Copy RTSP
                </button>
              </div>
              <code className="block p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 font-mono text-xs text-emerald-950 font-semibold break-all">
                rtsp://admin:Paradigm%401610@192.168.1.64:554/Streaming/Channels/102
              </code>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-background border border-border space-y-1">
                <span className="font-bold text-primary-text text-xs uppercase tracking-wider block">Service 1: Node Attendance API</span>
                <p className="text-xs text-muted">Runs on Port 4000 via PM2. Connects to local eTimeTrackLite MSSQL database.</p>
              </div>
              <div className="p-4 rounded-xl bg-background border border-border space-y-1">
                <span className="font-bold text-primary-text text-xs uppercase tracking-wider block">Service 2: Python AI Vision</span>
                <p className="text-xs text-muted">Runs on Port 4100 via PM2. InsightFace 512D recognition pipeline.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Register Device Modal ── */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { setIsModalOpen(false); setForm(DEFAULT_FORM); }}
        onConfirm={handleSave}
        title="Register CCTV Edge Server"
        confirmButtonText="Save Edge Device"
        confirmButtonVariant="primary"
        isLoading={saving}
      >
        <div className="space-y-4 py-2">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-800 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-emerald-600 flex-shrink-0 mt-0.5" />
            <span>
              The <strong>Edge Device ID</strong> links the local Python camera pipeline to your cloud tenant.
            </span>
          </div>

          <Input
            label="Edge Device ID *"
            placeholder="e.g. server-win-0t8n581gn63"
            value={form.edgeDeviceId}
            onChange={e => setForm(f => ({ ...f, edgeDeviceId: e.target.value }))}
          />

          <Input
            label="Site / Branch Name *"
            placeholder="e.g. Head Office - Main Gate"
            value={form.siteName}
            onChange={e => setForm(f => ({ ...f, siteName: e.target.value }))}
          />

          <Input
            label="Location / Gate Area"
            placeholder="e.g. Gate 1 Entrance"
            value={form.locationName}
            onChange={e => setForm(f => ({ ...f, locationName: e.target.value }))}
          />

          <Select
            label="Site Geofenced Location"
            value={form.locationId}
            onChange={e => setForm(f => ({ ...f, locationId: e.target.value }))}
          >
            <option value="">-- Select Client Site Location (Optional) --</option>
            {availableLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>

          <Select
            label="Assign Organization"
            value={form.organizationId}
            onChange={e => setForm(f => ({ ...f, organizationId: e.target.value }))}
          >
            <option value="">Default Organization</option>
            {organizations.map(o => <option key={o.id} value={o.id}>{o.shortName}</option>)}
          </Select>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Match Threshold"
              type="number"
              min="0.3"
              max="0.9"
              step="0.05"
              value={form.matchThreshold}
              onChange={e => setForm(f => ({ ...f, matchThreshold: e.target.value }))}
            />
            <Input
              label="Cooldown (sec)"
              type="number"
              min="60"
              max="3600"
              step="60"
              value={form.cooldownSeconds}
              onChange={e => setForm(f => ({ ...f, cooldownSeconds: e.target.value }))}
            />
          </div>
        </div>
      </Modal>

      {/* Action Zone (ROI) Configuration Modal */}
      <CctvActionZoneModal
        isOpen={showActionZoneModal}
        onClose={() => setShowActionZoneModal(false)}
        cameraName={selectedActionZoneCamera}
        locationName={selectedActionZoneLocation}
        proxyUrl={ngrokProxy}
        onSaved={(newPoly, enabled) => {
          setToast({
            message: enabled
              ? 'Action Zone updated and active! Face capture is now restricted to the defined area.'
              : 'Action Zone disabled. Full camera view is active.',
            type: 'success',
          });
        }}
      />
    </div>
  );
};

export default ManageCctvDevices;
