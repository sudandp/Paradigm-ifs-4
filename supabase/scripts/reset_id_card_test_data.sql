-- ============================================================================
-- ID CARD PRINTING — clear test data before going live
-- Run ONCE in the Supabase SQL editor. Cannot be undone.
--
-- Clears:   print jobs (Due / Queue / Printed / Confirmed), print log,
--           ribbon / card stock events, low-ribbon + printer-error state,
--           ID card notifications.
-- Keeps:    settings (teams, 15 days, FCU rule), print agent token,
--           brightness / contrast, ribbon capacity & prices, employees,
--           onboarding data, EPFO Emp IDs (see optional section D).
-- ============================================================================
BEGIN;

-- A. Print history and stock
DELETE FROM public.id_card_print_log;
DELETE FROM public.id_card_consumable_events;
DELETE FROM public.id_card_print_jobs;

-- B. Printer / ribbon alert state (agent writes a fresh state within a minute)
UPDATE public.id_card_settings
   SET low_ribbon_alerted_at = NULL,
       printer_state         = NULL,
       printer_state_at      = NULL
 WHERE id = 'singleton';

-- C. ID card alerts in the bell (due / reminder / failed / ribbon / printer / confirmed)
DELETE FROM public.notifications WHERE metadata ? 'idCardEvent';

-- D. OPTIONAL — only if Emp IDs were typed in as tests (the EPFO import values are real)
-- UPDATE public.onboarding_submissions
--    SET epfo_emp_no = NULL, epfo_member_id = NULL, epfo_synced_at = NULL
--  WHERE epfo_emp_no IS NOT NULL;

-- E. OPTIONAL — go-live date: only employees enrolled on/after this date become due.
--    Without this, everyone enrolled since 1 Nov 2026 (verified + FCU passed +
--    15 days) comes back as "Due" at the next daily check, including cards
--    already handed out during testing.
-- UPDATE public.id_card_settings SET apply_from = DATE '2026-12-01' WHERE id = 'singleton';

-- Check: all should be 0
SELECT (SELECT count(*) FROM public.id_card_print_jobs)        AS jobs,
       (SELECT count(*) FROM public.id_card_print_log)         AS print_log,
       (SELECT count(*) FROM public.id_card_consumable_events) AS stock_events;

COMMIT;
