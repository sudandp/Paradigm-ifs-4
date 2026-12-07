-- ============================================================================
-- HRM: Candidate Self-Onboarding
-- Date: 2026-12-07
-- Contract: docs/candidate-onboarding/CONTRACT.md §1
--
-- Adds:
--   1. hrm_onboarding_invites            (tokenised offer / onboarding links + OTP + session)
--   2. hrm_offer_responses               (accept / decline audit trail)
--   3. hrm_onboarding_review_comments    (HR "request changes" loop)
--   4. hrm_policy_acknowledgements       (DPDP / policy consent)
--   5. public_rate_limits                (fixed-window limiter for public endpoints)
--   6. candidate_referrals / onboarding_submissions new columns
--   7. RLS: HR/admin only. NO anon policies — candidates reach data exclusively
--      through service-role API endpoints.
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Shared helpers (same definitions as earlier migrations; CREATE OR REPLACE is a no-op if identical)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_user_role(target_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id::text = (SELECT auth.uid())::text
    AND role_id = ANY(target_roles)
  );
$$;

GRANT EXECUTE ON FUNCTION public.check_user_role(text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.check_user_role(text[]) TO service_role;

-- ----------------------------------------------------------------------------
-- 1. Alter existing tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.candidate_referrals
  ADD COLUMN IF NOT EXISTS onboarding_submission_id uuid,
  ADD COLUMN IF NOT EXISTS onboarding_status text DEFAULT 'not_sent',
  ADD COLUMN IF NOT EXISTS confirmed_joining_date date,
  ADD COLUMN IF NOT EXISTS employee_user_id uuid,
  ADD COLUMN IF NOT EXISTS offer_responded_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'candidate_referrals_onboarding_status_check'
      AND conrelid = 'public.candidate_referrals'::regclass
  ) THEN
    ALTER TABLE public.candidate_referrals
      ADD CONSTRAINT candidate_referrals_onboarding_status_check
      CHECK (onboarding_status IS NULL OR onboarding_status IN (
        'not_sent', 'offer_pending', 'offer_accepted', 'offer_declined', 'invited', 'opened',
        'in_progress', 'submitted', 'changes_requested', 'verified', 'joined', 'expired', 'revoked'
      ));
  END IF;
END $$;

ALTER TABLE public.onboarding_submissions
  ADD COLUMN IF NOT EXISTS candidate_id uuid,
  ADD COLUMN IF NOT EXISTS source text DEFAULT 'internal',
  ADD COLUMN IF NOT EXISTS review_round int DEFAULT 0;

-- Self-service drafts are created before any login exists.
ALTER TABLE public.onboarding_submissions ALTER COLUMN user_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_submissions_source_check'
      AND conrelid = 'public.onboarding_submissions'::regclass
  ) THEN
    ALTER TABLE public.onboarding_submissions
      ADD CONSTRAINT onboarding_submissions_source_check
      CHECK (source IS NULL OR source IN ('internal', 'candidate_self_service'));
  END IF;
END $$;

-- hrm_activity_feed.type had an inline CHECK limited to the original 8 event types, which rejects
-- the onboarding events in CONTRACT §4 (offer_link_sent, onboarding_link_sent, ...) as well as
-- types the app already writes (candidate_assigned, letter types). Drop it so feed logging works.
ALTER TABLE public.hrm_activity_feed DROP CONSTRAINT IF EXISTS hrm_activity_feed_type_check;

CREATE INDEX IF NOT EXISTS idx_candidate_referrals_onboarding_status
  ON public.candidate_referrals (onboarding_status);
CREATE INDEX IF NOT EXISTS idx_candidate_referrals_onboarding_submission_id
  ON public.candidate_referrals (onboarding_submission_id);
CREATE INDEX IF NOT EXISTS idx_onboarding_submissions_candidate_id
  ON public.onboarding_submissions (candidate_id);
