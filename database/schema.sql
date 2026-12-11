create extension if not exists pgcrypto;

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null,
  mime_type text not null,
  storage_key text not null unique,
  status text not null default 'uploaded' check (status in ('uploaded','processing','ready','failed','deleting')),
  active_version integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  version integer not null check (version > 0),
  storage_key text not null unique,
  sha256 text not null,
  status text not null default 'uploaded' check (status in ('uploaded','processing','ready','failed','superseded')),
  page_count integer,
  extraction_warning text,
  created_at timestamptz not null default now(),
  unique (document_id, version),
  unique (id, document_id)
);

create table if not exists public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null,
  version_id uuid not null,
  owner_id uuid not null,
  page_number integer not null check (page_number > 0),
  chunk_index integer not null,
  content text not null,
  created_at timestamptz not null default now(),
  unique (version_id, chunk_index),
  constraint document_chunks_version_document_fkey foreign key (version_id, document_id)
    references public.document_versions(id, document_id) on delete cascade
);

drop index if exists public.document_chunks_search_idx;
create index document_chunks_search_idx
  on public.document_chunks using gin (to_tsvector('english', content));
create index if not exists document_chunks_owner_idx
  on public.document_chunks(owner_id, document_id);
create index if not exists document_versions_active_idx
  on public.document_versions(document_id, version, status);

alter table public.documents enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_chunks enable row level security;

drop policy if exists "owners manage documents" on public.documents;
create policy "owners manage documents" on public.documents for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "owners manage versions" on public.document_versions;
create policy "owners manage versions" on public.document_versions for all
  using (exists (select 1 from public.documents d where d.id = document_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from public.documents d where d.id = document_id and d.owner_id = auth.uid()));
drop policy if exists "owners manage chunks" on public.document_chunks;
drop policy if exists "owners read chunks" on public.document_chunks;
create policy "owners read chunks" on public.document_chunks for select to authenticated
  using (
    owner_id = auth.uid()
    and exists (select 1 from public.documents d where d.id = document_chunks.document_id and d.owner_id = auth.uid())
  );
revoke insert, update, delete on public.document_chunks from anon, authenticated;
grant select on public.document_chunks to authenticated;

create or replace function public.search_document_chunks(
  query_text text,
  match_count integer default 12,
  filter_document_ids uuid[] default null
)
returns table (
  chunk_id uuid,
  document_id uuid,
  document_name text,
  version integer,
  page_number integer,
  content text,
  rank real
)
language sql
stable
security invoker
set search_path = public
as $
  select c.id, c.document_id, d.name, v.version, c.page_number, c.content,
         case when nullif(trim(query_text), '') is null then 0::real
              else ts_rank_cd(to_tsvector('english', c.content), websearch_to_tsquery('english', query_text))
         end as rank
  from public.document_chunks c
  join public.documents d on d.id = c.document_id
  join public.document_versions v on v.id = c.version_id
  where c.owner_id = auth.uid()
    and d.owner_id = auth.uid()
    and d.status = 'ready'
    and v.status in ('ready','superseded')
    and d.active_version = v.version
    and (filter_document_ids is null or c.document_id = any(filter_document_ids))
    and (
      nullif(trim(query_text), '') is null
      or to_tsvector('english', c.content) @@ websearch_to_tsquery('english', query_text)
    )
  order by rank desc, c.page_number asc, c.chunk_id asc
  limit greatest(1, least(match_count, 30));
$;

create or replace function public.activate_document_version(target_document_id uuid, target_version integer)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.documents
    where id = target_document_id and owner_id = auth.uid()
  ) then
    raise exception 'Document not found or access denied';
  end if;
  if not exists (
    select 1 from public.document_versions
    where document_id = target_document_id and version = target_version and status = 'ready'
  ) then
    raise exception 'Target version is not ready';
  end if;
  update public.document_versions
    set status = 'superseded'
    where document_id = target_document_id and version <> target_version and status = 'ready';
  update public.documents
    set active_version = target_version, status = 'ready', updated_at = now()
    where id = target_document_id and owner_id = auth.uid();
end;
$$;

insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do update set public = false;

drop policy if exists "users read own ViralLens files" on storage.objects;
create policy "users read own ViralLens files" on storage.objects
  for select to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "users upload own ViralLens files" on storage.objects;
create policy "users upload own ViralLens files" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "users delete own ViralLens files" on storage.objects;
create policy "users delete own ViralLens files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

