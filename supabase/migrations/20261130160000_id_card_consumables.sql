-- ============================================================================
-- ID cards: consumables report + print adjustments
-- Builds on 20261130120000_id_card_printing.sql. Safe to re-run.
--
--   * id_card_print_log        one row per physical print (first print / reprint)
--   * id_card_consumable_events ribbon replaced / cards loaded (qty + cost)
--   * settings: ribbon capacity, low-ribbon %, costs, brightness/contrast per side
--   * get_id_card_consumables() report for the app
--   * low-ribbon alert (in-app + push) to the ticked teams, once per ribbon
-- Ribbon usage is an estimate: 1 printed side = 1 ribbon image.
-- ============================================================================

ALTER TABLE public.id_card_settings
  ADD COLUMN IF NOT EXISTS ribbon_capacity     integer NOT NULL DEFAULT 250 CHECK (ribbon_capacity BETWEEN 10 AND 5000),
  ADD COLUMN IF NOT EXISTS low_ribbon_percent  integer NOT NULL DEFAULT 15  CHECK (low_ribbon_percent BETWEEN 1 AND 90),
  ADD COLUMN IF NOT EXISTS ribbon_cost         numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS card_cost           numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS low_ribbon_alerted_at timestamptz,
  ADD COLUMN IF NOT EXISTS print_adjustments   jsonb NOT NULL DEFAULT
    '{"front":{"brightness":100,"contrast":100,"saturation":100},"back":{"brightness":100,"contrast":100,"saturation":100}}'::jsonb;

-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.id_card_print_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid REFERENCES public.id_card_print_jobs(id) ON DELETE SET NULL,
  submission_id uuid,
  company_id    text,
  sides         integer NOT NULL DEFAULT 2 CHECK (sides IN (1, 2)),
  copies        integer NOT NULL DEFAULT 1,
  is_reprint    boolean NOT NULL DEFAULT false,
  source        text NOT NULL DEFAULT 'agent',   -- agent | browser
  printed_by    text,
  printed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS id_card_print_log_at_idx ON public.id_card_print_log (printed_at);
ALTER TABLE public.id_card_print_log ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.id_card_consumable_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('ribbon_replaced', 'cards_loaded')),
  quantity    integer NOT NULL CHECK (quantity > 0),
  cost        numeric(10,2) NOT NULL DEFAULT 0,
  note        text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS id_card_consumable_events_kind_idx ON public.id_card_consumable_events (kind, created_at DESC);
ALTER TABLE public.id_card_consumable_events ENABLE ROW LEVEL SECURITY;

-- Backfill prints made before this migration (latest print of each job)
INSERT INTO public.id_card_print_log (job_id, submission_id, company_id, sides, copies, is_reprint, source, printed_by, printed_at)
SELECT j.id, j.submission_id, j.company_id, 2, j.copies, false,
       CASE WHEN j.agent_message = 'Printed from browser' THEN 'browser' ELSE 'agent' END,
       j.printed_by, j.printed_at
FROM public.id_card_print_jobs j
WHERE j.printed_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.id_card_print_log l WHERE l.job_id = j.id);

