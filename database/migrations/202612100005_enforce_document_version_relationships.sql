do $$
begin
  alter table public.document_versions
    add constraint document_versions_id_document_unique unique (id, document_id);
exception when duplicate_object then null;
end;
$$;

alter table public.document_chunks
  drop constraint if exists document_chunks_document_id_fkey;
alter table public.document_chunks
  drop constraint if exists document_chunks_version_id_fkey;
alter table public.document_chunks
  drop constraint if exists document_chunks_version_document_fkey;
alter table public.document_chunks
  add constraint document_chunks_version_document_fkey
  foreign key (version_id, document_id)
  references public.document_versions(id, document_id)
  on delete cascade;

alter table public.document_ingestion_jobs
  drop constraint if exists document_ingestion_jobs_document_id_fkey;
alter table public.document_ingestion_jobs
  drop constraint if exists document_ingestion_jobs_version_id_fkey;
alter table public.document_ingestion_jobs
  drop constraint if exists document_ingestion_jobs_version_document_fkey;
alter table public.document_ingestion_jobs
  add constraint document_ingestion_jobs_version_document_fkey
  foreign key (version_id, document_id)
  references public.document_versions(id, document_id)
  on delete cascade;
