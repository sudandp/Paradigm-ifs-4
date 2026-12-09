-- HRM pipeline fixes
--
-- 1. 'shortlisted' is a legal pipeline stage (see LEGAL_TRANSITIONS in
--    src/api/controllers/hrm.controller.ts) but the inline CHECK on
--    hrm_candidate_stages.stage did not allow it, so every interview -> shortlisted history
--    row was rejected and silently dropped. The no-op CHECK on call_transcripts.suggested_stage
--    is dropped (see below).
--
-- 2. Public (anonymous) referral submissions could not detect duplicates: anon has no
--    SELECT on candidate_referrals, so the client-side lookup by mobile always came back
--    empty and a second row was inserted. register_duplicate_candidate_referral() does the
--    lookup with definer rights, logs a feed note on the existing candidate, and returns
--    only its id. It deliberately does NOT change the candidate's stage: a re-referral is
--    not a contact.

-- ── 1. Allow 'shortlisted' in stage checks ─────────────────────────────────────────────
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.hrm_candidate_stages'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%stage%'
  LOOP
    EXECUTE format('ALTER TABLE public.hrm_candidate_stages DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.hrm_candidate_stages
  ADD CONSTRAINT hrm_candidate_stages_stage_check
  CHECK (stage IN ('new', 'contacted', 'screened', 'interview', 'shortlisted', 'offer', 'joined', 'rejected'));

DO $$
DECLARE c record;
BEGIN
  IF to_regclass('public.call_transcripts') IS NULL THEN RETURN; END IF;
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.call_transcripts'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%suggested_stage%'
  LOOP
    EXECUTE format('ALTER TABLE public.call_transcripts DROP CONSTRAINT %I', c.conname);
  END LOOP;
  -- Intentionally not re-added. The original CHECK was "suggested_stage IN (..., null)", which
  -- never rejects anything (x IN (..., NULL) is NULL, and CHECK passes on NULL), so existing rows
  -- already hold other AI-suggested values. Enforcing a real list now would fail on that data and
  -- could start rejecting new transcripts. suggested_stage is advisory only; the authoritative
  -- stage is validated in hrm_candidate_stages above and in LEGAL_TRANSITIONS on the server.
END $$;

-- ── 2. Duplicate referral detection usable by anonymous submitters ─────────────────────
-- Mobiles are compared on their last 10 digits so "+91 98450 12345" matches "9845012345".
CREATE INDEX IF NOT EXISTS idx_candidate_referrals_mobile_last10
  ON public.candidate_referrals ((right(regexp_replace(coalesce(candidate_mobile, ''), '\D', '', 'g'), 10)));

CREATE OR REPLACE FUNCTION public.register_duplicate_candidate_referral(
  p_mobile text,
  p_referrer_name text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_digits text;
  v_id uuid;
  v_actor uuid;
BEGIN
  v_digits := right(regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g'), 10);
  IF length(v_digits) < 10 THEN
    RETURN NULL;
  END IF;

  SELECT id INTO v_id
  FROM public.candidate_referrals
  WHERE right(regexp_replace(coalesce(candidate_mobile, ''), '\D', '', 'g'), 10) = v_digits
  ORDER BY created_at ASC NULLS LAST
  LIMIT 1;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- actor_id references public.users; anonymous callers (or auth users without a profile) log as NULL.
  SELECT id INTO v_actor FROM public.users WHERE id = auth.uid();

  INSERT INTO public.hrm_activity_feed (candidate_id, actor_id, type, payload)
  VALUES (
    v_id,
    v_actor,
    'note_added',
    jsonb_build_object(
      'reason', 'Duplicate referral submitted',
      'referrer_name', left(coalesce(p_referrer_name, ''), 120)
    )
  );

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.register_duplicate_candidate_referral(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_duplicate_candidate_referral(text, text) TO anon, authenticated;
