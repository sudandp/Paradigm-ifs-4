-- ============================================================================
-- ID cards: set the Emp ID printed on a card by hand (EPFO / Saral payroll
-- number), e.g. SW-1773 in the app -> 3826 on the card.
-- Stored in onboarding_submissions.epfo_emp_no (same field the EPFO import
-- fills). Needs 20261130170000_id_card_epfo_and_printer_state.sql. Safe to re-run.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_id_card_emp_no(p_submission_id uuid, p_emp_no text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT can_print FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.onboarding_submissions
     SET epfo_emp_no    = nullif(trim(coalesce(p_emp_no, '')), ''),
         epfo_synced_at = now()
   WHERE id = p_submission_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_id_card_emp_no(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_id_card_emp_no(uuid, text) TO authenticated;
