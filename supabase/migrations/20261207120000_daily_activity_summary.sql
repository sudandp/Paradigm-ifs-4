-- ============================================================================
-- Daily activity summary: one row per user per day (travel KM, travel minutes,
-- footsteps), so the Leave Dashboard loads ~31 small rows per month instead of
-- downloading every GPS route point (up to 15k rows, 15 sequential pages).
--
-- The math mirrors utils/attendanceCalculations.ts → calculateDailyPathTravelKm
-- and calculateDailyTravelKm, plus the footstep vehicle deduction in
-- pages/leaves/LeaveDashboard.tsx. If you change one, change the other.
--
-- Day boundary: Asia/Kolkata calendar day.
--
-- Filled by:
--   * nightly pg_cron job (last 7 days, catches late offline GPS syncs)
--   * refresh_my_daily_activity() — the dashboard calls it for past days it had
--     to compute live, so the table self-heals without a manual backfill
--   * optional one-off backfill (see bottom of file)
--
-- The app falls back to live calculation if this migration is not applied.
-- Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_activity_summary (
    user_id          uuid        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    activity_date    date        NOT NULL,
    travel_km        numeric(10,2) NOT NULL DEFAULT 0,
    vehicle_km       numeric(10,2) NOT NULL DEFAULT 0,
    travel_minutes   integer     NOT NULL DEFAULT 0,
    raw_steps        integer     NOT NULL DEFAULT 0,
    steps            integer     NOT NULL DEFAULT 0,
    event_count      integer     NOT NULL DEFAULT 0,
    route_point_count integer    NOT NULL DEFAULT 0,
    computed_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, activity_date)
);

ALTER TABLE public.daily_activity_summary ENABLE ROW LEVEL SECURITY;

-- Direct reads: own rows only (cheap). Managers/admins read via
-- get_daily_activity(), which checks access once instead of per row.
DROP POLICY IF EXISTS "Users read own daily activity" ON public.daily_activity_summary;
CREATE POLICY "Users read own daily activity"
ON public.daily_activity_summary FOR SELECT TO authenticated
USING (user_id = auth.uid());

REVOKE ALL ON public.daily_activity_summary FROM anon;
GRANT SELECT ON public.daily_activity_summary TO authenticated;
GRANT ALL ON public.daily_activity_summary TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Helpers (same constants as utils/locationUtils.ts & attendanceCalculations.ts)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activity_haversine_m(lat1 float8, lon1 float8, lat2 float8, lon2 float8)
RETURNS float8 LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT 6371000 * 2 * atan2(
    sqrt(
      sin(radians(lat2 - lat1) / 2) ^ 2 +
      cos(radians(lat1)) * cos(radians(lat2)) * sin(radians(lon2 - lon1) / 2) ^ 2
    ),
    sqrt(1 - (
      sin(radians(lat2 - lat1) / 2) ^ 2 +
      cos(radians(lat1)) * cos(radians(lat2)) * sin(radians(lon2 - lon1) / 2) ^ 2
    ))
  );
$$;

-- Emulator defaults (Googleplex, Cupertino) and Null Island
CREATE OR REPLACE FUNCTION public.activity_is_mock_coord(lat float8, lng float8)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lat IS NULL OR lng IS NULL
      OR (lat = 0 AND lng = 0)
      OR (abs(lat - 37.422) < 0.1 AND abs(lng + 122.084) < 0.1)
      OR (abs(lat - 37.331) < 0.1 AND abs(lng + 122.030) < 0.1);
$$;

-- ---------------------------------------------------------------------------
-- 3. Compute one user-day (pure read; no writes)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_daily_activity(p_user_id uuid, p_day date)
RETURNS public.daily_activity_summary
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start timestamptz := (p_day::timestamp AT TIME ZONE 'Asia/Kolkata');
  v_end   timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
  r record;
  -- deduped points
  d_lat float8[] := '{}'; d_lng float8[] := '{}'; d_ts timestamptz[] := '{}'; d_ev boolean[] := '{}';
  -- radius-filtered
  f_lat float8[] := '{}'; f_lng float8[] := '{}'; f_ts timestamptz[] := '{}';
  -- speed-cleaned
  c_lat float8[] := '{}'; c_lng float8[] := '{}'; c_ts timestamptz[] := '{}';
  n int; i int;
  v_med_lat float8; v_med_lng float8;
  v_dist float8; v_dt float8; v_speed float8;
  v_total float8 := 0; v_vehicle float8 := 0;
  v_saved float8; v_has_saved boolean;
  v_route_count int; v_event_count int; v_raw_steps int;
  v_km numeric(10,2) := 0; v_vehicle_km numeric(10,2) := 0; v_minutes int := 0;
  v_vdist float8; v_fake int; v_steps int;
  v_has_vehicle boolean := false;
  res public.daily_activity_summary;
