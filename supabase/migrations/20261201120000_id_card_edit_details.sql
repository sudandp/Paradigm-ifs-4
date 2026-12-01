-- ============================================================================
-- ID cards: edit everything printed on a card from the ID Card Printing page.
--   * name, designation, blood group, phone, emergency contact, date of joining,
--     photo  -> saved on the onboarding record (fixes it everywhere)
--   * Emp ID (EPFO / payroll)                 -> onboarding_submissions.epfo_emp_no
--   * site name printed on the card           -> card only (id_card_print_jobs.card_overrides),
--     so site / company reports are not changed
-- Needs 20261130170000 and 20261201110000. Safe to re-run.
-- ============================================================================
ALTER TABLE public.id_card_print_jobs
  ADD COLUMN IF NOT EXISTS card_overrides jsonb;

-- Job list also returns the card-only overrides
DROP FUNCTION IF EXISTS public.get_id_card_jobs();
CREATE FUNCTION public.get_id_card_jobs()
RETURNS TABLE (
  id uuid, submission_id uuid, status text, due_date date, company_id text, copies integer,
  has_images boolean, queued_at timestamptz, printing_started_at timestamptz,
  printed_at timestamptz, printed_by text, agent_message text,
  confirmed_at timestamptz, confirmed_by_name text, confirm_note text,
  reprint_count integer, reprint_reason text, history jsonb, created_at timestamptz,
  employee_id text, enrollment_date date, personal jsonb, organization jsonb, organization_name text,
  enrolled_by_id uuid, enrolled_by_name text, epfo_emp_no text, epfo_member_id text, card_overrides jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT j.id, j.submission_id, j.status, j.due_date, j.company_id, j.copies,
         (j.front_png IS NOT NULL), j.queued_at, j.printing_started_at,
         j.printed_at, j.printed_by, j.agent_message,
         j.confirmed_at, cu.name, j.confirm_note,
         j.reprint_count, j.reprint_reason, j.history, j.created_at,
         s.employee_id, s.enrollment_date, s.personal::jsonb, s.organization::jsonb, s.organization_name,
         s.created_user_id, eu.name, s.epfo_emp_no, s.epfo_member_id, j.card_overrides
  FROM public.id_card_print_jobs j
  JOIN public.onboarding_submissions s ON s.id = j.submission_id
  LEFT JOIN public.users cu ON cu.id = j.confirmed_by
  LEFT JOIN public.users eu ON eu.id = s.created_user_id
  CROSS JOIN public.id_card_viewer() v
  WHERE v.can_print
    AND (v.is_admin OR v.company_id IS NULL OR j.company_id IS NULL OR j.company_id = v.company_id)
  ORDER BY
    CASE j.status WHEN 'failed' THEN 0 WHEN 'due' THEN 1 WHEN 'queued' THEN 2 WHEN 'printing' THEN 3
                  WHEN 'printed' THEN 4 WHEN 'confirmed' THEN 5 ELSE 6 END,
    j.due_date ASC;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_jobs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_jobs() TO authenticated;

/*
  p_personal     : snake_case keys merged into onboarding_submissions.personal
                   (first_name, middle_name, last_name, blood_group, mobile,
                    emergency_contact_name, emergency_contact_number, photo)
  p_organization : merged into organization (designation, joining_date)
  p_emp_no       : Emp ID (EPFO); '' clears it, NULL leaves it unchanged
  p_site         : site printed on this card; '' clears the override
*/
CREATE OR REPLACE FUNCTION public.update_id_card_details(
  p_job_id uuid, p_personal jsonb, p_organization jsonb, p_emp_no text DEFAULT NULL, p_site text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j      public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
BEGIN
  UPDATE public.onboarding_submissions s SET
    personal     = coalesce(s.personal::jsonb, '{}'::jsonb) || coalesce(p_personal, '{}'::jsonb),
    organization = coalesce(s.organization::jsonb, '{}'::jsonb) || coalesce(p_organization, '{}'::jsonb),
    epfo_emp_no  = CASE WHEN p_emp_no IS NULL THEN s.epfo_emp_no ELSE nullif(trim(p_emp_no), '') END,
    epfo_synced_at = CASE WHEN p_emp_no IS NULL THEN s.epfo_synced_at ELSE now() END,
    updated_at   = now()
  WHERE s.id = j.submission_id;

  UPDATE public.id_card_print_jobs SET
    card_overrides = CASE WHEN p_site IS NULL THEN card_overrides
                          WHEN trim(p_site) = '' THEN card_overrides - 'site'
                          ELSE coalesce(card_overrides, '{}'::jsonb) || jsonb_build_object('site', trim(p_site)) END,
    history = history || public.id_card_history_entry('details_edited', v_name),
    updated_at = now()
  WHERE id = p_job_id;
END;
$$;

REVOKE ALL ON FUNCTION public.update_id_card_details(uuid, jsonb, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_id_card_details(uuid, jsonb, jsonb, text, text) TO authenticated;
