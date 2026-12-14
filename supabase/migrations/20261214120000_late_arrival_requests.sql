-- Late-arrival gate (office staff at head office)
--
-- Office staff who open the app after the cutoff (default 10:00 IST) without having punched in
-- are blocked until they pick one of: send a late-arrival request mail to latecomers@,
-- use their monthly permission hours, or apply leave. Admins may also skip. Management staff are
-- never gated. Access granted this way lasts until the access-end time (default 19:00 IST).
--
-- One row per person per day records how they were let in. Rows are written only by the server
-- (/api/hrm/late-arrival/*, service role), which sends the mail and validates every option.
-- Settings live in settings.attendance_settings -> 'lateArrivalGate'.

CREATE TABLE IF NOT EXISTS public.late_arrival_requests (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    request_date      date NOT NULL,                       -- IST calendar day
    late_minutes      integer NOT NULL DEFAULT 0,          -- minutes after the cutoff when unlocked
    method            text NOT NULL CHECK (method IN ('email', 'permission', 'leave', 'skip')),
    reason            text NULL,                           -- employee's own words (email method)
    leave_request_id  uuid NULL,                           -- permission / leave request that unlocked
    email_message_id  text NULL,                           -- SMTP message id of the late mail
    email_sent_at     timestamptz NULL,
    email_to          text NULL,
    access_until      timestamptz NOT NULL,                -- app access ends here (<= access-end time)
    status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by       uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
    reviewed_at       timestamptz NULL,
    review_note       text NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT late_arrival_one_per_day UNIQUE (user_id, request_date)
);

CREATE INDEX IF NOT EXISTS idx_late_arrival_date ON public.late_arrival_requests (request_date DESC);
CREATE INDEX IF NOT EXISTS idx_late_arrival_user_date ON public.late_arrival_requests (user_id, request_date DESC);

-- Who may see everyone's late requests: admin, HR, management, directors.
CREATE OR REPLACE FUNCTION public.is_late_arrival_reviewer(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = p_user_id
      AND (lower(u.role_id) IN ('admin', 'super_admin', 'superadmin', 'developer', 'hr', 'hr_ops', 'management')
           OR lower(u.role_id) LIKE '%director%')
  );
$$;

ALTER TABLE public.late_arrival_requests ENABLE ROW LEVEL SECURITY;

-- Own rows, direct reports' rows, or everything for reviewers.
DROP POLICY IF EXISTS late_arrival_select ON public.late_arrival_requests;
CREATE POLICY late_arrival_select ON public.late_arrival_requests
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR public.is_late_arrival_reviewer(auth.uid())
        OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = late_arrival_requests.user_id AND u.reporting_manager_id = auth.uid())
    );
-- No INSERT/UPDATE/DELETE policies: all writes go through the server with the service role.
