-- Offer / appointment letter content + storage fixes
--
-- 1. Positions carry the department and reporting manager that letters print, instead of the
--    hard-coded "Operations" / "HR Department".
-- 2. Issued letter PDFs move from the web server's public/letters folder (not writable on
--    Vercel, and publicly downloadable by a guessable, sequential file name) to a private bucket.
--    HR and candidates get short-lived signed URLs from the API.

ALTER TABLE public.hrm_positions
  ADD COLUMN IF NOT EXISTS department        text CHECK (department IS NULL OR length(department) <= 120),
  ADD COLUMN IF NOT EXISTS reporting_manager text CHECK (reporting_manager IS NULL OR length(reporting_manager) <= 120);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('hrm-letters', 'hrm-letters', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

-- 3. Letter reference numbers (OL/2026/0007) from an atomic per-type, per-year counter.
--    They were "count of letters of this type + 1", which repeats after any delete and then
--    fails on hrm_letters.ref_number UNIQUE (and two HR users drafting at once collide).
CREATE TABLE IF NOT EXISTS public.hrm_letter_ref_counters (
  type_code text NOT NULL,
  year      int  NOT NULL,
  last_seq  int  NOT NULL,
  PRIMARY KEY (type_code, year)
);
ALTER TABLE public.hrm_letter_ref_counters ENABLE ROW LEVEL SECURITY;  -- service role only

CREATE OR REPLACE FUNCTION public.next_hrm_letter_ref(p_type_code text, p_year int)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix text := p_type_code || '/' || p_year || '/';
  v_seq int;
BEGIN
  -- The API server calls this as service_role (no auth.uid()); signed-in callers must be HR/admin.
  IF auth.uid() IS NOT NULL AND NOT public.check_user_role(ARRAY[
    'admin','super_admin','superadmin','developer','management',
    'hr','hr_ops','hr_manager','hr_head','hr_recruitment','recruiter']) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;

  -- First use per type/year starts after the highest existing number, so old refs never repeat.
  INSERT INTO public.hrm_letter_ref_counters (type_code, year, last_seq)
  VALUES (
    p_type_code, p_year,
    COALESCE((
      SELECT max(substr(ref_number, length(v_prefix) + 1)::int)
      FROM public.hrm_letters
      WHERE ref_number LIKE v_prefix || '%'
        AND substr(ref_number, length(v_prefix) + 1) ~ '^[0-9]{1,9}$'
    ), 0) + 1
  )
  ON CONFLICT (type_code, year)
  DO UPDATE SET last_seq = public.hrm_letter_ref_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN v_prefix || lpad(v_seq::text, 4, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.next_hrm_letter_ref(text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_hrm_letter_ref(text, int) TO authenticated, service_role;
