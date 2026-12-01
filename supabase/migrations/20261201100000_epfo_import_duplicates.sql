-- ============================================================================
-- EPFO / payroll import: handle employees with more than one onboarding record
-- (e.g. an old draft + the verified submission). Previously such rows were
-- skipped as "More than one employee matches"; now every record of that
-- person (same UAN / mobile / name+DOB) gets the EPFO Emp ID, and the result
-- shows the record that has the ID card (else the verified one, else newest).
-- Replaces import_epfo_members from 20261130170000. Safe to re-run.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.import_epfo_members(p_rows jsonb, p_apply boolean DEFAULT false)
RETURNS TABLE (
  row_no integer, member_id text, emp_no text, csv_name text,
  submission_id uuid, employee_name text, current_emp_no text, matched_by text, result text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  r      record;
  v_ids  uuid[];
  v_by   text;
  v_cur  text;
  v_name text;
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
    v_ids := NULL; v_by := NULL;

    -- Records of this person, best first: has an ID card job > verified > newest
    -- 1. UAN
    IF r.uan IS NOT NULL THEN
      SELECT array_agg(s.id ORDER BY (EXISTS (SELECT 1 FROM public.id_card_print_jobs pj WHERE pj.submission_id = s.id)) DESC,
                                     (s.status = 'verified') DESC, s.created_at DESC)
        INTO v_ids
      FROM public.onboarding_submissions s
      WHERE regexp_replace(coalesce(s.uan::jsonb ->> 'uan_number', s.uan::jsonb ->> 'uanNumber', ''), '[^0-9]', '', 'g') = r.uan;
      IF v_ids IS NOT NULL THEN v_by := 'UAN'; END IF;
    END IF;

    -- 2. Mobile
    IF v_ids IS NULL AND r.mob IS NOT NULL THEN
      SELECT array_agg(s.id ORDER BY (EXISTS (SELECT 1 FROM public.id_card_print_jobs pj WHERE pj.submission_id = s.id)) DESC,
                                     (s.status = 'verified') DESC, s.created_at DESC)
        INTO v_ids
      FROM public.onboarding_submissions s
      WHERE public.epfo_digits(coalesce(s.personal::jsonb ->> 'mobile', s.personal::jsonb ->> 'phone')) = r.mob;
      IF v_ids IS NOT NULL THEN v_by := 'Mobile'; END IF;
    END IF;

    -- 3. Name + date of birth
    IF v_ids IS NULL AND r.dob IS NOT NULL AND public.epfo_norm_name(r.nm) IS NOT NULL THEN
      SELECT array_agg(s.id ORDER BY (EXISTS (SELECT 1 FROM public.id_card_print_jobs pj WHERE pj.submission_id = s.id)) DESC,
                                     (s.status = 'verified') DESC, s.created_at DESC)
        INTO v_ids
      FROM public.onboarding_submissions s
      WHERE left(s.personal::jsonb ->> 'dob', 10) = to_char(r.dob, 'YYYY-MM-DD')
        AND public.epfo_norm_name(public.id_card_employee_name(s.personal::jsonb)) = public.epfo_norm_name(r.nm);
      IF v_ids IS NOT NULL THEN v_by := 'Name + DOB'; END IF;
    END IF;

    IF v_ids IS NULL THEN
      row_no := r.n; member_id := r.mid; emp_no := r.eno; csv_name := r.nm;
      submission_id := NULL; employee_name := NULL; current_emp_no := NULL; matched_by := NULL;
      result := 'No matching employee';
      RETURN NEXT;
      CONTINUE;
    END IF;

    IF cardinality(v_ids) > 1 THEN
      v_by := v_by || ' (' || cardinality(v_ids) || ' records)';
    END IF;

    SELECT coalesce(s.epfo_emp_no, s.employee_id), public.id_card_employee_name(s.personal::jsonb)
      INTO v_cur, v_name
    FROM public.onboarding_submissions s WHERE s.id = v_ids[1];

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
      WHERE s.id = ANY (v_ids);
    END IF;

    row_no := r.n; member_id := r.mid; emp_no := r.eno; csv_name := r.nm;
    submission_id := v_ids[1]; employee_name := v_name; current_emp_no := v_cur; matched_by := v_by;
    result := CASE WHEN p_apply THEN 'Updated'
                   WHEN v_cur IS NOT DISTINCT FROM r.eno THEN 'Already up to date'
                   ELSE 'Will update' END;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.import_epfo_members(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_epfo_members(jsonb, boolean) TO authenticated;
