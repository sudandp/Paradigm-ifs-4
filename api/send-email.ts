import type { VercelRequest, VercelResponse } from '@vercel/node';
import * as nodemailer from 'nodemailer';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { format, startOfDay } from 'date-fns';
import { getSmtpForReportType, incrementSmtpCounter, resetStaleSmtpCounters } from './_lib/smtpPool.js';

const IST_OFFSET = 5.5 * 60 * 60 * 1000;

function getISTDateString(date: any = new Date()): string {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return format(new Date(), 'yyyy-MM-dd');
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
  } catch {
    return format(new Date(), 'yyyy-MM-dd');
  }
}

function formatTimeIST(date: any, fallback = 'N/A'): string {
  if (!date) return fallback;
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return fallback;
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(d).replace(/\u202f/g, ' ');
  } catch {
    return fallback;
  }
}

function formatTime24IST(date: any, fallback = '00:00'): string {
  if (!date) return fallback;
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return fallback;
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return fallback;
  }
}

function safeFormat(date: any, formatStr: string, fallback = '—') {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return fallback;
    return format(d, formatStr);
  } catch {
    return fallback;
  }
}

function evaluateConditionalsInternal(str: string, data: Record<string, string>) {
  return str.replace(/\{(\w+)\s*([><!=]=?)\s*([0-9.]+)\s*\?\s*["']([^"']+)["']\s*:\s*["']([^"']+)["']\}/ig, (_m, key, op, val2Str, t, f) => {
    const cleanKey = key.toLowerCase().replace(/[_-]/g, '');
    const dataKey = Object.keys(data).find(k => k.toLowerCase().replace(/[_-]/g, '') === cleanKey);
    const v1 = parseFloat(dataKey ? data[dataKey] : '0');
    const v2 = parseFloat(val2Str);
    let ok = false;
    if(op==='>')ok=v1>v2; else if(op==='<')ok=v1<v2; else if(op==='>=')ok=v1>=v2; else if(op==='<=')ok=v1<=v2; else if(op==='==')ok=v1==v2; else if(op==='!=')ok=v1!=v2;
    return ok ? t : f;
  });
}

function calculateDailyTravelKm(events: any[]): number {
  if (!events || events.length === 0) return 0;
  
  // Group events by session (separated by punch-in)
  const sessions: any[][] = [];
  let curSession: any[] = [];
  
  // Sort events chronologically
  const sortedEvents = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  
  sortedEvents.forEach(e => {
    if (e.type === 'punch-in') {
      if (curSession.length > 0) {
        sessions.push(curSession);
      }
      curSession = [e];
    } else {
      curSession.push(e);
    }
  });
  if (curSession.length > 0) {
    sessions.push(curSession);
  }
  
  let totalDailyKm = 0;
  
  sessions.forEach(sess => {
    // 1. Calculate device distance (Max - Min in session)
    const deviceValues = sess.map(e => Number(e.travel_distance || 0)).filter(d => d > 0);
    let deviceDist = 0;
    if (deviceValues.length > 0) {
      const maxVal = Math.max(...deviceValues);
      const firstVal = Number(sess[0]?.travel_distance || 0);
      deviceDist = firstVal > 0 ? (maxVal - firstVal) : maxVal;
    }
    
    // 2. Calculate haversine distance
    let haversineDist = 0;
    for (let i = 0; i < sess.length - 1; i++) {
      const current = sess[i];
      const next = sess[i + 1];
      if (current.latitude && current.longitude && next.latitude && next.longitude) {
        const toRad = (d: number) => (d * Math.PI) / 180;
        const R = 6371;
        const dLat = toRad(Number(next.latitude) - Number(current.latitude));
        const dLon = toRad(Number(next.longitude) - Number(current.longitude));
        const a = Math.sin(dLat / 2) ** 2 +
          Math.cos(toRad(Number(current.latitude))) * Math.cos(toRad(Number(next.latitude))) * Math.sin(dLon / 2) ** 2;
        haversineDist += R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      }
    }
    
    // 3. Robust combination
    if (deviceDist > 0) {
      // If device says they traveled more than 100km but haversine is under 30km,
      // it's almost certainly a GPS coordinate background jump error on the device.
      if (deviceDist > 100 && haversineDist < 30) {
        totalDailyKm += haversineDist;
      } else {
        // Use device distance if it's larger (winding path), otherwise use haversine (stale device distance)
        totalDailyKm += Math.max(deviceDist, haversineDist);
      }
    } else {
      totalDailyKm += haversineDist;
    }
  });
  
  return Number(totalDailyKm.toFixed(2));
}