BEGIN
  SELECT count(*), coalesce(max(CASE WHEN e.steps::numeric > 0 THEN e.steps::numeric END), 0)::int
    INTO v_event_count, v_raw_steps
  FROM public.attendance_events e
  WHERE e.user_id = p_user_id AND e."timestamp" >= v_start AND e."timestamp" < v_end;

  SELECT count(*) INTO v_route_count
  FROM public.route_history h
  WHERE h.user_id = p_user_id AND h."timestamp" >= v_start AND h."timestamp" < v_end;

  IF v_route_count = 0 THEN
    -- calculateDailyTravelKm(): saved travel_distance first, else punch-to-punch
    SELECT coalesce(sum(e.travel_distance::float8), 0), count(*) > 0
      INTO v_saved, v_has_saved
    FROM public.attendance_events e
    WHERE e.user_id = p_user_id AND e."timestamp" >= v_start AND e."timestamp" < v_end
      AND e.travel_distance::float8 > 0 AND e.travel_distance::float8 <= 500;

    IF v_has_saved AND v_saved <= 1000 THEN
      v_km := round(v_saved::numeric, 2);
    ELSE
      v_total := 0;
      SELECT coalesce(sum(seg), 0) INTO v_total FROM (
        SELECT public.activity_haversine_m(lat, lng,
                 lead(lat) OVER w, lead(lng) OVER w) / 1000 AS seg
        FROM (
          SELECT e.latitude::float8 AS lat, e.longitude::float8 AS lng, e."timestamp" AS ts
          FROM public.attendance_events e
          WHERE e.user_id = p_user_id AND e."timestamp" >= v_start AND e."timestamp" < v_end
            AND e.type IN ('punch-in', 'punch-out')
            AND coalesce(e.latitude::float8, 0) <> 0 AND coalesce(e.longitude::float8, 0) <> 0
            AND NOT public.activity_is_mock_coord(e.latitude::float8, e.longitude::float8)
        ) p
        WINDOW w AS (ORDER BY ts)
      ) s
      WHERE seg IS NOT NULL AND seg <= 500;
      v_km := round(v_total::numeric, 2);
    END IF;
    v_minutes := 0;
  ELSE
    -- calculateDailyPathTravelKm()
    n := 0;
    FOR r IN
      SELECT lat, lng, ts, is_event FROM (
        SELECT e.latitude::float8 AS lat, e.longitude::float8 AS lng,
               date_trunc('milliseconds', e."timestamp") AS ts, true AS is_event, 0 AS src, e."timestamp" AS ots
        FROM public.attendance_events e
        WHERE e.user_id = p_user_id AND e."timestamp" >= v_start AND e."timestamp" < v_end
          AND coalesce(e.latitude::float8, 0) <> 0 AND coalesce(e.longitude::float8, 0) <> 0
        UNION ALL
        SELECT h.latitude::float8, h.longitude::float8,
               date_trunc('milliseconds', h."timestamp"), false, 1, h."timestamp"
        FROM public.route_history h
        WHERE h.user_id = p_user_id AND h."timestamp" >= v_start AND h."timestamp" < v_end
          AND coalesce(h.latitude, 0) <> 0 AND coalesce(h.longitude, 0) <> 0
      ) x
      WHERE NOT public.activity_is_mock_coord(lat, lng)
      ORDER BY ts, src, ots
    LOOP
      -- Dedupe: drop consecutive points within 5 m unless either is an event
      IF n = 0 OR r.is_event OR d_ev[n]
         OR public.activity_haversine_m(d_lat[n], d_lng[n], r.lat, r.lng) > 5 THEN
        n := n + 1;
        d_lat[n] := r.lat; d_lng[n] := r.lng; d_ts[n] := r.ts; d_ev[n] := r.is_event;
      END IF;
    END LOOP;

    IF n >= 2 THEN
      -- Outlier gate 1: drop points > 150 km from the median centroid
      SELECT x INTO v_med_lat FROM unnest(d_lat) x ORDER BY x OFFSET (n / 2) LIMIT 1;
      SELECT x INTO v_med_lng FROM unnest(d_lng) x ORDER BY x OFFSET (n / 2) LIMIT 1;
      FOR i IN 1..n LOOP
        IF public.activity_haversine_m(v_med_lat, v_med_lng, d_lat[i], d_lng[i]) <= 150000 THEN
          f_lat := f_lat || d_lat[i]; f_lng := f_lng || d_lng[i]; f_ts := f_ts || d_ts[i];
        END IF;
      END LOOP;

      n := coalesce(array_length(f_lat, 1), 0);
      IF n >= 2 THEN
        -- Outlier gate 2: drop hops > 200 m implying > 150 km/h
        c_lat := ARRAY[f_lat[1]]; c_lng := ARRAY[f_lng[1]]; c_ts := ARRAY[f_ts[1]];
        FOR i IN 2..n LOOP
          v_dist := public.activity_haversine_m(c_lat[array_length(c_lat,1)], c_lng[array_length(c_lng,1)], f_lat[i], f_lng[i]);
          v_dt := extract(epoch FROM f_ts[i] - c_ts[array_length(c_ts,1)]);
          CONTINUE WHEN v_dt <= 0;
          v_speed := (v_dist / v_dt) * 3.6;
          CONTINUE WHEN v_dist > 200 AND v_speed > 150;
          c_lat := c_lat || f_lat[i]; c_lng := c_lng || f_lng[i]; c_ts := c_ts || f_ts[i];
        END LOOP;

        n := array_length(c_lat, 1);
        IF n >= 2 THEN
          FOR i IN 1..(n - 1) LOOP
            v_dist := public.activity_haversine_m(c_lat[i], c_lng[i], c_lat[i+1], c_lng[i+1]);
            v_dt := extract(epoch FROM c_ts[i+1] - c_ts[i]);
            v_total := v_total + v_dist;
            IF v_dt > 0 AND (v_dist / v_dt) * 3.6 > 12 THEN
              v_vehicle := v_vehicle + v_dist;
            END IF;
          END LOOP;
          v_km := round((v_total / 1000)::numeric, 2);
          v_vehicle_km := round((v_vehicle / 1000)::numeric, 2);
          v_has_vehicle := true;
          v_minutes := greatest(0, floor(extract(epoch FROM c_ts[n] - c_ts[1]) / 60))::int;
        END IF;
      END IF;
    END IF;
  END IF;

  -- Footsteps: highest pedometer value of the day, minus vehicle "fake steps"
  -- (capped at 20% of recorded steps, 25 steps per vehicle km)
  v_vdist := CASE WHEN v_has_vehicle THEN v_vehicle_km ELSE 0 END;
  IF coalesce(v_vdist, 0) = 0 AND v_km > 3 THEN
    v_vdist := v_km - 3;
  END IF;
  v_steps := v_raw_steps;
  IF v_vdist > 0 THEN
    v_fake := least(floor(v_raw_steps * 0.20), floor(v_vdist * 25))::int;
    v_steps := greatest(0, v_raw_steps - v_fake);
  END IF;

  res.user_id := p_user_id;
  res.activity_date := p_day;
  res.travel_km := v_km;
  res.vehicle_km := v_vehicle_km;
  res.travel_minutes := v_minutes;
  res.raw_steps := v_raw_steps;
  res.steps := v_steps;
  res.event_count := v_event_count;
  res.route_point_count := v_route_count;
  res.computed_at := now();
  RETURN res;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Refresh (writes). Only days with attendance events are summarised —
