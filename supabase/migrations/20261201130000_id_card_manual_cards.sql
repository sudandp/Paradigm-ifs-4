-- ============================================================================
-- ID cards for staff NOT onboarded in the app (manual / paper data sheets).
-- HR types the details on the ID Card Printing page ("Create ID card"); the
-- card is a print job without an onboarding submission, its details are kept
-- in id_card_print_jobs.manual_data (snake_case, same shape as a submission):
--   { personal: {first_name, middle_name, last_name, blood_group, mobile,
--                emergency_contact_name, emergency_contact_number, photo},
--     organization: {designation, joining_date, company_id, company_name},
--     organization_name, emp_no }
-- Needs 20261201120000. Safe to re-run.
-- ============================================================================
ALTER TABLE public.id_card_print_jobs ALTER COLUMN submission_id DROP NOT NULL;
ALTER TABLE public.id_card_print_jobs ADD COLUMN IF NOT EXISTS manual_data jsonb;
ALTER TABLE public.id_card_print_jobs DROP CONSTRAINT IF EXISTS id_card_print_jobs_source_check;
ALTER TABLE public.id_card_print_jobs ADD CONSTRAINT id_card_print_jobs_source_check
  CHECK (submission_id IS NOT NULL OR manual_data IS NOT NULL);

-- ----------------------------------------------------------------------------
-- Job list: manual cards included (LEFT JOIN), flagged with is_manual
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
  enrolled_by_id uuid, enrolled_by_name text, epfo_emp_no text, epfo_member_id text, card_overrides jsonb,
  is_manual boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT j.id, j.submission_id, j.status, j.due_date, j.company_id, j.copies,
         (j.front_png IS NOT NULL), j.queued_at, j.printing_started_at,
         j.printed_at, j.printed_by, j.agent_message,
         j.confirmed_at, cu.name, j.confirm_note,
         j.reprint_count, j.reprint_reason, j.history, j.created_at,
         s.employee_id,
         coalesce(s.enrollment_date, nullif(j.manual_data #>> '{organization,joining_date}', '')::date),
         coalesce(s.personal::jsonb, j.manual_data -> 'personal'),
         coalesce(s.organization::jsonb, j.manual_data -> 'organization'),
         coalesce(s.organization_name, j.manual_data ->> 'organization_name'),
         coalesce(s.created_user_id, j.queued_by), coalesce(eu.name, mu.name),
         coalesce(s.epfo_emp_no, nullif(j.manual_data ->> 'emp_no', '')), s.epfo_member_id, j.card_overrides,
         (j.submission_id IS NULL)
  FROM public.id_card_print_jobs j
  LEFT JOIN public.onboarding_submissions s ON s.id = j.submission_id
  LEFT JOIN public.users cu ON cu.id = j.confirmed_by
  LEFT JOIN public.users eu ON eu.id = s.created_user_id
  LEFT JOIN public.users mu ON mu.id = (j.manual_data ->> 'created_by')::uuid
  CROSS JOIN public.id_card_viewer() v
  WHERE v.can_print
    AND (j.submission_id IS NULL OR s.id IS NOT NULL)
    AND (v.is_admin OR v.company_id IS NULL OR j.company_id IS NULL OR j.company_id = v.company_id)
  ORDER BY
    CASE j.status WHEN 'failed' THEN 0 WHEN 'due' THEN 1 WHEN 'queued' THEN 2 WHEN 'printing' THEN 3
                  WHEN 'printed' THEN 4 WHEN 'confirmed' THEN 5 ELSE 6 END,
    j.due_date ASC;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_jobs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_jobs() TO authenticated;

-- ----------------------------------------------------------------------------
-- Create a manual card (goes straight to "Due to print")
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_manual_id_card(p_data jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v      record;
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
  v_comp text := nullif(p_data #>> '{organization,company_id}', '');
  v_id   uuid;
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF nullif(trim(coalesce(p_data #>> '{personal,first_name}', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Employee name is required';
  END IF;
  IF NOT v.is_admin AND v.company_id IS NOT NULL AND v_comp IS NOT NULL AND v_comp <> v.company_id THEN
    RAISE EXCEPTION 'You can only create cards for your company' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.id_card_print_jobs (submission_id, manual_data, status, due_date, company_id, last_reminder_at, history)
  VALUES (NULL, p_data || jsonb_build_object('created_by', auth.uid()), 'due', public.id_card_today(), v_comp, now(),
          public.id_card_history_entry('created_manually', v_name))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_manual_id_card(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_manual_id_card(jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- Edit details: onboarding record, or manual_data for manual cards
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_id_card_details(
  p_job_id uuid, p_personal jsonb, p_organization jsonb, p_emp_no text DEFAULT NULL, p_site text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j      public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
BEGIN
  IF j.submission_id IS NULL THEN
    -- Manual card: everything lives on the card itself
    UPDATE public.id_card_print_jobs SET
      manual_data = coalesce(manual_data, '{}'::jsonb)
        || jsonb_build_object(
             'personal', coalesce(manual_data -> 'personal', '{}'::jsonb) || coalesce(p_personal, '{}'::jsonb),
             'organization', coalesce(manual_data -> 'organization', '{}'::jsonb) || coalesce(p_organization, '{}'::jsonb))
        || CASE WHEN p_emp_no IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('emp_no', trim(p_emp_no)) END
        || CASE WHEN p_site IS NULL OR trim(p_site) = '' THEN '{}'::jsonb ELSE jsonb_build_object('organization_name', trim(p_site)) END,
      history = history || public.id_card_history_entry('details_edited', v_name),
      updated_at = now()
    WHERE id = p_job_id;
    RETURN;
  END IF;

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

-- ----------------------------------------------------------------------------
-- Print agent / confirm: read names from manual_data when there is no submission
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agent_claim_id_card_jobs(p_token text, p_agent jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 5)
RETURNS TABLE (id uuid, employee_name text, employee_id text, front_png text, back_png text, copies integer)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public
AS $$
  -- Plain SQL (not plpgsql) so the output column names can never clash with table columns.
  SELECT public.id_card_agent_check(p_token);

  UPDATE public.id_card_settings cs
     SET agent_last_seen_at = now(), agent_info = coalesce(p_agent, '{}'::jsonb)
   WHERE cs.id = 'singleton';

  WITH picked AS (
    SELECT pj.id AS job_id FROM public.id_card_print_jobs pj
    WHERE pj.front_png IS NOT NULL
      AND (pj.status = 'queued' OR (pj.status = 'printing' AND pj.printing_started_at < now() - interval '10 minutes'))
    ORDER BY pj.queued_at
    LIMIT greatest(1, least(coalesce(p_limit, 5), 20))
    FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.id_card_print_jobs uj
       SET status = 'printing', printing_started_at = now(), updated_at = now(),
           history = uj.history || public.id_card_history_entry('printing', coalesce(p_agent ->> 'machine', 'print-agent'))
      FROM picked WHERE uj.id = picked.job_id
    RETURNING uj.id AS job_id, uj.submission_id AS sub_id, uj.front_png AS f_png, uj.back_png AS b_png, uj.copies AS n_copies, uj.manual_data AS md
  )
  SELECT upd.job_id, public.id_card_employee_name(coalesce(s.personal::jsonb, upd.md -> 'personal')),
         coalesce(s.epfo_emp_no, s.employee_id, s.personal::jsonb ->> 'employeeId', upd.md ->> 'emp_no'),
         upd.f_png, upd.b_png, upd.n_copies
  FROM upd LEFT JOIN public.onboarding_submissions s ON s.id = upd.sub_id;
$$;

REVOKE ALL ON FUNCTION public.agent_claim_id_card_jobs(text, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.agent_claim_id_card_jobs(text, jsonb, integer) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.agent_report_id_card_job(p_token text, p_job_id uuid, p_ok boolean, p_message text DEFAULT NULL, p_machine text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j     public.id_card_print_jobs%ROWTYPE;
  v_emp text;
BEGIN
  PERFORM public.id_card_agent_check(p_token);
  SELECT * INTO j FROM public.id_card_print_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'printing' THEN
    RETURN;   -- cancelled or already reported
  END IF;

  IF p_ok THEN
    UPDATE public.id_card_print_jobs SET
      status = 'printed', printed_at = now(), printed_by = coalesce(p_machine, 'print-agent'),
      agent_message = p_message, front_png = NULL, back_png = NULL,
      history = history || public.id_card_history_entry('printed', coalesce(p_machine, 'print-agent'), p_message),
      updated_at = now()
    WHERE id = p_job_id;
    PERFORM public.id_card_log_print(j, CASE WHEN j.back_png IS NULL THEN 1 ELSE 2 END, false, 'agent', p_machine);
  ELSE
    UPDATE public.id_card_print_jobs SET
      status = 'failed', agent_message = left(coalesce(p_message, 'Print failed'), 500),
      history = history || public.id_card_history_entry('failed', coalesce(p_machine, 'print-agent'), p_message),
      updated_at = now()
    WHERE id = p_job_id;

    IF j.queued_by IS NOT NULL THEN
      SELECT public.id_card_employee_name(coalesce(s.personal::jsonb, j.manual_data -> 'personal')) INTO v_emp
      FROM (SELECT 1) one LEFT JOIN public.onboarding_submissions s ON s.id = j.submission_id;
      INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
      VALUES (j.queued_by, '❌ ID card print failed for ' || coalesce(v_emp, 'employee') || ': ' || coalesce(p_message, 'unknown error'),
              'info', '/verification/id-cards', 'High', jsonb_build_object('idCardEvent', 'failed', 'jobId', p_job_id));
      PERFORM public.id_card_send_push(ARRAY[j.queued_by], '❌ ID card print failed', coalesce(v_emp, 'Employee') || ': ' || coalesce(p_message, 'unknown error'));
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.agent_report_id_card_job(text, uuid, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.agent_report_id_card_job(text, uuid, boolean, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.confirm_id_card(p_job_id uuid, p_note text DEFAULT NULL)
RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j            public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  st           public.id_card_settings%ROWTYPE;
  s            record;
  v_name       text := (SELECT name FROM public.users WHERE id = auth.uid());
  v_emp        text;
  v_msg        text;
  v_recipients uuid[];
BEGIN
  IF j.status <> 'printed' THEN
    RAISE EXCEPTION 'Only printed cards can be confirmed';
  END IF;
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';
  SELECT sub.created_user_id, sub.user_id,
         coalesce(sub.personal::jsonb, j.manual_data -> 'personal') AS personal,
         coalesce(sub.organization::jsonb, j.manual_data -> 'organization') AS org,
         coalesce(sub.organization_name, j.manual_data ->> 'organization_name') AS organization_name,
         coalesce(sub.epfo_emp_no, sub.employee_id, j.manual_data ->> 'emp_no') AS employee_id
    INTO s
  FROM (SELECT 1) one
  LEFT JOIN public.onboarding_submissions sub ON sub.id = j.submission_id;

  UPDATE public.id_card_print_jobs SET
    status = 'confirmed', confirmed_by = auth.uid(), confirmed_at = now(), confirm_note = p_note,
    history = history || public.id_card_history_entry('confirmed', v_name, p_note),
    updated_at = now()
  WHERE id = p_job_id;

  SELECT coalesce(array_agg(DISTINCT r), ARRAY[]::uuid[]) INTO v_recipients
  FROM (
    -- Field officer who enrolled
    SELECT s.created_user_id AS r WHERE st.notify_enroller_on_confirm
    UNION
    -- Reporting manager named on the form
    SELECT u.id FROM public.users u
    WHERE st.notify_manager_on_confirm
      AND nullif(trim(coalesce(s.org ->> 'reportingManager', s.org ->> 'reporting_manager', '')), '') IS NOT NULL
      AND lower(trim(u.name)) = lower(trim(coalesce(s.org ->> 'reportingManager', s.org ->> 'reporting_manager')))
    UNION
    -- Reporting manager on the employee's user profile
    SELECT eu.reporting_manager_id FROM public.users eu
    WHERE st.notify_manager_on_confirm AND s.user_id IS NOT NULL AND eu.id = s.user_id
  ) x
  WHERE r IS NOT NULL AND r <> auth.uid();

  v_emp := public.id_card_employee_name(s.personal);
  v_msg := '🪪 ID card ready: ' || v_emp
           || coalesce(' (' || nullif(coalesce(s.employee_id, s.personal ->> 'employeeId'), '') || ')', '')
           || coalesce(' at ' || nullif(s.organization_name, ''), '')
           || ' — printed and confirmed by ' || coalesce(v_name, 'HR')
           || coalesce('. Note: ' || nullif(trim(p_note), ''), '') || '.';

  INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
  SELECT r, v_msg, 'info', '/verification/id-cards', 'Low',
         jsonb_build_object('idCardEvent', 'confirmed', 'jobId', p_job_id, 'submissionId', j.submission_id)
  FROM unnest(v_recipients) r;

  RETURN v_recipients;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_id_card(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_id_card(uuid, text) TO authenticated;
