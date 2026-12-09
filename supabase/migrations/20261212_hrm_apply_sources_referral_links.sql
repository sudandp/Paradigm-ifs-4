-- HRM public job applications: source channel tracking, employee referral links, DPDP consent,
-- email duplicate lookups and ALTCHA replay protection.
-- Idempotent. Used by src/api/controllers/hrmAts.controller.ts (submitApplication) and
-- src/api/lib/applyAltcha.ts.

-- 1. Where an application came from (?src= on the apply link, or an employee referral link).
ALTER TABLE public.candidate_referrals ADD COLUMN IF NOT EXISTS source_channel text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'candidate_referrals_source_channel_check'
      AND conrelid = 'public.candidate_referrals'::regclass
  ) THEN
    ALTER TABLE public.candidate_referrals
      ADD CONSTRAINT candidate_referrals_source_channel_check
      CHECK (source_channel IS NULL OR source_channel IN (
        'naukri', 'indeed', 'linkedin', 'whatsapp', 'facebook', 'instagram',
        'website', 'walk_in', 'other', 'direct', 'employee_referral'
      ));
  END IF;
END $$;

COMMENT ON COLUMN public.candidate_referrals.source_channel IS
  'Public apply channel: job board/social src tag, direct (no tag), or employee_referral (verified referral link). NULL for records not created by the public apply page.';

-- 2. Consent captured on the public apply page (India DPDP Act, 2023).
ALTER TABLE public.candidate_referrals ADD COLUMN IF NOT EXISTS consent_at timestamptz;
ALTER TABLE public.candidate_referrals ADD COLUMN IF NOT EXISTS consent_version text;

COMMENT ON COLUMN public.candidate_referrals.consent_at IS 'When the applicant consented to the privacy notice (set by the server).';
COMMENT ON COLUMN public.candidate_referrals.consent_version IS 'Version of the privacy notice the applicant consented to (APPLY_CONSENT_VERSION).';

-- 3. Duplicate detection by email (case-insensitive).
CREATE INDEX IF NOT EXISTS idx_candidate_referrals_lower_email
  ON public.candidate_referrals (lower(candidate_email));

-- 4. ALTCHA replay protection: each solved challenge (by its HMAC signature) can be used once.
--    Service-role only: RLS enabled with no policies, and no grants to anon/authenticated.
CREATE TABLE IF NOT EXISTS public.hrm_altcha_used (
  signature  text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hrm_altcha_used_expires_at ON public.hrm_altcha_used (expires_at);

ALTER TABLE public.hrm_altcha_used ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hrm_altcha_used FROM anon, authenticated;

COMMENT ON TABLE public.hrm_altcha_used IS
  'Burned ALTCHA challenge signatures for the public job-application endpoints (service role only). Rows past expires_at can be deleted.';
