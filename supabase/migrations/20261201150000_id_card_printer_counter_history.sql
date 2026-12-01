-- ============================================================================
-- ID cards: daily history of the printer's own counter + ribbon level
-- (from the print agent's printer_state.web), so the Consumables report can
-- show real printer usage for any period — not only cards printed from the app.
-- Needs 20261201140000. Safe to re-run.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.id_card_printer_counter_log (
  day            date PRIMARY KEY,               -- IST date
  good_cards     integer,                        -- printer "GoodCards" (cards printed, lifetime)
  cards_picked   integer,
  ribbon_percent numeric,
  first_good     integer,                        -- counter at the first reading of the day
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.id_card_printer_counter_log ENABLE ROW LEVEL SECURITY;

-- Record from the agent report (called every minute; keeps one row per day)
CREATE OR REPLACE FUNCTION public.id_card_record_printer_counter(p_state jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_good integer := nullif(p_state #>> '{web,counters,goodCards}', '')::integer;
BEGIN
  IF v_good IS NULL THEN RETURN; END IF;
  INSERT INTO public.id_card_printer_counter_log AS l (day, good_cards, cards_picked, ribbon_percent, first_good, updated_at)
  VALUES (public.id_card_today(), v_good,
          nullif(p_state #>> '{web,counters,cardsPicked}', '')::integer,
          nullif(p_state #>> '{web,ribbon,percent}', '')::numeric,
          v_good, now())
  ON CONFLICT (day) DO UPDATE SET
    good_cards     = greatest(coalesce(l.good_cards, 0), EXCLUDED.good_cards),
    cards_picked   = EXCLUDED.cards_picked,
    ribbon_percent = EXCLUDED.ribbon_percent,
    updated_at     = now();
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '[id_card_record_printer_counter] %', SQLERRM;
END;
$$;
REVOKE ALL ON FUNCTION public.id_card_record_printer_counter(jsonb) FROM PUBLIC, anon, authenticated;

-- Hook into the agent's state report (wrapper keeps the existing function intact)
CREATE OR REPLACE FUNCTION public.id_card_counter_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.printer_state IS DISTINCT FROM OLD.printer_state THEN
    PERFORM public.id_card_record_printer_counter(NEW.printer_state);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS id_card_counter_log ON public.id_card_settings;
CREATE TRIGGER id_card_counter_log AFTER UPDATE OF printer_state ON public.id_card_settings
  FOR EACH ROW EXECUTE FUNCTION public.id_card_counter_trigger();

-- Printer usage for a period: cards = counter at end - counter before the period
CREATE OR REPLACE FUNCTION public.get_id_card_printer_usage(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_start integer;
  v_end   integer;
  v_first date;
BEGIN
  IF NOT coalesce((SELECT can_print FROM public.id_card_viewer()), false) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  -- counter before the period (last reading before p_from), else first reading inside it
  SELECT good_cards INTO v_start FROM public.id_card_printer_counter_log WHERE day < p_from ORDER BY day DESC LIMIT 1;
  IF v_start IS NULL THEN
    SELECT first_good, day INTO v_start, v_first FROM public.id_card_printer_counter_log
     WHERE day BETWEEN p_from AND p_to ORDER BY day LIMIT 1;
  END IF;
  SELECT good_cards INTO v_end FROM public.id_card_printer_counter_log
   WHERE day BETWEEN p_from AND p_to ORDER BY day DESC LIMIT 1;

  RETURN jsonb_build_object(
    'cards',       CASE WHEN v_start IS NULL OR v_end IS NULL THEN NULL ELSE greatest(v_end - v_start, 0) END,
    'counterEnd',  v_end,
    'trackedFrom', coalesce(v_first, (SELECT min(day) FROM public.id_card_printer_counter_log)),
    'byDay', coalesce((
      SELECT jsonb_agg(jsonb_build_object('day', d.day, 'cards', d.cards, 'ribbon', d.ribbon_percent) ORDER BY d.day)
      FROM (
        SELECT l.day, l.ribbon_percent,
               greatest(l.good_cards - coalesce(lag(l.good_cards) OVER (ORDER BY l.day), l.first_good), 0) AS cards
        FROM public.id_card_printer_counter_log l
        WHERE l.day >= p_from - 40 AND l.day <= p_to
      ) d
      WHERE d.day BETWEEN p_from AND p_to), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_id_card_printer_usage(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_id_card_printer_usage(date, date) TO authenticated;

-- Start tracking now from the latest state already stored
SELECT public.id_card_record_printer_counter(printer_state) FROM public.id_card_settings WHERE id = 'singleton';
