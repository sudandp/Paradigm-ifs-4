-- HRM: Round-2 interview scheduling + data retention for unsuccessful applicants.
--
-- 1. hrm_interviews: interviews scheduled by HR once Round 1 (HR call) is Selected. Written only
--    by the API server (service role); the RLS policy only matters for direct authenticated access.
-- 2. candidate_referrals.personal_data_purged_at: set by the daily retention job
--    (GET /api/hrm/cron/retention) when a rejected applicant's resume and personal details are
--    deleted after HRM_RETENTION_DAYS (default 180) — India DPDP Act 2023.
--
-- Idempotent: safe to run more than once.

-- ── Interviews ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.hrm_interviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id        uuid NOT NULL REFERENCES public.candidate_referrals(id) ON DELETE CASCADE,
  round               smallint NOT NULL DEFAULT 2 CHECK (round IN (1, 2)),
  scheduled_at        timestamptz NOT NULL,
  duration_mins       int NOT NULL DEFAULT 30 CHECK (duration_mins BETWEEN 10 AND 480),
  mode                text NOT NULL CHECK (mode IN ('in_person', 'phone', 'video')),
  -- address (in person) or meeting link (video)
  location            text CHECK (location IS NULL OR length(location) <= 500),
  interviewer_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  interviewer_name    text CHECK (interviewer_name IS NULL OR length(interviewer_name) <= 120),
  notes               text CHECK (notes IS NULL OR length(notes) <= 2000),
  status              text NOT NULL DEFAULT 'scheduled'
                        CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show')),
  -- iCalendar SEQUENCE: bumped on every reschedule / cancel so calendar clients update the event
  ics_sequence        int NOT NULL DEFAULT 0,
  created_by          uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- In case an earlier draft of the table exists without the sequence column.
ALTER TABLE public.hrm_interviews ADD COLUMN IF NOT EXISTS ics_sequence int NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_hrm_interviews_candidate_scheduled
  ON public.hrm_interviews (candidate_id, scheduled_at);

-- At most one open (scheduled) interview per candidate and round.
CREATE UNIQUE INDEX IF NOT EXISTS uq_hrm_interviews_one_open
  ON public.hrm_interviews (candidate_id, round) WHERE status = 'scheduled';

ALTER TABLE public.hrm_interviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS hrm_interviews_hr_all ON public.hrm_interviews;
CREATE POLICY hrm_interviews_hr_all ON public.hrm_interviews FOR ALL TO authenticated
  USING (public.check_user_role(ARRAY['admin','super_admin','superadmin','developer','management','hr','hr_ops','hr_manager','hr_head','hr_recruitment','recruiter']))
  WITH CHECK (public.check_user_role(ARRAY['admin','super_admin','superadmin','developer','management','hr','hr_ops','hr_manager','hr_head','hr_recruitment','recruiter']));

-- ── Retention ──────────────────────────────────────────────────────────────────────────
ALTER TABLE public.candidate_referrals
  ADD COLUMN IF NOT EXISTS personal_data_purged_at timestamptz;

-- The retention job scans rejected, not-yet-purged candidates.
CREATE INDEX IF NOT EXISTS idx_candidate_referrals_retention
  ON public.candidate_referrals (id)
  WHERE current_stage = 'rejected' AND personal_data_purged_at IS NULL;