CREATE INDEX IF NOT EXISTS idx_onboarding_submissions_source
  ON public.onboarding_submissions (source);

-- ----------------------------------------------------------------------------
-- 2. hrm_onboarding_invites
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hrm_onboarding_invites (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id        uuid NOT NULL REFERENCES public.candidate_referrals(id) ON DELETE CASCADE,
  submission_id       uuid NULL REFERENCES public.onboarding_submissions(id) ON DELETE SET NULL,
  letter_id           uuid NULL,
  purpose             text NOT NULL CHECK (purpose IN ('offer', 'onboarding')),
  token_hash          text NOT NULL,
  email               text NOT NULL,
  mobile              text NULL,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN (
                        'pending', 'opened', 'submitted', 'changes_requested', 'verified',
                        'accepted', 'declined', 'expired', 'revoked')),
  expires_at          timestamptz NOT NULL,
  sent_by             uuid NULL,
  sent_at             timestamptz,
  opened_at           timestamptz,
  submitted_at        timestamptz,
  verified_at         timestamptz,
  resend_count        int DEFAULT 0,
  reopened_count      int DEFAULT 0,
  last_reopened_at    timestamptz,
  otp_hash            text,
  otp_expires_at      timestamptz,
  otp_attempts        int DEFAULT 0,
  otp_sent_count      int DEFAULT 0,
  otp_window_start    timestamptz,
  otp_verified_at     timestamptz,
  session_token_hash  text,
  session_expires_at  timestamptz,
  -- Not in CONTRACT §1: set by the automation job so the pre-expiry reminder is sent only once.
  reminder_sent_at    timestamptz,
  created_at          timestamptz DEFAULT now(),
  updated_at          timestamptz DEFAULT now()
);

-- In case the table pre-existed from an earlier draft of this migration
ALTER TABLE public.hrm_onboarding_invites
  ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hrm_onboarding_invites_token_hash
  ON public.hrm_onboarding_invites (token_hash);

-- One active invite per candidate per purpose
CREATE UNIQUE INDEX IF NOT EXISTS uq_hrm_onboarding_invites_active
  ON public.hrm_onboarding_invites (candidate_id, purpose)
  WHERE status IN ('pending', 'opened', 'changes_requested');

CREATE INDEX IF NOT EXISTS idx_hrm_onboarding_invites_candidate_id
  ON public.hrm_onboarding_invites (candidate_id);
CREATE INDEX IF NOT EXISTS idx_hrm_onboarding_invites_submission_id
  ON public.hrm_onboarding_invites (submission_id);
CREATE INDEX IF NOT EXISTS idx_hrm_onboarding_invites_status_expires
  ON public.hrm_onboarding_invites (status, expires_at);