-- ----------------------------------------------------------------------------
-- Ribbon status since the last "ribbon replaced"
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.id_card_ribbon_status()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH st AS (SELECT * FROM public.id_card_settings WHERE id = 'singleton'),
  rib AS (
    SELECT e.created_at, e.quantity FROM public.id_card_consumable_events e
    WHERE e.kind = 'ribbon_replaced' ORDER BY e.created_at DESC LIMIT 1
  ),
  crd AS (
    SELECT e.created_at, e.quantity FROM public.id_card_consumable_events e
    WHERE e.kind = 'cards_loaded' ORDER BY e.created_at DESC LIMIT 1
  ),
  used_r AS (
    SELECT coalesce(sum(l.sides * l.copies), 0) AS images
    FROM public.id_card_print_log l
    WHERE l.printed_at > coalesce((SELECT created_at FROM rib), '-infinity'::timestamptz)
  ),
  used_c AS (
    SELECT coalesce(sum(l.copies), 0) AS cards
    FROM public.id_card_print_log l
    WHERE l.printed_at > coalesce((SELECT created_at FROM crd), '-infinity'::timestamptz)
  )
  SELECT jsonb_build_object(
    'ribbonCapacity',  coalesce((SELECT quantity FROM rib), st.ribbon_capacity),
    'ribbonUsed',      used_r.images,
    'ribbonRemaining', greatest(coalesce((SELECT quantity FROM rib), st.ribbon_capacity) - used_r.images, 0),
    'ribbonPercent',   round(100.0 * greatest(coalesce((SELECT quantity FROM rib), st.ribbon_capacity) - used_r.images, 0)
                             / greatest(coalesce((SELECT quantity FROM rib), st.ribbon_capacity), 1)),
    'ribbonSince',     (SELECT created_at FROM rib),
    'lowPercent',      st.low_ribbon_percent,
    'cardsLoaded',     (SELECT quantity FROM crd),
    'cardsUsed',       used_c.cards,
    'cardsRemaining',  CASE WHEN (SELECT quantity FROM crd) IS NULL THEN NULL
                            ELSE greatest((SELECT quantity FROM crd) - used_c.cards, 0) END,
    'cardsSince',      (SELECT created_at FROM crd)
  )
  FROM st, used_r, used_c;
$$;

REVOKE ALL ON FUNCTION public.id_card_ribbon_status() FROM PUBLIC, anon, authenticated;

-- Record a print and send the low-ribbon alert once per ribbon
CREATE OR REPLACE FUNCTION public.id_card_log_print(p_job public.id_card_print_jobs, p_sides integer, p_reprint boolean, p_source text, p_by text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  st      public.id_card_settings%ROWTYPE;
  rs      jsonb;
  v_users uuid[];
  v_msg   text;
BEGIN
  INSERT INTO public.id_card_print_log (job_id, submission_id, company_id, sides, copies, is_reprint, source, printed_by)
  VALUES (p_job.id, p_job.submission_id, p_job.company_id, greatest(1, least(coalesce(p_sides, 2), 2)),
          greatest(1, coalesce(p_job.copies, 1)),
          -- a reprint = this job was already printed before
          coalesce(p_reprint, false) OR EXISTS (SELECT 1 FROM public.id_card_print_log x WHERE x.job_id = p_job.id),
          p_source, p_by);

  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';
  rs := public.id_card_ribbon_status();
  IF (rs ->> 'ribbonPercent')::numeric <= st.low_ribbon_percent
     AND (st.low_ribbon_alerted_at IS NULL
          OR st.low_ribbon_alerted_at < coalesce((rs ->> 'ribbonSince')::timestamptz, '-infinity'::timestamptz)) THEN
    SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[]) INTO v_users
    FROM public.users u
    WHERE lower(u.role_id) = ANY (SELECT lower(x) FROM unnest(st.notify_role_ids) x)
       OR lower(u.role_id) IN ('admin', 'super_admin');
    v_msg := '🎞️ ID card printer ribbon is low: about ' || (rs ->> 'ribbonRemaining') || ' prints left ('
             || (rs ->> 'ribbonPercent') || '%). Keep a new ribbon ready.';
    INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
    SELECT x, v_msg, 'info', '/verification/id-cards', 'High', jsonb_build_object('idCardEvent', 'low_ribbon')
    FROM unnest(v_users) x;
    PERFORM public.id_card_send_push(v_users, '🎞️ ID card ribbon low', v_msg);
    UPDATE public.id_card_settings SET low_ribbon_alerted_at = now() WHERE id = 'singleton';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[id_card_log_print] %', SQLERRM;   -- never block the print status update
END;
$$;

