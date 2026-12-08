-- Keep third-party credentials in public.settings away from ordinary users.
--
-- Before: the policy "settings_select" (USING (true)) let every signed-in user read the whole
-- settings row, and the app fetched it with select('*') on every launch, so each phone and
-- browser received (and cached in localStorage) the Gemini key, Perfios client secret, KYC and
-- e-sign vendor keys and the SMTP password.
--
-- After:
--   * anon/authenticated can SELECT every settings column EXCEPT the protected ones below.
--     Row policies are unchanged; writes are unchanged (still check_is_admin()).
--   * public.get_app_settings() returns the whole settings row as JSON (what select('*') used
--     to return). For callers who pass check_is_admin() (the same people who may write
--     settings) the protected columns come back whole; for everyone else their credential
--     fields (any key containing secret/key/token/pass) are removed, so non-secret flags such
--     as perfios_api_settings.enabled still reach the app.
--   * service_role (Edge Functions, the Node API, scripts) is not affected.
--
-- NOTE: column grants are per column. A column added to settings later is NOT readable by
-- the app until it is granted: re-run the DO block below (or GRANT SELECT (new_col) ...).

DO $$
DECLARE
  protected text[] := ARRAY[
    'gemini_api_settings', 'perfios_api_settings', 'kyc_api_settings',
    'esign_api_settings', 'email_config'
  ];
  readable text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
    INTO readable
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'settings'
     AND column_name <> ALL (protected);

  EXECUTE 'REVOKE SELECT ON public.settings FROM anon, authenticated';
  EXECUTE format('GRANT SELECT (%s) ON public.settings TO authenticated', readable);
END $$;

CREATE OR REPLACE FUNCTION public.get_app_settings()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  protected text[] := ARRAY[
    'gemini_api_settings', 'perfios_api_settings', 'kyc_api_settings',
    'esign_api_settings', 'email_config'
  ];
  is_admin boolean := public.check_is_admin();
  result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_object_agg(
           col,
           CASE
             WHEN is_admin OR col <> ALL (protected) OR jsonb_typeof(val) <> 'object' THEN val
             ELSE (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
                     FROM jsonb_each(val) AS f(k, v)
                    WHERE k !~* '(secret|key|token|pass)')
           END)
    INTO result
    FROM public.settings s,
         jsonb_each(to_jsonb(s)) AS c(col, val)
   WHERE s.id = 'singleton';

  RETURN result; -- NULL when there is no settings row, like maybeSingle()
END;
$$;

REVOKE ALL ON FUNCTION public.get_app_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_app_settings() TO authenticated;

-- smtp_accounts holds SMTP app passwords. Its only policy was FOR ALL USING (true) with no
-- role, so anyone with the public anon key could read, change or delete the accounts.
-- Only settings admins may use it now; the server (service_role) bypasses RLS as before.
-- The usage view runs as its caller, so it follows the same rule instead of bypassing it.
DO $$
BEGIN
  IF to_regclass('public.smtp_accounts') IS NOT NULL THEN
    DROP POLICY IF EXISTS "smtp_accounts_service_all" ON public.smtp_accounts;
    DROP POLICY IF EXISTS "smtp_accounts_admin_all" ON public.smtp_accounts;
    CREATE POLICY "smtp_accounts_admin_all" ON public.smtp_accounts
      FOR ALL TO authenticated
      USING (public.check_is_admin())
      WITH CHECK (public.check_is_admin());
    REVOKE ALL ON public.smtp_accounts FROM anon;
  END IF;
  IF to_regclass('public.smtp_accounts_usage') IS NOT NULL THEN
    ALTER VIEW public.smtp_accounts_usage SET (security_invoker = true);
    REVOKE ALL ON public.smtp_accounts_usage FROM anon;
  END IF;
END $$;