DROP TRIGGER IF EXISTS trg_hrm_onboarding_invites_updated_at ON public.hrm_onboarding_invites;
CREATE TRIGGER trg_hrm_onboarding_invites_updated_at
  BEFORE UPDATE ON public.hrm_onboarding_invites
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. hrm_offer_responses
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hrm_offer_responses (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id            uuid NOT NULL REFERENCES public.candidate_referrals(id) ON DELETE CASCADE,
  invite_id               uuid REFERENCES public.hrm_onboarding_invites(id) ON DELETE SET NULL,
  letter_id               uuid NULL,
  response                text NOT NULL CHECK (response IN ('accepted', 'declined')),
  decline_reason          text,
  confirmed_joining_date  date,
  typed_signature_name    text,
  ip                      text,
  user_agent              text,
  responded_at            timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hrm_offer_responses_candidate_id
  ON public.hrm_offer_responses (candidate_id);
CREATE INDEX IF NOT EXISTS idx_hrm_offer_responses_invite_id
  ON public.hrm_offer_responses (invite_id);

-- ----------------------------------------------------------------------------
-- 4. hrm_onboarding_review_comments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hrm_onboarding_review_comments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES public.onboarding_submissions(id) ON DELETE CASCADE,
  candidate_id   uuid,
  step_key       text NOT NULL CHECK (step_key IN (
                   'personal', 'address', 'organization', 'family', 'education', 'bank',
                   'uan', 'esi', 'gmc', 'uniforms', 'documents', 'policies')),
  field_key      text NULL,
  comment        text NOT NULL,
  review_round   int NOT NULL DEFAULT 1,
  created_by     uuid,
  created_at     timestamptz DEFAULT now(),
  resolved_at    timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_hrm_review_comments_submission_id
  ON public.hrm_onboarding_review_comments (submission_id);
CREATE INDEX IF NOT EXISTS idx_hrm_review_comments_candidate_id
  ON public.hrm_onboarding_review_comments (candidate_id);
CREATE INDEX IF NOT EXISTS idx_hrm_review_comments_open
  ON public.hrm_onboarding_review_comments (submission_id)
  WHERE resolved_at IS NULL;

-- ----------------------------------------------------------------------------
-- 5. hrm_policy_acknowledgements
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hrm_policy_acknowledgements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id    uuid NOT NULL REFERENCES public.onboarding_submissions(id) ON DELETE CASCADE,
  policy_key       text NOT NULL,
  policy_version   text NOT NULL,
  acknowledged_at  timestamptz DEFAULT now(),
  ip               text,
  CONSTRAINT uq_hrm_policy_ack UNIQUE (submission_id, policy_key, policy_version)
);

CREATE INDEX IF NOT EXISTS idx_hrm_policy_ack_submission_id
  ON public.hrm_policy_acknowledgements (submission_id);

-- ----------------------------------------------------------------------------
-- 6. public_rate_limits
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.public_rate_limits (
  key           text PRIMARY KEY,
  window_start  timestamptz NOT NULL,
  count         int NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_public_rate_limits_window_start
  ON public.public_rate_limits (window_start);

-- ----------------------------------------------------------------------------
-- 7. RLS — HR/admin only (pattern from 20260723_security_hardening_rls_phase_a_b.sql).
--    No anon policies. service_role bypasses RLS for the public token-gated API.
-- ----------------------------------------------------------------------------
ALTER TABLE public.hrm_onboarding_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hrm_offer_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hrm_onboarding_review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hrm_policy_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_rate_limits ENABLE ROW LEVEL SECURITY;

-- hrm_onboarding_invites
DROP POLICY IF EXISTS "hrm_onboarding_invites_select" ON public.hrm_onboarding_invites;
DROP POLICY IF EXISTS "hrm_onboarding_invites_insert" ON public.hrm_onboarding_invites;
DROP POLICY IF EXISTS "hrm_onboarding_invites_update" ON public.hrm_onboarding_invites;
CREATE POLICY "hrm_onboarding_invites_select" ON public.hrm_onboarding_invites FOR SELECT TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops', 'management']));
CREATE POLICY "hrm_onboarding_invites_insert" ON public.hrm_onboarding_invites FOR INSERT TO authenticated
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));
CREATE POLICY "hrm_onboarding_invites_update" ON public.hrm_onboarding_invites FOR UPDATE TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']))
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));

-- hrm_offer_responses
DROP POLICY IF EXISTS "hrm_offer_responses_select" ON public.hrm_offer_responses;
DROP POLICY IF EXISTS "hrm_offer_responses_insert" ON public.hrm_offer_responses;
DROP POLICY IF EXISTS "hrm_offer_responses_update" ON public.hrm_offer_responses;
CREATE POLICY "hrm_offer_responses_select" ON public.hrm_offer_responses FOR SELECT TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops', 'management']));
CREATE POLICY "hrm_offer_responses_insert" ON public.hrm_offer_responses FOR INSERT TO authenticated
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));
CREATE POLICY "hrm_offer_responses_update" ON public.hrm_offer_responses FOR UPDATE TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']))
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));

