-- HRM: open positions with an ATS requirement checklist, public job applications with a
-- resume, server-computed ATS score, and two-round HR feedback (HR call, interview).
--
-- Every write from the public apply form goes through the API server (service role), so no
-- anon policies are created here. HR reads/writes through the API too; the RLS policies below
-- only matter for direct authenticated Supabase access and are limited to HR/admin roles.

-- ── Positions + requirement checklist ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hrm_positions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title         text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 120),
  location      text,
  description   text CHECK (description IS NULL OR length(description) <= 4000),
  min_score_pct int  NOT NULL DEFAULT 60 CHECK (min_score_pct BETWEEN 0 AND 100),
  is_active     boolean NOT NULL DEFAULT true,
  is_test       boolean NOT NULL DEFAULT false,
  created_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.hrm_position_requirements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position_id  uuid NOT NULL REFERENCES public.hrm_positions(id) ON DELETE CASCADE,
  label        text NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 200),
  points       int  NOT NULL CHECK (points BETWEEN 1 AND 100),
  is_mandatory boolean NOT NULL DEFAULT false,
  sort_order   int  NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hrm_position_requirements_position
  ON public.hrm_position_requirements (position_id, sort_order);

-- ── Application + ATS columns on the candidate ─────────────────────────────────────────
ALTER TABLE public.candidate_referrals
  ADD COLUMN IF NOT EXISTS position_id           uuid REFERENCES public.hrm_positions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS application_source    text,
  ADD COLUMN IF NOT EXISTS resume_path           text,
  ADD COLUMN IF NOT EXISTS ats_score_pct         numeric(5,1),
  ADD COLUMN IF NOT EXISTS ats_points            int,
  ADD COLUMN IF NOT EXISTS ats_total_points      int,
  ADD COLUMN IF NOT EXISTS ats_mandatory_missing int,
  -- [{ id, label, points, mandatory, claimed, met }] — claimed = candidate ticked it, met = counted in score
  ADD COLUMN IF NOT EXISTS ats_detail            jsonb,
  ADD COLUMN IF NOT EXISTS ats_scored_at         timestamptz,
  ADD COLUMN IF NOT EXISTS ats_verified_by       uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ats_verified_at       timestamptz,
  -- Set only by the server for internal test runs (never from the public form).
  ADD COLUMN IF NOT EXISTS is_test               boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_candidate_referrals_position ON public.candidate_referrals (position_id);
CREATE INDEX IF NOT EXISTS idx_candidate_referrals_is_test ON public.candidate_referrals (is_test) WHERE is_test;

-- ── Two-round HR feedback ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hrm_candidate_feedback (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES public.candidate_referrals(id) ON DELETE CASCADE,
  round        smallint NOT NULL CHECK (round IN (1, 2)),
  round_type   text NOT NULL CHECK (round_type IN ('hr_call', 'interview')),
  outcome      text NOT NULL CHECK (outcome IN ('selected', 'hold', 'not_selected')),
  rating       smallint CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  notes        text CHECK (notes IS NULL OR length(notes) <= 4000),
  recorded_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, round)
);

-- ── RLS (HR/admin only; public traffic uses the service role via the API) ───────────────
ALTER TABLE public.hrm_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hrm_position_requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hrm_candidate_feedback ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hrm_positions', 'hrm_position_requirements', 'hrm_candidate_feedback'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_hr_all', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated '
      'USING (public.check_user_role(ARRAY[''admin'',''super_admin'',''superadmin'',''developer'',''management'',''hr'',''hr_ops'',''hr_manager'',''hr_head'',''hr_recruitment'',''recruiter''])) '
      'WITH CHECK (public.check_user_role(ARRAY[''admin'',''super_admin'',''superadmin'',''developer'',''management'',''hr'',''hr_ops'',''hr_manager'',''hr_head'',''hr_recruitment'',''recruiter'']))',
      t || '_hr_all', t);
  END LOOP;
END $$;

-- ── Private resume bucket (service role only; HR gets short-lived signed URLs) ─────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('candidate-resumes', 'candidate-resumes', false, 5242880,
        ARRAY['application/pdf', 'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
ON CONFLICT (id) DO NOTHING;
