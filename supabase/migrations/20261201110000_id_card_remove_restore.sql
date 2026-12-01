-- ============================================================================
-- ID cards: remove a card from "Due to print" (added by mistake / not needed
-- now) and restore it later. Removed cards are kept with status 'removed' so
-- the daily due check does not create them again. Safe to re-run.
-- ============================================================================
ALTER TABLE public.id_card_print_jobs DROP CONSTRAINT IF EXISTS id_card_print_jobs_status_check;
ALTER TABLE public.id_card_print_jobs ADD CONSTRAINT id_card_print_jobs_status_check
  CHECK (status IN ('due', 'queued', 'printing', 'printed', 'failed', 'confirmed', 'removed'));

ALTER TABLE public.id_card_print_jobs
  ADD COLUMN IF NOT EXISTS removed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by    uuid,
  ADD COLUMN IF NOT EXISTS remove_reason text;

-- Remove (only cards not yet printed: due / failed). Returns how many were removed.
CREATE OR REPLACE FUNCTION public.remove_id_card_jobs(p_job_ids uuid[], p_reason text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v      record;
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
  v_n    integer;
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  UPDATE public.id_card_print_jobs j SET
    status = 'removed', removed_at = now(), removed_by = auth.uid(), remove_reason = p_reason,
    front_png = NULL, back_png = NULL,
    history = j.history || public.id_card_history_entry('removed', v_name, p_reason),
    updated_at = now()
  WHERE j.id = ANY (p_job_ids)
    AND j.status IN ('due', 'failed')
    AND (v.is_admin OR v.company_id IS NULL OR j.company_id IS NULL OR j.company_id = v.company_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_id_card_jobs(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_id_card_jobs(uuid[], text) TO authenticated;

-- Restore removed cards back to "Due to print" (also used for Undo).
CREATE OR REPLACE FUNCTION public.restore_id_card_jobs(p_job_ids uuid[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v      record;
  v_name text := (SELECT u.name FROM public.users u WHERE u.id = auth.uid());
  v_n    integer;
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  UPDATE public.id_card_print_jobs j SET
    status = 'due', removed_at = NULL, removed_by = NULL, remove_reason = NULL,
    last_reminder_at = now(),
    history = j.history || public.id_card_history_entry('restored', v_name),
    updated_at = now()
  WHERE j.id = ANY (p_job_ids)
    AND j.status = 'removed'
    AND (v.is_admin OR v.company_id IS NULL OR j.company_id IS NULL OR j.company_id = v.company_id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.restore_id_card_jobs(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_id_card_jobs(uuid[]) TO authenticated;
