-- ============================================================================
-- Private `onboarding-documents` — step 2 of the rollout (docs/private-documents/DESIGN.md §4, §7)
--
--   1. public.is_onboarding_staff() now covers the full onboarding-staff list (DESIGN §1).
--   2. public.onboarding_document_paths: index of every storage path referenced by an
--      onboarding_submissions row, so /api/view-file can tell identity documents apart from
--      operational files and restrict them to the employee / creator / onboarding staff.
--      Kept up to date by an AFTER INSERT OR UPDATE trigger; backfilled below.
--   3. storage.objects SELECT policies for the bucket: drop the public / any-authenticated
--      read policies; authenticated clients may only read their own folder (or everything if
--      onboarding staff). The /api/view-file proxy uses the service role and is unaffected.
--      INSERT / UPDATE / DELETE policies are left exactly as they are.
--
-- This migration does NOT make the bucket private: that is 20261208b, applied last.
-- Idempotent: safe to re-run.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Onboarding staff (DESIGN §1). Keep in sync with ONBOARDING_STAFF_ROLES in
--    api/_lib/onboardingDocumentAccess.ts.
-- ----------------------------------------------------------------------------
create or replace function public.is_onboarding_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.users
    where id = auth.uid()
      and coalesce(is_blocked, false) = false
      and lower(role_id) in (
        'admin', 'super_admin', 'superadmin', 'developer', 'director', 'admin_manager',
        'hr', 'hr_ops', 'hr_onboarding', 'hr_onboaring', 'hr_recruitment', 'hr_manager', 'hr_head'
      )
  );
$$;

revoke all on function public.is_onboarding_staff() from public;
grant execute on function public.is_onboarding_staff() to authenticated;

-- ----------------------------------------------------------------------------
-- 2. Path index
-- ----------------------------------------------------------------------------
create table if not exists public.onboarding_document_paths (
  path          text primary key,
  submission_id uuid not null references public.onboarding_submissions(id) on delete cascade,
  created_at    timestamptz not null default now()
);

create index if not exists onboarding_document_paths_submission_id_idx
  on public.onboarding_document_paths (submission_id);

alter table public.onboarding_document_paths enable row level security;
-- No client policies: only the service role (API proxy) and the SECURITY DEFINER trigger use it.
revoke all on table public.onboarding_document_paths from anon, authenticated;

-- Percent-decodes a URL path fragment (UTF-8). Returns the input unchanged if it cannot be decoded.
create or replace function public.onboarding_doc_url_decode(p text) returns text
language plpgsql immutable set search_path = public as $$
declare
  bytes bytea := ''::bytea;
  i int := 1;
  n int;
  c text;
begin
  if p is null or position('%' in p) = 0 then
    return p;
  end if;
  n := length(p);
  while i <= n loop
    c := substr(p, i, 1);
    if c = '%' and i + 2 <= n and substr(p, i + 1, 2) ~ '^[0-9A-Fa-f]{2}$' then
      bytes := bytes || decode(substr(p, i + 1, 2), 'hex');
      i := i + 3;
    else
      bytes := bytes || convert_to(c, 'UTF8');
      i := i + 1;
    end if;
  end loop;
  return convert_from(bytes, 'UTF8');
exception when others then
  return p;
end;
$$;

-- Normalizes a candidate bucket-relative path; null if it is not a usable storage path.
create or replace function public.onboarding_doc_normalize_path(p text) returns text
language plpgsql immutable set search_path = public as $$
declare
  v text := btrim(coalesce(p, ''));
begin
  -- Drop query string / fragment, leading slashes and an optional bucket prefix.
  v := split_part(split_part(v, '?', 1), '#', 1);
  v := regexp_replace(v, '^/+', '');
  if v like 'onboarding-documents/%' then
    v := substr(v, length('onboarding-documents/') + 1);
  end if;
  if v = ''
     or length(v) > 1024
     or v ~ '^[a-zA-Z][a-zA-Z0-9+.-]*:'   -- a URL / data: URI, not a path
     or position('..' in v) > 0
     or position(E'\\' in v) > 0
     or position('//' in v) > 0
     or position('/' in v) = 0           -- bucket objects always live in a folder
  then
    return null;
  end if;
  return v;
end;
$$;

