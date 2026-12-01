-- ============================================================================
-- ID cards: monthly batch due rule.
--   due_mode = 'days'    -> due N days after enrolment (as before)
--   due_mode = 'monthly' -> enrolled on or before day <cutoff> of a month become
--                           due on day <due day> (e.g. up to 14th -> due 15th);
--                           enrolled after the cutoff go to next month's batch.
-- Needs 20261130120000. Safe to re-run.
-- ============================================================================
ALTER TABLE public.id_card_settings
  ADD COLUMN IF NOT EXISTS due_mode            text    NOT NULL DEFAULT 'days' CHECK (due_mode IN ('days', 'monthly')),
  ADD COLUMN IF NOT EXISTS monthly_cutoff_day  integer NOT NULL DEFAULT 14 CHECK (monthly_cutoff_day BETWEEN 1 AND 31),
  ADD COLUMN IF NOT EXISTS monthly_due_day     integer NOT NULL DEFAULT 15 CHECK (monthly_due_day BETWEEN 1 AND 31);

-- Due date of an enrolment under the current rule
CREATE OR REPLACE FUNCTION public.id_card_due_date(p_enrolled date)
RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  st     public.id_card_settings%ROWTYPE;
  v_mon  date;
  v_last integer;
BEGIN
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';
  IF p_enrolled IS NULL THEN RETURN NULL; END IF;
  IF st.due_mode IS DISTINCT FROM 'monthly' THEN
    RETURN p_enrolled + st.due_days;
  END IF;
  -- batch month: this month if enrolled on/before the cutoff day, else next month
  v_mon := date_trunc('month', p_enrolled)::date;
  IF extract(day FROM p_enrolled) > st.monthly_cutoff_day THEN
    v_mon := (v_mon + interval '1 month')::date;
  END IF;
  -- a due day on/before the cutoff day falls in the following month
  IF st.monthly_due_day <= st.monthly_cutoff_day THEN
    v_mon := (v_mon + interval '1 month')::date;
  END IF;
  v_last := extract(day FROM (v_mon + interval '1 month' - interval '1 day'))::integer;
  RETURN v_mon + (least(st.monthly_due_day, v_last) - 1);
END;
$$;

REVOKE ALL ON FUNCTION public.id_card_due_date(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.id_card_due_date(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_id_card_due_rule(p_mode text, p_cutoff_day integer, p_due_day integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Only admins can change ID card settings' USING ERRCODE = '42501';
  END IF;
  UPDATE public.id_card_settings SET
    due_mode = CASE WHEN p_mode = 'monthly' THEN 'monthly' ELSE 'days' END,
    monthly_cutoff_day = greatest(1, least(coalesce(p_cutoff_day, 14), 31)),
    monthly_due_day    = greatest(1, least(coalesce(p_due_day, 15), 31)),
    updated_at = now(), updated_by = auth.uid()
  WHERE id = 'singleton';
END;
$$;

REVOKE ALL ON FUNCTION public.save_id_card_due_rule(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_id_card_due_rule(text, integer, integer) TO authenticated;

-- Daily check now uses id_card_due_date()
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
           public.id_card_due_date(s.enrollment_date),
           public.get_site_company_id(s.organization_id::text, s.organization_name, s.organization::jsonb),
           'due',
           now(),   -- first reminder comes reminder_days after the job appears
           public.id_card_history_entry('due', 'system')
    FROM public.onboarding_submissions s
    WHERE s.status = 'verified'
      AND s.enrollment_date IS NOT NULL
      AND s.enrollment_date >= st.apply_from
      AND public.id_card_due_date(s.enrollment_date) <= v_today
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
                      || ' due for printing: ' || v_names;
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
