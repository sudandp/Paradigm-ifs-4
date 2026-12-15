-- Test for supabase/migrations/20261215120000_server_geofence_flag.sql
--
-- Paste the WHOLE file into the Supabase SQL editor and run it. It installs the migration (copied in
-- below; re-copy it if you change the migration) inside a
-- transaction, runs six checks against a real user and site, prints PASS/FAIL notices, and then
-- ROLLBACKs, so nothing is kept: no triggers, no test punches, no violations, no settings change.
-- If any check fails you get an error naming it (and everything is still rolled back).
--
-- Test punches use type 'break-in' so the late-arrival punch-in gate doesn't interfere.

BEGIN;

-- ===== migration (copied from supabase/migrations/20261215120000_server_geofence_flag.sql) =====
-- Server-side geofence check for punches (flag only, never blocks)
--
-- Today the geofence check runs only in the app (store/authStore.ts, "Stage 4"): the app works out
-- whether the punch is inside a site and inserts the attendance_violations row itself. An old build,
-- a modified app or a direct API call can skip that. This AFTER INSERT trigger re-checks the saved
-- coordinates of every punch and records a violation when the app didn't.
--
-- Mirrors the app's rules:
--   * only when settings.geofencing_verification_enabled is on
--   * inside = within any non-home location's radius (default 300 m); "home" sites never count
--   * violation_type 'GEO_FENCE_VIOLATION', severity 'Medium'
-- Adds one rule the app can't enforce on itself:
--   * a person's own punch saved with no coordinates -> 'GEO_MISSING_COORDINATES', severity 'High'
--
-- Never checked:
--   * manual entries (is_manual) and punches inserted for someone else (approvals, corrections)
--   * server / service-role inserts (auth.uid() is null: biometric sync, scripts, kiosks)
--
-- No double counting:
--   * the app normally logs its violation just before the punch, so the trigger skips a punch that
--     already has a matching violation (same person, within 10 minutes, about the same position)
--   * if the app's row arrives after ours (offline sync), the BEFORE INSERT trigger on
--     attendance_violations drops the duplicate
--
-- Safety: every step is wrapped in an exception handler. If anything here fails, the punch is
-- still saved and a WARNING is written to the Postgres log.

-- Great-circle distance in metres (same formula as calculateDistanceMeters in utils/locationUtils.ts).
CREATE OR REPLACE FUNCTION public.geo_distance_m(lat1 double precision, lon1 double precision,
                                                 lat2 double precision, lon2 double precision)
RETURNS double precision
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)
  ));
$$;

CREATE INDEX IF NOT EXISTS idx_attendance_violations_user_date
  ON public.attendance_violations (user_id, violation_date);

CREATE OR REPLACE FUNCTION public.flag_attendance_geofence()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_ts        timestamptz;
  v_lat       double precision;
  v_lng       double precision;
  v_type      text;
  v_severity  text;
  v_site_id   text;
  v_site_name text;
  v_site_dist double precision;
