-- Fix: ID card lists, alerts and the print agent showed "Employee" instead of the name.
-- onboarding_submissions.personal uses snake_case keys (first_name...). Safe to re-run.
CREATE OR REPLACE FUNCTION public.id_card_employee_name(p_personal jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  -- Submissions store keys in snake_case (first_name); accept camelCase too.
  SELECT coalesce(nullif(trim(concat_ws(' ',
           nullif(trim(coalesce(p_personal ->> 'first_name',  p_personal ->> 'firstName')),  ''),
           nullif(trim(coalesce(p_personal ->> 'middle_name', p_personal ->> 'middleName')), ''),
           nullif(trim(coalesce(p_personal ->> 'last_name',   p_personal ->> 'lastName')),   ''))), ''),
         nullif(trim(coalesce(p_personal ->> 'preferred_name', p_personal ->> 'preferredName')), ''),
         'Employee');
$$;
