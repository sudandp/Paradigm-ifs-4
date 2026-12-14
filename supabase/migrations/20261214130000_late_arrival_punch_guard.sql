-- Late-arrival gate: database-level enforcement
--
-- The app's full-screen gate (components/attendance/LateArrivalGate.tsx) can be bypassed by an old
-- app build or a direct API call, because punches are inserted straight into attendance_events.
-- This BEFORE INSERT trigger refuses an office-staff punch-in after the cutoff unless the person
-- has unlocked today (late_arrival_requests row still within access_until) or has leave for today.
--
-- Mirrors utils/lateArrivalGate.ts + src/api/controllers/lateArrival.controller.ts. Settings are
-- read from settings.attendance_settings (saved snake_case): late_arrival_gate and
-- missed_checkout_config.role_mapping.
--
-- Not checked (always allowed):
--   * punches inserted for someone else (manager/admin entries, permission & correction approvals)
--   * server / service-role inserts (auth.uid() is null: biometric sync, auto punch-out, scripts)
--   * punch-out / break / non-punch-in events
--   * offline punches synced later (client_revision set and captured > 10 min ago): allowed, but
--     recorded in late_arrival_requests as method 'offline' so management sees them.
-- Error text starts with LATE_ARRIVAL_BLOCKED so the app can recognise it.

-- Allow the 'offline' method for flagged offline punches.
ALTER TABLE public.late_arrival_requests DROP CONSTRAINT IF EXISTS late_arrival_requests_method_check;
ALTER TABLE public.late_arrival_requests
    ADD CONSTRAINT late_arrival_requests_method_check CHECK (method IN ('email', 'permission', 'leave', 'skip', 'offline'));

CREATE OR REPLACE FUNCTION public._jsonb_text_array_has_ci(p_arr jsonb, p_val text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN jsonb_typeof(p_arr) = 'array'
    THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_arr) e WHERE lower(trim(e)) = lower(trim(p_val)))
    ELSE false END;
$$;

-- 'office' | 'admin' | 'exempt' (same rules as classifyLateArrivalRole in utils/lateArrivalGate.ts)
CREATE OR REPLACE FUNCTION public.late_arrival_role_class(p_role text, p_settings jsonb)
RETURNS text
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  v_role    text := lower(trim(coalesce(p_role, '')));
  v_norm    text := regexp_replace(lower(trim(coalesce(p_role, ''))), '[\s_-]+', '', 'g');
  v_cfg     jsonb := coalesce(p_settings->'late_arrival_gate', '{}'::jsonb);
  v_map     jsonb := coalesce(p_settings#>'{missed_checkout_config,role_mapping}', p_settings->'role_mapping', '{}'::jsonb);
  v_skip    jsonb := coalesce(v_cfg->'skip_roles', '["admin"]'::jsonb);
BEGIN
  IF v_role = '' OR v_role = 'unverified' THEN RETURN 'exempt'; END IF;

  IF public._jsonb_text_array_has_ci(v_map->'management', v_role)
     OR v_norm = 'management' OR v_norm LIKE '%director%' OR v_norm = 'superadmin' OR v_norm LIKE 'chief%'
     OR v_norm IN ('ceo', 'coo', 'cto', 'cfo', 'cxo')
     OR public._jsonb_text_array_has_ci(v_cfg->'exempt_roles', v_role) THEN
    RETURN 'exempt';
  END IF;

  IF public._jsonb_text_array_has_ci(v_skip, v_role) OR public._jsonb_text_array_has_ci(v_map->'admin', v_role) THEN
    RETURN 'admin';
  END IF;
  IF public._jsonb_text_array_has_ci(v_map->'office', v_role) THEN RETURN 'office'; END IF;
  IF public._jsonb_text_array_has_ci(v_map->'field', v_role) OR public._jsonb_text_array_has_ci(v_map->'site', v_role) THEN
    RETURN 'exempt';
  END IF;
  IF jsonb_typeof(v_map->'office') = 'array' AND jsonb_array_length(v_map->'office') > 0 THEN RETURN 'exempt'; END IF;

  IF v_role IN ('hr', 'finance', 'developer', 'hr_ops', 'back_office_staff', 'accountant', 'senior_accountant',
                'accounts_executive', 'accounts_excitative', 'accounts_excitative_invoice', 'finance_manager',
                'hr_onboarding', 'hr_recruitment', 'auditor', 'facility_executive', 'pantry_boy', 'iot_architect')
     OR v_role ~ '(account|finance|audit|billing|office|reception|pantry|developer)'
     OR v_role LIKE 'hr\_%' THEN
    RETURN 'office';
  END IF;
  RETURN 'exempt';
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_late_arrival_gate()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid        uuid := auth.uid();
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
  -- Only a person's own punch-in.
  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN RETURN NEW; END IF;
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

DROP TRIGGER IF EXISTS trg_enforce_late_arrival_gate ON public.attendance_events;
CREATE TRIGGER trg_enforce_late_arrival_gate
  BEFORE INSERT ON public.attendance_events
  FOR EACH ROW EXECUTE FUNCTION public.enforce_late_arrival_gate();