create table if not exists public.document_ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  document_id uuid not null,
  version_id uuid not null,
  storage_key text not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 4,
  available_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  locked_by text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_ingestion_jobs_version_document_fkey foreign key (version_id, document_id)
    references public.document_versions(id, document_id) on delete cascade
);
create unique index if not exists document_ingestion_jobs_version_unique on public.document_ingestion_jobs(version_id);
create index if not exists document_ingestion_jobs_claim_idx
  on public.document_ingestion_jobs(status, available_at, lease_expires_at, created_at);
create index if not exists document_ingestion_jobs_owner_idx
  on public.document_ingestion_jobs(owner_id, created_at desc);

alter table public.document_ingestion_jobs enable row level security;
drop policy if exists "owners read own ingestion jobs" on public.document_ingestion_jobs;
create policy "owners read own ingestion jobs" on public.document_ingestion_jobs
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "owners enqueue own ingestion jobs" on public.document_ingestion_jobs;
create policy "owners enqueue own ingestion jobs" on public.document_ingestion_jobs
  for insert to authenticated with check (
    owner_id = auth.uid()
    and exists (select 1 from public.documents d where d.id = document_id and d.owner_id = auth.uid())
    and exists (select 1 from public.document_versions v where v.id = version_id and v.document_id = document_ingestion_jobs.document_id and v.storage_key = document_ingestion_jobs.storage_key)
    and (storage.foldername(storage_key))[1] = auth.uid()::text
  );

create or replace function public.claim_document_ingestion_job(worker_id text, lease_seconds integer default 900)
returns table(job_id uuid, document_id uuid, version_id uuid, owner_id uuid, storage_key text, attempt integer)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  expired_job record;
begin
  for expired_job in
    update public.document_ingestion_jobs
      set status = 'failed', lease_expires_at = null, locked_by = null,
          last_error = coalesce(last_error, 'Worker lease expired after maximum attempts.'), updated_at = now()
      where status = 'processing' and lease_expires_at < now() and attempts >= max_attempts
      returning document_id, version_id
  loop
    update public.document_versions set status = 'failed'
      where id = expired_job.version_id and status = 'processing';
    update public.documents
      set status = case when active_version is null then 'failed' else 'ready' end, updated_at = now()
      where id = expired_job.document_id;
  end loop;

  return query
  with candidate as (
    select j.id
    from public.document_ingestion_jobs j
    where (
      (j.status = 'queued' and j.available_at <= now())
      or (j.status = 'processing' and j.lease_expires_at < now() and j.attempts < j.max_attempts)
    )
    and pg_try_advisory_xact_lock(hashtextextended(j.document_id::text, 0))
    and not exists (
      select 1 from public.document_ingestion_jobs active
      where active.document_id = j.document_id
        and active.id <> j.id
        and active.status = 'processing'
        and active.lease_expires_at > now()
    )
    order by j.created_at
    limit 1
    for update skip locked
  ), claimed as (
    update public.document_ingestion_jobs j
    set status = 'processing',
        attempts = j.attempts + 1,
        locked_by = worker_id,
        lease_expires_at = now() + make_interval(secs => greatest(60, least(3600, lease_seconds))),
        updated_at = now()
    from candidate c
    where j.id = c.id
    returning j.*
  )
  select c.id, c.document_id, c.version_id, c.owner_id, c.storage_key, c.attempts
  from claimed c;
end;
$$;

