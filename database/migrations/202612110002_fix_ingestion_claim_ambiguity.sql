-- Resolve PL/pgSQL output-column ambiguity in the ingestion claim RPC.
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

