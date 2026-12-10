create table if not exists public.document_ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  document_id uuid not null references public.documents(id) on delete cascade,
  version_id uuid not null references public.document_versions(id) on delete cascade,
  storage_key text not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 4,
  available_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  locked_by text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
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