REVOKE ALL ON FUNCTION public.id_card_log_print(public.id_card_print_jobs, integer, boolean, text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Print completion functions, now also writing the log
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_id_card_printed(p_job_id uuid, p_reprint_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j        public.id_card_print_jobs%ROWTYPE := public.id_card_require_job(p_job_id);
  v_name   text := (SELECT name FROM public.users WHERE id = auth.uid());
  v_reprint boolean := j.status IN ('printed', 'confirmed');
BEGIN
  IF v_reprint AND nullif(trim(coalesce(p_reprint_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Reason required for a reprint';
  END IF;
  UPDATE public.id_card_print_jobs SET
    status = 'printed', printed_at = now(), printed_by = coalesce(v_name, 'browser'),
    front_png = NULL, back_png = NULL, agent_message = 'Printed from browser',
    reprint_count  = reprint_count + CASE WHEN v_reprint THEN 1 ELSE 0 END,
    reprint_reason = CASE WHEN v_reprint THEN p_reprint_reason ELSE reprint_reason END,
    confirmed_at   = CASE WHEN v_reprint THEN NULL ELSE confirmed_at END,
    confirmed_by   = CASE WHEN v_reprint THEN NULL ELSE confirmed_by END,
    history = history || public.id_card_history_entry('printed_browser', v_name, p_reprint_reason),
    updated_at = now()
  WHERE id = p_job_id;
  PERFORM public.id_card_log_print(j, 2, v_reprint, 'browser', v_name);
END;
$$;

CREATE OR REPLACE FUNCTION public.agent_report_id_card_job(p_token text, p_job_id uuid, p_ok boolean, p_message text DEFAULT NULL, p_machine text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  j     public.id_card_print_jobs%ROWTYPE;
  v_emp text;
BEGIN
  PERFORM public.id_card_agent_check(p_token);
  SELECT * INTO j FROM public.id_card_print_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'printing' THEN
    RETURN;   -- cancelled or already reported
  END IF;

  IF p_ok THEN
    UPDATE public.id_card_print_jobs SET
      status = 'printed', printed_at = now(), printed_by = coalesce(p_machine, 'print-agent'),
      agent_message = p_message, front_png = NULL, back_png = NULL,
      history = history || public.id_card_history_entry('printed', coalesce(p_machine, 'print-agent'), p_message),
      updated_at = now()
    WHERE id = p_job_id;
    PERFORM public.id_card_log_print(j, CASE WHEN j.back_png IS NULL THEN 1 ELSE 2 END, false, 'agent', p_machine);
  ELSE
    UPDATE public.id_card_print_jobs SET
      status = 'failed', agent_message = left(coalesce(p_message, 'Print failed'), 500),
      history = history || public.id_card_history_entry('failed', coalesce(p_machine, 'print-agent'), p_message),
      updated_at = now()
    WHERE id = p_job_id;

    IF j.queued_by IS NOT NULL THEN
      SELECT public.id_card_employee_name(s.personal::jsonb) INTO v_emp
      FROM public.onboarding_submissions s WHERE s.id = j.submission_id;
      INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
      VALUES (j.queued_by, '❌ ID card print failed for ' || coalesce(v_emp, 'employee') || ': ' || coalesce(p_message, 'unknown error'),
              'info', '/verification/id-cards', 'High', jsonb_build_object('idCardEvent', 'failed', 'jobId', p_job_id));
      PERFORM public.id_card_send_push(ARRAY[j.queued_by], '❌ ID card print failed', coalesce(v_emp, 'Employee') || ': ' || coalesce(p_message, 'unknown error'));
    END IF;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- Report for the app
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_id_card_consumables(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v   record;
  st  public.id_card_settings%ROWTYPE;
  r   jsonb;
  v_from timestamptz := (p_from::timestamp AT TIME ZONE 'Asia/Kolkata');
  v_to   timestamptz := ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
BEGIN
  SELECT * INTO v FROM public.id_card_viewer();
  IF v.user_id IS NULL OR NOT v.can_print THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';

  WITH lg AS (
    SELECT l.*, (l.printed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
           CASE WHEN l.company_id = 'comp_1774527590821' THEN 'SouthWall' ELSE 'Paradigm' END AS company
    FROM public.id_card_print_log l
    WHERE l.printed_at >= v_from AND l.printed_at < v_to
  )
  SELECT jsonb_build_object(
    'cards',    coalesce((SELECT sum(copies) FROM lg), 0),
    'sides',    coalesce((SELECT sum(sides * copies) FROM lg), 0),
    'reprints', coalesce((SELECT sum(copies) FROM lg WHERE is_reprint), 0),
    'byDay',     coalesce((SELECT jsonb_agg(jsonb_build_object('day', day, 'cards', n, 'sides', s) ORDER BY day)
                           FROM (SELECT day, sum(copies) n, sum(sides * copies) s FROM lg GROUP BY day) d), '[]'::jsonb),
    'byCompany', coalesce((SELECT jsonb_agg(jsonb_build_object('company', company, 'cards', n, 'reprints', rp))
                           FROM (SELECT company, sum(copies) n, sum(copies) FILTER (WHERE is_reprint) rp FROM lg GROUP BY company) c), '[]'::jsonb),
    'costPerSide', CASE WHEN st.ribbon_capacity > 0 THEN round(st.ribbon_cost / st.ribbon_capacity, 2) ELSE 0 END,
    'cardCost',    st.card_cost,
    'estimatedCost', round(
        coalesce((SELECT sum(sides * copies) FROM lg), 0) * CASE WHEN st.ribbon_capacity > 0 THEN st.ribbon_cost / st.ribbon_capacity ELSE 0 END
      + coalesce((SELECT sum(copies) FROM lg), 0) * st.card_cost, 2),
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', e.kind, 'quantity', e.quantity, 'cost', e.cost,
                                                            'note', e.note, 'at', e.created_at, 'by', u.name) ORDER BY e.created_at DESC)
                        FROM (SELECT * FROM public.id_card_consumable_events ORDER BY created_at DESC LIMIT 20) e
                        LEFT JOIN public.users u ON u.id = e.created_by), '[]'::jsonb),
    'status', public.id_card_ribbon_status()
  ) INTO r;
  RETURN r;
END;
$$;

REVOKE ALL ON FUNCTION public.get_id_card_consumables(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_consumables(date, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_id_card_consumable(p_kind text, p_quantity integer, p_cost numeric DEFAULT 0, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT can_print FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.id_card_consumable_events (kind, quantity, cost, note, created_by)
  VALUES (p_kind, p_quantity, coalesce(p_cost, 0), p_note, auth.uid());
  IF p_kind = 'ribbon_replaced' THEN
    UPDATE public.id_card_settings SET low_ribbon_alerted_at = NULL WHERE id = 'singleton';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_id_card_consumable(text, integer, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_id_card_consumable(text, integer, numeric, text) TO authenticated;

-- Admin: consumable settings + brightness/contrast per side
CREATE OR REPLACE FUNCTION public.save_id_card_print_settings(
  p_ribbon_capacity integer, p_low_ribbon_percent integer, p_ribbon_cost numeric, p_card_cost numeric, p_adjustments jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Only admins can change print settings' USING ERRCODE = '42501';
  END IF;
  UPDATE public.id_card_settings SET
    ribbon_capacity    = coalesce(p_ribbon_capacity, ribbon_capacity),
    low_ribbon_percent = coalesce(p_low_ribbon_percent, low_ribbon_percent),
    ribbon_cost        = coalesce(p_ribbon_cost, ribbon_cost),
    card_cost          = coalesce(p_card_cost, card_cost),
    print_adjustments  = coalesce(p_adjustments, print_adjustments),
    updated_at = now(), updated_by = auth.uid()
  WHERE id = 'singleton';
END;
$$;

REVOKE ALL ON FUNCTION public.save_id_card_print_settings(integer, integer, numeric, numeric, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_id_card_print_settings(integer, integer, numeric, numeric, jsonb) TO authenticated;
