-- Active-site status + Onboarding Incharge
--
-- 1. entities.is_active: closed / contract-over sites are kept (so employees and
--    past submissions stay linked) but hidden from the onboarding site picker.
--    NULL is treated as active by the app.
-- 2. site_responsibility_matrix onboarding incharges, split by the staff's
--    employing company:
--      - Paradigm staff (PIFS / PPFMS)  -> onboarding_incharge_paradigm_*
--      - Southwall staff (SWLLP)        -> onboarding_incharge_southwall_*

ALTER TABLE public.entities
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;

UPDATE public.entities SET is_active = TRUE WHERE is_active IS NULL;

ALTER TABLE public.site_responsibility_matrix
  ADD COLUMN IF NOT EXISTS onboarding_incharge_paradigm_id   UUID REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS onboarding_incharge_paradigm_name TEXT,
  ADD COLUMN IF NOT EXISTS onboarding_incharge_southwall_id  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS onboarding_incharge_southwall_name TEXT;

-- Make PostgREST pick up the new columns immediately
NOTIFY pgrst, 'reload schema';