create or replace function public.complete_document_ingestion_job(target_job_id uuid, target_worker_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job public.document_ingestion_jobs%rowtype;
  target_version integer;
begin
  select * into job from public.document_ingestion_jobs where id = target_job_id for update;
  if not found or job.status <> 'processing' or job.locked_by is distinct from target_worker_id or job.lease_expires_at is null or job.lease_expires_at <= now() then raise exception 'Ingestion job lease is no longer owned by this worker'; end if;
  select version into target_version from public.document_versions where id = job.version_id and document_id = job.document_id;
  if target_version is null then raise exception 'Document version not found'; end if;
  update public.document_versions set status = 'superseded'
    where document_id = job.document_id and version <> target_version and status = 'ready';
  update public.document_versions set status = 'ready'
    where id = job.version_id and status = 'processing';
  if not found then raise exception 'Document version is not processing'; end if;
  update public.documents set active_version = target_version, status = 'ready', updated_at = now()
    where id = job.document_id;
  update public.document_ingestion_jobs
    set status = 'completed', lease_expires_at = null, locked_by = null, last_error = null, updated_at = now()
    where id = target_job_id;
end;
$$;

create or replace function public.fail_document_ingestion_job(target_job_id uuid, target_worker_id text, error_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare job public.document_ingestion_jobs%rowtype;
begin
  select * into job from public.document_ingestion_jobs where id = target_job_id for update;
  if not found or job.status <> 'processing' or job.locked_by <> target_worker_id then return; end if;
  if job.attempts < job.max_attempts then
    update public.document_ingestion_jobs
      set status = 'queued',
          available_at = now() + make_interval(secs => least(3600, 30 * power(2, greatest(0, attempts - 1))::integer)),
          lease_expires_at = null, locked_by = null,
          last_error = left(error_message, 2000), updated_at = now()
      where id = target_job_id;
  else
    update public.document_ingestion_jobs
      set status = 'failed', lease_expires_at = null, locked_by = null,
          last_error = left(error_message, 2000), updated_at = now()
      where id = target_job_id;
    update public.document_versions set status = 'failed' where id = job.version_id and status = 'processing';
    update public.documents set status = case when active_version is null then 'failed' else 'ready' end, updated_at = now()
      where id = job.document_id;
  end if;
end;
$$;

revoke all on function public.claim_document_ingestion_job(text, integer) from public, anon, authenticated;
revoke all on function public.complete_document_ingestion_job(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_document_ingestion_job(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_document_ingestion_job(text, integer) to service_role;
grant execute on function public.complete_document_ingestion_job(uuid, text) to service_role;
grant execute on function public.fail_document_ingestion_job(uuid, text, text) to service_role;

create or replace function public.reserve_document_version(
  target_document_id uuid,
  target_storage_key text,
  target_sha256 text
)
returns table(version_id uuid, version_number integer)
language plpgsql
security invoker
set search_path = public
as $$
declare
  next_version integer;
  new_version_id uuid := gen_random_uuid();
begin
  perform 1 from public.documents
    where id = target_document_id and owner_id = auth.uid()
    for update;
  if not found then raise exception 'Document not found or access denied'; end if;

  select coalesce(max(v.version), 0) + 1 into next_version
    from public.document_versions v where v.document_id = target_document_id;

  insert into public.document_versions(id, document_id, version, storage_key, sha256, status)
    values (new_version_id, target_document_id, next_version, target_storage_key, target_sha256, 'processing');

  return query select new_version_id, next_version;
end;
$$;

revoke all on function public.reserve_document_version(uuid, text, text) from public, anon;
grant execute on function public.reserve_document_version(uuid, text, text) to authenticated;

create or replace function public.retry_document_ingestion_job(
  target_document_id uuid,
  target_version integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job public.document_ingestion_jobs%rowtype;
  target_version_id uuid;
begin
  select v.id into target_version_id
    from public.document_versions v
    join public.documents d on d.id = v.document_id
    where v.document_id = target_document_id
      and v.version = target_version
      and d.owner_id = auth.uid();
  if target_version_id is null then raise exception 'Document version not found or access denied'; end if;

  select * into job from public.document_ingestion_jobs j
    where j.document_id = target_document_id and j.version_id = target_version_id
    for update;
  if not found or job.owner_id is distinct from auth.uid() then raise exception 'Ingestion job not found'; end if;
  if job.status <> 'failed' then raise exception 'Only failed ingestion jobs can be retried'; end if;

  update public.document_versions set status = 'processing', extraction_warning = null
    where id = target_version_id;
  update public.documents
    set status = case when active_version is null then 'processing' else 'ready' end, updated_at = now()
    where id = target_document_id;
  update public.document_ingestion_jobs
    set status = 'queued', attempts = 0, available_at = now(),
        lease_expires_at = null, locked_by = null, last_error = null, updated_at = now()
    where id = job.id;
end;
$$;

revoke all on function public.retry_document_ingestion_job(uuid, integer) from public, anon;
grant execute on function public.retry_document_ingestion_job(uuid, integer) to authenticated;


-- Explicit SQL privileges complement RLS. RLS controls which rows a user
-- can access; it does not grant the underlying table privileges.
grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on public.documents to authenticated;
grant select, insert, update, delete on public.document_versions to authenticated;
grant select, insert on public.document_ingestion_jobs to authenticated;
grant select on public.document_chunks to authenticated;

-- The ingestion worker uses the server-only service role and performs
-- chunk writes plus job/version/document state transitions.
grant all privileges on public.documents to service_role;
grant all privileges on public.document_versions to service_role;
grant all privileges on public.document_ingestion_jobs to service_role;
grant all privileges on public.document_chunks to service_role;

grant execute on function public.search_document_chunks(text, integer, uuid[]) to authenticated;
