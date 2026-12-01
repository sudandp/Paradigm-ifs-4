-- ============================================================================
-- ID cards: use the printer's own web API data (sent by the print agent in
-- printer_state.web): exact card counters, real ribbon level, Entrust error
-- codes. Low-ribbon alert now uses the real level when the printer reports it
-- (the estimate is only used when it does not). Safe to re-run.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.agent_report_printer_state(p_token text, p_state jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  st      public.id_card_settings%ROWTYPE;
  v_prev  text;
  v_code  text := nullif(p_state ->> 'code', '');
  v_users uuid[];
  v_msg   text;
  v_rib   numeric := nullif(p_state #>> '{web,ribbon,percent}', '')::numeric;
BEGIN
  PERFORM public.id_card_agent_check(p_token);
  SELECT * INTO st FROM public.id_card_settings WHERE id = 'singleton';
  v_prev := nullif(st.printer_state ->> 'code', '');

  UPDATE public.id_card_settings
     SET printer_state = p_state, printer_state_at = now(), agent_last_seen_at = now()
   WHERE id = 'singleton';

  -- Alert when a new error starts (not every poll)
  IF v_code IS NOT NULL AND v_code <> 'ok' AND v_code IS DISTINCT FROM v_prev THEN
    SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[]) INTO v_users
    FROM public.users u
    WHERE lower(u.role_id) = ANY (SELECT lower(x) FROM unnest(st.notify_role_ids) x)
       OR lower(u.role_id) IN ('admin', 'super_admin');
    v_msg := '🖨️ ID card printer: ' || coalesce(p_state ->> 'message', v_code);
    INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
    SELECT x, v_msg, 'info', '/verification/id-cards', 'High',
           jsonb_build_object('idCardEvent', 'printer_error', 'code', v_code)
    FROM unnest(v_users) x;
    PERFORM public.id_card_send_push(v_users, '🖨️ ID card printer needs attention', coalesce(p_state ->> 'message', v_code));
  END IF;

  -- Real ribbon level from the printer: alert once when it drops to the limit,
  -- re-arm when a new ribbon is loaded (level jumps back up)
  IF v_rib IS NOT NULL THEN
    IF v_rib <= st.low_ribbon_percent AND st.low_ribbon_alerted_at IS NULL THEN
      SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[]) INTO v_users
      FROM public.users u
      WHERE lower(u.role_id) = ANY (SELECT lower(x) FROM unnest(st.notify_role_ids) x)
         OR lower(u.role_id) IN ('admin', 'super_admin');
      v_msg := '🎞️ ID card printer ribbon is low: ' || v_rib || '% left (reported by the printer). Keep a new ribbon ready.';
      INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
      SELECT x, v_msg, 'info', '/verification/id-cards', 'High', jsonb_build_object('idCardEvent', 'low_ribbon', 'source', 'printer')
      FROM unnest(v_users) x;
      PERFORM public.id_card_send_push(v_users, '🎞️ ID card ribbon low', v_msg);
      UPDATE public.id_card_settings SET low_ribbon_alerted_at = now() WHERE id = 'singleton';
    ELSIF v_rib > st.low_ribbon_percent + 10 AND st.low_ribbon_alerted_at IS NOT NULL THEN
      UPDATE public.id_card_settings SET low_ribbon_alerted_at = NULL WHERE id = 'singleton';
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.agent_report_printer_state(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.agent_report_printer_state(text, jsonb) TO anon, authenticated;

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
  IF NOT (st.printer_state #>> '{web,ribbon,percent}' IS NOT NULL AND st.printer_state_at > now() - interval '15 minutes')
     AND (rs ->> 'ribbonPercent')::numeric <= st.low_ribbon_percent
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
