-- ============================================================================
-- Employee ID card printing (Entrust Sigma DSE / PX41)
-- Date: 2026-11-30
-- Builds on: 20261127180000_hr_onboarding_alerts.sql (get_site_company_id,
--            is_hr_onboarding_role)
--
-- Flow
--   1. Daily (09:00 IST) run_id_card_due_check():
--        verified submission + FCU passed (if required) + enrolment_date + N days
--        reached  ->  print job 'due'  ->  in-app alert + push to the teams the
--        admin ticked (company-scoped) and, optionally, the enrolling field officer.
--        Jobs still 'due' after reminder_days get a reminder.
--   2. HR renders the card in the app and queues it  ->  'queued'
--      (or prints from the browser and marks it printed).
--   3. Print agent on the Windows Server (print-agent/) claims the job with its
--      token, prints through the Entrust XPS driver, reports 'printed' / 'failed'.
--   4. HR confirms hand-over  ->  'confirmed'  ->  alert enrolling field officer
--      and reporting manager.
--
-- Push from the cron job needs the service role key in Supabase Vault:
--   select vault.create_secret('<service role key>', 'service_role_key');
-- Without it, in-app alerts still work (push is skipped).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Settings (single row)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.id_card_settings (
  id                          text PRIMARY KEY DEFAULT 'singleton' CHECK (id = 'singleton'),
  due_days                    integer NOT NULL DEFAULT 15 CHECK (due_days BETWEEN 0 AND 365),
  reminder_days               integer NOT NULL DEFAULT 3  CHECK (reminder_days BETWEEN 1 AND 60),
  require_fcu                 boolean NOT NULL DEFAULT true,
  apply_from                  date    NOT NULL DEFAULT DATE '2026-11-01',  -- ignore older enrolments (cards already issued)
  notify_role_ids             text[]  NOT NULL DEFAULT ARRAY['hr', 'hr_ops'],
  notify_enroller_on_due      boolean NOT NULL DEFAULT true,
  notify_enroller_on_confirm  boolean NOT NULL DEFAULT true,
  notify_manager_on_confirm   boolean NOT NULL DEFAULT true,
  agent_token_hash            text,          -- sha256 hex of the print agent token
  agent_last_seen_at          timestamptz,
  agent_info                  jsonb,
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  updated_by                  uuid
);

INSERT INTO public.id_card_settings (id) VALUES ('singleton') ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.id_card_settings ENABLE ROW LEVEL SECURITY;
-- No direct table access: read through get_id_card_settings(), write through RPCs.

-- ----------------------------------------------------------------------------
-- Print jobs (one per submission; reprints reuse the row)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.id_card_print_jobs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id        uuid NOT NULL REFERENCES public.onboarding_submissions(id) ON DELETE CASCADE,
  status               text NOT NULL DEFAULT 'due'
                       CHECK (status IN ('due', 'queued', 'printing', 'printed', 'failed', 'confirmed')),
  due_date             date NOT NULL,
  company_id           text,
  front_png            text,     -- base64 PNG (no data: prefix), cleared once printed
  back_png             text,
  copies               integer NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 5),
  queued_by            uuid,
  queued_at            timestamptz,
  printing_started_at  timestamptz,
  printed_at           timestamptz,
  printed_by           text,     -- agent machine name, or the user who printed from the browser
  agent_message        text,
  confirmed_by         uuid,
  confirmed_at         timestamptz,
  confirm_note         text,
  reprint_count        integer NOT NULL DEFAULT 0,
  reprint_reason       text,
  last_reminder_at     timestamptz,
  history              jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS id_card_print_jobs_submission_uq ON public.id_card_print_jobs (submission_id);
CREATE INDEX IF NOT EXISTS id_card_print_jobs_status_idx ON public.id_card_print_jobs (status);

ALTER TABLE public.id_card_print_jobs ENABLE ROW LEVEL SECURITY;
-- No direct table access: everything goes through the functions below.

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.id_card_today()
RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date;
$$;

-- Admin / HR roles may print, confirm and see every company (HR onboarding: own company).
CREATE OR REPLACE FUNCTION public.id_card_viewer()
RETURNS TABLE (user_id uuid, role_id text, company_id text, can_print boolean, is_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT u.id,
         lower(u.role_id),
         u.society_id::text,
         lower(u.role_id) IN ('admin', 'super_admin', 'developer', 'hr', 'hr_ops', 'hr_admin')
           OR public.is_hr_onboarding_role(u.role_id),
         lower(u.role_id) IN ('admin', 'super_admin', 'developer')
  FROM public.users u
  WHERE u.id = auth.uid();
$$;

-- Append an entry to a job's history
CREATE OR REPLACE FUNCTION public.id_card_history_entry(p_event text, p_by text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
    'at', now(), 'event', p_event, 'by', p_by, 'note', p_note)));
