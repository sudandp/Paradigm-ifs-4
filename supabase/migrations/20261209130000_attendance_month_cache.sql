-- ============================================================================
-- Attendance month cache: one row per employee per month holding the computed
-- result of utils/monthlyReportCalculations.ts → processEmployeeMonth
-- (per-day statuses + month totals, i.e. EmployeeMonthlyData).
--
-- Why: the Work Hours / Monthly reports used to download every punch and GPS
-- point for every employee and recompute the whole month in the browser on
-- every open. Now the first viewer computes a month once and saves it; later
-- opens read these rows and only recompute employees whose data changed.
--
-- The rules stay in TypeScript (single source of truth). The database only
-- stores results and marks them stale:
--   * row triggers below set stale = true when an employee's punches, leave /
--     correction / permission requests, optional holidays or (late-synced) GPS
--     points change;
--   * input_key: a hash the app computes from company-wide inputs (rule
--     version, attendance settings, holidays, roles) and the employee's own
--     profile. Changing any of those changes the expected key, so old rows
--     simply stop matching — no trigger needed for settings;
--   * the app treats rows for the current month (or rows computed before a
--     month had ended) as short-lived, because "today" keeps changing.
--
-- The app falls back to live calculation if this migration is not applied.
-- Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_month_cache (
    user_id      uuid        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    year         int         NOT NULL,
    month        int         NOT NULL CHECK (month BETWEEN 1 AND 12),
    data         jsonb       NOT NULL,          -- EmployeeMonthlyData
    input_key    text        NOT NULL,
    stale        boolean     NOT NULL DEFAULT false,
    computed_at  timestamptz NOT NULL DEFAULT now(),  -- when the app started fetching the inputs
    invalidated_at timestamptz,                       -- last time a trigger marked the row stale
    PRIMARY KEY (user_id, year, month)
);

ALTER TABLE public.attendance_month_cache ADD COLUMN IF NOT EXISTS invalidated_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_attendance_month_cache_period
    ON public.attendance_month_cache (year, month);

ALTER TABLE public.attendance_month_cache ENABLE ROW LEVEL SECURITY;

-- Same audience as get_daily_activity(): self, admins, the employee's
-- reporting managers, and anyone the department-scoping helper lets see them.
DROP POLICY IF EXISTS "Read attendance month cache" ON public.attendance_month_cache;
CREATE POLICY "Read attendance month cache"
ON public.attendance_month_cache FOR SELECT TO authenticated
USING (
    user_id = auth.uid()
    OR public.check_is_admin()
    OR EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = attendance_month_cache.user_id
          AND auth.uid() IN (u.reporting_manager_id, u.reporting_manager_2_id, u.reporting_manager_3_id)
    )
    OR user_id IN (SELECT public.get_my_visible_user_ids())
);

-- Whoever may read an employee's month may also save a freshly computed one.
DROP POLICY IF EXISTS "Write attendance month cache" ON public.attendance_month_cache;
CREATE POLICY "Write attendance month cache"
ON public.attendance_month_cache FOR INSERT TO authenticated
WITH CHECK (
    user_id = auth.uid()
    OR public.check_is_admin()
    OR EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = attendance_month_cache.user_id
          AND auth.uid() IN (u.reporting_manager_id, u.reporting_manager_2_id, u.reporting_manager_3_id)
    )
    OR user_id IN (SELECT public.get_my_visible_user_ids())
);

DROP POLICY IF EXISTS "Update attendance month cache" ON public.attendance_month_cache;
CREATE POLICY "Update attendance month cache"
ON public.attendance_month_cache FOR UPDATE TO authenticated
USING (
    user_id = auth.uid()
    OR public.check_is_admin()
    OR EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = attendance_month_cache.user_id
          AND auth.uid() IN (u.reporting_manager_id, u.reporting_manager_2_id, u.reporting_manager_3_id)
    )
    OR user_id IN (SELECT public.get_my_visible_user_ids())
);

REVOKE ALL ON public.attendance_month_cache FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.attendance_month_cache TO authenticated;
GRANT ALL ON public.attendance_month_cache TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Invalidation helper
--    Marks every cached month of p_user_id overlapping [p_from, p_to] stale.
--    SECURITY DEFINER so it works whoever wrote the source row (kiosk,
--    biometric bridge, service role, the employee themselves).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_attendance_month_cache_stale(p_user_id uuid, p_from date, p_to date)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.attendance_month_cache c
     SET stale = true,
         invalidated_at = now()
   WHERE c.user_id = p_user_id
     AND make_date(c.year, c.month, 1) BETWEEN date_trunc('month', p_from)::date AND p_to;
$$;

REVOKE ALL ON FUNCTION public.mark_attendance_month_cache_stale(uuid, date, date) FROM PUBLIC, anon, authenticated;

