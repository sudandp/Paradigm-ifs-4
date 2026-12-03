-- Fix misspelled role display names in public.roles (keeps role IDs intact)
UPDATE public.roles
SET display_name = regexp_replace(
  regexp_replace(
    regexp_replace(display_name, '\yExcitative\y', 'Executive', 'gi'),
    '\yExc\y', 'Executive', 'gi'
  ),
  '\yOnboaring\y', 'Onboarding', 'gi'
)
WHERE display_name ~* '\y(Excitative|Exc|Onboaring)\y';