$$;

-- Push via the send-notification edge function (best effort, never raises)
CREATE OR REPLACE FUNCTION public.id_card_send_push(p_user_ids uuid[], p_title text, p_message text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_key text;
  v_url text;
BEGIN
  IF p_user_ids IS NULL OR cardinality(p_user_ids) = 0 THEN
    RETURN;
  END IF;
  BEGIN
    SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1;
    SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    v_key := NULL;
  END;
  IF v_key IS NULL THEN
    RETURN;   -- vault secret not configured: in-app alert only
  END IF;
  v_url := coalesce(v_url, 'https://fmyafuhxlorbafbacywa.supabase.co');

  PERFORM net.http_post(
    url     := v_url || '/functions/v1/send-notification',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body    := jsonb_build_object(
                 'userIds', to_jsonb(p_user_ids),
                 'title',   p_title,
                 'message', p_message,
                 'data',    jsonb_build_object('link', '/verification/id-cards'))
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[id_card_send_push] %', SQLERRM;
END;
$$;

REVOKE ALL ON FUNCTION public.id_card_send_push(uuid[], text, text) FROM PUBLIC, anon, authenticated;

-- Display name of the employee on a submission
CREATE OR REPLACE FUNCTION public.id_card_employee_name(p_personal jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  -- Submissions store keys in snake_case (first_name); accept camelCase too.
  SELECT coalesce(nullif(trim(concat_ws(' ',
           nullif(trim(coalesce(p_personal ->> 'first_name',  p_personal ->> 'firstName')),  ''),
           nullif(trim(coalesce(p_personal ->> 'middle_name', p_personal ->> 'middleName')), ''),
           nullif(trim(coalesce(p_personal ->> 'last_name',   p_personal ->> 'lastName')),   ''))), ''),
         nullif(trim(coalesce(p_personal ->> 'preferred_name', p_personal ->> 'preferredName')), ''),
         'Employee');
$$;

-- ----------------------------------------------------------------------------
-- Daily due check (pg_cron, also callable by admins via run_id_card_due_check_now)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_id_card_due_check()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  st          public.id_card_settings%ROWTYPE;
  v_today     date := public.id_card_today();
  v_new       integer := 0;
  v_reminded  integer := 0;
  r           record;
BEGIN
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';

  -- 1. New due jobs
  CREATE TEMP TABLE IF NOT EXISTS _idc_new (job_id uuid, kind text) ON COMMIT DROP;
  TRUNCATE _idc_new;

  WITH ins AS (
    INSERT INTO public.id_card_print_jobs (submission_id, due_date, company_id, status, last_reminder_at, history)
    SELECT s.id,
           s.enrollment_date + st.due_days,
           public.get_site_company_id(s.organization_id::text, s.organization_name, s.organization::jsonb),
           'due',
           now(),   -- first reminder comes reminder_days after the job appears
           public.id_card_history_entry('due', 'system')
    FROM public.onboarding_submissions s
    WHERE s.status = 'verified'
      AND s.enrollment_date IS NOT NULL
      AND s.enrollment_date >= st.apply_from
      AND s.enrollment_date + st.due_days <= v_today
      AND (NOT st.require_fcu OR s.fcu_status = 'verified')
      AND NOT EXISTS (SELECT 1 FROM public.id_card_print_jobs j WHERE j.submission_id = s.id)
    ON CONFLICT (submission_id) DO NOTHING
    RETURNING id
  )
  INSERT INTO _idc_new SELECT id, 'new' FROM ins;
  GET DIAGNOSTICS v_new = ROW_COUNT;

  -- 2. Reminders for jobs left 'due'
  WITH rem AS (
    UPDATE public.id_card_print_jobs j
       SET last_reminder_at = now(), updated_at = now()
     WHERE j.status = 'due'
       AND (j.last_reminder_at IS NULL OR j.last_reminder_at <= now() - make_interval(days => st.reminder_days) + interval '1 hour')
       AND NOT EXISTS (SELECT 1 FROM _idc_new n WHERE n.job_id = j.id)
    RETURNING j.id
  )
  INSERT INTO _idc_new SELECT id, 'reminder' FROM rem;
  GET DIAGNOSTICS v_reminded = ROW_COUNT;

  -- 3. One summary alert per recipient
  FOR r IN
    WITH pairs AS (
      -- Ticked teams (roles), limited to the job's company when the user has one
      SELECT u.id AS user_id, n.kind, public.id_card_employee_name(s.personal::jsonb) AS emp
      FROM _idc_new n
      JOIN public.id_card_print_jobs j ON j.id = n.job_id
      JOIN public.onboarding_submissions s ON s.id = j.submission_id
      JOIN public.users u ON lower(u.role_id) = ANY (SELECT lower(x) FROM unnest(st.notify_role_ids) x)
      WHERE u.society_id IS NULL OR j.company_id IS NULL OR u.society_id::text = j.company_id
      UNION
      -- Field officer who enrolled the employee
      SELECT s.created_user_id, n.kind, public.id_card_employee_name(s.personal::jsonb)
      FROM _idc_new n
      JOIN public.id_card_print_jobs j ON j.id = n.job_id
      JOIN public.onboarding_submissions s ON s.id = j.submission_id
      WHERE st.notify_enroller_on_due AND s.created_user_id IS NOT NULL
    )
    SELECT user_id,
           count(*) FILTER (WHERE kind = 'new')      AS new_count,
           count(*) FILTER (WHERE kind = 'reminder') AS rem_count,
           string_agg(emp, ', ' ORDER BY emp)        AS names
    FROM pairs
    WHERE user_id IS NOT NULL
    GROUP BY user_id
  LOOP
    DECLARE
      v_total integer := r.new_count + r.rem_count;
      v_names text := CASE WHEN length(r.names) > 120 THEN left(r.names, 117) || '...' ELSE r.names END;
      v_title text := CASE WHEN r.new_count > 0
                           THEN '🪪 ID card' || CASE WHEN v_total > 1 THEN 's' ELSE '' END || ' due for printing'
                           ELSE '⏰ Reminder: ID card' || CASE WHEN v_total > 1 THEN 's' ELSE '' END || ' not printed' END;
      v_msg   text := v_total || ' employee ID card' || CASE WHEN v_total > 1 THEN 's are' ELSE ' is' END
                      || ' due for printing (' || st.due_days || ' days since enrolment): ' || v_names;
    BEGIN
      INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
      VALUES (r.user_id, v_msg, 'info', '/verification/id-cards',
              CASE WHEN r.rem_count > 0 THEN 'High' ELSE 'Medium' END,
              jsonb_build_object('idCardEvent', CASE WHEN r.new_count > 0 THEN 'due' ELSE 'reminder' END, 'count', v_total));
      PERFORM public.id_card_send_push(ARRAY[r.user_id], v_title, v_msg);
    END;
  END LOOP;

  RETURN jsonb_build_object('new', v_new, 'reminded', v_reminded, 'date', v_today);
END;
$$;

REVOKE ALL ON FUNCTION public.run_id_card_due_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_id_card_due_check() TO service_role;

-- Admin "Run check now"
CREATE OR REPLACE FUNCTION public.run_id_card_due_check_now()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT can_print FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN public.run_id_card_due_check();
END;
$$;

REVOKE ALL ON FUNCTION public.run_id_card_due_check_now() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.run_id_card_due_check_now() TO authenticated;

-- ----------------------------------------------------------------------------
-- Queue listing for the app
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_id_card_jobs()
RETURNS TABLE (
  id uuid, submission_id uuid, status text, due_date date, company_id text, copies integer,
  has_images boolean, queued_at timestamptz, printing_started_at timestamptz,
  printed_at timestamptz, printed_by text, agent_message text,
  confirmed_at timestamptz, confirmed_by_name text, confirm_note text,
  reprint_count integer, reprint_reason text, history jsonb, created_at timestamptz,
  employee_id text, enrollment_date date, personal jsonb, organization jsonb, organization_name text,
  enrolled_by_id uuid, enrolled_by_name text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT j.id, j.submission_id, j.status, j.due_date, j.company_id, j.copies,
         (j.front_png IS NOT NULL), j.queued_at, j.printing_started_at,
         j.printed_at, j.printed_by, j.agent_message,
         j.confirmed_at, cu.name, j.confirm_note,
         j.reprint_count, j.reprint_reason, j.history, j.created_at,
         s.employee_id, s.enrollment_date, s.personal::jsonb, s.organization::jsonb, s.organization_name,
         s.created_user_id, eu.name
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
-- HR actions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.id_card_require_job(p_job_id uuid)
RETURNS public.id_card_print_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v  record;
  j  public.id_card_print_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO j FROM public.id_card_print_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Print job not found';
  END IF;
  IF NOT v.is_admin AND v.company_id IS NOT NULL AND j.company_id IS NOT NULL AND j.company_id <> v.company_id THEN
    RAISE EXCEPTION 'Not allowed for this company' USING ERRCODE = '42501';
  END IF;
  RETURN j;
END;
$$;

REVOKE ALL ON FUNCTION public.id_card_require_job(uuid) FROM PUBLIC, anon, authenticated;

-- Send rendered card to the print agent. Reprints (after printed/confirmed) need a reason.
CREATE OR REPLACE FUNCTION public.queue_id_card_print(
  p_job_id         uuid,
  p_front_png      text,
  p_back_png       text DEFAULT NULL,
  p_copies         integer DEFAULT 1,
  p_reprint_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j        public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name   text := (SELECT name FROM public.users WHERE id = auth.uid());
  v_reprint boolean := j.status IN ('printed', 'confirmed');
BEGIN
  IF j.status IN ('queued', 'printing') THEN
    RAISE EXCEPTION 'This card is already in the print queue';
  END IF;
  IF v_reprint AND nullif(trim(coalesce(p_reprint_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Reason required for a reprint';
  END IF;
  IF nullif(p_front_png, '') IS NULL THEN
    RAISE EXCEPTION 'Card image missing';
  END IF;

  UPDATE public.id_card_print_jobs SET
    status              = 'queued',
    front_png           = regexp_replace(p_front_png, '^data:image/png;base64,', ''),
    back_png            = nullif(regexp_replace(coalesce(p_back_png, ''), '^data:image/png;base64,', ''), ''),
    copies              = greatest(1, least(coalesce(p_copies, 1), 5)),
    queued_by           = auth.uid(),
    queued_at           = now(),
    printing_started_at = NULL,
    agent_message       = NULL,
    reprint_count       = reprint_count + CASE WHEN v_reprint THEN 1 ELSE 0 END,
    reprint_reason      = CASE WHEN v_reprint THEN p_reprint_reason ELSE reprint_reason END,
    confirmed_at        = CASE WHEN v_reprint THEN NULL ELSE confirmed_at END,
    confirmed_by        = CASE WHEN v_reprint THEN NULL ELSE confirmed_by END,
    history             = history || public.id_card_history_entry(CASE WHEN v_reprint THEN 'reprint_queued' ELSE 'queued' END, v_name, p_reprint_reason),
    updated_at          = now()
  WHERE id = p_job_id;
END;
$$;

REVOKE ALL ON FUNCTION public.queue_id_card_print(uuid, text, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_id_card_print(uuid, text, text, integer, text) TO authenticated;

-- Cancel a queued job (e.g. agent offline) back to 'due'
CREATE OR REPLACE FUNCTION public.cancel_id_card_print(p_job_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j      public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name text := (SELECT name FROM public.users WHERE id = auth.uid());
BEGIN
  IF j.status NOT IN ('queued', 'printing', 'failed') THEN
    RAISE EXCEPTION 'Only queued or failed cards can be cancelled';
  END IF;
  UPDATE public.id_card_print_jobs SET
    status = CASE WHEN printed_at IS NOT NULL THEN 'printed' ELSE 'due' END,
    front_png = NULL, back_png = NULL, printing_started_at = NULL,
    history = history || public.id_card_history_entry('cancelled', v_name),
    updated_at = now()
  WHERE id = p_job_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_id_card_print(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_id_card_print(uuid) TO authenticated;

-- Printed from the browser (no agent)
CREATE OR REPLACE FUNCTION public.mark_id_card_printed(p_job_id uuid, p_reprint_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j        public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name   text := (SELECT name FROM public.users WHERE id = auth.uid());
  v_reprint boolean := j.status IN ('printed', 'confirmed');
BEGIN
  IF v_reprint AND nullif(trim(coalesce(p_reprint_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Reason required for a reprint';
  END IF;
  UPDATE public.id_card_print_jobs SET
    status = 'printed', printed_at = now(), printed_by = coalesce(v_name, 'browser'),
    front_png = NULL, back_png = NULL, agent_message = 'Printed from browser',
    reprint_count  = reprint_count + CASE WHEN v_reprint THEN 1 ELSE 0 END,
    reprint_reason = CASE WHEN v_reprint THEN p_reprint_reason ELSE reprint_reason END,
    confirmed_at   = CASE WHEN v_reprint THEN NULL ELSE confirmed_at END,
    confirmed_by   = CASE WHEN v_reprint THEN NULL ELSE confirmed_by END,
    history = history || public.id_card_history_entry('printed_browser', v_name, p_reprint_reason),
    updated_at = now()
  WHERE id = p_job_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_id_card_printed(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_id_card_printed(uuid, text) TO authenticated;

-- HR confirms the card was handed over. Returns the user ids alerted
-- (the app sends their push, like notify_onboarding_hr).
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
  SELECT sub.created_user_id, sub.user_id, sub.personal::jsonb AS personal, sub.organization::jsonb AS org,
         sub.organization_name, sub.employee_id
    INTO s
  FROM public.onboarding_submissions sub WHERE sub.id = j.submission_id;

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

-- ----------------------------------------------------------------------------
-- Settings RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_id_card_settings()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT to_jsonb(s) - 'agent_token_hash' || jsonb_build_object('agent_configured', s.agent_token_hash IS NOT NULL)
  FROM public.id_card_settings s, public.id_card_viewer() v
  WHERE s.id = 'singleton' AND v.can_print;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_settings() TO authenticated;

CREATE OR REPLACE FUNCTION public.save_id_card_settings(
  p_due_days                   integer,
  p_reminder_days              integer,
  p_require_fcu                boolean,
  p_apply_from                 date,
  p_notify_role_ids            text[],
  p_notify_enroller_on_due     boolean,
  p_notify_enroller_on_confirm boolean,
  p_notify_manager_on_confirm  boolean
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Only admins can change ID card settings' USING ERRCODE = '42501';
  END IF;
  UPDATE public.id_card_settings SET
    due_days                   = p_due_days,
    reminder_days              = p_reminder_days,
    require_fcu                = p_require_fcu,
    apply_from                 = coalesce(p_apply_from, apply_from),
    notify_role_ids            = coalesce(p_notify_role_ids, ARRAY[]::text[]),
    notify_enroller_on_due     = p_notify_enroller_on_due,
    notify_enroller_on_confirm = p_notify_enroller_on_confirm,
    notify_manager_on_confirm  = p_notify_manager_on_confirm,
    updated_at = now(), updated_by = auth.uid()
  WHERE id = 'singleton';
END;
$$;

REVOKE ALL ON FUNCTION public.save_id_card_settings(integer, integer, boolean, date, text[], boolean, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_id_card_settings(integer, integer, boolean, date, text[], boolean, boolean, boolean) TO authenticated;

-- The app generates a random token, shows it once, and stores only its sha256.
CREATE OR REPLACE FUNCTION public.set_id_card_agent_token(p_token_hash text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Only admins can set the print agent token' USING ERRCODE = '42501';
  END IF;
  IF p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid token hash';
  END IF;
  UPDATE public.id_card_settings SET agent_token_hash = p_token_hash, updated_at = now(), updated_by = auth.uid()
  WHERE id = 'singleton';
END;
$$;

REVOKE ALL ON FUNCTION public.set_id_card_agent_token(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_id_card_agent_token(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- Print agent RPCs (anon key + agent token; no user session on the server)
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.id_card_agent_check(p_token text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_hash text;
BEGIN
  SELECT agent_token_hash INTO v_hash FROM public.id_card_settings WHERE id = 'singleton';
  IF v_hash IS NULL OR p_token IS NULL OR length(p_token) < 32
     OR encode(digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex') <> v_hash THEN
    RAISE EXCEPTION 'Invalid print agent token' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.id_card_agent_check(text) FROM PUBLIC, anon, authenticated;

-- Claim queued jobs. Jobs stuck in 'printing' for 10+ minutes are handed out again.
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
    RETURNING uj.id AS job_id, uj.submission_id AS sub_id, uj.front_png AS f_png, uj.back_png AS b_png, uj.copies AS n_copies
  )
  SELECT upd.job_id, public.id_card_employee_name(s.personal::jsonb),
         coalesce(s.employee_id, s.personal::jsonb ->> 'employeeId'),
         upd.f_png, upd.b_png, upd.n_copies
  FROM upd JOIN public.onboarding_submissions s ON s.id = upd.sub_id;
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
  ELSE
    UPDATE public.id_card_print_jobs SET
      status = 'failed', agent_message = left(coalesce(p_message, 'Print failed'), 500),
      history = history || public.id_card_history_entry('failed', coalesce(p_machine, 'print-agent'), p_message),
      updated_at = now()
    WHERE id = p_job_id;

    -- Tell whoever queued it
    IF j.queued_by IS NOT NULL THEN
      SELECT public.id_card_employee_name(s.personal::jsonb) INTO v_emp
      FROM public.onboarding_submissions s WHERE s.id = j.submission_id;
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

-- ----------------------------------------------------------------------------
-- Schedule: every day 03:30 UTC = 09:00 IST
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  PERFORM cron.unschedule('id-card-due-check');
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

SELECT cron.schedule('id-card-due-check', '30 3 * * *', $$SELECT public.run_id_card_due_check();$$);