-- Race guard: if a punch/leave changed after the app started fetching inputs
-- (invalidated_at > computed_at), a save must not clear the stale flag.
CREATE OR REPLACE FUNCTION public.trg_attendance_cache_keep_stale()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.invalidated_at := OLD.invalidated_at;
  IF OLD.invalidated_at IS NOT NULL AND OLD.invalidated_at > NEW.computed_at THEN
    NEW.stale := true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS attendance_cache_keep_stale ON public.attendance_month_cache;
CREATE TRIGGER attendance_cache_keep_stale
BEFORE UPDATE ON public.attendance_month_cache
FOR EACH ROW
WHEN (pg_trigger_depth() = 0)
EXECUTE FUNCTION public.trg_attendance_cache_keep_stale();

-- ---------------------------------------------------------------------------
-- 3. Triggers
--    Windows mirror what MonthlyHoursReport fetches for a month M:
--      punches   from the Monday ≥15 days before M starts to 36h after M ends
--                → a punch on day d can affect months (d - 2 days) .. (d + 22 days)
--      leaves    from 45 days before M starts
--                → a leave can affect months (start - 2 days) .. (end + 46 days)
--      holidays  the month itself (plus neighbours for weekly rules)
--      GPS       the month itself; only late-synced points for past months
--                (current-month rows are short-lived in the app anyway)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_attendance_cache_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d date;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.user_id IS NOT NULL AND NEW."timestamp" IS NOT NULL THEN
    d := (NEW."timestamp" AT TIME ZONE 'Asia/Kolkata')::date;
    PERFORM public.mark_attendance_month_cache_stale(NEW.user_id, d - 2, d + 22);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.user_id IS NOT NULL AND OLD."timestamp" IS NOT NULL THEN
    d := (OLD."timestamp" AT TIME ZONE 'Asia/Kolkata')::date;
    PERFORM public.mark_attendance_month_cache_stale(OLD.user_id, d - 2, d + 22);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS attendance_cache_events ON public.attendance_events;
CREATE TRIGGER attendance_cache_events
AFTER INSERT OR UPDATE OR DELETE ON public.attendance_events
FOR EACH ROW EXECUTE FUNCTION public.trg_attendance_cache_events();

CREATE OR REPLACE FUNCTION public.trg_attendance_cache_leaves()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.user_id IS NOT NULL AND NEW.start_date IS NOT NULL THEN
    PERFORM public.mark_attendance_month_cache_stale(
      NEW.user_id, NEW.start_date::date - 2, COALESCE(NEW.end_date, NEW.start_date)::date + 46);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.user_id IS NOT NULL AND OLD.start_date IS NOT NULL THEN
    PERFORM public.mark_attendance_month_cache_stale(
      OLD.user_id, OLD.start_date::date - 2, COALESCE(OLD.end_date, OLD.start_date)::date + 46);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS attendance_cache_leaves ON public.leave_requests;
CREATE TRIGGER attendance_cache_leaves
AFTER INSERT OR UPDATE OR DELETE ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.trg_attendance_cache_leaves();

CREATE OR REPLACE FUNCTION public.trg_attendance_cache_user_holidays()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.user_id IS NOT NULL AND NEW.holiday_date IS NOT NULL THEN
    PERFORM public.mark_attendance_month_cache_stale(NEW.user_id, NEW.holiday_date - 7, NEW.holiday_date + 22);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.user_id IS NOT NULL AND OLD.holiday_date IS NOT NULL THEN
    PERFORM public.mark_attendance_month_cache_stale(OLD.user_id, OLD.holiday_date - 7, OLD.holiday_date + 22);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS attendance_cache_user_holidays ON public.user_holidays;
CREATE TRIGGER attendance_cache_user_holidays
AFTER INSERT OR UPDATE OR DELETE ON public.user_holidays
FOR EACH ROW EXECUTE FUNCTION public.trg_attendance_cache_user_holidays();

-- GPS points arrive every few minutes per tracked employee. Only points that
-- land in an already-finished month (offline phones syncing late) can change a
-- long-lived cached row, so the WHEN clause skips the trigger for everything else.
CREATE OR REPLACE FUNCTION public.trg_attendance_cache_route_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d date;
BEGIN
  d := (NEW."timestamp" AT TIME ZONE 'Asia/Kolkata')::date;
  PERFORM public.mark_attendance_month_cache_stale(NEW.user_id::uuid, d, d);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS attendance_cache_route_history ON public.route_history;
CREATE TRIGGER attendance_cache_route_history
AFTER INSERT ON public.route_history
FOR EACH ROW
WHEN (NEW.user_id IS NOT NULL
      AND NEW."timestamp" < (date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'))
EXECUTE FUNCTION public.trg_attendance_cache_route_history();

REVOKE ALL ON FUNCTION public.trg_attendance_cache_events() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_attendance_cache_leaves() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_attendance_cache_user_holidays() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_attendance_cache_route_history() FROM PUBLIC, anon, authenticated;
