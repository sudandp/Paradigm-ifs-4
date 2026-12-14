-- Late-arrival gate: leaves that unlocked the gate are locked for the employee
--
-- When a late office-staff member unlocks the app by applying leave, late_arrival_requests stores
-- that leave in leave_request_id. The employee must not then withdraw it, cancel it, move its dates
-- or switch full/half day (that would undo the reason they were let in). HR/admin can still do all
-- of this on the employee's behalf (Leave Management → "Withdraw on behalf").
--
-- Enforced here so an old app build or a direct API call cannot bypass the app's hidden buttons.
-- Only the leave's own owner is restricted; managers, HR/admin and the service role are not.
-- Error text starts with LATE_ARRIVAL_LEAVE_LOCKED so the app can recognise it.

CREATE OR REPLACE FUNCTION public.leave_requests_late_arrival_lock()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  -- Service role / server jobs (no JWT) and anyone acting on someone else's leave are not restricted.
  IF v_uid IS NULL OR v_uid IS DISTINCT FROM OLD.user_id THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.late_arrival_requests WHERE leave_request_id = OLD.id) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'LATE_ARRIVAL_LEAVE_LOCKED: this leave was applied to unlock the app after arriving late; only HR/admin can remove it'
      USING ERRCODE = 'P0001';
  END IF;

  IF (NEW.status IS DISTINCT FROM OLD.status AND lower(coalesce(NEW.status, '')) IN ('withdrawn', 'cancelled'))
     OR NEW.start_date IS DISTINCT FROM OLD.start_date
     OR NEW.end_date   IS DISTINCT FROM OLD.end_date
     OR NEW.day_option IS DISTINCT FROM OLD.day_option THEN
    RAISE EXCEPTION 'LATE_ARRIVAL_LEAVE_LOCKED: this leave was applied to unlock the app after arriving late; only HR/admin can withdraw or change it'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS leave_requests_late_arrival_lock ON public.leave_requests;
CREATE TRIGGER leave_requests_late_arrival_lock
  BEFORE UPDATE OR DELETE ON public.leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.leave_requests_late_arrival_lock();

-- Lookups by leave id (trigger above, app's "locked leave" check).
CREATE INDEX IF NOT EXISTS idx_late_arrival_leave_request
  ON public.late_arrival_requests (leave_request_id) WHERE leave_request_id IS NOT NULL;
