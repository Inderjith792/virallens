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
