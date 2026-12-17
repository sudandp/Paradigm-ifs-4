-- Back-office helpdesk: departments, routing, SLA, internal notes
--
-- support_tickets used to go to "the first developer" whatever the category, assignees could not
-- update the tickets they were given, and ticket numbers were random. Now:
--   * every ticket gets a department from its category (helpdesk_category_map):
--       it / hr / finance / admin_ops
--   * a BEFORE INSERT trigger assigns it to the department member with the fewest open tickets
--     (falling back to the department lead), sets SLA due times from the priority, and gives it a
--     sequential number TKT-YYYY-000123. It runs for every client, offline outbox included.
--   * the assignee and the department's members can see and work the ticket
--   * ticket_posts.is_internal: notes only the department can read, hidden from the raiser
--   * pg_cron job every 15 minutes escalates overdue tickets to the department lead(s)

-- ---------------------------------------------------------------------------
-- 1. Departments, members, category map
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.helpdesk_departments (
  id                     text PRIMARY KEY,               -- it | hr | finance | admin_ops
  name                   text NOT NULL,
  sort_order             integer NOT NULL DEFAULT 0
);

INSERT INTO public.helpdesk_departments (id, name, sort_order) VALUES
  ('it', 'IT / Software', 1),
  ('hr', 'HR', 2),
  ('finance', 'Finance / Accounts', 3),
  ('admin_ops', 'Admin / Operations', 4)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.helpdesk_department_members (
  department  text NOT NULL REFERENCES public.helpdesk_departments(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  is_lead     boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,               -- false = on leave, skip in routing
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (department, user_id)
);
CREATE INDEX IF NOT EXISTS idx_helpdesk_members_user ON public.helpdesk_department_members (user_id);

CREATE TABLE IF NOT EXISTS public.helpdesk_category_map (
  category    text PRIMARY KEY,                              -- support_tickets.category value
  department  text NOT NULL REFERENCES public.helpdesk_departments(id) ON DELETE CASCADE
);

INSERT INTO public.helpdesk_category_map (category, department) VALUES
  ('Software Developer', 'it'),
  ('HR Query', 'hr'),
  ('Finance / Accounts', 'finance'),
  ('Travel Reimbursement', 'finance'),
  ('Admin', 'admin_ops'),
  ('Operational', 'admin_ops'),
  ('Other', 'admin_ops')
ON CONFLICT (category) DO NOTHING;

-- SLA hours by priority: first response / resolution.
CREATE TABLE IF NOT EXISTS public.helpdesk_sla (
  priority          text PRIMARY KEY,
  response_hours    numeric NOT NULL,
  resolution_hours  numeric NOT NULL
);
INSERT INTO public.helpdesk_sla (priority, response_hours, resolution_hours) VALUES
  ('Urgent', 1, 8),
  ('High', 4, 24),
  ('Medium', 8, 72),
  ('Low', 24, 120)
ON CONFLICT (priority) DO NOTHING;

-- Seed: existing developers keep receiving software tickets until admins set the rosters.
INSERT INTO public.helpdesk_department_members (department, user_id, is_lead)
SELECT 'it', u.id, false FROM public.users u WHERE lower(coalesce(u.role_id, '')) = 'developer'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Ticket columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.support_tickets
  ADD COLUMN IF NOT EXISTS department          text REFERENCES public.helpdesk_departments(id),
  ADD COLUMN IF NOT EXISTS first_response_due  timestamptz,
  ADD COLUMN IF NOT EXISTS resolution_due      timestamptz,
  ADD COLUMN IF NOT EXISTS first_responded_at  timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_at        timestamptz;

CREATE INDEX IF NOT EXISTS idx_support_tickets_department ON public.support_tickets (department, status);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assignee ON public.support_tickets (assigned_to_id, status);

ALTER TABLE public.ticket_posts
  ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT false;

CREATE SEQUENCE IF NOT EXISTS public.support_ticket_seq;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_helpdesk_member(p_department text, p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.helpdesk_department_members m
    WHERE m.department = p_department AND m.user_id = p_user
  );
$$;

-- Can this user work (see internal notes, update) the ticket?
CREATE OR REPLACE FUNCTION public.can_work_ticket(p_ticket uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.support_tickets t
    WHERE t.id = p_ticket
      AND (t.assigned_to_id = p_user OR public.is_helpdesk_member(t.department, p_user))
  ) OR public.check_is_admin();
$$;

CREATE OR REPLACE FUNCTION public.helpdesk_pick_assignee(p_department text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT m.user_id
  FROM public.helpdesk_department_members m
  LEFT JOIN public.support_tickets t
    ON t.assigned_to_id = m.user_id AND t.status NOT IN ('Resolved', 'Closed')
  WHERE m.department = p_department AND m.active
  GROUP BY m.user_id, m.is_lead
  ORDER BY count(t.id), m.is_lead, m.user_id   -- fewest open; leads last on a tie
  LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- 4. Routing trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_support_ticket()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_sla       public.helpdesk_sla%ROWTYPE;
  v_assignee  uuid;
  v_name      text;
  v_raised    timestamptz := coalesce(NEW.raised_at, now());
BEGIN
  NEW.ticket_number := 'TKT-' || to_char(v_raised AT TIME ZONE 'Asia/Kolkata', 'YYYY') || '-'
                       || lpad(nextval('public.support_ticket_seq')::text, 6, '0');

  IF NEW.department IS NULL THEN
    SELECT c.department INTO NEW.department FROM public.helpdesk_category_map c WHERE c.category = NEW.category;
    NEW.department := coalesce(NEW.department, 'admin_ops');
  END IF;

  SELECT * INTO v_sla FROM public.helpdesk_sla s WHERE s.priority = NEW.priority;
  IF FOUND THEN
    NEW.first_response_due := coalesce(NEW.first_response_due, v_raised + make_interval(secs => v_sla.response_hours * 3600));
    NEW.resolution_due     := coalesce(NEW.resolution_due, v_raised + make_interval(secs => v_sla.resolution_hours * 3600));
  END IF;

  IF NEW.assigned_to_id IS NULL THEN
    v_assignee := public.helpdesk_pick_assignee(NEW.department);
    IF v_assignee IS NOT NULL THEN
      SELECT u.name INTO v_name FROM public.users u WHERE u.id = v_assignee;
      NEW.assigned_to_id := v_assignee;
      NEW.assigned_to_name := v_name;
      IF NEW.status = 'Open' THEN NEW.status := 'In Progress'; END IF;
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'route_support_ticket: % (%)', SQLERRM, SQLSTATE;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_route_support_ticket ON public.support_tickets;
CREATE TRIGGER trg_route_support_ticket
  BEFORE INSERT ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.route_support_ticket();

-- Notify the assignee in-app (push is sent by the app / notification rules).
CREATE OR REPLACE FUNCTION public.notify_support_ticket_assignee()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_to_id IS NOT NULL
     AND NEW.assigned_to_id IS DISTINCT FROM NEW.raised_by_id
     AND (TG_OP = 'INSERT' OR NEW.assigned_to_id IS DISTINCT FROM OLD.assigned_to_id) THEN
    INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
    VALUES (
      NEW.assigned_to_id,
      coalesce(NEW.raised_by_name, 'A colleague') || ' — ticket ' || NEW.ticket_number || ' assigned to you: ' || NEW.title,
      'task_assigned',
      '/support/ticket/' || NEW.id,
      CASE WHEN NEW.priority IN ('Urgent', 'High') THEN 'High' ELSE 'Medium' END,
      jsonb_build_object('ticketId', NEW.id, 'ticketNumber', NEW.ticket_number, 'department', NEW.department)
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_support_ticket_assignee: %', SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_support_ticket_assignee ON public.support_tickets;
CREATE TRIGGER trg_notify_support_ticket_assignee
  AFTER INSERT OR UPDATE OF assigned_to_id ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.notify_support_ticket_assignee();

-- First reply by someone other than the raiser stops the response clock.
CREATE OR REPLACE FUNCTION public.mark_ticket_first_response()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  UPDATE public.support_tickets t
     SET first_responded_at = coalesce(t.first_responded_at, now())
   WHERE t.id = NEW.ticket_id
     AND t.first_responded_at IS NULL
     AND NEW.author_id IS DISTINCT FROM t.raised_by_id;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_mark_ticket_first_response ON public.ticket_posts;
CREATE TRIGGER trg_mark_ticket_first_response
  AFTER INSERT ON public.ticket_posts
  FOR EACH ROW EXECUTE FUNCTION public.mark_ticket_first_response();

-- ---------------------------------------------------------------------------
-- 5. Access
-- ---------------------------------------------------------------------------
-- Tickets: existing policies (admin / raiser / assignee) stay; department members may also
-- read and update. Assignees may now update (previously only admins and the raiser could).
DROP POLICY IF EXISTS support_tickets_department_select ON public.support_tickets;
CREATE POLICY support_tickets_department_select ON public.support_tickets
  FOR SELECT TO authenticated
  USING (assigned_to_id = auth.uid() OR public.is_helpdesk_member(department, auth.uid()));

DROP POLICY IF EXISTS support_tickets_department_update ON public.support_tickets;
CREATE POLICY support_tickets_department_update ON public.support_tickets
  FOR UPDATE TO authenticated
  USING (assigned_to_id = auth.uid() OR public.is_helpdesk_member(department, auth.uid()));

-- Posts: everyone signed in could read every post. Now internal notes are visible only to the
-- people working the ticket; public posts stay visible as before.
DROP POLICY IF EXISTS "ticket_posts_select" ON public.ticket_posts;
CREATE POLICY "ticket_posts_select" ON public.ticket_posts
  FOR SELECT TO authenticated
  USING (NOT is_internal OR public.can_work_ticket(ticket_id, auth.uid()));

-- "ticket_posts_policy" (FOR ALL, admin or author) also grants SELECT; keep authors able to see
-- their own posts but stop it from exposing internal notes to non-workers.
DROP POLICY IF EXISTS "ticket_posts_policy" ON public.ticket_posts;

-- Replaces "ticket_posts_insert" (admin or author): an internal note needs someone working the ticket.
DROP POLICY IF EXISTS "ticket_posts_insert" ON public.ticket_posts;
CREATE POLICY "ticket_posts_insert" ON public.ticket_posts
  FOR INSERT TO authenticated
  WITH CHECK (
    (public.check_is_admin() OR author_id = auth.uid())
    AND (NOT is_internal OR public.can_work_ticket(ticket_id, auth.uid()))
  );

-- Comments: readable by anyone who can read the post (only admins and authors could before,
-- so raisers never saw replies left as comments).
DROP POLICY IF EXISTS ticket_comments_read ON public.ticket_comments;
CREATE POLICY ticket_comments_read ON public.ticket_comments
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.ticket_posts p
    WHERE p.id = ticket_comments.post_id
      AND (NOT p.is_internal OR public.can_work_ticket(p.ticket_id, auth.uid()))
  ));

DROP POLICY IF EXISTS ticket_comments_insert_participants ON public.ticket_comments;
CREATE POLICY ticket_comments_insert_participants ON public.ticket_comments
  FOR INSERT TO authenticated
  WITH CHECK (author_id = auth.uid());

ALTER TABLE public.helpdesk_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.helpdesk_department_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.helpdesk_category_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.helpdesk_sla ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['helpdesk_departments', 'helpdesk_department_members', 'helpdesk_category_map', 'helpdesk_sla'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_admin', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.check_is_admin()) WITH CHECK (public.check_is_admin())', t || '_admin', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Escalation: overdue tickets notify the department lead(s) once
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.escalate_overdue_support_tickets()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
  r record;
BEGIN
  FOR r IN
    SELECT t.* FROM public.support_tickets t
    WHERE t.escalated_at IS NULL
      AND t.status NOT IN ('Resolved', 'Closed')
      AND ((t.first_responded_at IS NULL AND t.first_response_due < now()) OR t.resolution_due < now())
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO public.notifications (user_id, message, type, link_to, severity, metadata)
    SELECT m.user_id,
           'Overdue ticket ' || r.ticket_number || ' (' || r.priority || '): ' || r.title
             || coalesce(' — assigned to ' || r.assigned_to_name, ' — unassigned'),
           'warning',
           '/support/ticket/' || r.id,
           'High',
           jsonb_build_object('ticketId', r.id, 'ticketNumber', r.ticket_number, 'escalation', true)
    FROM public.helpdesk_department_members m
    WHERE m.department = r.department AND m.is_lead;

    UPDATE public.support_tickets SET escalated_at = now() WHERE id = r.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('helpdesk-escalation') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'helpdesk-escalation');
    PERFORM cron.schedule('helpdesk-escalation', '*/15 * * * *', 'SELECT public.escalate_overdue_support_tickets();');
  ELSE
    RAISE NOTICE 'pg_cron not installed: schedule public.escalate_overdue_support_tickets() manually.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Backfill department on open tickets
-- ---------------------------------------------------------------------------
UPDATE public.support_tickets t
SET department = coalesce((SELECT c.department FROM public.helpdesk_category_map c WHERE c.category = t.category), 'admin_ops')
WHERE t.department IS NULL;

-- To undo:
--   SELECT cron.unschedule('helpdesk-escalation');
--   DROP TRIGGER IF EXISTS trg_route_support_ticket ON public.support_tickets;
--   DROP TRIGGER IF EXISTS trg_notify_support_ticket_assignee ON public.support_tickets;
--   DROP TRIGGER IF EXISTS trg_mark_ticket_first_response ON public.ticket_posts;
--   DROP POLICY support_tickets_department_select / support_tickets_department_update ON support_tickets;
--   re-create "ticket_posts_select" USING (true) and "ticket_posts_policy" from 20260108_cleanup_all_rls.sql
