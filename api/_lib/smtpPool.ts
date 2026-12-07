/**
 * SMTP Account Pool helpers — shared by api/process-email-schedules.ts (scheduled reports)
 * and api/send-email.ts (ad-hoc sends routed by `reportType`, e.g. HRM onboarding emails).
 *
 * Lives under api/_lib so Vercel does not treat it as a serverless function
 * (underscore-prefixed paths inside /api are ignored for routing).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

function getISTDateString(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Resets sent_today counters for accounts whose last_reset_at is before today (IST). */
export async function resetStaleSmtpCounters(supabase: SupabaseClient) {
  const todayIST = getISTDateString(new Date());
  await supabase
    .from('smtp_accounts')
    .update({ sent_today: 0, last_reset_at: todayIST })
    .lt('last_reset_at', todayIST);
}

/** Returns the best smtp_account for a given report type, or null if none available. */
export async function getSmtpForReportType(supabase: SupabaseClient, reportType: string): Promise<any | null> {
  const { data } = await supabase
    .from('smtp_accounts')
    .select('*')
    .eq('is_active', true)
    .contains('report_types', [reportType])
    .order('sent_today', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  // Check if daily limit not exhausted
  if (data.sent_today >= data.daily_limit) return null;
  return data;
}

/** Increments sent_today counter for an smtp_account. */
export async function incrementSmtpCounter(supabase: SupabaseClient, accountId: string, count: number) {
  try {
    const { data: current } = await supabase
      .from('smtp_accounts')
      .select('sent_today')
      .eq('id', accountId)
      .single();
    if (current) {
      await supabase
        .from('smtp_accounts')
        .update({ sent_today: (current.sent_today || 0) + count })
        .eq('id', accountId);
    }
  } catch (err) {
    console.error('[SMTP Pool] Failed to increment sent_today:', err);
  }
}