-- Every onboarding-documents path referenced anywhere in a JSON document:
--   * any string value at a key named "path" (any depth), and
--   * any "/onboarding-documents/<path>" found inside any string value (public URLs,
--     signed URLs, /api/view-file/... proxy URLs stored in url / preview fields).
create or replace function public.onboarding_document_paths_from_json(doc jsonb) returns setof text
language sql immutable set search_path = public as $$
  select distinct p
  from (
    select public.onboarding_doc_normalize_path(v #>> '{}') as p
    from jsonb_path_query(doc, 'strict $.**.path') as v
    where jsonb_typeof(v) = 'string'

    union all

    select public.onboarding_doc_normalize_path(public.onboarding_doc_url_decode(m[1])) as p
    from jsonb_path_query(doc, 'strict $.**') as s
    cross join lateral regexp_matches(s #>> '{}', '/onboarding-documents/([^?#"[:space:]]+)', 'g') as m
    where jsonb_typeof(s) = 'string'
      and position('/onboarding-documents/' in (s #>> '{}')) > 0
  ) x
  where p is not null;
$$;

-- Indexes the paths of one submission. First claim wins (ON CONFLICT DO NOTHING) so a later
-- row cannot take over a path that already belongs to another submission. Paths inside another
-- submission's candidate folder (<otherSubmissionId>/...) are never claimed.
create or replace function public.index_onboarding_document_paths(p_submission_id uuid, p_doc jsonb)
returns void
language sql volatile security definer set search_path = public as $$
  insert into public.onboarding_document_paths (path, submission_id)
  select p.path, p_submission_id
  from public.onboarding_document_paths_from_json(p_doc) as p(path)
  where not exists (
    select 1 from public.onboarding_submissions o
    where split_part(p.path, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and o.id = split_part(p.path, '/', 1)::uuid
      and o.id <> p_submission_id
  )
  on conflict (path) do nothing;
$$;

revoke all on function public.index_onboarding_document_paths(uuid, jsonb) from public, anon, authenticated;

create or replace function public.trg_index_onboarding_document_paths() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.index_onboarding_document_paths(new.id, to_jsonb(new));
  exception when others then
    -- Never block saving a submission because indexing failed; the proxy then treats the
    -- file by its path (identity/leave folders) or as operational.
    raise warning 'onboarding_document_paths indexing failed for submission %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

revoke all on function public.trg_index_onboarding_document_paths() from public, anon, authenticated;

drop trigger if exists index_onboarding_document_paths on public.onboarding_submissions;
create trigger index_onboarding_document_paths
  after insert or update on public.onboarding_submissions
  for each row execute function public.trg_index_onboarding_document_paths();

-- Backfill (oldest submission claims a shared path first).
do $$
declare r record;
begin
  for r in select s.id, to_jsonb(s) as doc from public.onboarding_submissions s order by s.created_at nulls first, s.id loop
    begin
      perform public.index_onboarding_document_paths(r.id, r.doc);
    exception when others then
      raise warning 'onboarding_document_paths backfill failed for submission %: %', r.id, sqlerrm;
    end;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 3. storage.objects SELECT policies for the bucket
-- ----------------------------------------------------------------------------
-- Known legacy read policies (migrations/create_buckets.sql, 20260723 phase C, 20260919 offline-first).
drop policy if exists "Public onboarding documents listing"          on storage.objects;
drop policy if exists "Anyone can view onboarding documents"         on storage.objects;
drop policy if exists "Authenticated users view onboarding documents" on storage.objects;
drop policy if exists "offline_storage_onboarding_select"            on storage.objects;
drop policy if exists "offline_storage_onboarding-documents_select"  on storage.objects;

-- "Public Access" (create_buckets.sql) is a generic name: drop it, and any other SELECT policy,
-- only when it is scoped to this bucket alone. Multi-bucket or FOR ALL policies are reported
-- instead of dropped so other buckets / INSERT paths are not broken.
do $$
declare
  pol record;
  literal_count int;
begin
  for pol in
    select policyname, cmd, coalesce(qual, '') as qual
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and cmd in ('SELECT', 'ALL')
      and coalesce(qual, '') like '%onboarding-documents%'
      and policyname <> 'onboarding_documents_select_own_or_staff'
  loop
    select count(*) into literal_count
    from regexp_matches(pol.qual, '''[^'']*''', 'g');

    if pol.cmd = 'SELECT' and literal_count = 1 then
      execute format('drop policy if exists %I on storage.objects', pol.policyname);
      raise notice 'Dropped legacy onboarding-documents read policy %', pol.policyname;
    else
      raise warning 'Review storage.objects policy % (%): it grants reads on onboarding-documents together with other rules: %',
        pol.policyname, pol.cmd, pol.qual;
    end if;
  end loop;
end $$;

drop policy if exists "onboarding_documents_select_own_or_staff" on storage.objects;
create policy "onboarding_documents_select_own_or_staff" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'onboarding-documents'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (select public.is_onboarding_staff())
    )
  );

commit;
