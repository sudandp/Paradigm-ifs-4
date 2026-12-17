-- Late-arrival gate: close the "no login" bypass
--
-- Found 2026-12-17 (Kavya M, hr_ops, punched in at 10:10 and 10:31 without being stopped): when the
-- app's login can't be refreshed, supabase-js sends requests with the public anon key while the app
-- still shows the user as signed in. Two things then let a late punch-in through:
--   1. Policy "Allow attendance_events access" (ALL, roles public, USING/WITH CHECK true) let anyone
--      holding the anon key insert, update or delete any row.
--   2. enforce_late_arrival_gate() returned early whenever auth.uid() was NULL, treating an anon
--      request like a trusted server insert.
--
-- Fix:
--   * Writes (insert/update/delete) need a signed-in user. Behaviour for signed-in users is unchanged
--     (the open policy is kept for them); reads stay open because the native Android tracking poll
--     falls back to the anon key for its GET.
--   * The gate now skips only trusted callers (service_role key, or a direct database session with no
--     JWT such as pg_cron / SQL editor). An anon request is checked like a punch by that person.

-- 1. Policies ---------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow attendance_events access" ON public.attendance_events;

DROP POLICY IF EXISTS "attendance_events_read_open" ON public.attendance_events;
CREATE POLICY "attendance_events_read_open" ON public.attendance_events
  FOR SELECT TO public USING (true);

DROP POLICY IF EXISTS "attendance_events_insert_signed_in" ON public.attendance_events;
CREATE POLICY "attendance_events_insert_signed_in" ON public.attendance_events
  FOR INSERT TO authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "attendance_events_update_signed_in" ON public.attendance_events;
CREATE POLICY "attendance_events_update_signed_in" ON public.attendance_events
  FOR UPDATE TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "attendance_events_delete_signed_in" ON public.attendance_events;
CREATE POLICY "attendance_events_delete_signed_in" ON public.attendance_events
  FOR DELETE TO authenticated USING (true);

-- The older per-user policies were created for role public; anon can never satisfy them
-- (auth.uid() is NULL and check_is_admin() is false), so they need no change.

-- 2. Gate trigger -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_late_arrival_gate()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid        uuid := auth.uid();
  v_jwt_role   text := coalesce(auth.role(), '');
  v_row        jsonb := to_jsonb(NEW);
  v_settings   jsonb;
  v_cfg        jsonb;
  v_role       text;
  v_class      text;
  v_ts         timestamptz;
  v_local      timestamp;
  v_day        date;
  v_cutoff     time;
  v_access_end time;
  v_loc_ids    jsonb;
  v_offline    boolean;
  v_unlock     public.late_arrival_requests%ROWTYPE;
BEGIN
  -- Trusted callers: service_role key (API server, biometric/CCTV sync, auto punch-out) or a direct
  -- database session with no JWT. An anon-key request (expired login) is NOT trusted.
  IF v_uid IS NULL AND v_jwt_role <> 'anon' THEN RETURN NEW; END IF;
  -- A signed-in user entering a punch for someone else (manager/admin entries, approvals).
  IF v_uid IS NOT NULL AND NEW.user_id IS DISTINCT FROM v_uid THEN RETURN NEW; END IF;
  IF lower(coalesce(NEW.type, '')) NOT IN ('punch-in', 'punch_in', 'site-in', 'site_in') THEN RETURN NEW; END IF;
  IF coalesce((v_row->>'is_manual')::boolean, false) THEN RETURN NEW; END IF;

  SELECT attendance_settings INTO v_settings FROM public.settings WHERE id = 'singleton';
  v_cfg := coalesce(v_settings->'late_arrival_gate', '{}'::jsonb);
  IF NOT coalesce((v_cfg->>'enabled')::boolean, false) THEN RETURN NEW; END IF;

  SELECT role_id INTO v_role FROM public.users WHERE id = NEW.user_id;
  v_class := public.late_arrival_role_class(v_role, v_settings);
  IF v_class = 'exempt' THEN RETURN NEW; END IF;

  -- Head office: assigned to one of the configured locations (none configured = all office staff).
  v_loc_ids := v_cfg->'head_office_location_ids';
  IF jsonb_typeof(v_loc_ids) = 'array' AND jsonb_array_length(v_loc_ids) > 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.user_locations ul
      WHERE ul.user_id = NEW.user_id
        AND ul.location_id::text IN (SELECT jsonb_array_elements_text(v_loc_ids))
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Punch time. An online punch can't be backdated to dodge the cutoff: anything older than
  -- 10 minutes that isn't an offline sync is judged at the current time.
  v_ts := coalesce(NEW.timestamp::timestamptz, now());
  v_offline := (v_row->>'client_revision') IS NOT NULL AND v_ts < now() - interval '10 minutes';
  IF NOT v_offline AND v_ts < now() - interval '10 minutes' THEN v_ts := now(); END IF;

  v_local := v_ts AT TIME ZONE 'Asia/Kolkata';
  v_day := v_local::date;
  v_cutoff := coalesce(nullif(v_cfg->>'cutoff_time', ''), '10:00')::time;
  v_access_end := coalesce(nullif(v_cfg->>'access_until_time', ''), '19:00')::time;

  IF v_local::time < v_cutoff THEN RETURN NEW; END IF;

  -- Already punched in earlier that day (e.g. before the cutoff): later punch-ins are fine.
  IF EXISTS (
    SELECT 1 FROM public.attendance_events e
    WHERE e.user_id = NEW.user_id
      AND lower(e.type) IN ('punch-in', 'punch_in', 'site-in', 'site_in')
      AND e.timestamp >= (v_day::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND e.timestamp < v_ts
  ) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_unlock FROM public.late_arrival_requests r
  WHERE r.user_id = NEW.user_id AND r.request_date = v_day;

  IF FOUND THEN
    IF v_ts < v_unlock.access_until THEN RETURN NEW; END IF;
    IF v_offline THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'LATE_ARRIVAL_BLOCKED: Late-arrival access ended at %. Punch-in is not allowed now.', to_char(v_access_end, 'HH24:MI')
      USING ERRCODE = 'P0001';
  END IF;

  -- Leave / WFH for that day lifts the gate (same rule as the server).
  IF EXISTS (
    SELECT 1 FROM public.leave_requests lr
    WHERE lr.user_id = NEW.user_id
      AND lr.start_date <= v_day AND lr.end_date >= v_day
      AND lower(coalesce(lr.status, '')) NOT IN ('rejected', 'withdrawn', 'cancelled')
      AND lower(coalesce(lr.leave_type, '')) NOT IN ('permission', 'correction', 'regularization', 'blue leave work', 'holiday work')
  ) THEN
    RETURN NEW;
  END IF;

  IF v_offline THEN
    -- Captured offline, so the gate couldn't be shown: let it in, but flag it for management.
    INSERT INTO public.late_arrival_requests (user_id, request_date, late_minutes, method, reason, access_until, status)
    VALUES (
      NEW.user_id, v_day,
      greatest(0, (extract(epoch FROM (v_local::time - v_cutoff)) / 60)::int),
      'offline', 'Punched in offline after the cutoff; synced later.',
      (v_day + v_access_end) AT TIME ZONE 'Asia/Kolkata',
      'pending'
    )
    ON CONFLICT (user_id, request_date) DO NOTHING;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'LATE_ARRIVAL_BLOCKED: You are late to the office. Please submit a late arrival request, use permission or apply leave in the app before punching in.'
    USING ERRCODE = 'P0001';
END;
$$;
