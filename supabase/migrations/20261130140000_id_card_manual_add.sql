-- ============================================================================
-- ID cards: let HR add any verified employee to the print list manually
-- (testing, lost cards, existing staff) without waiting for the 15-day rule.
-- Builds on 20261130120000_id_card_printing.sql. Safe to re-run.
-- ============================================================================

-- Verified employees without a print job yet (company-scoped like the queue)
CREATE OR REPLACE FUNCTION public.get_id_card_candidates(p_search text DEFAULT NULL)
RETURNS TABLE (submission_id uuid, employee_name text, employee_id text, designation text,
               site text, enrollment_date date, fcu_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT s.id,
         public.id_card_employee_name(s.personal::jsonb),
         coalesce(s.employee_id, s.personal::jsonb ->> 'employeeId'),
         s.organization::jsonb ->> 'designation',
         s.organization_name,
         s.enrollment_date,
         s.fcu_status
  FROM public.onboarding_submissions s
  CROSS JOIN public.id_card_viewer() v
  WHERE v.can_print
    AND s.status = 'verified'
    AND NOT EXISTS (SELECT 1 FROM public.id_card_print_jobs pj WHERE pj.submission_id = s.id)
    AND (v.is_admin OR v.company_id IS NULL
         OR public.get_site_company_id(s.organization_id::text, s.organization_name, s.organization::jsonb) IS NULL
         OR public.get_site_company_id(s.organization_id::text, s.organization_name, s.organization::jsonb) = v.company_id)
    AND (nullif(trim(coalesce(p_search, '')), '') IS NULL
         OR concat_ws(' ', public.id_card_employee_name(s.personal::jsonb), s.employee_id,
                      s.personal::jsonb ->> 'employeeId', s.organization_name,
                      s.organization::jsonb ->> 'designation') ILIKE '%' || trim(p_search) || '%')
  ORDER BY s.enrollment_date DESC NULLS LAST
  LIMIT 50;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_candidates(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_candidates(text) TO authenticated;

-- Add one employee to "Due to print" now (no alerts are sent)
CREATE OR REPLACE FUNCTION public.add_id_card_job(p_submission_id uuid, p_reason text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v      record;
  s      record;
  v_comp text;
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
  v_job  uuid;
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  SELECT sub.id, sub.status, sub.organization_id::text AS org_id, sub.organization_name AS org_name,
         sub.organization::jsonb AS org_json
    INTO s
  FROM public.onboarding_submissions sub WHERE sub.id = p_submission_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found'; END IF;
  IF s.status <> 'verified' THEN RAISE EXCEPTION 'Only verified employees can get an ID card'; END IF;

  v_comp := public.get_site_company_id(s.org_id, s.org_name, s.org_json);
  IF NOT v.is_admin AND v.company_id IS NOT NULL AND v_comp IS NOT NULL AND v_comp <> v.company_id THEN
    RAISE EXCEPTION 'Not allowed for this company' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.id_card_print_jobs AS pj (submission_id, due_date, company_id, status, last_reminder_at, history)
  VALUES (p_submission_id, public.id_card_today(), v_comp, 'due', now(),
          public.id_card_history_entry('added_manually', v_name, p_reason))
  ON CONFLICT (submission_id) DO NOTHING
  RETURNING pj.id INTO v_job;

  IF v_job IS NULL THEN
    RAISE EXCEPTION 'This employee is already in the ID card list';
  END IF;
  RETURN v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.add_id_card_job(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_id_card_job(uuid, text) TO authenticated;
