-- Fix: agent_claim_id_card_jobs failed with 'column reference "id" is ambiguous'.
-- Rewritten as a plain SQL function. Safe to re-run.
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
