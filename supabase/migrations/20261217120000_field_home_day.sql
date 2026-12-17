-- Home-to-home field day + travel reimbursement
--
-- Field staff punch in at home, Site In / Site Out at each site, and punch out at home.
--   T1 = punch-in -> first site-in, T2 = last site-out -> punch-out, W1 = first site-in -> last site-out
--   final worked = W1 + T            when T = T1 + T2 <= allowance (default 90 min)
--                = W1 - (T - allowance) otherwise
-- The calculation lives in utils/fieldHomeDay.ts; this migration adds the columns and the table that
-- store it, makes home punches valid for the server geofence check, and reconciles
-- reimbursement_claims with services/reimbursementEngine.ts (the live table lacks claim_month,
-- gross_amount, net_amount, vehicle_breakdown and computation_log, so the rollup never wrote a row).
--
-- Settings (settings.attendance_settings -> field, stored snake_case):
--   enable_home_to_home_day, home_travel_allowance_minutes, home_radius_meters, enforce_geofence

-- ---------------------------------------------------------------------------
-- 1. Where a punch was made
-- ---------------------------------------------------------------------------
ALTER TABLE public.attendance_events
  ADD COLUMN IF NOT EXISTS location_kind text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_events_location_kind_check') THEN
    ALTER TABLE public.attendance_events
      ADD CONSTRAINT attendance_events_location_kind_check
      CHECK (location_kind IS NULL OR location_kind IN ('home', 'site', 'other'));
  END IF;
END $$;

-- The app already checks loc.type === 'home'; the column never existed.
ALTER TABLE public.locations
  ADD COLUMN IF NOT EXISTS type text;

-- ---------------------------------------------------------------------------
-- 2. Server geofence flag: a field staffer's punch-in / punch-out at their registered home is valid
--    when the home-to-home day is switched on. Otherwise identical to 20261215120000.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flag_attendance_geofence()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid         uuid := auth.uid();
  v_ts          timestamptz;
  v_lat         double precision;
  v_lng         double precision;
  v_type        text;
  v_severity    text;
  v_site_id     text;
  v_site_name   text;
  v_site_dist   double precision;
  v_field       jsonb;
  v_home_mode   boolean;
  v_home_radius double precision;
BEGIN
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
      IF EXISTS (
        SELECT 1 FROM public.locations l
        WHERE l.latitude IS NOT NULL AND l.longitude IS NOT NULL
          AND lower(coalesce(l.name, '')) NOT LIKE '%home%'
          AND coalesce(l.type, '') <> 'home'
          AND public.geo_distance_m(v_lat, v_lng, l.latitude::double precision, l.longitude::double precision)
              <= coalesce(nullif(l.radius::double precision, 0), 300)
      ) THEN
        RETURN NEW;
      END IF;

      -- Home-to-home field day: start / end of day at the registered home.
      IF NEW.type IN ('punch-in', 'punch-out') THEN
        SELECT s.attendance_settings->'field' INTO v_field FROM public.settings s WHERE s.id = 'singleton';
        v_home_mode := coalesce((v_field->>'enable_home_to_home_day')::boolean,
                                (v_field->>'enableHomeToHomeDay')::boolean, false);
        v_home_radius := coalesce(nullif((v_field->>'home_radius_meters')::double precision, 0),
                                  nullif((v_field->>'homeRadiusMeters')::double precision, 0), 200);
        IF v_home_mode AND EXISTS (
          SELECT 1 FROM public.users u
          WHERE u.id = NEW.user_id
            AND u.home_latitude IS NOT NULL AND u.home_longitude IS NOT NULL
            AND public.resolve_user_staff_category(u.role_id) = 'field'
            AND public.geo_distance_m(v_lat, v_lng, u.home_latitude::double precision, u.home_longitude::double precision)
                <= v_home_radius
        ) THEN
          RETURN NEW;
        END IF;
      END IF;

      v_type := 'GEO_FENCE_VIOLATION';
      v_severity := 'Medium';

      SELECT l.id::text, l.name,
             public.geo_distance_m(v_lat, v_lng, l.latitude::double precision, l.longitude::double precision)
        INTO v_site_id, v_site_name, v_site_dist
      FROM public.user_locations ul
      JOIN public.locations l ON l.id = ul.location_id
      WHERE ul.user_id = NEW.user_id
        AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
        AND lower(coalesce(l.name, '')) NOT LIKE '%home%'
        AND coalesce(l.type, '') <> 'home'
      ORDER BY 3
      LIMIT 1;
    END IF;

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

-- ---------------------------------------------------------------------------
-- 3. One row per field staffer per day
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_travel_reviewer(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = p_user_id
      AND (lower(u.role_id) IN ('admin', 'super_admin', 'superadmin', 'developer', 'hr', 'hr_ops',
                                'finance', 'finance_manager', 'management',
                                'operation_manager', 'operations_manager')
           OR lower(u.role_id) LIKE '%director%')
  );
$$;

