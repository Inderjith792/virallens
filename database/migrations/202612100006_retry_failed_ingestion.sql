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