-- hrm_onboarding_review_comments
DROP POLICY IF EXISTS "hrm_review_comments_select" ON public.hrm_onboarding_review_comments;
DROP POLICY IF EXISTS "hrm_review_comments_insert" ON public.hrm_onboarding_review_comments;
DROP POLICY IF EXISTS "hrm_review_comments_update" ON public.hrm_onboarding_review_comments;
CREATE POLICY "hrm_review_comments_select" ON public.hrm_onboarding_review_comments FOR SELECT TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops', 'management']));
CREATE POLICY "hrm_review_comments_insert" ON public.hrm_onboarding_review_comments FOR INSERT TO authenticated
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));
CREATE POLICY "hrm_review_comments_update" ON public.hrm_onboarding_review_comments FOR UPDATE TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']))
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));

-- hrm_policy_acknowledgements
DROP POLICY IF EXISTS "hrm_policy_ack_select" ON public.hrm_policy_acknowledgements;
DROP POLICY IF EXISTS "hrm_policy_ack_insert" ON public.hrm_policy_acknowledgements;
DROP POLICY IF EXISTS "hrm_policy_ack_update" ON public.hrm_policy_acknowledgements;
CREATE POLICY "hrm_policy_ack_select" ON public.hrm_policy_acknowledgements FOR SELECT TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops', 'management']));
CREATE POLICY "hrm_policy_ack_insert" ON public.hrm_policy_acknowledgements FOR INSERT TO authenticated
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));
CREATE POLICY "hrm_policy_ack_update" ON public.hrm_policy_acknowledgements FOR UPDATE TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']))
WITH CHECK (public.check_user_role(ARRAY['admin', 'super_admin', 'hr', 'hr_ops']));

-- public_rate_limits: written only by the service role; admins may inspect.
DROP POLICY IF EXISTS "public_rate_limits_select" ON public.public_rate_limits;
CREATE POLICY "public_rate_limits_select" ON public.public_rate_limits FOR SELECT TO authenticated
USING (public.check_user_role(ARRAY['admin', 'super_admin', 'developer']));

-- Defence in depth: anon gets no table privileges at all.
REVOKE ALL ON public.hrm_onboarding_invites FROM anon;
REVOKE ALL ON public.hrm_offer_responses FROM anon;
REVOKE ALL ON public.hrm_onboarding_review_comments FROM anon;
REVOKE ALL ON public.hrm_policy_acknowledgements FROM anon;
REVOKE ALL ON public.public_rate_limits FROM anon;

GRANT ALL ON public.hrm_onboarding_invites TO service_role;
GRANT ALL ON public.hrm_offer_responses TO service_role;
GRANT ALL ON public.hrm_onboarding_review_comments TO service_role;
GRANT ALL ON public.hrm_policy_acknowledgements TO service_role;
GRANT ALL ON public.public_rate_limits TO service_role;

-- Invites: authenticated HR may read every column EXCEPT the token / OTP / session hashes
-- (otp_hash is sha256 over a 6-digit space and is trivially reversible offline). Supabase's default
-- privileges grant table-wide SELECT, so revoke it first and grant column-level SELECT instead.
REVOKE SELECT ON public.hrm_onboarding_invites FROM authenticated;
GRANT SELECT (
  id, candidate_id, submission_id, letter_id, purpose, email, mobile, status, expires_at, sent_by,
  sent_at, opened_at, submitted_at, verified_at, resend_count, reopened_count, last_reopened_at,
  otp_expires_at, otp_attempts, otp_sent_count, otp_window_start, otp_verified_at, session_expires_at,
  reminder_sent_at, created_at, updated_at
) ON public.hrm_onboarding_invites TO authenticated;
GRANT INSERT, UPDATE ON public.hrm_onboarding_invites TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hrm_offer_responses TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hrm_onboarding_review_comments TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.hrm_policy_acknowledgements TO authenticated;
GRANT SELECT ON public.public_rate_limits TO authenticated;