// Inlined Report Generators to avoid import crashes
const reportGenerators = {
  attendance_daily: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    const todayStr = (filters?.dateRange?.start && filters?.dateRange?.end && filters?.dateRange?.start === filters?.dateRange?.end) 
      ? filters.dateRange.start 
      : getISTDateString(nowIST);
    
    // Accurate IST Day Boundaries in UTC
    const startOfTodayUTC = new Date(`${todayStr}T00:00:00+05:30`);
    const endOfTodayUTC = new Date(`${todayStr}T23:59:59.999+05:30`);
    const [settingsRes, usersRes, eventsRes, leavesRes] = await Promise.all([
      supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle(),
      supabase.from('users').select('id, name, biometric_id, society_id, society_name, location_id, is_blocked, status, role_id, role:roles(display_name)').neq('role_id', 'unverified'),
      supabase.from('attendance_events')
        .select('user_id, type, timestamp')
        .gte('timestamp', startOfTodayUTC.toISOString())
        .lte('timestamp', endOfTodayUTC.toISOString())
        .order('timestamp', { ascending: true }),
      supabase.from('leave_requests').select('user_id').eq('status', 'approved').lte('start_date', todayStr).gte('end_date', todayStr)
    ]);
    const configStartTime = settingsRes.data?.attendance_settings?.office?.fixedOfficeHours?.checkInTime || '09:30';
    let filteredUsers = (usersRes.data || []).filter((u: any) => {
      const roleName = (Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '';
      return roleName.toLowerCase() !== 'management';
    });

    // 1. Employee Status filter (all, active, inactive)
    if (filters?.filterEmployeeStatus === 'active') {
      filteredUsers = filteredUsers.filter((u: any) => !u.is_blocked && u.status !== 'left' && u.status !== 'blocked');
    } else if (filters?.filterEmployeeStatus === 'inactive') {
      filteredUsers = filteredUsers.filter((u: any) => u.is_blocked || u.status === 'left' || u.status === 'blocked');
    } else if (!filters?.filterEmployeeStatus) {
      // Default to active employees unless explicitly requested
      filteredUsers = filteredUsers.filter((u: any) => !u.is_blocked && u.status !== 'left');
    }

    // 2. Specific user or role filter
    let targetUsers = filteredUsers;
    if (filters?.user?.id) {
      targetUsers = filteredUsers.filter((u: any) => u.id === filters.user.id);
    } else if (filters?.role) {
      targetUsers = filteredUsers.filter((u: any) => {
        const roleName = (Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '';
        return roleName.toLowerCase() === filters.role.toLowerCase();
      });
    }

    // 3. Employee Filter Options (eTimeTrackLite)
    if (filters?.filterEmployeeEnabled) {
      if (filters.filterEmployeeCode) {
        const codeQ = String(filters.filterEmployeeCode).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const bio = String(u.biometric_id || u.id || '').trim().toLowerCase();
          return filters.filterEmployeeExact ? bio === codeQ : bio.includes(codeQ);
        });
      }
      if (filters.filterEmployeeName) {
        const nameQ = String(filters.filterEmployeeName).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => (u.name || '').toLowerCase().includes(nameQ));
      }
      if (filters.filterEmployeeCategory && filters.filterEmployeeCategory !== 'All') {
        const catQ = String(filters.filterEmployeeCategory).toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const roleStr = ((Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || u.role || '').toLowerCase();
          const staffCat = (u.staff_category || '').toLowerCase();
          if (staffCat) return staffCat === catQ;
          if (catQ === 'office') {
            return roleStr.includes('admin') || roleStr.includes('hr') || roleStr.includes('manager') || roleStr.includes('office') || roleStr.includes('account') || roleStr.includes('billing');
          }
          if (catQ === 'field') {
            return roleStr.includes('field') || roleStr.includes('area') || roleStr.includes('executive') || roleStr.includes('bdm');
          }
          if (catQ === 'site') {
            return roleStr.includes('site') || roleStr.includes('guard') || roleStr.includes('technician') || roleStr.includes('plumber') || roleStr.includes('electrician') || roleStr.includes('housekeeping') || roleStr.includes('security');
          }
          return true;
        });
      }
      if (filters.filterEmployeeDesignation && filters.filterEmployeeDesignation !== 'All') {
        const desigQ = String(filters.filterEmployeeDesignation).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const roleName = ((Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '').toLowerCase();
          return roleName === desigQ;
        });
      }
      if (filters.filterEmployeeLocation && filters.filterEmployeeLocation !== 'All') {
        const locQ = String(filters.filterEmployeeLocation).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const loc = (u.society_name || u.location_id || '').toLowerCase();
          return loc.includes(locQ);
        });
      }
    }

    // 4. Company Filter
    if (filters?.filterCompanyEnabled && Array.isArray(filters.filterCompanies) && filters.filterCompanies.length > 0) {
      const allowedComps = filters.filterCompanies.map((c: string) => c.trim().toLowerCase());
      targetUsers = targetUsers.filter((u: any) => {
        const comp = (u.society_name || u.organization_name || '').toLowerCase();
        return allowedComps.some((ac: string) => comp.includes(ac) || ac.includes(comp));
      });
    }

    // 5. Department / Site Filter
    if (filters?.filterDepartmentEnabled && Array.isArray(filters.filterDepartments) && filters.filterDepartments.length > 0) {
      const allowedDepts = filters.filterDepartments.map((d: string) => d.trim().toLowerCase());
      targetUsers = targetUsers.filter((u: any) => {
        const dept = (u.society_name || u.location_id || u.organization_name || '').toLowerCase();
        return allowedDepts.some((ad: string) => dept.includes(ad) || ad.includes(dept));
      });
    }

    const staffIds = new Set(targetUsers.map((u: any) => u.id));

    const todayEvents = (eventsRes.data || []).filter((e: any) => staffIds.has(e.user_id));
    const onLeaveUserIds = new Set((leavesRes.data || []).map((l: any) => l.user_id));
    const tenDaysAgoUTC = new Date(startOfTodayUTC.getTime() - (9 * 24 * 60 * 60 * 1000));
    const { data: recentEvents } = await supabase.from('attendance_events').select('user_id').gte('timestamp', tenDaysAgoUTC.toISOString());
    const recentlyActiveUserIds = new Set((recentEvents || []).map((e: any) => e.user_id));
    
    const presentUserIds = new Set<string>();
    const userFirstPunches: Record<string, string> = {};
    todayEvents.forEach((e: any) => {
      presentUserIds.add(e.user_id);
      if ((e.type === 'punch-in' || e.type === 'check_in') && !userFirstPunches[e.user_id]) userFirstPunches[e.user_id] = e.timestamp;
    });

    let tableHtml = `<table width="100%" style="border-collapse:collapse;font-family:sans-serif;font-size:12px;">
      <thead><tr style="background:#f8fafc;color:#64748b;font-size:10px;text-transform:uppercase;font-weight:700;">
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">#</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:left;">Employee Name</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:left;">Role / Dept</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Check In</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Check Out</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Break In</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Break Out</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">OT In</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">OT Out</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Work Hours</th>
        <th style="border:1px solid #e2e8f0;padding:10px 8px;text-align:center;">Status</th>
      </tr></thead><tbody>`;
    let lateCount = 0;
    targetUsers.forEach((user: any, i: number) => {
      let dept = (Array.isArray(user.role) ? user.role[0]?.display_name : user.role?.display_name) || 'Staff';
      dept = dept.replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
      let status = 'Present', color = '#16a34a', pin = '—', pout = '—', bin = '—', bout = '—', otin = '—', otout = '—', wh = '—';
      if (presentUserIds.has(user.id)) {
        const userEvents = todayEvents.filter((e: any) => e.user_id === user.id);
        const inTs = userFirstPunches[user.id];
        pin = formatTimeIST(inTs, '—');
        
        const inTime = formatTime24IST(inTs, '00:00');
        if (inTime > configStartTime) { status = 'Late'; color = '#d97706'; lateCount++; }
        
        const lastOut = userEvents.filter((e: any) => e.type === 'punch-out' || e.type === 'check_out').pop();
        if (lastOut) {
          pout = formatTimeIST(lastOut.timestamp, '—');
          const diff = new Date(lastOut.timestamp).getTime() - new Date(inTs).getTime();
          wh = !isNaN(diff) ? `${Math.floor(diff/3600000)}h ${Math.floor((diff%3600000)/60000)}m` : '—';
        }

        // Fetch Breaks
        const firstBIn = userEvents.find((e: any) => e.type === 'break-in' || e.type === 'break_in');
        const lastBOut = userEvents.filter((e: any) => e.type === 'break-out' || e.type === 'break_out').pop();
        if (firstBIn) bin = formatTimeIST(firstBIn.timestamp, '—');
        if (lastBOut) bout = formatTimeIST(lastBOut.timestamp, '—');

        // Fetch Site OT
        const firstOTIn = userEvents.find((e: any) => e.type === 'site-ot-in' || e.type === 'site_ot_in');
        const lastOTOut = userEvents.filter((e: any) => e.type === 'site-ot-out' || e.type === 'site_ot_out').pop();
        if (firstOTIn) otin = formatTimeIST(firstOTIn.timestamp, '—');
        if (lastOTOut) otout = formatTimeIST(lastOTOut.timestamp, '—');
      } else if (onLeaveUserIds.has(user.id)) { status = 'On Leave'; color = '#2563eb'; }
      else if (recentlyActiveUserIds.has(user.id)) { status = 'Absent'; color = '#dc2626'; }
      else { status = 'Inactive'; color = '#9ca3af'; }
      tableHtml += `<tr style="background:${i%2===0?'#fff':'#f9fafb'}">
        <td style="border:1px solid #eee;padding:8px">${i+1}</td>
        <td style="border:1px solid #eee;padding:8px;font-weight:500">${user.name}</td>
        <td style="border:1px solid #eee;padding:8px">${dept}</td>
        <td style="border:1px solid #eee;padding:8px">${pin}</td>
        <td style="border:1px solid #eee;padding:8px">${pout}</td>
        <td style="border:1px solid #eee;padding:8px">${bin}</td>
        <td style="border:1px solid #eee;padding:8px">${bout}</td>
        <td style="border:1px solid #eee;padding:8px">${otin}</td>
        <td style="border:1px solid #eee;padding:8px">${otout}</td>
        <td style="border:1px solid #eee;padding:8px">${wh}</td>
        <td style="border:1px solid #eee;padding:8px;color:${color};font-weight:600">${status}</td>
      </tr>`;
    });
    
    const totalPresent = presentUserIds.size;
    const onLeaveCount = Array.from(onLeaveUserIds).filter(id => staffIds.has(id)).length;
    const totalAbsent = Math.max(0, targetUsers.length - totalPresent - onLeaveCount);

    tableHtml += `</tbody></table>`;

    const parsedTargetDate = new Date(`${todayStr}T12:00:00+05:30`);
    return {
      date: safeFormat(parsedTargetDate, 'EEEE, MMMM do, yyyy'),
      reportDate: safeFormat(parsedTargetDate, 'dd MMM yyyy'),
      generatedTime: safeFormat(new Date(new Date().getTime() + IST_OFFSET), 'hh:mm a'),
      year: safeFormat(parsedTargetDate, 'yyyy'),
      totalEmployees: String(targetUsers.length),
      totalPresent: String(totalPresent),
      totalAbsent: String(totalAbsent),
      lateCount: String(lateCount),
      attendancePercentage: targetUsers.length > 0 ? Math.round((totalPresent/targetUsers.length)*100).toString() : '0',
      onLeaveCount: String(onLeaveCount),
      logo: (filters?.showCompanyLogo === false) ? '' : '<img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Logo" style="height: 40px; display: block;">',
      table: tableHtml
    };
  },
  attendance_site_daily: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    // Delegates to same pipeline as attendance_daily; site-specific entity/dept filters
    // are applied via filterCompanyEnabled/filterCompanies and filterDepartmentEnabled/filterDepartments
    // (passed in from the schedule config)
    return (reportGenerators as any).attendance_daily(supabase, nowIST, filters);
  },
  attendance_monthly: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    const targetDate = filters?.dateRange?.start ? new Date(filters.dateRange.start) : nowIST;
    const firstDayOfMonth = new Date(targetDate.getFullYear(), targetDate.getMonth(), 1);
    const lastDayOfMonth = new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 0);
    const monthStr = format(targetDate, 'MMMM yyyy');
    const daysInMonth = lastDayOfMonth.getDate();
    const today = new Date(nowIST.getTime());
    today.setUTCHours(0,0,0,0);

    const [settingsRes, usersRes, snapshotsRes, eventsRes, leavesRes, holidaysRes] = await Promise.all([
      supabase.from('settings').select('attendance_settings').eq('id', 'singleton').maybeSingle(),
      supabase.from('users').select('id, name, biometric_id, society_id, society_name, location_id, is_blocked, status, role_id, role:roles(display_name)').neq('role_id', 'unverified').order('name'),
      supabase.from('attendance_month_snapshots').select('*').eq('year', targetDate.getFullYear()).eq('month', targetDate.getMonth() + 1),
      supabase.from('attendance_events').select('user_id, type, timestamp').gte('timestamp', firstDayOfMonth.toISOString()).lte('timestamp', lastDayOfMonth.toISOString()).order('timestamp', { ascending: true }),
      supabase.from('leave_requests').select('user_id, start_date, end_date, leave_type, status, day_option').eq('status', 'approved').gte('end_date', getISTDateString(firstDayOfMonth)).lte('start_date', getISTDateString(lastDayOfMonth)),
      supabase.from('holidays').select('*').gte('date', getISTDateString(firstDayOfMonth)).lte('date', getISTDateString(lastDayOfMonth))
    ]);

    const attendanceSettings = settingsRes.data?.attendance_settings;
    const configStartTime = attendanceSettings?.office?.fixedOfficeHours?.checkInTime || '09:30';
    const users = (usersRes.data || []) as any[];
    const events = (eventsRes.data || []) as any[];
    const leaves = (leavesRes.data || []) as any[];
    const holidays = (holidaysRes.data || []) as any[];
    const snapshots = (snapshotsRes.data || []) as any[];

    let targetUsers = users;

    // 1. Employee Status filter (all, active, inactive)
    if (filters?.filterEmployeeStatus === 'active') {
      targetUsers = targetUsers.filter((u: any) => !u.is_blocked && u.status !== 'left' && u.status !== 'blocked');
    } else if (filters?.filterEmployeeStatus === 'inactive') {
      targetUsers = targetUsers.filter((u: any) => u.is_blocked || u.status === 'left' || u.status === 'blocked');
    } else if (!filters?.filterEmployeeStatus) {
      targetUsers = targetUsers.filter((u: any) => !u.is_blocked && u.status !== 'left');
    }

    // 2. Specific user or role filter
    if (filters?.user?.id) {
      targetUsers = targetUsers.filter(u => u.id === filters.user.id);
    } else if (filters?.role) {
      targetUsers = targetUsers.filter((u: any) => {
        const roleName = (Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '';
        return roleName.toLowerCase() === filters.role.toLowerCase();
      });
    }

    // 3. Employee Filter Options (eTimeTrackLite)
    if (filters?.filterEmployeeEnabled) {
      if (filters.filterEmployeeCode) {
        const codeQ = String(filters.filterEmployeeCode).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const bio = String(u.biometric_id || u.id || '').trim().toLowerCase();
          return filters.filterEmployeeExact ? bio === codeQ : bio.includes(codeQ);
        });
      }
      if (filters.filterEmployeeName) {
        const nameQ = String(filters.filterEmployeeName).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => (u.name || '').toLowerCase().includes(nameQ));
      }
      if (filters.filterEmployeeCategory && filters.filterEmployeeCategory !== 'All') {
        const catQ = String(filters.filterEmployeeCategory).toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const roleStr = ((Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || u.role || '').toLowerCase();
          const staffCat = (u.staff_category || '').toLowerCase();
          if (staffCat) return staffCat === catQ;
          if (catQ === 'office') {
            return roleStr.includes('admin') || roleStr.includes('hr') || roleStr.includes('manager') || roleStr.includes('office') || roleStr.includes('account') || roleStr.includes('billing');
          }
          if (catQ === 'field') {
            return roleStr.includes('field') || roleStr.includes('area') || roleStr.includes('executive') || roleStr.includes('bdm');
          }
          if (catQ === 'site') {
            return roleStr.includes('site') || roleStr.includes('guard') || roleStr.includes('technician') || roleStr.includes('plumber') || roleStr.includes('electrician') || roleStr.includes('housekeeping') || roleStr.includes('security');
          }
          return true;
        });
      }
      if (filters.filterEmployeeDesignation && filters.filterEmployeeDesignation !== 'All') {
        const desigQ = String(filters.filterEmployeeDesignation).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const roleName = ((Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '').toLowerCase();
          return roleName === desigQ;
        });
      }
      if (filters.filterEmployeeLocation && filters.filterEmployeeLocation !== 'All') {
        const locQ = String(filters.filterEmployeeLocation).trim().toLowerCase();
        targetUsers = targetUsers.filter((u: any) => {
          const loc = (u.society_name || u.location_id || '').toLowerCase();
          return loc.includes(locQ);
        });
      }
    }

    // 4. Company Filter
    if (filters?.filterCompanyEnabled && Array.isArray(filters.filterCompanies) && filters.filterCompanies.length > 0) {
      const allowedComps = filters.filterCompanies.map((c: string) => c.trim().toLowerCase());
      targetUsers = targetUsers.filter((u: any) => {
        const comp = (u.society_name || u.organization_name || '').toLowerCase();
        return allowedComps.some((ac: string) => comp.includes(ac) || ac.includes(comp));
      });
    }

    // 5. Department / Site Filter
    if (filters?.filterDepartmentEnabled && Array.isArray(filters.filterDepartments) && filters.filterDepartments.length > 0) {
      const allowedDepts = filters.filterDepartments.map((d: string) => d.trim().toLowerCase());
      targetUsers = targetUsers.filter((u: any) => {
        const dept = (u.society_name || u.location_id || u.organization_name || '').toLowerCase();
        return allowedDepts.some((ad: string) => dept.includes(ad) || ad.includes(dept));
      });
    }

    let totalPresentCount = 0;
    let totalAbsentCount = 0;
    let totalLateCount = 0;

    let tableHtml = `<style>
.report-grid { width: 100%; border-collapse: collapse; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 8px; border: 1px solid #e2e8f0; }
.report-grid th { border: 1px solid #e2e8f0; padding: 6px 3px; font-weight: 700; background-color: #f8fafc; color: #1e293b; }
.report-grid td { border: 1px solid #e2e8f0; padding: 4px 2px; text-align: center; color: #334155; }
.report-grid td.emp-name { text-align: left; font-weight: 600; min-width: 120px; padding: 6px 6px; color: #0f172a; }
.report-grid td.p { color: #166534; font-weight: bold; background-color: #f0fdf4; }
.report-grid td.a { color: #991b1b; background-color: #fef2f2; }
.report-grid td.wo { color: #4b5563; background-color: #f9fafb; }
.report-grid td.h { color: #854d0e; background-color: #fffbeb; font-weight: bold; }
.report-grid td.hd { color: #92400e; background-color: #fffbeb; font-weight: bold; }
.report-grid td.ot { color: #075985; background-color: #f0f9ff; font-weight: bold; }
.report-grid td.co { color: #9d174d; background-color: #fdf2f8; font-weight: bold; }
.report-grid td.el { color: #5b21b6; background-color: #f5f3ff; font-weight: bold; }
.report-grid td.sl { color: #9f1239; background-color: #fff1f2; font-weight: bold; }
.report-grid td.tot { font-weight: 800; background-color: #ecfdf5; color: #065f46; border-left: 2px solid #10b981; }
.report-grid tr.even { background-color: #ffffff; }
.report-grid tr.odd { background-color: #f8fafc; }
</style>
<table class="report-grid">
    <thead>
      <tr style="background: #f8fafc; color: #1e293b; border-bottom: 2px solid #e2e8f0;">
        <th style="border: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; min-width: 140px; font-weight: 700;">Employee Name</th>`;
    
    for (let d = 1; d <= daysInMonth; d++) {
      tableHtml += `<th style="border: 1px solid #e2e8f0; padding: 4px 2px; text-align: center; width: 22px; font-size: 9px; font-weight: 600;">${d}</th>`;
    }
    tableHtml += `
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #f0fdf4; color: #166534; width: 25px; font-weight: 700;">P</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #fffbeb; color: #92400e; width: 35px; font-weight: 700;">0.5P</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #f0f9ff; color: #075985; width: 25px; font-weight: 700;">OT</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #fdf2f8; color: #9d174d; width: 25px; font-weight: 700;">C/O</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #f5f3ff; color: #5b21b6; width: 25px; font-weight: 700;">E/L</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #fff1f2; color: #9f1239; width: 25px; font-weight: 700;">S/L</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #fef2f2; color: #991b1b; width: 25px; font-weight: 700;">A</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #f9fafb; color: #4b5563; width: 30px; font-weight: 700;">W/O</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #fffbeb; color: #854d0e; width: 25px; font-weight: 700;">H</th>
          <th style="border: 1px solid #e2e8f0; padding: 4px; text-align: center; background: #ecfdf5; color: #065f46; width: 35px; font-weight: 800; border-left: 2px solid #10b981;">Pay</th>
        </tr>
    </thead>
    <tbody>`;

    targetUsers.forEach((user, idx) => {
      tableHtml += `<tr class="${idx % 2 === 0 ? 'even' : 'odd'}">
        <td class="emp-name">${user.name}</td>`;
      
      const countOT = 0;
      let countP = 0, countHalfP = 0, countCO = 0, countEL = 0, countSL = 0, countA = 0, countWO = 0, countH = 0, userPaidLeave = 0;
      let daysPresentInWeek = 0;

      const userSnapshot = snapshots.find(s => s.employee_id === user.id);

      for (let d = 1; d <= daysInMonth; d++) {
        const currentDate = new Date(firstDayOfMonth.getFullYear(), firstDayOfMonth.getMonth(), d);
        const dateStr = getISTDateString(currentDate);
        const isFuture = currentDate > today;
        const isSunday = currentDate.getDay() === 0;
        const isMonday = currentDate.getDay() === 1;
        if (isMonday) daysPresentInWeek = 0;

        if (isFuture) {
          tableHtml += `<td style="border: 1px solid #e2e8f0; padding: 2px; text-align: center; color: #ccc; font-size: 8px;">—</td>`;
          continue;
        }

        let status = '', color = '#64748b', cellBg = 'transparent';

        const snapshotDay = userSnapshot?.daily_data?.find((item: any) => 
          item.date === d || 
          String(item.date) === String(d) || 
          item.date === dateStr || 
          String(item.date).padStart(2, '0') === String(d).padStart(2, '0')
        );

        if (snapshotDay && snapshotDay.status && snapshotDay.status !== 'A') {
          status = snapshotDay.status;
          if (status === 'P') { countP++; totalPresentCount++; }
          else if (status === '0.5P' || status === '1/2P') { countHalfP++; totalPresentCount += 0.5; status = '0.5P'; }
          else if (status === 'H') countH++;
          else if (status === 'W/O' || status === 'WO') countWO++;
          else if (status.includes('SL')) { countSL += status.includes('0.5') ? 0.5 : 1; userPaidLeave += status.includes('0.5') ? 0.5 : 1; }
          else if (status.includes('EL') || status.includes('E/L')) { countEL += status.includes('0.5') ? 0.5 : 1; userPaidLeave += status.includes('0.5') ? 0.5 : 1; }
          else if (status.includes('CO') || status.includes('C/O')) { countCO += status.includes('0.5') ? 0.5 : 1; userPaidLeave += status.includes('0.5') ? 0.5 : 1; }
          else if (status.includes('L')) { userPaidLeave += status.includes('0.5') ? 0.5 : 1; }
        } else {
          const dayEvents = events.filter(e => e.user_id === user.id && getISTDateString(e.timestamp) === dateStr);
          const dayLeave = leaves.find(l => l.user_id === user.id && dateStr >= l.start_date && dateStr <= l.end_date);
          const isPublicHoliday = holidays.find(h => h.date === dateStr);
          
          const punchIn = dayEvents.find(e => e.type === 'punch-in' || e.type === 'check_in');
          const punchOut = dayEvents.filter(e => e.type === 'punch-out' || e.type === 'check_out').pop();

          if (punchIn || punchOut) {
            const durationHours = (punchIn && punchOut) ? (new Date(punchOut.timestamp).getTime() - new Date(punchIn.timestamp).getTime()) / 3600000 : 0;
            const punchInTime = punchIn ? formatTime24IST(punchIn.timestamp, '—') : '—';
            if (punchInTime !== '—' && punchInTime > configStartTime) totalLateCount++;
            if (durationHours >= 5 || (!punchOut && punchIn)) {
              status = 'P'; color = '#16a34a'; cellBg = '#f0fdf4'; countP++; totalPresentCount++;
            } else if (durationHours > 1) {
              status = '0.5P'; color = '#d97706'; cellBg = '#fffbeb'; countHalfP++; totalPresentCount += 0.5;
            } else {
              status = 'P'; color = '#16a34a'; cellBg = '#f0fdf4'; countP++; totalPresentCount++;
            }
          } else if (dayLeave) {
            const isHalfDay = dayLeave.day_option === 'half';
            const leaveType = dayLeave.leave_type?.toLowerCase() || '';
            if (leaveType === 'loss of pay' || leaveType === 'lop') {
              status = isHalfDay ? '0.5A' : 'A'; color = '#dc2626'; cellBg = '#fef2f2'; countA += isHalfDay ? 0.5 : 1; totalAbsentCount += isHalfDay ? 0.5 : 1;
            } else {
              if (leaveType.includes('sick')) { status = isHalfDay ? '0.5SL' : 'S/L'; countSL += isHalfDay ? 0.5 : 1; cellBg = '#fff1f2'; }
              else if (leaveType.includes('earned') || leaveType.includes('annual')) { status = isHalfDay ? '0.5EL' : 'E/L'; countEL += isHalfDay ? 0.5 : 1; cellBg = '#f5f3ff'; }
              else if (leaveType.includes('comp') || leaveType.includes('c/o')) { status = isHalfDay ? '0.5CO' : 'C/O'; countCO += isHalfDay ? 0.5 : 1; cellBg = '#fdf2f8'; }
              else { status = isHalfDay ? '0.5L' : 'L'; cellBg = '#eff6ff'; }
              color = '#2563eb'; userPaidLeave += isHalfDay ? 0.5 : 1;
            }
          } else if (isPublicHoliday) {
            status = 'H'; color = '#854d0e'; cellBg = '#fef3c7'; countH++;
          } else if (isSunday) {
            if (daysPresentInWeek >= 3) {
              status = 'W/O'; color = '#64748b'; cellBg = '#f1f5f9'; countWO++;
            } else {
              status = 'A'; color = '#dc2626'; cellBg = '#fef2f2'; countA++; totalAbsentCount++;
            }
          } else {
            status = 'A'; color = '#dc2626'; cellBg = '#fef2f2'; countA++; totalAbsentCount++;
          }

          if (['P', '0.5P', 'L', 'EL', 'SL', 'CO', 'C/O', 'H'].some(s => status.includes(s))) daysPresentInWeek++;
        }
        let cellClass = "";
        if (status === 'P') cellClass = 'class="p"';
        else if (status === 'A') cellClass = 'class="a"';
        else if (status === 'W/O' || status === 'WO') cellClass = 'class="wo"';
        else if (status === 'H') cellClass = 'class="h"';
        else if (status.includes('0.5')) cellClass = 'class="hd"';
        else if (status.includes('SL')) cellClass = 'class="sl"';
        else if (status.includes('EL')) cellClass = 'class="el"';
        else if (status.includes('CO') || status.includes('C/O')) cellClass = 'class="co"';
        else if (status === '—') cellClass = '';
        else cellClass = `style="color: ${color}; background: ${cellBg}; font-weight: 700;"`;

        tableHtml += `<td ${cellClass}>${status || '—'}</td>`;
      }

      const payableDays = countP + (countHalfP * 0.5) + countWO + countH + userPaidLeave;
      tableHtml += `<td class="p">${countP}</td><td class="hd">${countHalfP}</td><td class="ot">${countOT}</td><td class="co">${countCO}</td><td class="el">${countEL}</td><td class="sl">${countSL}</td><td class="a">${countA}</td><td class="wo">${countWO}</td><td class="h">${countH}</td><td class="tot">${payableDays}</td></tr>`;
    });
    tableHtml += `</tbody></table>`;
    
    // Add Legend
    tableHtml += `<div style="margin-top: 20px; padding: 15px; background: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; font-family: sans-serif;">
      <table style="width: 100%; border-collapse: collapse; text-align: center;">
        <tr>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #166534; font-weight: bold;">P:</span> PRESENT</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #991b1b; font-weight: bold;">A:</span> ABSENT</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #991b1b; font-weight: bold;">LOP:</span> LOSS OF PAY</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #92400e; font-weight: bold;">0.5P:</span> HALF DAY</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #155e75; font-weight: bold;">W/H:</span> WFH</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #0c4a6e; font-weight: bold;">W/P:</span> WEEK OFF WORK</td>
        </tr>
        <tr>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #475569; font-weight: bold;">W/O:</span> WEEKLY OFF</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #b45309; font-weight: bold;">H:</span> HOLIDAY</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #0369a1; font-weight: bold;">OT(P):</span> OT / EXTRAP</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #6d28d9; font-weight: bold;">S/L:</span> SICK LEAVE</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #4338ca; font-weight: bold;">E/L:</span> EARNED LEAVE</td>
          <td style="padding: 5px; font-size: 10px; color: #64748b;"><span style="color: #be185d; font-weight: bold;">C/O:</span> COMP OFF</td>
        </tr>
      </table>
      <div style="text-align: center; margin-top: 15px; font-size: 10px; color: #94a3b8; font-weight: bold; text-transform: uppercase;">Paradigm Services - Monthly Status Report</div>
    </div>`;

    const totalPossible = targetUsers.length * daysInMonth;
    const attendancePercentage = totalPossible > 0 ? Math.round((totalPresentCount / totalPossible) * 100) : 0;
    
    // Add billing cycle text for top right text
    const billingCycle = `01 ${safeFormat(targetDate, 'MMM yyyy')} - ${daysInMonth} ${safeFormat(targetDate, 'MMM yyyy')}`;

    return { 
      date: monthStr, 
      reportDate: safeFormat(nowIST, 'dd MMM yyyy'),
      generatedTime: safeFormat(nowIST, 'hh:mm a'),
      year: safeFormat(nowIST, 'yyyy'),
      totalEmployees: String(targetUsers.length), 
      activeStaff: String(targetUsers.length),
      totalStaff: String(targetUsers.length),
      table: tableHtml,
      attendancePercentage: String(attendancePercentage),
      totalAbsent: String(Math.round(totalAbsentCount)),
      lateCount: String(totalLateCount),
      logo: '<img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Logo" style="height: 40px; display: block;">',
      totalPresent: String(Math.round(totalPresentCount)),
      generatedBy: filters?.triggeredBy || 'Manual Request',
      billingCycle: billingCycle
    };
  },
  document_expiry: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    return { date: format(nowIST, 'yyyy-MM-dd'), items: '0' };
  },
  crm_bd_daily: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    const todayStr = filters?.dateRange?.start || filters?.reportDate || getISTDateString(nowIST || new Date());
    const startOfTodayUTC = new Date(`${todayStr}T00:00:00+05:30`);
    const endOfTodayUTC = new Date(`${todayStr}T23:59:59.999+05:30`);
    const sevenDaysAgoUTC = new Date(startOfTodayUTC.getTime() - 7 * 24 * 3600000);

    const { data: usersRes } = await supabase.from('users').select('id, name, role_id, role:roles(display_name)').eq('is_blocked', false);
    const bdUsers = (usersRes || []).filter((u: any) => {
      const roleName = (Array.isArray(u.role) ? u.role[0]?.display_name : u.role?.display_name) || '';
      const roleId = (u.role_id || '').toLowerCase();
      const rName = roleName.toLowerCase();
      return rName === 'business developer' || rName === 'business_developer' || rName === 'bd' || roleId === 'business_developer' || roleId === 'bd';
    });

    if (bdUsers.length === 0) {
      const defaultDate = safeFormat(new Date(`${todayStr}T12:00:00+05:30`), 'EEEE, MMMM do, yyyy');
      return [{
        date: defaultDate,
        bd_name: 'All BDs',
        bdName: 'All BDs',
        report_date: defaultDate,
        reportDate: defaultDate,
        attendance_status: 'No Active BDs',
        attendanceStatus: 'No Active BDs',
        check_in_time: 'N/A',
        checkInTime: 'N/A',
        check_out_time: 'N/A',
        checkOutTime: 'N/A',
        working_hours: '0h 0m',
        workingHours: '0h 0m',
        kms_travelled: '0.00',
        kmsTravelled: '0.00',
        prospect_calls: '0',
        prospectCalls: '0',
        followup_calls: '0',
        followupCalls: '0',
        new_leads_count: '0',
        newLeadsCount: '0',
        sites_count: '0',
        sitesCount: '0',
        sites_visited: '<div style="padding:14px;text-align:center;color:#94a3b8;font-style:italic;">No active Business Developers found.</div>',
        sitesVisited: '<div style="padding:14px;text-align:center;color:#94a3b8;font-style:italic;">No active Business Developers found.</div>',
        new_leads_table: '<div style="padding:16px;text-align:center;color:#64748b;">No active Business Developers found.</div>',
        newLeadsTable: '<div style="padding:16px;text-align:center;color:#64748b;">No active Business Developers found.</div>',
        metrics_table: '<div style="padding:16px;text-align:center;color:#64748b;">No activity metrics available.</div>',
        metricsTable: '<div style="padding:16px;text-align:center;color:#64748b;">No activity metrics available.</div>',
        pipeline_snapshot: '<div style="padding:16px;text-align:center;color:#64748b;">No pipeline data available.</div>',
        pipelineSnapshot: '<div style="padding:16px;text-align:center;color:#64748b;">No pipeline data available.</div>'
      }];
    }

    // Fetch all data in one parallel batch
    const [eventsRes, leadsRes, callsRes, allLeadsRes, sevenDayFollowupsRes, sevenDayEventsRes] = await Promise.all([
      supabase.from('attendance_events').select('user_id, type, timestamp, latitude, longitude, location_name, travel_distance').gte('timestamp', startOfTodayUTC.toISOString()).lte('timestamp', endOfTodayUTC.toISOString()).order('timestamp', { ascending: true }),
      supabase.from('crm_leads').select('id, created_by, assigned_to, client_name, association_name, contact_person, status, source, city, created_at, stage_updated_at, updated_at, lost_reason').gte('created_at', startOfTodayUTC.toISOString()).lte('created_at', endOfTodayUTC.toISOString()),
      supabase.from('crm_followups').select('created_by, type, outcome, lead_id, created_at, next_followup_date').gte('created_at', startOfTodayUTC.toISOString()).lte('created_at', endOfTodayUTC.toISOString()),
      supabase.from('crm_leads').select('id, created_by, assigned_to, client_name, association_name, contact_person, status, source, city, created_at, stage_updated_at, updated_at, lost_reason'),
      supabase.from('crm_followups').select('created_by, type, outcome, lead_id, created_at, next_followup_date').gte('created_at', sevenDaysAgoUTC.toISOString()),
      supabase.from('attendance_events').select('user_id, type, timestamp').gte('timestamp', sevenDaysAgoUTC.toISOString()).eq('type', 'punch-in')
    ]);

    const events = eventsRes.data || [];
    const leads = leadsRes.data || [];
    const calls = callsRes.data || [];
    const allLeads = allLeadsRes.data || [];
    const sevenDayFollowups = sevenDayFollowupsRes.data || [];
    const sevenDayEvents = sevenDayEventsRes.data || [];

    const leadNextFollowupMap = new Map<string, string>();
    sevenDayFollowups.forEach((f: any) => {
      if (f.lead_id && f.next_followup_date) {
        const cur = leadNextFollowupMap.get(f.lead_id);
        if (!cur || new Date(f.next_followup_date) > new Date(cur)) {
          leadNextFollowupMap.set(f.lead_id, f.next_followup_date);
        }
      }
    });

    // Helpers
    const leadName = (l: any) => l.client_name || l.association_name || 'Lead';
    const daysSince = (dateStr: string | null | undefined): number => {
      if (!dateStr) return 999;
      return (nowIST.getTime() - new Date(dateStr).getTime()) / 86400000;
    };
    const stageOrder: Record<string, number> = { 'Negotiation': 1, 'Proposal Sent': 2, 'Survey Completed': 3, 'Site Visit Planned': 4, 'Contacted': 5, 'New Lead': 6, 'Onboarding Started': 1 };
    const stageColor: Record<string, string> = { 'Negotiation': '#f97316', 'Proposal Sent': '#ec4899', 'Survey Completed': '#06b6d4', 'Site Visit Planned': '#f59e0b', 'Contacted': '#8b5cf6', 'New Lead': '#3b82f6', 'Won': '#10b981', 'Lost': '#ef4444', 'Onboarding Started': '#006b3f' };

    const reports: any[] = [];

    for (const bd of bdUsers) {
      // ── Attendance & Time ─────────────────────────────────────────────────
      const bdEvents = [...events.filter((e: any) => e.user_id === bd.id)].sort((a: any, b: any) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
      const isPresent = bdEvents.length > 0;
      const attendance_status = isPresent ? 'Present' : 'Absent';
      const status_bg = isPresent ? '#f0fdf4' : '#fef2f2';
      const status_border = isPresent ? '#bbf7d0' : '#fecaca';
      const status_color = isPresent ? '#059669' : '#dc2626';

      const firstPunchIn = bdEvents.find((e: any) => e.type === 'punch-in' || e.type === 'site-in' || e.type === 'site-ot-in' || e.type === 'check_in');
      const lastPunchOut = [...bdEvents].reverse().find((e: any) => e.type === 'punch-out' || e.type === 'site-out' || e.type === 'site-ot-out' || e.type === 'check_out');
      let check_in_time = 'N/A';
      let check_out_time = 'N/A';
      if (firstPunchIn) check_in_time = formatTimeIST(firstPunchIn.timestamp);
      if (lastPunchOut && lastPunchOut !== firstPunchIn) {
        check_out_time = formatTimeIST(lastPunchOut.timestamp);
      } else if (firstPunchIn) {
        check_out_time = 'Pending';
      }

      let working_hours = '0h 0m';
      if (firstPunchIn && lastPunchOut && lastPunchOut !== firstPunchIn) {
        const totalMs = new Date(lastPunchOut.timestamp).getTime() - new Date(firstPunchIn.timestamp).getTime();
        if (totalMs > 0) {
          let breakMs = 0; let lastBreakInTs: number | null = null;
          bdEvents.forEach((e: any) => {
            if (e.type === 'break-in') { lastBreakInTs = new Date(e.timestamp).getTime(); }
            else if (e.type === 'break-out' && lastBreakInTs !== null) { breakMs += new Date(e.timestamp).getTime() - lastBreakInTs; lastBreakInTs = null; }
          });
          const netMs = Math.max(0, totalMs - breakMs);
          working_hours = `${Math.floor(netMs / 3600000)}h ${Math.floor((netMs % 3600000) / 60000)}m`;
        }
      } else if (firstPunchIn) {
        const elapsedMs = Math.max(0, new Date().getTime() - new Date(firstPunchIn.timestamp).getTime());
        working_hours = `${Math.floor(elapsedMs / 3600000)}h ${Math.floor((elapsedMs % 3600000) / 60000)}m`;
      }
      const rawKm = calculateDailyTravelKm(bdEvents);
      const kms_travelled = rawKm > 0 ? `${rawKm.toFixed(2)} km` : '0.00 km';

      // ── Today's CRM Activity ─────────────────────────────────────────────
      const newLeadsToday = leads.filter((l: any) => l.created_by === bd.id || l.assigned_to === bd.id);
      const newLeadsIds = new Set(newLeadsToday.map((l: any) => l.id));
      const isCallType = (t: string) => ['call', 'phone call', 'outbound call'].includes((t || '').toLowerCase());
      const isSiteVisitType = (t: string) => ['site visit', 'sitevisit', 'site-visit'].includes((t || '').toLowerCase());

      // ── All-time BD leads ─────────────────────────────────────────────────
      const allBDLeads = allLeads.filter((l: any) => l.assigned_to === bd.id || l.created_by === bd.id);
      const allBDLeadIds = new Set(allBDLeads.map((l: any) => l.id));

      // Fix: match calls by lead ownership (lead_id in BD's lead set) as a fallback when
      // created_by doesn't match bd.id — handles auto-created or imported followup records.
      const bdCalls = calls.filter((c: any) =>
        c.created_by === bd.id || allBDLeadIds.has(c.lead_id)
      );
      const prospect_calls = bdCalls.filter((c: any) => isCallType(c.type) && newLeadsIds.has(c.lead_id)).length;
      const followup_calls = bdCalls.filter((c: any) => !newLeadsIds.has(c.lead_id) && !isSiteVisitType(c.type)).length;
      const new_leads_count = newLeadsToday.length;
      const siteVisitsFromCRM = bdCalls.filter((c: any) => isSiteVisitType(c.type)).length;
      const siteVisitsFromAttendance = bdEvents.filter((e: any) => e.type === 'site-in').length;
      const sites_count = Math.max(siteVisitsFromCRM, siteVisitsFromAttendance);

      const siteVisitsList = bdEvents.filter((e: any) => e.type === 'site-in');
      let sites_visited = '';
      if (siteVisitsList.length > 0) {
        sites_visited = `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;width:75px;">Time</th><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Site / Location Visited</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;width:70px;">Distance</th></tr></thead><tbody>` +
          siteVisitsList.map((sv: any, i: number) => {
            const timeStr = formatTimeIST(sv.timestamp);
            const locStr = sv.location_name || 'Site Location';
            const distStr = sv.travel_distance ? `${Number(sv.travel_distance).toFixed(1)} km` : '-';
            return `<tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};"><td class="td-cell" style="padding:10px 14px;color:#0284c7;font-weight:700;border-top:1px solid #f1f5f9;white-space:nowrap;">${timeStr}</td><td class="td-cell" style="padding:10px 14px;color:#1e293b;font-weight:500;border-top:1px solid #f1f5f9;word-break:break-word;">${locStr}</td><td class="td-cell" style="padding:10px 14px;text-align:center;color:#64748b;border-top:1px solid #f1f5f9;white-space:nowrap;">${distStr}</td></tr>`;
          }).join('') +
          `</tbody></table>`;
      } else {
        sites_visited = `<div style="padding:14px;text-align:center;color:#94a3b8;font-style:italic;">No physical site visits logged today.</div>`;
      }

      // ── SECTION 1: Follow-up Completion Rate ─────────────────────────────
      const todayFollowupsDone = calls.filter((c: any) => c.created_by === bd.id).length;
      const todayScheduled = sevenDayFollowups.filter((f: any) => {
        if (!f.next_followup_date) return false;
        const fDateStr = new Date(f.next_followup_date).toISOString().substring(0, 10);
        return fDateStr === todayStr && allBDLeads.some((l: any) => l.id === f.lead_id);
      }).length;
      const completionRate = todayScheduled > 0 ? Math.min(100, Math.round((todayFollowupsDone / todayScheduled) * 100)) : (todayFollowupsDone > 0 ? 100 : 0);
      const rateColor = completionRate >= 80 ? '#10b981' : completionRate >= 50 ? '#f59e0b' : '#ef4444';
      const rateLabel = completionRate >= 80 ? '✅ On Track' : completionRate >= 50 ? '⚠️ Moderate' : '🔴 Needs Attention';
      const followup_completion_block = `<div style="margin-bottom:20px;padding:20px;background:#f8fafc;border-radius:12px;border:1px solid #e2e8f0;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;"><div style="font-size:13px;font-weight:700;color:#1e293b;text-transform:uppercase;letter-spacing:0.5px;">📋 Follow-up Completion</div><div style="font-size:11px;font-weight:600;color:${rateColor};background:${rateColor}15;padding:4px 10px;border-radius:20px;">${rateLabel}</div></div><div style="display:flex;align-items:center;gap:16px;"><div style="font-size:36px;font-weight:800;color:${rateColor};">${completionRate}%</div><div><div style="font-size:12px;color:#64748b;margin-bottom:2px;">Done today: <strong style="color:#1e293b;">${todayFollowupsDone}</strong></div><div style="font-size:12px;color:#64748b;">Scheduled: <strong style="color:#1e293b;">${todayScheduled}</strong></div></div></div><div style="margin-top:12px;background:#e2e8f0;border-radius:100px;height:8px;overflow:hidden;"><div style="width:${completionRate}%;background:${rateColor};height:8px;border-radius:100px;"></div></div></div>`;

      // ── SECTION 2: Overdue/Stale Leads Alert ─────────────────────────────
      const overdueLeads = allBDLeads.filter((l: any) => {
        if (['Won', 'Lost'].includes(l.status)) return false;
        const lastActivity = l.stage_updated_at || l.updated_at || l.created_at;
        const daysStale = daysSince(lastActivity);
        const hasOverdueFollowup = l.next_followup_date && new Date(l.next_followup_date) < nowIST;
        return daysStale >= 7 || hasOverdueFollowup;
      }).sort((a: any, b: any) => daysSince(b.stage_updated_at || b.updated_at || b.created_at) - daysSince(a.stage_updated_at || a.updated_at || a.created_at));
      let overdue_leads_block = '';
      if (overdueLeads.length === 0) {
        overdue_leads_block = `<div style="padding:16px;text-align:center;color:#10b981;font-weight:600;background:#f0fdf4;border-radius:12px;border:1px solid #bbf7d0;">✅ No stale leads — all active leads have recent activity!</div>`;
      } else {
        const criticalCount = overdueLeads.filter((l: any) => daysSince(l.stage_updated_at || l.updated_at || l.created_at) >= 14).length;
        const alertColor = criticalCount > 0 ? '#ef4444' : '#f59e0b';
        const alertBg = criticalCount > 0 ? '#fef2f2' : '#fffbeb';
        overdue_leads_block = `<div style="background:${alertBg};border:1px solid ${alertColor}30;border-left:4px solid ${alertColor};border-radius:8px;padding:12px 16px;margin-bottom:12px;"><div style="font-size:12px;font-weight:700;color:${alertColor};">${criticalCount > 0 ? '🔴' : '🟡'} ${overdueLeads.length} lead(s) need attention${criticalCount > 0 ? ` — ${criticalCount} critical (14+ days)` : ''}</div></div><table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Lead</th><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Stage</th><th style="padding:8px 12px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Days Stale</th><th style="padding:8px 12px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Next Action</th></tr></thead><tbody>` +
          overdueLeads.slice(0, 8).map((l: any, i: number) => {
            const days = Math.floor(daysSince(l.stage_updated_at || l.updated_at || l.created_at));
            const daysColor = days >= 14 ? '#ef4444' : days >= 7 ? '#f59e0b' : '#64748b';
            const sc = stageColor[l.status] || '#64748b';
            const nextAction = l.next_followup_date ? format(new Date(l.next_followup_date), 'dd MMM') : 'Not set';
            const overdueNote = l.next_followup_date && new Date(l.next_followup_date) < nowIST ? ' ⚠️' : '';
            return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f9fafb'};border-top:1px solid #f1f5f9;"><td style="padding:10px 12px;font-weight:600;color:#1e293b;">${leadName(l)}</td><td style="padding:10px 12px;"><span style="background:${sc}20;color:${sc};padding:2px 8px;border-radius:12px;font-size:10px;font-weight:600;">${l.status}</span></td><td style="padding:10px 12px;text-align:center;font-weight:700;color:${daysColor};">${days}d</td><td style="padding:10px 12px;text-align:center;font-size:11px;color:#64748b;">${nextAction}${overdueNote}</td></tr>`;
          }).join('') + `</tbody></table>`;
      }

      // ── SECTION 3: Top 5 Closest-to-Close ────────────────────────────────
      const activeLeads = allBDLeads.filter((l: any) => !['Won', 'Lost'].includes(l.status)).sort((a: any, b: any) => (stageOrder[a.status] || 9) - (stageOrder[b.status] || 9)).slice(0, 5);
      const top_leads_block = activeLeads.length === 0
        ? `<div style="padding:16px;text-align:center;color:#64748b;font-style:italic;">No active leads in pipeline.</div>`
        : `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">#</th><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Lead</th><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Stage</th><th style="padding:8px 12px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">City</th><th style="padding:8px 12px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Next Followup</th></tr></thead><tbody>` +
          activeLeads.map((l: any, i: number) => {
            const sc = stageColor[l.status] || '#64748b';
            const nf = l.next_followup_date ? format(new Date(l.next_followup_date), 'dd MMM') : '—';
            return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f9fafb'};border-top:1px solid #f1f5f9;"><td style="padding:10px 12px;font-weight:700;color:#94a3b8;">${i + 1}</td><td style="padding:10px 12px;font-weight:600;color:#1e293b;">${leadName(l)}</td><td style="padding:10px 12px;"><span style="background:${sc}20;color:${sc};padding:2px 8px;border-radius:12px;font-size:10px;font-weight:600;">${l.status}</span></td><td style="padding:10px 12px;color:#64748b;">${l.city || '—'}</td><td style="padding:10px 12px;text-align:center;font-size:11px;color:#64748b;">${nf}</td></tr>`;
          }).join('') + `</tbody></table>`;

      // ── SECTION 4: Won/Lost This Week ─────────────────────────────────────
      const wonThisWeek = allBDLeads.filter((l: any) => l.status === 'Won' && daysSince(l.stage_updated_at || l.updated_at) <= 7);
      const lostThisWeek = allBDLeads.filter((l: any) => l.status === 'Lost' && daysSince(l.stage_updated_at || l.updated_at) <= 7);
      const totalDecided = wonThisWeek.length + lostThisWeek.length;
      const winRate = totalDecided > 0 ? Math.round((wonThisWeek.length / totalDecided) * 100) : 0;
      const won_lost_block = `<div style="display:table;width:100%;border-collapse:separate;border-spacing:12px;"><div style="display:table-cell;width:50%;vertical-align:top;"><div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:16px;text-align:center;"><div style="font-size:28px;font-weight:800;color:#10b981;">${wonThisWeek.length}</div><div style="font-size:11px;font-weight:600;color:#166534;text-transform:uppercase;letter-spacing:0.5px;">🏆 Won This Week</div>${wonThisWeek.slice(0, 3).map((l: any) => `<div style="font-size:11px;color:#064e3b;margin-top:4px;">• ${leadName(l)}</div>`).join('')}</div></div><div style="display:table-cell;width:50%;vertical-align:top;"><div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px;text-align:center;"><div style="font-size:28px;font-weight:800;color:#ef4444;">${lostThisWeek.length}</div><div style="font-size:11px;font-weight:600;color:#991b1b;text-transform:uppercase;letter-spacing:0.5px;">❌ Lost This Week</div>${lostThisWeek.slice(0, 3).map((l: any) => `<div style="font-size:11px;color:#7f1d1d;margin-top:4px;">• ${leadName(l)}${l.lost_reason ? ` (${l.lost_reason})` : ''}</div>`).join('')}</div></div></div>${totalDecided > 0 ? `<div style="margin-top:8px;text-align:center;font-size:12px;color:#64748b;">Win Rate this week: <strong style="color:${winRate >= 50 ? '#10b981' : '#ef4444'};">${winRate}%</strong></div>` : '<div style="margin-top:8px;text-align:center;font-size:12px;color:#94a3b8;font-style:italic;">No Won/Lost decisions this week.</div>'}`;

      // ── SECTION 5: Lead Source Breakdown ─────────────────────────────────
      const sourceCounts: Record<string, number> = {};
      allBDLeads.forEach((l: any) => { const src = l.source || 'Unknown'; sourceCounts[src] = (sourceCounts[src] || 0) + 1; });
      const sourceEntries = Object.entries(sourceCounts).sort(([, a], [, b]) => b - a);
      const maxSourceCount = sourceEntries.length > 0 ? sourceEntries[0][1] : 1;
      const sourceColors = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#f97316'];
      const lead_source_block = sourceEntries.length === 0
        ? `<div style="padding:16px;text-align:center;color:#64748b;font-style:italic;">No lead source data available.</div>`
        : sourceEntries.map(([src, count], i) => {
          const pct = Math.round((count / maxSourceCount) * 100);
          const clr = sourceColors[i % sourceColors.length];
          return `<div style="margin-bottom:10px;"><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;"><span style="font-weight:500;color:#1e293b;">${src}</span><span style="font-weight:700;color:${clr};">${count} lead${count !== 1 ? 's' : ''}</span></div><div style="background:#e2e8f0;border-radius:100px;height:8px;overflow:hidden;"><div style="width:${pct}%;background:${clr};height:8px;border-radius:100px;"></div></div></div>`;
        }).join('');

      // ── SECTION 6: Today vs 7-Day Average ────────────────────────────────
      const dailyMetrics = Array.from({ length: 7 }, (_, i) => {
        const dayStr = new Date(startOfTodayUTC.getTime() - i * 86400000).toISOString().substring(0, 10);
        const dayFu = sevenDayFollowups.filter((f: any) => f.created_by === bd.id && f.created_at?.startsWith(dayStr));
        return { calls: dayFu.filter((f: any) => isCallType(f.type)).length, sites: dayFu.filter((f: any) => isSiteVisitType(f.type)).length };
      });
      const avgCalls = dailyMetrics.slice(1).reduce((a, d) => a + d.calls, 0) / 6 || 0;
      const avgSites = dailyMetrics.slice(1).reduce((a, d) => a + d.sites, 0) / 6 || 0;
      const todayTotalCalls = prospect_calls + followup_calls;
      const callsDelta = todayTotalCalls - avgCalls;
      const sitesDelta = sites_count - avgSites;
      const deltaStyle = (v: number) => v >= 0 ? 'color:#10b981;' : 'color:#ef4444;';
      const deltaSign = (v: number) => v >= 0 ? `+${v.toFixed(1)}` : v.toFixed(1);
      const seven_day_avg_block = `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th style="padding:10px 14px;text-align:left;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Metric</th><th style="padding:10px 14px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Today</th><th style="padding:10px 14px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">6-Day Avg</th><th style="padding:10px 14px;text-align:center;color:#6b7280;font-size:10px;font-weight:700;text-transform:uppercase;">Δ Trend</th></tr></thead><tbody><tr><td style="padding:10px 14px;font-weight:500;color:#1e293b;border-top:1px solid #f1f5f9;">📞 Total Calls</td><td style="padding:10px 14px;text-align:center;font-weight:700;border-top:1px solid #f1f5f9;">${todayTotalCalls}</td><td style="padding:10px 14px;text-align:center;color:#64748b;border-top:1px solid #f1f5f9;">${avgCalls.toFixed(1)}</td><td style="padding:10px 14px;text-align:center;font-weight:700;border-top:1px solid #f1f5f9;${deltaStyle(callsDelta)}">${deltaSign(callsDelta)}</td></tr><tr style="background:#f9fafb;"><td style="padding:10px 14px;font-weight:500;color:#1e293b;border-top:1px solid #f1f5f9;">🏗️ Site Visits</td><td style="padding:10px 14px;text-align:center;font-weight:700;border-top:1px solid #f1f5f9;">${sites_count}</td><td style="padding:10px 14px;text-align:center;color:#64748b;border-top:1px solid #f1f5f9;">${avgSites.toFixed(1)}</td><td style="padding:10px 14px;text-align:center;font-weight:700;border-top:1px solid #f1f5f9;${deltaStyle(sitesDelta)}">${deltaSign(sitesDelta)}</td></tr><tr><td style="padding:10px 14px;font-weight:500;color:#1e293b;border-top:1px solid #f1f5f9;">📋 New Leads</td><td style="padding:10px 14px;text-align:center;font-weight:700;border-top:1px solid #f1f5f9;">${new_leads_count}</td><td style="padding:10px 14px;text-align:center;color:#64748b;border-top:1px solid #f1f5f9;">—</td><td style="padding:10px 14px;text-align:center;color:#94a3b8;border-top:1px solid #f1f5f9;">—</td></tr></tbody></table>`;

      // ── SECTION 7: Proposal→Negotiation Conversion Funnel ────────────────
      const inProposal = allBDLeads.filter((l: any) => l.status === 'Proposal Sent').length;
      const inNegotiation = allBDLeads.filter((l: any) => l.status === 'Negotiation').length;
      const inWon = allBDLeads.filter((l: any) => l.status === 'Won').length;
      const totalSent = inProposal + inNegotiation + inWon;
      const propToNegRate = totalSent > 0 ? Math.round(((inNegotiation + inWon) / totalSent) * 100) : 0;
      const negToWonRate = (inNegotiation + inWon) > 0 ? Math.round((inWon / (inNegotiation + inWon)) * 100) : 0;
      const conversion_funnel_block = `<div style="display:flex;gap:0;align-items:stretch;font-size:12px;"><div style="flex:1;background:#ede9fe;border-radius:8px 0 0 8px;padding:14px;text-align:center;"><div style="font-size:22px;font-weight:800;color:#7c3aed;">${totalSent}</div><div style="font-size:10px;font-weight:600;color:#6d28d9;text-transform:uppercase;">Proposal Sent</div></div><div style="width:28px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#f3f0ff;font-size:14px;color:#7c3aed;font-weight:700;">→<span style="font-size:9px;color:#8b5cf6;">${propToNegRate}%</span></div><div style="flex:1;background:#fff7ed;padding:14px;text-align:center;"><div style="font-size:22px;font-weight:800;color:#f97316;">${inNegotiation + inWon}</div><div style="font-size:10px;font-weight:600;color:#ea580c;text-transform:uppercase;">Negotiation</div></div><div style="width:28px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#fef3e2;font-size:14px;color:#f97316;font-weight:700;">→<span style="font-size:9px;color:#f97316;">${negToWonRate}%</span></div><div style="flex:1;background:#f0fdf4;border-radius:0 8px 8px 0;padding:14px;text-align:center;"><div style="font-size:22px;font-weight:800;color:#10b981;">${inWon}</div><div style="font-size:10px;font-weight:600;color:#059669;text-transform:uppercase;">Won</div></div></div>`;

      // ── SECTION 8: Call Outcomes Breakdown ───────────────────────────────
      const outcomeCounts: Record<string, number> = {};
      calls.filter((c: any) => c.created_by === bd.id && isCallType(c.type)).forEach((c: any) => { const o = c.outcome || 'Not Recorded'; outcomeCounts[o] = (outcomeCounts[o] || 0) + 1; });
      const outcomeColors: Record<string, string> = { 'Interested': '#10b981', 'Not Interested': '#ef4444', 'Callback': '#f59e0b', 'Callback Requested': '#f59e0b', 'No Answer': '#94a3b8', 'Not Recorded': '#cbd5e1' };
      const call_outcomes_block = Object.keys(outcomeCounts).length === 0
        ? `<div style="padding:16px;text-align:center;color:#64748b;font-style:italic;">No calls logged today.</div>`
        : `<div style="display:flex;flex-wrap:wrap;gap:8px;padding:8px 0;">` +
          Object.entries(outcomeCounts).map(([outcome, count]) => {
            const clr = outcomeColors[outcome] || '#64748b';
            return `<div style="display:inline-flex;align-items:center;gap:6px;background:${clr}15;border:1px solid ${clr}40;border-radius:20px;padding:6px 14px;"><div style="width:8px;height:8px;border-radius:50%;background:${clr};"></div><span style="font-size:12px;font-weight:600;color:${clr};">${outcome}</span><span style="font-size:12px;font-weight:800;color:#1e293b;">${count}</span></div>`;
          }).join('') + `</div>`;

      // ── SECTION 9: Geography / City Coverage ─────────────────────────────
      const uniqueCities = [...new Set(allBDLeads.map((l: any) => l.city).filter(Boolean))] as string[];
      const todaySiteInCount = bdEvents.filter((e: any) => e.type === 'site-in').length;
      const geography_block = `<div style="margin-bottom:12px;font-size:12px;color:#64748b;">🏗️ <strong style="color:#1e293b;">${todaySiteInCount} site visit${todaySiteInCount !== 1 ? 's' : ''}</strong> today &nbsp;|&nbsp; 🗺️ Active in <strong style="color:#1e293b;">${uniqueCities.length} city/cities</strong></div><div style="display:flex;flex-wrap:wrap;gap:6px;">${uniqueCities.slice(0, 10).map(city => `<span style="background:#e0f2fe;color:#0369a1;padding:4px 10px;border-radius:20px;font-size:11px;font-weight:600;">${city}</span>`).join('')}${uniqueCities.length > 10 ? `<span style="background:#f1f5f9;color:#64748b;padding:4px 10px;border-radius:20px;font-size:11px;">+${uniqueCities.length - 10} more</span>` : ''}</div>`;

      // ── SECTION 10: Motivational Streak Strip ────────────────────────────
      let streak = 0;
      for (let i = 0; i < 7; i++) {
        const dayStr = new Date(startOfTodayUTC.getTime() - i * 86400000).toISOString().substring(0, 10);
        if (sevenDayEvents.some((e: any) => e.user_id === bd.id && e.timestamp?.startsWith(dayStr))) streak++;
        else break;
      }
      const streakBadge = streak >= 7 ? '🏆 7-Day Attendance Streak!' : streak >= 5 ? '🔥 On Fire! 5+ Days!' : streak >= 3 ? '⭐ Building Momentum!' : streak >= 1 ? '💪 Keep Going!' : "📅 Let's Start Strong!";
      const streakBg = streak >= 5 ? 'linear-gradient(135deg,#f59e0b,#d97706)' : streak >= 3 ? 'linear-gradient(135deg,#3b82f6,#2563eb)' : 'linear-gradient(135deg,#64748b,#475569)';
      const streak_block = `<div style="background:${streakBg};border-radius:12px;padding:16px 20px;color:white;display:flex;justify-content:space-between;align-items:center;"><div><div style="font-size:16px;font-weight:800;">${streakBadge}</div><div style="font-size:12px;opacity:0.85;margin-top:2px;">${streak} consecutive day${streak !== 1 ? 's' : ''} present</div></div><div style="font-size:36px;font-weight:800;opacity:0.9;">${streak}</div></div>`;

      // ── Section 3: New Leads Table ──────────────────────────────────────
      let new_leads_table = `<div style="padding:16px;text-align:center;color:#94a3b8;font-style:italic;">No new leads added today.</div>`;
      if (newLeadsToday.length > 0) {
        new_leads_table = `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Company / Client</th><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Contact Person</th><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">City</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Status</th></tr></thead><tbody>` +
          newLeadsToday.map((lead: any, i: number) => {
            const sc = stageColor[lead.status] || '#64748b';
            const name = leadName(lead);
            return `<tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};"><td class="td-cell" style="padding:12px 14px;color:#1e293b;font-weight:600;border-top:1px solid #f1f5f9;word-break:break-word;">${name}</td><td class="td-cell" style="padding:12px 14px;color:#475569;border-top:1px solid #f1f5f9;">${lead.contact_person || '-'}</td><td class="td-cell" style="padding:12px 14px;color:#64748b;border-top:1px solid #f1f5f9;">${lead.city || '-'}</td><td class="td-cell" style="padding:12px 14px;text-align:center;border-top:1px solid #f1f5f9;"><span class="badge-cell" style="background:${sc}20;color:${sc};padding:3px 10px;border-radius:12px;font-size:10px;font-weight:700;">${lead.status}</span></td></tr>`;
          }).join('') + `</tbody></table>`;
      }

      // ── Section 4: Activity Metrics — Target vs Actual ───────────────────
      const targets = [
        { metric: 'Outbound Calls (New Prospects)', target: 15, actual: prospect_calls, unit: '' },
        { metric: 'Follow-up Calls / Interactions', target: 15, actual: followup_calls, unit: '' },
        { metric: 'Site Visits Conducted', target: 2, actual: sites_count, unit: '' },
        { metric: 'New Leads Added', target: 2, actual: new_leads_count, unit: '' },
        { metric: 'KMs Travelled', target: 20, actual: rawKm, unit: 'km' }
      ];

      const metrics_table = `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Metric</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Daily Target</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Actual</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Achievement</th></tr></thead><tbody>` +
        targets.map((row, i) => {
          const pct = Math.min(200, Math.round((row.actual / row.target) * 100));
          let badgeBg = '#f1f5f9';
          let badgeColor = '#64748b';
          let badgeLabel = `${pct}% Pending`;
          if (pct >= 100) {
            badgeBg = '#f0fdf4';
            badgeColor = '#059669';
            badgeLabel = `100% Met`;
          } else if (pct > 0) {
            badgeBg = '#fef3c7';
            badgeColor = '#d97706';
            badgeLabel = `${pct}% In Progress`;
          }
          const displayTarget = row.unit ? `${row.target} ${row.unit}` : String(row.target);
          const displayActual = row.unit ? `${row.actual.toFixed(2)} ${row.unit}` : String(row.actual);

          return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'};"><td class="td-cell" style="padding:12px 14px;color:#1e293b;font-weight:600;border-top:1px solid #f1f5f9;word-break:break-word;">${row.metric}</td><td class="td-cell" style="padding:12px 14px;text-align:center;color:#64748b;font-weight:500;border-top:1px solid #f1f5f9;white-space:nowrap;">${displayTarget}</td><td class="td-cell" style="padding:12px 14px;text-align:center;font-weight:700;color:#0f172a;border-top:1px solid #f1f5f9;white-space:nowrap;">${displayActual}</td><td class="td-cell" style="padding:12px 14px;text-align:center;border-top:1px solid #f1f5f9;white-space:nowrap;"><span class="badge-cell" style="background:${badgeBg};color:${badgeColor};padding:3px 10px;border-radius:12px;font-size:10px;font-weight:700;">${badgeLabel}</span></td></tr>`;
        }).join('') +
        `</tbody></table>`;

      // ── Section 5: CRM Pipeline Snapshot ────────────────────────────────
      const myLeads = allLeads.filter((l: any) => l.assigned_to === bd.id || l.created_by === bd.id);
      const allStages = ['New Lead', 'Contacted', 'Site Visit Planned', 'Survey Completed', 'Proposal Sent', 'Negotiation', 'Won', 'Lost'];
      let activeTotal = 0;
      const pipelineRows = allStages.map(stage => {
        const count = myLeads.filter((l: any) => l.status === stage).length;
        if (!['Won', 'Lost'].includes(stage)) activeTotal += count;
        return { stage, count, color: stageColor[stage] || '#64748b' };
      });

      const pipeline_snapshot = `<table width="100%" style="border-collapse:collapse;font-size:12px;"><thead><tr style="background:#f8fafc;"><th class="th-cell" style="padding:10px 14px;text-align:left;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Stage</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Assigned Leads</th><th class="th-cell" style="padding:10px 14px;text-align:center;font-size:10px;color:#6b7280;font-weight:700;text-transform:uppercase;">Share of Active</th></tr></thead><tbody>` +
        pipelineRows.map((row, i) => {
          const isClosed = ['Won', 'Lost'].includes(row.stage);
          const share = (!isClosed && activeTotal > 0 && row.count > 0) ? `${Math.round((row.count / activeTotal) * 100)}%` : '—';
          return `<tr style="background:${i % 2 === 0 ? '#fff' : '#f8fafc'};"><td class="td-cell" style="padding:12px 14px;color:#1e293b;font-weight:500;border-top:1px solid #f1f5f9;"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${row.color};margin-right:8px;vertical-align:middle;"></span>${row.stage}</td><td class="td-cell" style="padding:12px 14px;text-align:center;font-size:13px;font-weight:700;color:${row.color};border-top:1px solid #f1f5f9;">${row.count}</td><td class="td-cell" style="padding:12px 14px;text-align:center;font-size:11px;color:#64748b;border-top:1px solid #f1f5f9;">${share}</td></tr>`;
        }).join('') +
        `</tbody></table><table width="100%" border="0" cellpadding="0" cellspacing="0" style="background:#f0fdf4;border-top:1px solid #bbf7d0;table-layout:fixed;"><tr><td style="padding:10px 14px;text-align:left;vertical-align:middle;"><span style="font-size:11px;font-weight:700;color:#166534;text-transform:uppercase;letter-spacing:0.5px;">Total Active Pipeline</span></td><td style="padding:10px 14px;text-align:right;vertical-align:middle;"><span style="font-size:13px;font-weight:800;color:#15803d;">${activeTotal} Leads</span></td></tr></table>`;

      let mailSummary = '';
      if (attendance_status === 'Present') {
        mailSummary = `<strong>${bd.name}</strong> was <strong>Present</strong> today, logging <strong>${working_hours}</strong> of work (${check_in_time} &ndash; ${check_out_time}). He travelled <strong>${kms_travelled}</strong>, visited <strong>${sites_count} site(s)</strong>, followed up with <strong>${followup_calls} client(s)</strong>, and added <strong>${new_leads_count} new lead(s)</strong>.`;
      } else {
        mailSummary = `<strong>${bd.name}</strong> was marked <strong>${attendance_status}</strong> on ${format(new Date(`${todayStr}T12:00:00+05:30`), 'dd MMM yyyy')}. No field visits or working hours logged.`;
      }

      const bdGreeting = mailSummary;

      reports.push({
        bd_name: bd.name, bdName: bd.name,
        report_date: format(new Date(`${todayStr}T12:00:00+05:30`), 'dd MMM yyyy'), reportDate: format(new Date(`${todayStr}T12:00:00+05:30`), 'dd MMM yyyy'),
        date: format(new Date(`${todayStr}T12:00:00+05:30`), 'EEEE, MMMM do, yyyy'),
        mail_summary: mailSummary, mailSummary: mailSummary,
        attendance_status, attendanceStatus: attendance_status,
        status_bg, statusBg: status_bg,
        status_border, statusBorder: status_border,
        status_color, statusColor: status_color,
        check_in_time, checkInTime: check_in_time,
        check_out_time, checkOutTime: check_out_time,
        working_hours, workingHours: working_hours,
        kms_travelled, kmsTravelled: kms_travelled,
        prospect_calls: String(prospect_calls), prospectCalls: String(prospect_calls),
        followup_calls: String(followup_calls), followupCalls: String(followup_calls),
        new_leads_count: String(new_leads_count), newLeadsCount: String(new_leads_count),
        sites_count: String(sites_count), sitesCount: String(sites_count),
        sites_visited, sitesVisited: sites_visited,
        new_leads_table, newLeadsTable: new_leads_table,
        metrics_table, metricsTable: metrics_table,
        pipeline_snapshot, pipelineSnapshot: pipeline_snapshot,
        greetingMessage: bdGreeting, customGreeting: bdGreeting,
        greeting_message: bdGreeting, custom_greeting: bdGreeting,
        summary: bdGreeting,
        // 10 new enhanced sections
        followup_completion_block, followupCompletionBlock: followup_completion_block,
        overdue_leads_block, overdueLeadsBlock: overdue_leads_block,
        top_leads_block, topLeadsBlock: top_leads_block,
        won_lost_block, wonLostBlock: won_lost_block,
        lead_source_block, leadSourceBlock: lead_source_block,
        seven_day_avg_block, sevenDayAvgBlock: seven_day_avg_block,
        conversion_funnel_block, conversionFunnelBlock: conversion_funnel_block,
        call_outcomes_block, callOutcomesBlock: call_outcomes_block,
        geography_block, geographyBlock: geography_block,
        streak_block, streakBlock: streak_block
      });
    }

    return reports;
  },
  bd_daily: async (supabase: SupabaseClient, nowIST: Date, filters?: any) => {
    return (reportGenerators as any).crm_bd_daily(supabase, nowIST, filters);
  },
  manager_pending_leave_reminder: async (supabase: SupabaseClient, nowIST: Date) => {
    const { data: pendingLeaves, error } = await supabase
      .from('leave_requests')
      .select('id, user_id, leave_type, start_date, end_date, day_option, reason, status, current_approver_id, created_at')
      .eq('status', 'pending_manager_approval')
      .order('start_date', { ascending: true });

    if (error || !pendingLeaves || pendingLeaves.length === 0) return [];

    const userIds = [...new Set(pendingLeaves.map((l: any) => l.user_id).filter(Boolean))];
    const { data: employees } = userIds.length
      ? await supabase.from('users').select('id, name, email, reporting_manager_id, organization_id, organization_name, is_blocked, status').in('id', userIds)
      : { data: [] };

    const empMap: Record<string, any> = {};
    (employees || []).forEach((u: any) => { empMap[u.id] = u; });

    const orgIds = [...new Set((employees || []).map((u: any) => u.organization_id).filter(Boolean))];
    const { data: orgs } = orgIds.length
      ? await supabase.from('organizations').select('id, short_name, full_name').in('id', orgIds)
      : { data: [] };
    const orgMap: Record<string, string> = {};
    (orgs || []).forEach((o: any) => { orgMap[o.id] = o.short_name || o.full_name || ''; });

    const managerIdsSet = new Set<string>();
    pendingLeaves.forEach((l: any) => {
      const emp = empMap[l.user_id];
      const mgrId = l.current_approver_id || emp?.reporting_manager_id;
      if (mgrId) managerIdsSet.add(mgrId);
    });

    const managerIds = [...managerIdsSet];
    if (managerIds.length === 0) return [];

    const { data: managers } = await supabase
      .from('users')
      .select('id, name, email, is_blocked, status')
      .in('id', managerIds);

    const mgrMap: Record<string, any> = {};
    (managers || []).forEach((m: any) => { mgrMap[m.id] = m; });

    const groupedByManager: Record<string, any[]> = {};
    for (const l of pendingLeaves) {
      const emp = empMap[l.user_id];
      const mgrId = l.current_approver_id || emp?.reporting_manager_id;
      if (!mgrId) continue;
      const mgr = mgrMap[mgrId];
      if (!mgr || mgr.is_blocked || mgr.status === 'left' || !mgr.email || !String(mgr.email).includes('@')) continue;
      if (!groupedByManager[mgrId]) groupedByManager[mgrId] = [];
      groupedByManager[mgrId].push(l);
    }

    const dateStr = format(nowIST, 'EEEE, MMMM do, yyyy');
    const generatedTime = format(nowIST, 'hh:mm a');
    const year = format(nowIST, 'yyyy');

    return Object.entries(groupedByManager).map(([mgrId, items]) => {
      const mgr = mgrMap[mgrId];
      const rows = items.map((l: any, idx: number) => {
        const emp = empMap[l.user_id];
        const empName = (emp?.name || 'Employee').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const empOrgRaw = emp?.organization_name || (emp?.organization_id ? orgMap[emp.organization_id] : '') || '—';
        const empOrg = String(empOrgRaw).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const dayOpt = l.day_option ? ` (${l.day_option})` : '';
        const datesText = l.start_date === l.end_date ? l.start_date : `${l.start_date} to ${l.end_date}`;
        const raisedOn = l.created_at
          ? format(new Date(new Date(l.created_at).getTime() + 5.5 * 3600 * 1000), 'dd MMM, hh:mm a')
          : '—';
        const reasonText = (l.reason || '—').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<tr style="background:${idx % 2 === 0 ? '#ffffff' : '#f8fafc'};">
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;">${empName}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">${empOrg}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">${l.leave_type || 'Leave'}${dayOpt}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;white-space:nowrap;">${datesText}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;white-space:nowrap;">${raisedOn}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">${reasonText}</td>
        </tr>`;
      }).join('');

      return {
        managerName: mgr.name || 'Manager',
        managerEmail: mgr.email,
        pendingCount: String(items.length),
        date: dateStr,
        generatedTime,
        year,
        table: rows,
        _targetEmails: [mgr.email],
        _subject: `Action Required: ${items.length} Pending Leave Request${items.length > 1 ? 's' : ''} — Approve or Reject Before 30th`,
      };
    });
  }
};

async function resolveRecipientsInternal(supabase: SupabaseClient, rule: any): Promise<string[]> {
  if (rule.recipient_type === 'custom_emails') {
    return (rule.recipient_emails || []).filter((e: any) => typeof e === 'string' && e.includes('@'));
  }
  if (rule.recipient_type === 'role') {
    const { data: users } = await supabase.from('users').select('email')
      .in('role_id', rule.recipient_roles || [])
      .eq('is_blocked', false);
    const emails = (users || []).map((u: any) => u.email).filter(Boolean);
    if (emails.length > 0) return emails;
    return (rule.recipient_emails || []).filter((e: any) => typeof e === 'string' && e.includes('@'));
  }
  if (rule.recipient_type === 'users') {
    const { data: users } = await supabase.from('users').select('email')
      .in('id', rule.recipient_user_ids || [])
      .eq('is_blocked', false);
    const emails = (users || []).map((u: any) => u.email).filter(Boolean);
    if (emails.length > 0) return emails;
    return (rule.recipient_emails || []).filter((e: any) => typeof e === 'string' && e.includes('@'));
  }
  return (rule.recipient_emails || []).filter((e: any) => typeof e === 'string' && e.includes('@'));
}

const getSupabaseConfig = (urlOverride?: string, keyOverride?: string) => ({
  url: urlOverride || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '',
  // [SECURITY FIX C7] Removed fallback to VITE_SUPABASE_ANON_KEY
  serviceKey: keyOverride || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
});

async function getSmtpConfig(supabase: SupabaseClient) {
  const { data } = await supabase.from('settings').select('email_config').eq('id', 'singleton').maybeSingle();
  const cfg = data?.email_config || {};
  return {
    host: cfg.host || process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(cfg.port || process.env.SMTP_PORT || '587'),
    secure: cfg.secure ?? (process.env.SMTP_SECURE === 'true' || false),
    user: cfg.user || process.env.SMTP_USER || '',
    pass: cfg.pass || process.env.SMTP_PASS || '',
    fromEmail: cfg.from_email || cfg.user || process.env.SMTP_FROM_EMAIL || '',
    fromName: cfg.from_name || 'Paradigm FMS',
    replyTo: cfg.reply_to || cfg.from_email
  };
}

/** Maps an smtp_accounts row to the config shape used by sendEmailLogic (mirrors process-email-schedules). */
function smtpConfigFromPoolAccount(acct: any) {
  const email = (acct.email || '').trim();
  return {
    host: acct.host || 'smtp.gmail.com',
    port: acct.port || 465,
    secure: acct.secure !== false,
    user: email,
    pass: (acct.app_password || '').replace(/\s+/g, ''),
    fromEmail: email,
    fromName: acct.from_name || acct.name || 'Paradigm FMS',
    replyTo: email,
  };
}

export async function sendEmailLogic(body: any, supabaseUrl?: string, supabaseServiceKey?: string) {
  const { url, serviceKey } = getSupabaseConfig(supabaseUrl, supabaseServiceKey);
  const supabase = createClient(url, serviceKey);
  
  const { cc, ruleId, test, testEmail, smtpConfig, reportType, filters, subject, triggerType } = body;
  let { to, html } = body;
  
  // Fallback for body vs html naming mismatch
  if (!html && body.body) html = body.body;
  
  // Use provided SMTP config (from UI); else route by reportType through the SMTP pool; else fallback to DB
  let poolAccount: any = null;
  if (!smtpConfig && reportType) {
    try {
      await resetStaleSmtpCounters(supabase);
      poolAccount = await getSmtpForReportType(supabase, String(reportType));
    } catch (poolErr) {
      console.error('[send-email] SMTP pool lookup failed, using default config:', poolErr);
      poolAccount = null;
    }
  }
  const config = smtpConfig || (poolAccount ? smtpConfigFromPoolAccount(poolAccount) : await getSmtpConfig(supabase));
  if (poolAccount) {
    console.log(`[send-email] Using pool account "${poolAccount.name}" (${poolAccount.email}) for report "${reportType}"`);
  }
  
  if (!config.user || !config.pass) throw new Error('SMTP credentials not found.');

  // If html is provided, we skip the rule-based rendering (consolidation)
  if ((ruleId || reportType === 'manager_pending_leave_reminder') && !html) {
    let rule: any = null;
    if (ruleId) {
      const { data } = await supabase.from('email_schedule_rules').select('*').eq('id', ruleId).single();
      rule = data;
      if (!rule) throw new Error('Rule not found');
    } else {
      const { data } = await supabase
        .from('email_schedule_rules')
        .select('*')
        .eq('report_type', 'manager_pending_leave_reminder')
        .limit(1)
        .maybeSingle();
      rule = data || {
        id: null,
        name: 'Month-End Pending Leave Reminder to Managers',
        report_type: 'manager_pending_leave_reminder',
        template_id: null,
        schedule_config: { dateRangeMode: 'current_month' },
      };
    }
    
    const { data: template } = rule.template_id ? await supabase.from('email_templates').select('*').eq('id', rule.template_id).single() : { data: null };
    
    const reportTypeKey = rule.report_type?.toLowerCase().replace(/\s+/g, '_');
    const generator = (reportGenerators as any)[reportTypeKey] || reportGenerators.attendance_daily;
    const todayISTStr = getISTDateString(new Date());
    
    // Determine Report Data Period / Duration (e.g. yesterday, today, previous_month, current_month)
    const dateRangeMode = rule.schedule_config?.dateRangeMode || (rule.report_type === 'attendance_monthly' ? 'previous_month' : 'today');
    let targetDateStr = todayISTStr;
    let startDateStr = todayISTStr;
    let endDateStr = todayISTStr;

    if (dateRangeMode === 'yesterday') {
      const y = new Date(new Date(`${todayISTStr}T12:00:00+05:30`).getTime() - 24 * 3600 * 1000);
      targetDateStr = getISTDateString(y);
      startDateStr = targetDateStr;
      endDateStr = targetDateStr;
    } else if (dateRangeMode === 'last_3_days') {
      const s = new Date(new Date(`${todayISTStr}T12:00:00+05:30`).getTime() - 2 * 24 * 3600 * 1000);
      startDateStr = getISTDateString(s);
      endDateStr = todayISTStr;
      targetDateStr = todayISTStr;
    } else if (dateRangeMode === 'last_7_days') {
      const s = new Date(new Date(`${todayISTStr}T12:00:00+05:30`).getTime() - 6 * 24 * 3600 * 1000);
      startDateStr = getISTDateString(s);
      endDateStr = todayISTStr;
      targetDateStr = todayISTStr;
    } else if (dateRangeMode === 'previous_month') {
      const [y, m] = todayISTStr.split('-').map(Number);
      const prevM = m === 1 ? 12 : m - 1;
      const prevY = m === 1 ? y - 1 : y;
      targetDateStr = `${prevY}-${String(prevM).padStart(2, '0')}-01`;
      startDateStr = targetDateStr;
      endDateStr = new Date(prevY, prevM, 0).toISOString().split('T')[0];
    } else if (dateRangeMode === 'current_month') {
      const [y, m] = todayISTStr.split('-').map(Number);
      targetDateStr = `${y}-${String(m).padStart(2, '0')}-01`;
      startDateStr = targetDateStr;
      endDateStr = todayISTStr;
    } else if (dateRangeMode === 'last_3_months') {
      const s = new Date(new Date(`${todayISTStr}T12:00:00+05:30`).getTime() - 90 * 24 * 3600 * 1000);
      startDateStr = getISTDateString(s);
      endDateStr = todayISTStr;
      targetDateStr = todayISTStr;
    } else if (dateRangeMode === 'custom' && rule.schedule_config?.customDateStart) {
      startDateStr = rule.schedule_config.customDateStart;
      endDateStr = rule.schedule_config.customDateEnd || rule.schedule_config.customDateStart;
      targetDateStr = endDateStr;
    }

    const reportFilters = {
      dateRange: { start: startDateStr, end: endDateStr },
      dateRangeMode,
      ...rule.schedule_config,
      ...filters
    };
    const targetDateIST = new Date(`${targetDateStr}T12:00:00+05:30`);
    const reportData = await generator(supabase, targetDateIST, reportFilters);
    const reportDataList: Record<string, any>[] = Array.isArray(reportData) ? reportData : [reportData];

    if (reportTypeKey === 'manager_pending_leave_reminder' && reportDataList.length === 0) {
      return { sentCount: 0, managersCount: 0, message: 'No pending manager leave approvals found.' };
    }

    if (test && typeof testEmail === 'string' && testEmail.includes('@')) {
      to = [testEmail];
      console.log(`[send-email] Test mode: Overriding recipients with ${testEmail}`);
    } else if (!to || (Array.isArray(to) && to.length === 0)) {
      to = rule.id ? await resolveRecipientsInternal(supabase, rule) : [];
      console.log(`[send-email] Resolved recipients from rule ${rule.id || 'virtual'}: ${to.join(', ')}`);
    }

    const toAddresses = (Array.isArray(to) ? to : [to]).filter(e => typeof e === 'string' && e.includes('@'));
    if (toAddresses.length === 0 && reportTypeKey !== 'manager_pending_leave_reminder') {
      throw new Error('No valid recipients found');
    }

    const baseCc = (Array.isArray(cc) ? cc : [cc]).filter(e => typeof e === 'string' && e.includes('@'));
    if (reportTypeKey === 'manager_pending_leave_reminder' && !baseCc.some(e => e.toLowerCase() === 'sudhan@paradigmfms.com')) {
      baseCc.push('sudhan@paradigmfms.com');
    }
    const ccAddresses = baseCc;

    const authUser = (config.user || config.smtpUser || '').trim();
    let authPass = (config.pass || config.smtpPass || '').trim();
    if (authUser.endsWith('@gmail.com') || (config.host || '').includes('gmail')) {
      authPass = authPass.replace(/\s+/g, '');
    }

    const transporter = nodemailer.createTransport({
      host: config.host || config.smtpHost, 
      port: config.port || config.smtpPort, 
      secure: config.secure !== undefined ? config.secure : config.smtpSecure,
      auth: { user: authUser, pass: authPass },
      tls: { rejectUnauthorized: false },
    });

    const fromEmail = (config.fromEmail || config.smtpFromEmail || config.user || config.smtpUser || '').toLowerCase();
    const results: any[] = [];

    const render = (text: string, data: any) => {
      if (!text) return '';
      return text.replace(/\{([\w]+)\}/gi, (match, key) => {
        const cleanKey = key.toLowerCase().replace(/[_-]/g, '');
        const dataKey = Object.keys(data || {}).find(k => k.toLowerCase().replace(/[_-]/g, '') === cleanKey);
        if (dataKey && (data as any)[dataKey] !== undefined && (data as any)[dataKey] !== null) {
          return String((data as any)[dataKey]);
        }
        return match;
      });
    };

    for (const dataItem of reportDataList) {
      let greetingMessage = `Here is your automated status update for <strong>{date}</strong>. The data below reflects real-time triggers from the Paradigm system as of <strong>{generatedTime} IST</strong>.`;

      if (rule.report_type === 'attendance_monthly') {
        greetingMessage = `Dear Management,<br/><br/>This is the consolidated attendance summary for the period of <strong>{date}</strong>. It covers overall employee presence across all <strong>{totalEmployees}</strong> active members of the staff.<br/><br/>Overall attendance stands at <strong>{attendancePercentage}%</strong>. Please review the detailed monthly attendance grid below for any discrepancies.`;
      } else if (rule.report_type === 'attendance_daily') {
        const periodText = dateRangeMode === 'yesterday' ? "Yesterday's" : "Today's";
        greetingMessage = `Dear Team,<br/><br/>${periodText} backoffice attendance for <strong>{date}</strong> stands at <strong>{attendancePercentage}%</strong>. A total of <strong>{totalAbsent}</strong> employees were absent, and <strong>{lateCount}</strong> reported late.<br/><br/>Attendance summary:`;
      } else if (rule.report_type === 'attendance_site_daily') {
        const periodText = dateRangeMode === 'yesterday' ? "Yesterday's" : "Today's";
        greetingMessage = `Dear Team,<br/><br/>${periodText} site attendance for <strong>{date}</strong> stands at <strong>{attendancePercentage}%</strong>. A total of <strong>{totalAbsent}</strong> site staff were absent, and <strong>{lateCount}</strong> reported late.<br/><br/>Site attendance summary:`;
      } else if (rule.report_type === 'crm_bd_daily' || rule.report_type === 'bd_daily') {
        greetingMessage = `Dear Management,<br/><br/>Daily Activity Report for <strong>${dataItem.bd_name || dataItem.bdName || 'Business Developer'}</strong> for <strong>${dataItem.report_date || dataItem.reportDate || 'Today'}</strong>.`;
      } else if (rule.report_type === 'manager_pending_leave_reminder') {
        greetingMessage = `Dear <strong>{managerName}</strong>,<br/><br/>You have <strong>{pendingCount}</strong> pending leave/attendance request(s) awaiting your approval or rejection.<br/><br/>Please complete this activity on the <strong>Paradigm IFS</strong> app on or before the <strong>30th</strong> of the month. <strong style="color:#b91c1c;">After the 30th, approvals will be locked and the system will not allow you to approve them.</strong>`;
      }

      if (template?.variables && Array.isArray(template.variables)) {
        const customMsgObj = template.variables.find((v: any) => v.key === '_custom_message');
        if (customMsgObj && customMsgObj.description && customMsgObj.description.trim()) {
          const evaluatedMsg = evaluateConditionalsInternal(customMsgObj.description, dataItem || {});
          greetingMessage = evaluatedMsg.replace(/\n/g, '<br/>');
        }
      }

      greetingMessage = render(greetingMessage, dataItem || {});

      dataItem.greetingMessage = greetingMessage;
      dataItem.customGreeting = greetingMessage;
      dataItem.greeting_message = greetingMessage;
      dataItem.custom_greeting = greetingMessage;
      dataItem.summary = greetingMessage;

      let itemHtml = template?.body_template;
      if (!itemHtml) {
        const getMonthlyReportPremiumTemplate = () => `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;"><h2>Monthly Attendance</h2><p>{greetingMessage}</p>{table}</body></html>`;
        const getManagerReminderTemplate = () => `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:24px;background:#f8fafc;"><div style="max-width:760px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;"><div style="background:#047857;padding:18px 24px;color:#fff;"><div style="background:#fff;padding:8px 12px;border-radius:10px;display:inline-block;margin-bottom:10px;"><img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Paradigm Services" style="height:32px;display:block;"></div><h2 style="margin:0;font-size:18px;">Pending Leave Approvals Reminder</h2></div><div style="padding:24px;"><p style="font-size:14px;line-height:1.6;">{greetingMessage}</p><table style="width:100%;border-collapse:collapse;font-size:13px;border:1px solid #e2e8f0;"><thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:10px 12px;">Employee</th><th style="padding:10px 12px;">Organisation</th><th style="padding:10px 12px;">Type</th><th style="padding:10px 12px;">Dates</th><th style="padding:10px 12px;">Raised On</th><th style="padding:10px 12px;">Reason</th></tr></thead><tbody>{table}</tbody></table><div style="margin-top:20px;text-align:center;"><a href="https://app.paradigmfms.com/#/hr/leave-management" style="display:inline-block;background:#047857;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;">Approve / Reject on Paradigm IFS</a></div></div></div></body></html>`;
        const getDefaultPremiumTemplate = () => `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:20px;"><h2>Attendance Summary</h2><p>{greetingMessage}</p>{table}</body></html>`;
        itemHtml = (rule.report_type === 'attendance_monthly')
          ? getMonthlyReportPremiumTemplate()
          : (rule.report_type === 'manager_pending_leave_reminder')
            ? getManagerReminderTemplate()
            : getDefaultPremiumTemplate();
      }

      const hasGreetingPlaceholder = itemHtml.includes('{greetingMessage}') || 
                                     itemHtml.includes('{customGreeting}') || 
                                     itemHtml.includes('{greeting_message}') || 
                                     itemHtml.includes('{custom_greeting}') ||
                                     itemHtml.includes('{summary}');

      if (template?.body_template && !hasGreetingPlaceholder) {
        let greetingContent = `<p style="margin:0 0 10px 0;color:#333;line-height:1.6;">${greetingMessage}</p>`;
        if (rule.report_type.toLowerCase().includes('bd') && dataItem.mail_summary) {
          greetingContent = `<p style="margin:0 0 10px 0;font-weight:600;color:#0f172a;font-size:14px;">Dear Management,</p><p style="margin:0 0 10px 0;color:#334155;font-size:14px;line-height:1.6;">${dataItem.mail_summary}</p><p style="margin:0;color:#64748b;font-size:13px;">Please find the detailed daily activity report below:</p>`;
        }
        const greetingBlock = `\n<div style="font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:760px;margin:0 0 16px 0;padding:0;color:#1e293b;text-align:left;">\n  ${greetingContent}\n</div>\n`;
        if (itemHtml.toLowerCase().includes('<body')) {
          itemHtml = itemHtml.replace(/(<body[^>]*>)/i, `$1${greetingBlock}`);
        } else {
          itemHtml = greetingBlock + itemHtml;
        }

        if (rule.report_type.toLowerCase().includes('bd')) {
          itemHtml = itemHtml.replace(/<table([^>]*?)align=["']?center["']?/gi, '<table$1align="left"')
                             .replace(/margin:\s*0\s+auto;/gi, 'margin:0 0 24px 0;');
        }
      }

      let itemSubject = render(evaluateConditionalsInternal(template?.subject_template || dataItem._subject || rule.name, dataItem), dataItem);
      if (test) {
        // Appending a time badge for test sends prevents Gmail from merging test emails into a single conversation thread that collapses identical sections with "..."
        const timeBadge = format(new Date(), 'hh:mm a');
        itemSubject = `${itemSubject} [${timeBadge}]`;
      }
      itemHtml = render(evaluateConditionalsInternal(itemHtml, dataItem), dataItem);

      // Clean up any remaining {greetingMessage} or {customGreeting}
      const finalSummary = dataItem.mail_summary || greetingMessage;
      itemHtml = itemHtml.replace(/\{mail_summary\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{mailSummary\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{greetingMessage\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{customGreeting\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{greeting_message\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{custom_greeting\}/gi, finalSummary);
      itemHtml = itemHtml.replace(/\{summary\}/gi, finalSummary);

      // Add anti-trimming unique dispatch identifier before </body> so Gmail never detects identical body hashes or trims content with 3 dots
      const dispatchToken = `\n<div style="display:none!important;font-size:0px;line-height:0px;max-height:0px;mso-hide:all;opacity:0;color:transparent;height:0;overflow:hidden;visibility:hidden;">[Ref: ${Date.now()}-${Math.random().toString(36).substring(2, 7)}]</div>`;
      if (itemHtml.toLowerCase().includes('</body>')) {
        itemHtml = itemHtml.replace(/<\/body>/i, `${dispatchToken}\n</body>`);
      } else {
        itemHtml = itemHtml + dispatchToken;
      }

      const itemRecipients = (!test && Array.isArray(dataItem._targetEmails) && dataItem._targetEmails.length > 0)
        ? dataItem._targetEmails.filter((e: any) => typeof e === 'string' && e.includes('@'))
        : toAddresses;

      for (const recipient of itemRecipients) {
        const mailOptions: any = {
          from: `"${config.fromName || config.smtpFromName || 'Paradigm FMS'}" <${fromEmail}>`,
          to: recipient,
          subject: itemSubject,
          html: itemHtml,
          replyTo: config.replyTo || config.smtpReplyTo || fromEmail,
          headers: {
            'X-Entity-Ref-ID': `${dataItem.bd_id || 'bd'}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
          }
        };
        const effectiveCc = ccAddresses.filter(e => e.toLowerCase() !== recipient.toLowerCase());
        if (effectiveCc.length > 0) mailOptions.cc = effectiveCc.join(', ');
        if (body.attachments && Array.isArray(body.attachments)) {
          mailOptions.attachments = body.attachments.map((att: any) => {
            const isBase64 = att.encoding === 'base64' || (typeof att.content === 'string' && !att.content.startsWith('%PDF'));
            return {
              filename: att.filename,
              content: isBase64 ? Buffer.from(att.content, 'base64') : att.content,
              contentType: att.contentType || 'application/pdf',
            };
          });
        }

        const info = await transporter.sendMail(mailOptions);
        results.push(info);

        try {
          await supabase.from('email_logs').insert({
            recipient_email: recipient, 
            subject: itemSubject, 
            status: 'sent', 
            rule_id: rule.id || null,
            template_id: rule.template_id || null,
            trigger_type: triggerType || (test ? 'manual' : 'automatic'),
            metadata: { 
              trigger_type: triggerType || (test ? 'manual' : 'automatic'),
              cc: ccAddresses.length > 0 ? ccAddresses : undefined,
              vercel_env: process.env.VERCEL_ENV || 'development',
              individual_send: true,
              bd_name: dataItem.bd_name || undefined
            },
            created_at: new Date().toISOString()
          });
        } catch (logLog) {
          console.error(`[send-email] Logging failed for ${recipient}:`, logLog);
        }
      }
    }

    if (rule.id && !test && triggerType !== 'manual') {
      await supabase.from('email_schedule_rules').update({ last_sent_at: new Date().toISOString() }).eq('id', rule.id);
    }
    if (poolAccount && results.length > 0) {
      await incrementSmtpCounter(supabase, poolAccount.id, results.length);
    }
    return {
      sentCount: results.length,
      managersCount: reportDataList.length,
      cc: ccAddresses,
      messageId: results[0]?.messageId || 'batch-complete',
    };
  } else if (reportType && triggerType === 'manual' && !html) {
    // Handle manual triggers from dashboard without a ruleId
    const reportTypeKey = reportType.toLowerCase().replace(/\s+/g, '_');
    const generator = (reportGenerators as any)[reportTypeKey] || reportGenerators.attendance_daily;
    const nowIST = new Date(new Date().getTime() + IST_OFFSET);
    const reportData = await generator(supabase, nowIST, filters);

    const render = (text: string, data: any) => (text || '').replace(/\{(\w+)\}/g, (match, key) => {
      const dataKey = Object.keys(data).find(k => k.toLowerCase() === key.toLowerCase());
      return dataKey ? (data as any)[dataKey] : match;
    });

    const userMessage = html || ''; // Original message from modal
    
    // For manual monthly reports, use the same formal greeting if no custom message provided
    let greetingMessage = userMessage;
    if (!greetingMessage && reportTypeKey === 'attendance_monthly') {
        greetingMessage = `Dear Management,<br/><br/>This is the consolidated attendance summary for the period of <strong>{date}</strong>. It covers overall employee presence across all <strong>{totalEmployees}</strong> active members of the staff.<br/><br/>Overall attendance stands at <strong>{attendancePercentage}%</strong>. Please review the detailed monthly attendance grid below for any discrepancies.`;
    } else if (!greetingMessage) {
        greetingMessage = `Here is your requested <strong>${reportType.replace(/_/g, ' ')}</strong> status update for <strong>{date}</strong>.`;
    }
    
    reportData.greetingMessage = greetingMessage;
    reportData.customGreeting = greetingMessage;

    const getMonthlyReportPremiumTemplate = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet"><style>@media only screen and (max-width: 600px) { .stats-container { display: block !important; } .stat-card { margin-bottom: 16px !important; width: 100% !important; } .header-content { display: block !important; text-align: center !important; } .header-right { text-align: center !important; margin-top: 20px !important; } .logo-container { justify-content: center !important; margin-bottom: 12px !important; } } body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; } table { width: 100%; border-collapse: collapse; } .report-grid { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 11px; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; } .report-grid th { padding: 12px 6px; font-weight: 600; background-color: #f8fafc; color: #475569; border-bottom: 1px solid #e2e8f0; border-right: 1px solid #e2e8f0; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px; } .report-grid td { padding: 10px 4px; text-align: center; color: #334155; border-bottom: 1px solid #e2e8f0; border-right: 1px solid #e2e8f0; font-weight: 500; } .report-grid td:last-child, .report-grid th:last-child { border-right: none; } .report-grid tr:last-child td { border-bottom: none; } .report-grid td.emp-name { text-align: left; font-weight: 600; min-width: 150px; padding: 10px 14px; color: #0f172a; } .report-grid td.p { color: #059669; font-weight: 700; background-color: rgba(16, 185, 129, 0.08); } .report-grid td.a { color: #dc2626; background-color: rgba(239, 68, 68, 0.08); } .report-grid td.wo { color: #64748b; background-color: #f1f5f9; } .report-grid td.h { color: #d97706; background-color: rgba(245, 158, 11, 0.08); font-weight: 700; } .report-grid td.hd { color: #ea580c; background-color: rgba(249, 115, 22, 0.08); font-weight: 700; } .report-grid td.ot { color: #0284c7; background-color: rgba(14, 165, 233, 0.08); font-weight: 700; } .report-grid td.co { color: #db2777; background-color: rgba(236, 72, 153, 0.08); font-weight: 700; } .report-grid td.el { color: #7c3aed; background-color: rgba(139, 92, 246, 0.08); font-weight: 700; } .report-grid td.sl { color: #e11d48; background-color: rgba(225, 29, 72, 0.08); font-weight: 700; } .report-grid td.tot { font-weight: 800; background-color: #f0fdf4; color: #047857; }</style></head><body style="margin: 0; padding: 0; background-color: #f4fbf7; -webkit-font-smoothing: antialiased;"><div style="max-width: 1000px; margin: 40px auto; background-color: #ffffff; border-radius: 24px; overflow: hidden; box-shadow: 0 25px 50px -12px rgba(4, 120, 87, 0.08), 0 0 0 1px rgba(4,120,87,0.02);"><div style="background: linear-gradient(135deg, #065f46 0%, #10b981 100%); padding: 48px 40px; color: white;"><div style="display: flex; justify-content: space-between; align-items: center;" class="header-content"><div><div class="logo-container" style="display: flex; align-items: center; margin-bottom: 12px;"><div style="background: white; padding: 10px 14px; border-radius: 12px; display: inline-flex; box-shadow: 0 4px 6px rgba(0,0,0,0.1);"><img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Paradigm Services" style="height: 36px; display: block;"></div></div><div style="font-size: 13px; font-weight: 600; color: #a7f3d0; text-transform: uppercase; letter-spacing: 2px;">Paradigm Services</div></div><div style="text-align: right;" class="header-right"><h1 style="margin: 0 0 12px 0; font-size: 28px; font-weight: 800; letter-spacing: -0.5px; color: white;">Monthly Attendance</h1><div style="display: inline-block; background: rgba(255, 255, 255, 0.15); padding: 8px 16px; border-radius: 20px; font-size: 15px; font-weight: 600; color: #ffffff; backdrop-filter: blur(8px); border: 1px solid rgba(255,255,255,0.2);">{date}</div></div></div></div><div style="padding: 40px;"><div style="margin-bottom: 40px; padding: 24px; background: #f0fdf4; border-radius: 16px; border-left: 4px solid #10b981;"><p style="margin: 0; color: #064e3b; font-size: 16px; line-height: 1.7; font-weight: 400;">{customGreeting}</p></div><div class="stats-container" style="display: flex; gap: 24px; margin-bottom: 48px;"><div class="stat-card" style="flex: 1; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.02); position: relative; overflow: hidden;"><div style="position: absolute; top: 0; left: 0; width: 4px; height: 100%; background-color: #059669;"></div><div style="font-size: 13px; color: #64748b; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px;">Monthly Presence</div><div style="font-size: 40px; font-weight: 800; color: #064e3b; letter-spacing: -1px; line-height: 1;">{attendancePercentage}<span style="font-size: 24px; color: #059669; font-weight: 700; margin-left: 2px;">%</span></div></div><div class="stat-card" style="flex: 1; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.02); position: relative; overflow: hidden;"><div style="position: absolute; top: 0; left: 0; width: 4px; height: 100%; background-color: #34d399;"></div><div style="font-size: 13px; color: #64748b; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px;">Total Punches</div><div style="font-size: 40px; font-weight: 800; color: #064e3b; letter-spacing: -1px; line-height: 1;">{totalPresent}</div></div><div class="stat-card" style="flex: 1; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.02); position: relative; overflow: hidden;"><div style="position: absolute; top: 0; left: 0; width: 4px; height: 100%; background-color: #6ee7b7;"></div><div style="font-size: 13px; color: #64748b; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 12px;">Active Staff</div><div style="font-size: 40px; font-weight: 800; color: #064e3b; letter-spacing: -1px; line-height: 1;">{totalEmployees}</div></div></div><div style="margin-bottom: 48px;"><div style="display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 20px;"><div><h3 style="margin: 0 0 6px 0; color: #064e3b; font-size: 18px; font-weight: 700; letter-spacing: -0.3px;">Detailed Attendance Grid</h3><div style="font-size: 13px; color: #64748b; font-weight: 400;">Comprehensive overview of daily attendance records</div></div><div style="font-size: 12px; color: #047857; font-weight: 600; background: #ecfdf5; padding: 8px 14px; border-radius: 8px; border: 1px solid #a7f3d0; display: inline-flex; align-items: center; gap: 6px;"><span style="font-size: 14px;">↔</span> Scroll on mobile</div></div><div style="overflow-x: auto; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.02);">{table}</div></div><div style="padding-top: 40px; border-top: 1px solid #e2e8f0; display: flex; flex-direction: column; align-items: center; text-align: center;"><div style="margin-bottom: 20px;"><img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Paradigm" style="height: 28px; opacity: 0.6;"></div><p style="margin: 0 0 24px 0; color: #64748b; font-size: 13px; font-weight: 400; max-width: 500px; line-height: 1.6;">This is an official automated compliance report generated by the Paradigm Attendance Management System.</p><div style="display: inline-flex; align-items: center; gap: 16px; background: #f0fdf4; padding: 12px 24px; border-radius: 100px; border: 1px solid #bbf7d0;"><a href="https://app.paradigmfms.com" style="color: #047857; text-decoration: none; font-weight: 700; font-size: 13px;">Open Dashboard &rarr;</a><span style="color: #6ee7b7;">|</span><span style="color: #064e3b; font-size: 13px; font-weight: 500;">&copy; {year} Paradigm Facility Management Services</span></div><div style="margin-top: 24px; font-size: 11px; color: #94a3b8; font-weight: 500; text-transform: uppercase; letter-spacing: 0.5px;">Generated: {generatedTime} &bull; Request By: {generatedBy}</div></div></div></div></body></html>`;


    const getDefaultPremiumTemplate = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@media only screen and (max-width: 600px) { .stats-container { display: block !important; } .stat-card { margin-bottom: 12px !important; width: 100% !important; } .attendance-table { font-size: 8px !important; } }</style></head><body style="margin: 0; padding: 0; background-color: #f1f5f9;"><div style="font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 900px; margin: 20px auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1);"><!-- Header --><div style="background: linear-gradient(135deg, #064e3b 0%, #065f46 100%); padding: 32px; color: white;"><div style="display: flex; justify-content: space-between; align-items: center;"><div style="display: flex; align-items: center; gap: 12px;"><div style="background: rgba(255,255,255,0.1); padding: 8px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.2);"><img src="https://app.paradigmfms.com/paradigm-logo.png" alt="Logo" style="height: 40px; display: block;" onerror="this.style.display='none'"><span style="font-size: 24px; font-weight: 800; letter-spacing: -0.5px; margin-left: 2px;">PARADIGM</span></div></div><div style="text-align: right;"><div style="font-size: 11px; opacity: 0.7; text-transform: uppercase; font-weight: 700;">${reportType.replace(/_/g, ' ')}</div><div style="font-size: 16px; font-weight: 600;">{date}</div></div></div></div><div style="padding: 32px;"><div style="margin-bottom: 32px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;"><div style="font-size: 20px; font-weight: 700; color: #1e293b; margin-bottom: 12px;">Hi,</div><p style="margin: 0; color: #475569; font-size: 15px; line-height: 1.6;">{greetingMessage}</p></div><div style="margin-bottom: 32px; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden;"><div style="background: #f8fafc; padding: 16px 24px; border-bottom: 1px solid #e2e8f0;"><h3 style="margin: 0; color: #1e293b; font-size: 16px; font-weight: 700;">Report Overview</h3></div><div style="overflow-x: auto;" class="attendance-table"><table style="width: 100%; border-collapse: collapse;"><thead><tr style="background-color: #f8fafc; border-bottom: 2px solid #e2e8f0;"><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">S.No</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">Employee Name</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">Dept</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">In</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">Out</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">B.In</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">B.Out</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">OT.In</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">OT.Out</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">Dur</th><th style="padding: 12px 4px; text-align: left; font-size: 10px; color: #64748b; font-weight: 600;">Status</th></tr></thead><tbody>{table}</tbody></table></div></div></div></div></body></html>`;

    html = render(reportTypeKey === 'attendance_monthly' ? getMonthlyReportPremiumTemplate() : getDefaultPremiumTemplate(), reportData);
  }

  const toAddresses = (Array.isArray(to) ? to : [to]).filter(e => typeof e === 'string' && e.includes('@'));
  if (toAddresses.length === 0) throw new Error('No valid recipients found');

  const ccAddresses = (Array.isArray(cc) ? cc : [cc]).filter(e => typeof e === 'string' && e.includes('@'));

  const authUser = (config.user || config.smtpUser || '').trim();
  let authPass = (config.pass || config.smtpPass || '').trim();
  // Clean spaces from Google App Passwords (e.g. 'edjs sull yfju ujfm' -> 'edjssullyfjuujfm')
  if (authUser.endsWith('@gmail.com') || (config.host || '').includes('gmail')) {
    authPass = authPass.replace(/\s+/g, '');
  }

  const transporter = nodemailer.createTransport({
    host: config.host || config.smtpHost, 
    port: config.port || config.smtpPort, 
    secure: config.secure !== undefined ? config.secure : config.smtpSecure,
    auth: { user: authUser, pass: authPass },
    tls: { rejectUnauthorized: false },
  });


  const fromEmail = (config.fromEmail || config.smtpFromEmail || config.user || config.smtpUser || '').toLowerCase();
  
  // Automatic Base64 to CID Inline Attachment Conversion
  // Gmail, Outlook & Apple Mail strip data:image/... URIs. Converting to Content-ID (CID) ensures 100% inbox rendering & avoids message clipping.
  let processedHtml = html;
  const inlineCidAttachments: any[] = [];
  if (processedHtml && typeof processedHtml === 'string' && processedHtml.includes('data:image/')) {
    let imgIdx = 0;
    const cidMap: Record<string, string> = {
      'Paradigm Services': 'paradigm_logo',
      'Facebook': 'social_facebook',
      'Instagram': 'social_instagram',
      'LinkedIn': 'social_linkedin',
      'X': 'social_x',
      'WhatsApp': 'social_whatsapp',
    };
    processedHtml = processedHtml.replace(/<img([^>]+)src=["']data:image\/(png|jpe?g|gif|webp);base64,([^"']+)["']([^>]*)>/gi, (match, prefix, ext, base64Data, suffix) => {
      imgIdx++;
      let cid = `inline_img_${imgIdx}`;
      const altMatch = (prefix + suffix).match(/alt=["']([^"']+)["']/i);
      const altText = altMatch ? altMatch[1].trim() : '';
      if (cidMap[altText]) {
        cid = cidMap[altText];
      } else if (altText) {
        cid = altText.toLowerCase().replace(/[^a-z0-9]/g, '_');
      }

      inlineCidAttachments.push({
        filename: `${cid}.${ext}`,
        content: Buffer.from(base64Data, 'base64'),
        cid: cid,
        contentType: `image/${ext}`,
        contentDisposition: 'inline',
      });

      return `<img${prefix}src="cid:${cid}"${suffix}>`;
    });
  }

  // INDIVIDUAL SENDING: Loop through recipients to ensure privacy and individual inbox delivery
  const results = [];
  for (const recipient of toAddresses) {
    const mailOptions: any = {
      from: `"${config.fromName || config.smtpFromName || 'Paradigm FMS'}" <${fromEmail}>`,
      to: recipient,
      subject, 
      html: processedHtml, 
      replyTo: body.replyTo || config.replyTo || config.smtpReplyTo || fromEmail
    };
    if (ccAddresses.length > 0) mailOptions.cc = ccAddresses.join(', ');
    
    let allAttachments = [...inlineCidAttachments];
    if (body.attachments && Array.isArray(body.attachments)) {
      const userAttachments = body.attachments.map((att: any) => {
        // Always decode base64 content to Buffer for proper binary transmission
        const isBase64 = att.encoding === 'base64' || (typeof att.content === 'string' && !att.content.startsWith('%PDF'));
        return {
          filename: att.filename,
          content: isBase64 ? Buffer.from(att.content, 'base64') : att.content,
          contentType: att.contentType || 'application/pdf',
        };
      });
      allAttachments = [...userAttachments, ...allAttachments];
    }
    if (allAttachments.length > 0) {
      mailOptions.attachments = allAttachments;
    }

    const info = await transporter.sendMail(mailOptions);
    results.push(info);

    // Log each successful delivery
    try {
      await supabase.from('email_logs').insert({
        recipient_email: recipient, 
        subject, 
        status: 'sent', 
        rule_id: ruleId || null, 
        metadata: { 
          trigger_type: triggerType || 'manual',
          vercel_env: process.env.VERCEL_ENV || 'development',
          individual_send: true
        },
        created_at: new Date().toISOString()
      });
    } catch (logLog) {
      console.error(`[send-email] Logging failed for ${recipient} but email was likely sent:`, logLog);
    }
  }

  if (poolAccount && results.length > 0) {
    await incrementSmtpCounter(supabase, poolAccount.id, results.length);
  }

  return results[0]; // Return first info for backwards compatibility
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key');
  if (req.method === 'OPTIONS') return res.status(204).end();
  
  try {
    const { url, serviceKey } = getSupabaseConfig();
    const info = await sendEmailLogic(req.body, url, serviceKey);
    return res.status(200).json({ success: true, messageId: info.messageId });
  } catch (error: any) {
    console.error('[send-email] Error:', error);
    return res.status(500).json({ success: false, error: error.message || 'Internal Server Error' });
  }
}