BEGIN
  -- Only a person's own, non-manual punch.
  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN RETURN NEW; END IF;
  IF coalesce(NEW.is_manual, false) THEN RETURN NEW; END IF;

  BEGIN
    IF NOT coalesce((SELECT s.geofencing_verification_enabled FROM public.settings s WHERE s.id = 'singleton'), false) THEN
      RETURN NEW;
    END IF;

    v_ts  := coalesce(NEW.timestamp::timestamptz, now());
    v_lat := NEW.latitude::double precision;
    v_lng := NEW.longitude::double precision;

    IF v_lat IS NULL OR v_lng IS NULL OR (v_lat = 0 AND v_lng = 0) THEN
      v_type := 'GEO_MISSING_COORDINATES';
      v_severity := 'High';
    ELSE
      -- Inside any work site (assigned or not, same as the app): nothing to flag.
      IF EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL
          AND lower(coalesce(l.name, '')) NOT LIKE '%home%'
          AND public.geo_distance_m(v_lat, v_lng, l.latitude::double precision, l.longitude::double precision)
              <= coalesce(nullif(l.radius::double precision, 0), 300)
      ) THEN
        RETURN NEW;
      END IF;

      v_type := 'GEO_FENCE_VIOLATION';
      v_severity := 'Medium';

      -- Nearest of the person's assigned sites, for the report.
      SELECT l.id::text, l.name,
             public.geo_distance_m(v_lat, v_lng, l.latitude::double precision, l.longitude::double precision)
        INTO v_site_id, v_site_name, v_site_dist
      FROM public.user_locations ul
      JOIN public.locations l ON l.id = ul.location_id
      WHERE ul.user_id = NEW.user_id
        AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
        AND lower(coalesce(l.name, '')) NOT LIKE '%home%'
      ORDER BY 3
      LIMIT 1;
    END IF;

    -- The app already logged this punch.
    IF EXISTS (
      SELECT 1 FROM public.attendance_violations v
      WHERE v.user_id = NEW.user_id
        AND v.violation_type = v_type
        AND v.violation_date BETWEEN v_ts - interval '10 minutes' AND v_ts + interval '10 minutes'
        AND (v_lat IS NULL
             OR v.attempted_latitude IS NULL
             OR public.geo_distance_m(v_lat, v_lng, v.attempted_latitude::double precision, v.attempted_longitude::double precision) <= 100)
    ) THEN
      RETURN NEW;
    END IF;

    INSERT INTO public.attendance_violations (
      user_id, violation_date, violation_month, violation_type, severity,
      location_name, attempted_latitude, attempted_longitude, distance_from_geofence, violation_details
    ) VALUES (
      NEW.user_id,
      v_ts,
      to_char(v_ts AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'),
      v_type,
      v_severity,
      coalesce(NEW.location_name, CASE WHEN v_type = 'GEO_MISSING_COORDINATES' THEN 'No location sent' ELSE 'Outside Geofence' END),
      v_lat,
      v_lng,
      round(v_site_dist::numeric),
      jsonb_build_object(
        'source', 'server',
        'attendanceEventId', NEW.id,
        'eventType', NEW.type,
        'appSource', NEW.source,
        'attemptedLatitude', v_lat,
        'attemptedLongitude', v_lng,
        'locationName', NEW.location_name,
        'nearestAssignedSiteId', v_site_id,
        'nearestAssignedSiteName', v_site_name,
        'distanceMeters', round(v_site_dist::numeric)
      )
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'flag_attendance_geofence: skipped event % (%): %', NEW.id, SQLSTATE, SQLERRM;
  END;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_flag_attendance_geofence ON public.attendance_events;
CREATE TRIGGER trg_flag_attendance_geofence
  AFTER INSERT ON public.attendance_events
  FOR EACH ROW EXECUTE FUNCTION public.flag_attendance_geofence();

-- Drop an app-sent geofence violation when the server already flagged the same punch
-- (happens when the app's row is synced from the offline outbox after the punch).
CREATE OR REPLACE FUNCTION public.dedupe_app_geofence_violation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.violation_type IS DISTINCT FROM 'GEO_FENCE_VIOLATION'
     OR coalesce(NEW.violation_details->>'source', '') = 'server' THEN
    RETURN NEW;
  END IF;

  BEGIN
    IF EXISTS (
      SELECT 1 FROM public.attendance_violations v
      WHERE v.user_id = NEW.user_id
        AND v.violation_type = 'GEO_FENCE_VIOLATION'
        AND v.violation_details->>'source' = 'server'
        AND v.violation_date BETWEEN coalesce(NEW.violation_date::timestamptz, now()) - interval '10 minutes'
                                 AND coalesce(NEW.violation_date::timestamptz, now()) + interval '10 minutes'
        AND (NEW.attempted_latitude IS NULL
             OR v.attempted_latitude IS NULL
             OR public.geo_distance_m(NEW.attempted_latitude::double precision, NEW.attempted_longitude::double precision,
                                      v.attempted_latitude::double precision, v.attempted_longitude::double precision) <= 100)
    ) THEN
      RETURN NULL; -- skip the duplicate; the insert succeeds with no row
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'dedupe_app_geofence_violation: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_dedupe_app_geofence_violation ON public.attendance_violations;
CREATE TRIGGER trg_dedupe_app_geofence_violation
  BEFORE INSERT ON public.attendance_violations
  FOR EACH ROW EXECUTE FUNCTION public.dedupe_app_geofence_violation();

-- To undo:
--   DROP TRIGGER IF EXISTS trg_flag_attendance_geofence ON public.attendance_events;
--   DROP TRIGGER IF EXISTS trg_dedupe_app_geofence_violation ON public.attendance_violations;
--   DROP FUNCTION IF EXISTS public.flag_attendance_geofence();
--   DROP FUNCTION IF EXISTS public.dedupe_app_geofence_violation();
-- ===== end of migration =====

DO $$
DECLARE
  v_user  uuid;
  v_site_lat double precision;
  v_site_lng double precision;
  v_far_lat double precision;
  v_far_lng double precision;
  v_before int;
  v_n int;
  v_t timestamptz := now();
BEGIN
  -- A real user with an assigned site that has coordinates.
  SELECT ul.user_id, l.latitude::double precision, l.longitude::double precision
    INTO v_user, v_site_lat, v_site_lng
  FROM public.user_locations ul JOIN public.locations l ON l.id = ul.location_id
  WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL AND lower(coalesce(l.name, '')) NOT LIKE '%home%'
  LIMIT 1;
  IF v_user IS NULL THEN RAISE EXCEPTION 'No user with an assigned site found'; END IF;

  -- A point about 50 km away from every site (fallback: open sea).
  v_far_lat := v_site_lat + 0.45;
  v_far_lng := v_site_lng + 0.45;
  IF EXISTS (SELECT 1 FROM public.locations l WHERE l.latitude IS NOT NULL
             AND public.geo_distance_m(v_far_lat, v_far_lng, l.latitude::double precision, l.longitude::double precision)
                 <= coalesce(nullif(l.radius::double precision, 0), 300)) THEN
    v_far_lat := 10.0; v_far_lng := 65.0;
  END IF;

  UPDATE public.settings SET geofencing_verification_enabled = true WHERE id = 'singleton';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  IF auth.uid() IS DISTINCT FROM v_user THEN RAISE EXCEPTION 'Could not act as the test user'; END IF;

  -- 1. Inside a site: no violation.
  SELECT count(*) INTO v_before FROM public.attendance_violations WHERE user_id = v_user;
  INSERT INTO public.attendance_events (user_id, timestamp, type, latitude, longitude)
  VALUES (v_user, v_t - interval '3 hours', 'break-in', v_site_lat, v_site_lng);
  SELECT count(*) - v_before INTO v_n FROM public.attendance_violations WHERE user_id = v_user;
  ASSERT v_n = 0, format('1 inside site: expected 0 new violations, got %s', v_n);
  RAISE NOTICE 'PASS 1: punch inside a site is not flagged';

  -- 2. Far away, app logged nothing: one server violation.
  INSERT INTO public.attendance_events (user_id, timestamp, type, latitude, longitude)
  VALUES (v_user, v_t - interval '2 hours', 'break-in', v_far_lat, v_far_lng);
  SELECT count(*) INTO v_n FROM public.attendance_violations
  WHERE user_id = v_user AND violation_details->>'source' = 'server' AND violation_type = 'GEO_FENCE_VIOLATION'
    AND violation_date = v_t - interval '2 hours';
  ASSERT v_n = 1, format('2 outside, no app row: expected 1 server violation, got %s', v_n);
  RAISE NOTICE 'PASS 2: punch outside every site is flagged by the server';

  -- 3. Far away, app logged its violation first (normal online case): no second row.
  INSERT INTO public.attendance_violations (user_id, violation_date, violation_month, violation_type, severity,
                                            attempted_latitude, attempted_longitude, location_name, violation_details)
  VALUES (v_user, v_t - interval '1 hour', to_char(v_t, 'YYYY-MM'), 'GEO_FENCE_VIOLATION', 'Medium',
          v_far_lat, v_far_lng, 'test', '{}'::jsonb);
  SELECT count(*) INTO v_before FROM public.attendance_violations WHERE user_id = v_user;
  INSERT INTO public.attendance_events (user_id, timestamp, type, latitude, longitude)
  VALUES (v_user, v_t - interval '1 hour' + interval '20 seconds', 'break-in', v_far_lat, v_far_lng);
  SELECT count(*) - v_before INTO v_n FROM public.attendance_violations WHERE user_id = v_user;
  ASSERT v_n = 0, format('3 app row first: expected no extra violation, got %s', v_n);
  RAISE NOTICE 'PASS 3: no double count when the app already logged the punch';

  -- 4. App row arriving after the server row (offline sync): dropped.
  SELECT count(*) INTO v_before FROM public.attendance_violations WHERE user_id = v_user;
  INSERT INTO public.attendance_violations (user_id, violation_date, violation_month, violation_type, severity,
                                            attempted_latitude, attempted_longitude, location_name, violation_details)
  VALUES (v_user, v_t - interval '2 hours' + interval '30 seconds', to_char(v_t, 'YYYY-MM'), 'GEO_FENCE_VIOLATION', 'Medium',
          v_far_lat, v_far_lng, 'test late app row', '{}'::jsonb);
  SELECT count(*) - v_before INTO v_n FROM public.attendance_violations WHERE user_id = v_user;
  ASSERT v_n = 0, format('4 late app row: expected it to be dropped, got %s new', v_n);
  RAISE NOTICE 'PASS 4: late app duplicate is dropped';

  -- 5. Own punch with no coordinates: High severity flag.
  INSERT INTO public.attendance_events (user_id, timestamp, type) VALUES (v_user, v_t - interval '30 minutes', 'break-in');
  SELECT count(*) INTO v_n FROM public.attendance_violations
  WHERE user_id = v_user AND violation_type = 'GEO_MISSING_COORDINATES' AND severity = 'High'
    AND violation_date = v_t - interval '30 minutes';
  ASSERT v_n = 1, format('5 no coordinates: expected 1 GEO_MISSING_COORDINATES, got %s', v_n);
  RAISE NOTICE 'PASS 5: punch without coordinates is flagged High';

  -- 6. Manual entry without coordinates: not flagged.
  SELECT count(*) INTO v_before FROM public.attendance_violations WHERE user_id = v_user;
  INSERT INTO public.attendance_events (user_id, timestamp, type, is_manual) VALUES (v_user, v_t - interval '5 hours', 'break-in', true);
  SELECT count(*) - v_before INTO v_n FROM public.attendance_violations WHERE user_id = v_user;
  ASSERT v_n = 0, format('6 manual entry: expected 0, got %s', v_n);
  RAISE NOTICE 'PASS 6: manual entries are ignored';

  RAISE NOTICE 'ALL 6 CHECKS PASSED (rolling back)';
END;
$$;

ROLLBACK;
