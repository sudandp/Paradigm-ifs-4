-- Correct Paradigm onboarding rejections that were stamped with the generic "SouthWall HR" label.
--
-- requestChanges() used to stamp personal.rejectedBy from auth user_metadata, which showed "SouthWall HR"
-- even for Paradigm records rejected by the Paradigm onboarding incharge, Chandana R. The app now
-- stamps the rejecting user's profile name (public.users.name), so new rejections are correct for
-- both companies.
--
-- Scope: PARADIGM records only. SouthWall records are left untouched (they were rejected by the
-- SouthWall side), and no user / auth account is modified.

DO $$
DECLARE
  v_label   text := 'SouthWall HR';
  v_name    text;
  v_rows    int;
BEGIN
  -- Chandana R (Paradigm onboarding incharge); use her live profile name.
  SELECT NULLIF(trim(name), '') INTO v_name
  FROM public.users WHERE id = 'bbcbb70e-9c52-46c3-96e9-8e89155e35bd';
  v_name := COALESCE(v_name, 'Chandana R');

  -- The rejecter lives only in personal.rejectedBy (there is no rejected_by column).
  UPDATE public.onboarding_submissions s
  SET personal = s.personal || jsonb_build_object('rejectedBy', v_name)
  WHERE s.personal->>'rejectedBy' = v_label
    -- Paradigm record: not a SW- employee ID ...
    AND COALESCE(s.personal->>'employeeId', '') NOT ILIKE 'SW-%'
    -- ... and no SouthWall company / entity marker anywhere on the row (the rejection label
    -- itself is stripped out first, or every candidate row would match).
    AND (
      (to_jsonb(s) - 'personal')::text
      || (s.personal - 'rejectedBy')::text
    ) !~* '(south[ -]?wall|swllp|comp_1774527590821)';

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RAISE NOTICE 'Paradigm rejections re-attributed to "%": %', v_name, v_rows;
END $$;
