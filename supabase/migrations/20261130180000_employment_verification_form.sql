-- ============================================================================
-- Employment Verification Form (EVF, ops/evf.v.04)
-- Extra details HR fills in for the verification form that are not part of
-- the onboarding wizard: previous experience, references, landline,
-- university / registration number / full-part time for each education row.
-- Name, DOB, address, email and education are taken from the onboarding data.
-- Safe to re-run.
-- ============================================================================
ALTER TABLE public.onboarding_submissions
  ADD COLUMN IF NOT EXISTS evf jsonb;

COMMENT ON COLUMN public.onboarding_submissions.evf IS
  'Employment Verification Form extras: {landline, internalId, education[], experience[], references[], updatedAt, updatedBy}';
