-- ============================================================================
-- ID cards: EPFO member import + printer error state
-- Builds on 20261130120000_id_card_printing.sql. Safe to re-run.
--
-- 1. EPFO "Active Members" CSV import
--    Matches each row to an onboarding submission (UAN -> mobile -> name+DOB),
--    stores the EPFO Member ID and the employee number printed on the card
--    (e.g. PYKRP22323260000013273 -> 3273), and fills UAN / PF number if empty.
-- 2. Printer state reported by the print agent (ribbon out, no cards, jam...),
--    shown in the app; an alert goes to the ticked teams when an error starts.
-- ============================================================================

ALTER TABLE public.onboarding_submissions
  ADD COLUMN IF NOT EXISTS epfo_member_id text,
  ADD COLUMN IF NOT EXISTS epfo_emp_no    text,
  ADD COLUMN IF NOT EXISTS epfo_synced_at timestamptz;

ALTER TABLE public.id_card_settings
  ADD COLUMN IF NOT EXISTS printer_state    jsonb,
  ADD COLUMN IF NOT EXISTS printer_state_at timestamptz;

-- ----------------------------------------------------------------------------
-- Job list now also returns the EPFO employee number (card uses it first)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_id_card_jobs();
CREATE FUNCTION public.get_id_card_jobs()
RETURNS TABLE (
  id uuid, submission_id uuid, status text, due_date date, company_id text, copies integer,
  has_images boolean, queued_at timestamptz, printing_started_at timestamptz,
  printed_at timestamptz, printed_by text, agent_message text,
  confirmed_at timestamptz, confirmed_by_name text, confirm_note text,
  reprint_count integer, reprint_reason text, history jsonb, created_at timestamptz,
  employee_id text, enrollment_date date, personal jsonb, organization jsonb, organization_name text,
  enrolled_by_id uuid, enrolled_by_name text, epfo_emp_no text, epfo_member_id text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT j.id, j.submission_id, j.status, j.due_date, j.company_id, j.copies,
         (j.front_png IS NOT NULL), j.queued_at, j.printing_started_at,
         j.printed_at, j.printed_by, j.agent_message,
         j.confirmed_at, cu.name, j.confirm_note,
         j.reprint_count, j.reprint_reason, j.history, j.created_at,
         s.employee_id, s.enrollment_date, s.personal::jsonb, s.organization::jsonb, s.organization_name,
         s.created_user_id, eu.name, s.epfo_emp_no, s.epfo_member_id
  FROM public.id_card_print_jobs j
  JOIN public.onboarding_submissions s ON s.id = j.submission_id
  LEFT JOIN public.users cu ON cu.id = j.confirmed_by
  LEFT JOIN public.users eu ON eu.id = s.created_user_id
  CROSS JOIN public.id_card_viewer() v
  WHERE v.can_print
    AND (v.is_admin OR v.company_id IS NULL OR j.company_id IS NULL OR j.company_id = v.company_id)
  ORDER BY
    CASE j.status WHEN 'failed' THEN 0 WHEN 'due' THEN 1 WHEN 'queued' THEN 2 WHEN 'printing' THEN 3
                  WHEN 'printed' THEN 4 ELSE 5 END,
    j.due_date ASC;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_jobs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_jobs() TO authenticated;

-- ----------------------------------------------------------------------------
-- EPFO import
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.epfo_norm_name(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(regexp_replace(
           regexp_replace(lower(coalesce(p, '')), '^\s*(mr|mrs|ms|miss|smt|shri|sri|dr)\.?\s+', ''),
           '[^a-z]', '', 'g'), '');
$$;

CREATE OR REPLACE FUNCTION public.epfo_digits(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(right(regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), 10), '');
$$;

/*
  p_rows: [{ "uan": "...", "memberId": "...", "empNo": "3273", "name": "...",
             "dob": "1986-11-13", "mobile": "..." }, ...]
  p_apply = false -> preview only; true -> write the matched rows.
  Returns one row per input row with the match result.
*/
CREATE OR REPLACE FUNCTION public.import_epfo_members(p_rows jsonb, p_apply boolean DEFAULT false)
RETURNS TABLE (
  row_no integer, member_id text, emp_no text, csv_name text,
  submission_id uuid, employee_name text, current_emp_no text, matched_by text, result text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  r       record;
  v_sub   uuid;
  v_by    text;
  v_cnt   integer;
  v_cur   text;
  v_name  text;
BEGIN
  IF NOT coalesce((SELECT can_print FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT (x.ord)::integer AS n,
           nullif(regexp_replace(x.e ->> 'uan', '[^0-9]', '', 'g'), '') AS uan,
           nullif(trim(x.e ->> 'memberId'), '') AS mid,
           nullif(trim(x.e ->> 'empNo'), '') AS eno,
           x.e ->> 'name' AS nm,
           nullif(x.e ->> 'dob', '')::date AS dob,
           public.epfo_digits(x.e ->> 'mobile') AS mob
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(e, ord)
  LOOP
    v_sub := NULL; v_by := NULL;

    -- 1. UAN
    IF r.uan IS NOT NULL THEN
      SELECT min(s.id::text)::uuid, count(*) INTO v_sub, v_cnt
      FROM public.onboarding_submissions s
      WHERE regexp_replace(coalesce(s.uan::jsonb ->> 'uan_number', s.uan::jsonb ->> 'uanNumber', ''), '[^0-9]', '', 'g') = r.uan;
      IF v_cnt = 1 THEN v_by := 'UAN'; ELSIF v_cnt > 1 THEN v_by := 'ambiguous'; END IF;
    END IF;

    -- 2. Mobile
    IF v_by IS NULL AND r.mob IS NOT NULL THEN
      SELECT min(s.id::text)::uuid, count(*) INTO v_sub, v_cnt
      FROM public.onboarding_submissions s
      WHERE public.epfo_digits(coalesce(s.personal::jsonb ->> 'mobile', s.personal::jsonb ->> 'phone')) = r.mob;
      IF v_cnt = 1 THEN v_by := 'Mobile'; ELSIF v_cnt > 1 THEN v_by := 'ambiguous'; END IF;
    END IF;

    -- 3. Name + date of birth
    IF v_by IS NULL AND r.dob IS NOT NULL AND public.epfo_norm_name(r.nm) IS NOT NULL THEN
      SELECT min(s.id::text)::uuid, count(*) INTO v_sub, v_cnt
      FROM public.onboarding_submissions s
      WHERE left(s.personal::jsonb ->> 'dob', 10) = to_char(r.dob, 'YYYY-MM-DD')
        AND public.epfo_norm_name(public.id_card_employee_name(s.personal::jsonb)) = public.epfo_norm_name(r.nm);
      IF v_cnt = 1 THEN v_by := 'Name + DOB'; ELSIF v_cnt > 1 THEN v_by := 'ambiguous'; END IF;
    END IF;

    IF v_by IS NULL OR v_by = 'ambiguous' THEN
      row_no := r.n; member_id := r.mid; emp_no := r.eno; csv_name := r.nm;
      submission_id := NULL; employee_name := NULL; current_emp_no := NULL; matched_by := v_by;
      result := CASE WHEN v_by = 'ambiguous' THEN 'More than one employee matches — fix manually' ELSE 'No matching employee' END;
      RETURN NEXT;
      CONTINUE;
    END IF;

    SELECT coalesce(s.epfo_emp_no, s.employee_id), public.id_card_employee_name(s.personal::jsonb)
      INTO v_cur, v_name
    FROM public.onboarding_submissions s WHERE s.id = v_sub;

    IF p_apply THEN
      UPDATE public.onboarding_submissions s SET
        epfo_member_id = coalesce(r.mid, s.epfo_member_id),
        epfo_emp_no    = coalesce(r.eno, s.epfo_emp_no),
        epfo_synced_at = now(),
        uan = CASE
                WHEN r.uan IS NULL THEN s.uan
                ELSE jsonb_strip_nulls(coalesce(s.uan::jsonb, '{}'::jsonb)
                       || jsonb_build_object(
                            'uan_number', coalesce(nullif(s.uan::jsonb ->> 'uan_number', ''), r.uan),
                            'pf_number',  coalesce(nullif(s.uan::jsonb ->> 'pf_number', ''), r.mid)))
              END
      WHERE s.id = v_sub;
    END IF;

    row_no := r.n; member_id := r.mid; emp_no := r.eno; csv_name := r.nm;
    submission_id := v_sub; employee_name := v_name; current_emp_no := v_cur; matched_by := v_by;
    result := CASE WHEN p_apply THEN 'Updated'
                   WHEN v_cur IS NOT DISTINCT FROM r.eno THEN 'Already up to date'
                   ELSE 'Will update' END;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.import_epfo_members(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_epfo_members(jsonb, boolean) TO authenticated;

-- ----------------------------------------------------------------------------
-- Printer state from the print agent
--   p_state: { "ok": bool, "code": "ribbon_out" | "no_cards" | ..., "message": "...", "raw": {...} }
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agent_report_printer_state(p_token text, p_state jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  st      public.id_card_settings%ROWTYPE;
  v_prev  text;
  v_code  text := nullif(p_state ->> 'code', '');
  v_users uuid[];
  v_msg   text;
BEGIN
  PERFORM public.id_card_agent_check(p_token);
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';
  v_prev := nullif(st.printer_state ->> 'code', '');

  UPDATE public.id_card_settings
     SET printer_state = p_state, printer_state_at = now(), agent_last_seen_at = now()
   WHERE id = 'singleton';

  -- Alert when a new error starts (not every poll)
  IF v_code IS NOT NULL AND v_code <> 'ok' AND v_code IS DISTINCT FROM v_prev THEN
    SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[]) INTO v_users
    FROM public.users u
    WHERE lower(u.role_id) = ANY (SELECT lower(x) FROM unnest(st.notify_role_ids) x)
       OR lower(u.role_id) IN ('admin', 'super_admin');
    v_msg := '🖨️ ID card printer: ' || coalesce(p_state ->> 'message', v_code);
    INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
    SELECT x, v_msg, 'info', '/verification/id-cards', 'High',
           jsonb_build_object('idCardEvent', 'printer_error', 'code', v_code)
    FROM unnest(v_users) x;
    PERFORM public.id_card_send_push(v_users, '🖨️ ID card printer needs attention', coalesce(p_state ->> 'message', v_code));
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.agent_report_printer_state(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.agent_report_printer_state(text, jsonb) TO anon, authenticated;