CREATE TABLE IF NOT EXISTS public.field_day_summary (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date             date NOT NULL,                     -- IST calendar day

  home_out_at           timestamptz,                       -- punch-in (home)
  first_site_in         timestamptz,
  last_site_out         timestamptz,
  home_in_at            timestamptz,                       -- punch-out (home)

  t1_minutes            integer NOT NULL DEFAULT 0,
  t2_minutes            integer NOT NULL DEFAULT 0,
  travel_minutes        integer NOT NULL DEFAULT 0,
  break_minutes         integer NOT NULL DEFAULT 0,
  w1_minutes            integer NOT NULL DEFAULT 0,
  allowance_minutes     integer NOT NULL DEFAULT 90,
  adjustment_minutes    integer NOT NULL DEFAULT 0,        -- + credited travel / - deducted excess
  final_worked_minutes  integer NOT NULL DEFAULT 0,
  site_visits           integer NOT NULL DEFAULT 0,

  km_home_to_site       numeric(8, 2) NOT NULL DEFAULT 0,
  km_site_to_site       numeric(8, 2) NOT NULL DEFAULT 0,
  km_site_to_home       numeric(8, 2) NOT NULL DEFAULT 0,
  total_km              numeric(8, 2) NOT NULL DEFAULT 0,  -- GPS, as computed
  approved_km           numeric(8, 2),                     -- reviewer override; null = use total_km
  km_override_reason    text,

  vehicle_type          text,
  rate_per_km           numeric(8, 2),
  amount                numeric(10, 2) NOT NULL DEFAULT 0, -- (approved_km ?? total_km) * rate_per_km

  flags                 text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'rejected', 'paid')),
  reviewed_by           uuid REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at           timestamptz,
  review_note           text,

  computed_at           timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_day_summary_one_per_day UNIQUE (user_id, work_date)
);

CREATE INDEX IF NOT EXISTS idx_field_day_summary_date ON public.field_day_summary (work_date DESC);
CREATE INDEX IF NOT EXISTS idx_field_day_summary_status ON public.field_day_summary (status) WHERE status = 'draft';

-- The staffer's own phone writes the computed day; only reviewers (or the reporting manager) may
-- approve, override km or touch a reviewed row. Recomputing an approved day is refused.
CREATE OR REPLACE FUNCTION public.guard_field_day_summary()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reviewer boolean;
BEGIN
  NEW.updated_at := now();
  IF v_uid IS NULL THEN RETURN NEW; END IF;  -- service role / server jobs

  v_reviewer := public.is_travel_reviewer(v_uid)
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.reporting_manager_id = v_uid);

  IF v_reviewer AND NEW.user_id IS DISTINCT FROM v_uid THEN
    IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'draft' THEN
      NEW.reviewed_by := v_uid;
      NEW.reviewed_at := now();
    END IF;
    RETURN NEW;
  END IF;

  -- Owner path.
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'This day has already been reviewed and can no longer be recomputed.';
  END IF;
  NEW.status := 'draft';
  NEW.reviewed_by := NULL;
  NEW.reviewed_at := NULL;
  NEW.review_note := NULL;
  NEW.approved_km := NULL;
  NEW.km_override_reason := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_field_day_summary ON public.field_day_summary;
CREATE TRIGGER trg_guard_field_day_summary
  BEFORE INSERT OR UPDATE ON public.field_day_summary
  FOR EACH ROW EXECUTE FUNCTION public.guard_field_day_summary();

ALTER TABLE public.field_day_summary ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS field_day_summary_select ON public.field_day_summary;
CREATE POLICY field_day_summary_select ON public.field_day_summary
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_travel_reviewer(auth.uid())
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = field_day_summary.user_id AND u.reporting_manager_id = auth.uid())
  );

DROP POLICY IF EXISTS field_day_summary_insert ON public.field_day_summary;
CREATE POLICY field_day_summary_insert ON public.field_day_summary
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() OR public.is_travel_reviewer(auth.uid()));

DROP POLICY IF EXISTS field_day_summary_update ON public.field_day_summary;
CREATE POLICY field_day_summary_update ON public.field_day_summary
  FOR UPDATE TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_travel_reviewer(auth.uid())
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = field_day_summary.user_id AND u.reporting_manager_id = auth.uid())
  );

-- ---------------------------------------------------------------------------
-- 4. reimbursement_claims: add the columns services/reimbursementEngine.ts writes
--    (the table is empty in production, verified 2026-12-17)
-- ---------------------------------------------------------------------------
ALTER TABLE public.reimbursement_claims
  ADD COLUMN IF NOT EXISTS claim_month        date,
  ADD COLUMN IF NOT EXISTS total_days_tracked integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_km           numeric(10, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reimbursable_km    numeric(10, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gross_amount       numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_amount         numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vehicle_breakdown  jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS computation_log    jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.reimbursement_claims DROP CONSTRAINT IF EXISTS reimbursement_claims_status_check;
ALTER TABLE public.reimbursement_claims
  ADD CONSTRAINT reimbursement_claims_status_check
  CHECK (status IN ('draft', 'computed', 'submitted', 'approved', 'paid', 'rejected'));

CREATE UNIQUE INDEX IF NOT EXISTS reimbursement_claims_user_claim_month
  ON public.reimbursement_claims (user_id, claim_month);

-- ---------------------------------------------------------------------------
-- 5. Permissions (roles.permissions overrides the app defaults, so grant here too)
-- ---------------------------------------------------------------------------
UPDATE public.roles
SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(coalesce(permissions, ARRAY[]::text[]) || ARRAY['view_my_travel']) AS p)
WHERE lower(id) IN ('field_staff', 'field_officer', 'technical_reliever', 'business_developer', 'bd',
                    'operation_manager', 'operations_manager', 'admin', 'developer', 'management');

UPDATE public.roles
SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(coalesce(permissions, ARRAY[]::text[]) || ARRAY['approve_travel_reimbursement']) AS p)
WHERE lower(id) IN ('finance', 'finance_manager', 'operation_manager', 'operations_manager', 'admin', 'developer', 'management');

-- To undo:
--   DROP TABLE IF EXISTS public.field_day_summary;
--   DROP FUNCTION IF EXISTS public.guard_field_day_summary();
--   DROP FUNCTION IF EXISTS public.is_travel_reviewer(uuid);
--   ALTER TABLE public.attendance_events DROP COLUMN IF EXISTS location_kind;
--   ALTER TABLE public.locations DROP COLUMN IF EXISTS type;
--   then re-run 20261215120000_server_geofence_flag.sql to restore the previous trigger function.
