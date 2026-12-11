-- Explicit table privileges are required in addition to row-level security.
-- These grants align authenticated API operations with the existing owner RLS
-- policies, while keeping indexed evidence read-only for end users.
grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on public.documents to authenticated;
grant select, insert, update, delete on public.document_versions to authenticated;
grant select, insert on public.document_ingestion_jobs to authenticated;
grant select on public.document_chunks to authenticated;

-- Only the server-side ingestion worker uses the service role.
grant all privileges on public.documents to service_role;
grant all privileges on public.document_versions to service_role;
grant all privileges on public.document_ingestion_jobs to service_role;
grant all privileges on public.document_chunks to service_role;

grant execute on function public.search_document_chunks(text, integer, uuid[]) to authenticated;