--    the dashboard only shows days that have events.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_daily_activity(
  p_from date, p_to date, p_user_ids uuid[] DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pair record;
  cnt int := 0;
BEGIN
  FOR pair IN
    SELECT DISTINCT e.user_id, (e."timestamp" AT TIME ZONE 'Asia/Kolkata')::date AS d
    FROM public.attendance_events e
    WHERE e."timestamp" >= (p_from::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND e."timestamp" <  ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
      AND (p_user_ids IS NULL OR e.user_id = ANY(p_user_ids))
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = e.user_id)
  LOOP
    INSERT INTO public.daily_activity_summary
    SELECT (public.compute_daily_activity(pair.user_id, pair.d)).*
    ON CONFLICT (user_id, activity_date) DO UPDATE SET
      travel_km = EXCLUDED.travel_km,
      vehicle_km = EXCLUDED.vehicle_km,
      travel_minutes = EXCLUDED.travel_minutes,
      raw_steps = EXCLUDED.raw_steps,
      steps = EXCLUDED.steps,
      event_count = EXCLUDED.event_count,
      route_point_count = EXCLUDED.route_point_count,
      computed_at = EXCLUDED.computed_at;
    cnt := cnt + 1;
  END LOOP;
  RETURN cnt;
END;
$$;

-- Self-service refresh for one user (self, admin or manager), past days only,
-- max 62 days per call. Values come from DB data, so callers cannot inject numbers.
CREATE OR REPLACE FUNCTION public.refresh_my_daily_activity(
  p_user_id uuid, p_from date, p_to date
)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_to date := least(p_to, v_today - 1);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF NOT (
    p_user_id = v_uid
    OR public.check_is_admin()
    OR EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = p_user_id
        AND v_uid IN (u.reporting_manager_id, u.reporting_manager_2_id, u.reporting_manager_3_id)
    )
  ) THEN
    RAISE EXCEPTION 'not allowed';
  END IF;
  IF p_from > v_to OR v_to - p_from > 62 THEN
    RETURN 0;
  END IF;
  RETURN public.refresh_daily_activity(p_from, v_to, ARRAY[p_user_id]);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Fast read with a single access check (same rules as get_latest_locations)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_daily_activity(p_user_id uuid, p_from date, p_to date)
