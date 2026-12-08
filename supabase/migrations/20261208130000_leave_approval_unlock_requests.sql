-- Leave approval month-lock: unlock requests
--
-- Leave approvals for a month lock after the 30th (see utils/date.ts isLeaveApprovalLocked).
-- An approver who still needs to act on that month can ask for an unlock. The request goes to
-- every admin and director; the first one to respond decides. Approval opens the month for the
-- requester for 48 hours, after which it locks again on its own (unlocked_until passes).

CREATE TABLE IF NOT EXISTS public.leave_approval_unlock_requests (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    requested_by     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    lock_month       date NOT NULL,              -- first day of the locked month, e.g. 2026-11-01
    leave_request_id uuid NULL,                  -- the request that hit the lock (context only)
    reason           text NOT NULL,
    status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    responded_by     uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    responded_at     timestamptz NULL,
    rejection_reason text NULL,
    unlocked_until   timestamptz NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT leave_unlock_month_is_first CHECK (extract(day FROM lock_month) = 1)
);

CREATE INDEX IF NOT EXISTS idx_leave_unlock_requester_month
    ON public.leave_approval_unlock_requests (requested_by, lock_month);
CREATE INDEX IF NOT EXISTS idx_leave_unlock_pending
    ON public.leave_approval_unlock_requests (status) WHERE status = 'pending';
-- At most one open request per person per month
CREATE UNIQUE INDEX IF NOT EXISTS uq_leave_unlock_one_pending
    ON public.leave_approval_unlock_requests (requested_by, lock_month) WHERE status = 'pending';

-- Who may approve unlocks: admins and directors
CREATE OR REPLACE FUNCTION public.is_leave_unlock_approver(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = p_user_id
      AND (lower(u.role_id) IN ('admin', 'super_admin', 'superadmin', 'developer')
           OR lower(u.role_id) LIKE '%director%')
  );
$$;

ALTER TABLE public.leave_approval_unlock_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leave_unlock_select ON public.leave_approval_unlock_requests;
CREATE POLICY leave_unlock_select ON public.leave_approval_unlock_requests
    FOR SELECT TO authenticated
    USING (requested_by = auth.uid() OR public.is_leave_unlock_approver(auth.uid()));
-- No INSERT/UPDATE/DELETE policies: writes go through the RPCs below.

-- ---------------------------------------------------------------------------
-- Request an unlock. Returns the request plus the approver ids to push-notify.
-- If a pending request already exists for this month it is returned unchanged.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_leave_approval_unlock(
    p_lock_month date,
    p_reason text,
    p_leave_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_month     date := date_trunc('month', p_lock_month)::date;
  v_existing  public.leave_approval_unlock_requests%ROWTYPE;
  v_new       public.leave_approval_unlock_requests%ROWTYPE;
  v_name      text;
  v_approvers uuid[];
  v_msg       text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'Please give a reason for the unlock request.';
  END IF;

  -- Already unlocked right now: nothing to request
  SELECT * INTO v_existing FROM public.leave_approval_unlock_requests
   WHERE requested_by = v_uid AND lock_month = v_month
     AND status = 'approved' AND unlocked_until > now()
   ORDER BY unlocked_until DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('request', to_jsonb(v_existing), 'notifyUserIds', '[]'::jsonb, 'alreadyExists', true);
  END IF;

  SELECT * INTO v_existing FROM public.leave_approval_unlock_requests
   WHERE requested_by = v_uid AND lock_month = v_month AND status = 'pending'
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('request', to_jsonb(v_existing), 'notifyUserIds', '[]'::jsonb, 'alreadyExists', true);
  END IF;

  INSERT INTO public.leave_approval_unlock_requests (requested_by, lock_month, leave_request_id, reason)
  VALUES (v_uid, v_month, p_leave_request_id, trim(p_reason))
  RETURNING * INTO v_new;

  SELECT coalesce(name, 'An approver') INTO v_name FROM public.users WHERE id = v_uid;

  SELECT coalesce(array_agg(u.id), ARRAY[]::uuid[]) INTO v_approvers
    FROM public.users u
   WHERE u.id <> v_uid
     AND (lower(u.role_id) IN ('admin', 'super_admin', 'superadmin', 'developer')
          OR lower(u.role_id) LIKE '%director%');

  v_msg := v_name || ' requested to unlock leave approvals for ' || to_char(v_month, 'FMMonth YYYY')
           || ' (48 hours). Reason: ' || trim(p_reason);

  INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
  SELECT x, v_msg, 'approval_request', '/hr/leave-management', 'High',
         jsonb_build_object('leaveApprovalUnlockRequestId', v_new.id, 'employeeId', v_uid,
                            'employeeName', v_name, 'lockMonth', v_month)
    FROM unnest(v_approvers) x;

  RETURN jsonb_build_object('request', to_jsonb(v_new), 'notifyUserIds', to_jsonb(v_approvers), 'alreadyExists', false);
END;
$$;

REVOKE ALL ON FUNCTION public.request_leave_approval_unlock(date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_leave_approval_unlock(date, text, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Approve or reject. First admin/director to respond wins; later responses fail.
-- Approval unlocks the month for the requester for 48 hours.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_leave_approval_unlock(
    p_request_id uuid,
    p_status text,
    p_rejection_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_row   public.leave_approval_unlock_requests%ROWTYPE;
  v_name  text;
  v_msg   text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_leave_unlock_approver(v_uid) THEN
    RAISE EXCEPTION 'Only admins and directors can respond to unlock requests.';
  END IF;
  IF p_status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid status %', p_status;
  END IF;

  UPDATE public.leave_approval_unlock_requests
     SET status           = p_status,
         responded_by     = v_uid,
         responded_at     = now(),
         rejection_reason = CASE WHEN p_status = 'rejected' THEN nullif(trim(p_rejection_reason), '') END,
         unlocked_until   = CASE WHEN p_status = 'approved' THEN now() + interval '48 hours' END
   WHERE id = p_request_id
     AND status = 'pending'
     AND requested_by <> v_uid
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.leave_approval_unlock_requests WHERE id = p_request_id AND requested_by = v_uid) THEN
      RAISE EXCEPTION 'You cannot respond to your own unlock request.';
    END IF;
    RAISE EXCEPTION 'This unlock request was already handled by someone else.';
  END IF;

  SELECT coalesce(name, 'An admin') INTO v_name FROM public.users WHERE id = v_uid;

  IF p_status = 'approved' THEN
    v_msg := v_name || ' approved your request: leave approvals for ' || to_char(v_row.lock_month, 'FMMonth YYYY')
             || ' are unlocked until ' || to_char(v_row.unlocked_until AT TIME ZONE 'Asia/Kolkata', 'DD/MM/YYYY HH12:MI AM') || '.';
  ELSE
    v_msg := v_name || ' rejected your request to unlock leave approvals for ' || to_char(v_row.lock_month, 'FMMonth YYYY')
             || coalesce('. Reason: ' || v_row.rejection_reason, '.');
  END IF;

  INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
  VALUES (v_row.requested_by, v_msg, 'info', '/hr/leave-management', 'High',
          jsonb_build_object('leaveApprovalUnlockRequestId', v_row.id, 'status', p_status, 'lockMonth', v_row.lock_month));

  -- Clear the request alert for the other approvers too
  UPDATE public.notifications SET is_read = true
   WHERE metadata ->> 'leaveApprovalUnlockRequestId' = v_row.id::text
     AND type = 'approval_request';

  RETURN jsonb_build_object('request', to_jsonb(v_row), 'message', v_msg);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_leave_approval_unlock(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_leave_approval_unlock(uuid, text, text) TO authenticated;