RETURNS SETOF public.daily_activity_summary
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.*
  FROM public.daily_activity_summary s
  WHERE s.user_id = p_user_id
    AND s.activity_date BETWEEN p_from AND p_to
    AND auth.uid() IS NOT NULL
    AND (
      p_user_id = auth.uid()
      OR public.check_is_admin()
      OR EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = p_user_id
          AND auth.uid() IN (u.reporting_manager_id, u.reporting_manager_2_id, u.reporting_manager_3_id)
      )
      OR p_user_id IN (SELECT public.get_my_visible_user_ids())
    )
  ORDER BY s.activity_date;
$$;

REVOKE ALL ON FUNCTION public.compute_daily_activity(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_daily_activity(date, date, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_my_daily_activity(uuid, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_daily_activity(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_daily_activity(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.refresh_daily_activity(date, date, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.refresh_my_daily_activity(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_daily_activity(uuid, date, date) TO authenticated, service_role;

-- Per-day lookups use the existing indexes idx_attendance_events_user_ts and
-- idx_route_history_user_timestamp (user_id, "timestamp" DESC).

-- ---------------------------------------------------------------------------
-- 6. Nightly refresh at 01:00 IST (19:30 UTC): last 7 days
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$
BEGIN
    PERFORM cron.unschedule('daily-activity-summary-nightly');
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

SELECT cron.schedule(
    'daily-activity-summary-nightly',
    '30 19 * * *',
    $cron$
    SELECT public.refresh_daily_activity(
      ((now() AT TIME ZONE 'Asia/Kolkata')::date - 7),
      ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)
    );
    $cron$
);

-- ---------------------------------------------------------------------------
-- 7. Optional one-off backfill (run in SQL editor, one month per statement):
--   SELECT public.refresh_daily_activity('2026-10-01', '2026-10-31');
--   SELECT public.refresh_daily_activity('2026-11-01', '2026-11-30');
--   SELECT public.refresh_daily_activity('2026-12-01', (now() AT TIME ZONE 'Asia/Kolkata')::date - 1);
-- ---------------------------------------------------------------------------
