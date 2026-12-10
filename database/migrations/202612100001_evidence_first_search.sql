drop index if exists public.document_chunks_search_idx;
create index document_chunks_search_idx on public.document_chunks using gin (to_tsvector('english', content));

create or replace function public.search_document_chunks(
  query_text text,
  match_count integer default 12,
  filter_document_ids uuid[] default null
)
returns table (chunk_id uuid, document_id uuid, document_name text, version integer, page_number integer, content text, rank real)
language sql stable security invoker set search_path = public
as $$
  select c.id, c.document_id, d.name, v.version, c.page_number, c.content,
         ts_rank_cd(to_tsvector('english', c.content), websearch_to_tsquery('english', query_text)) as rank
  from public.document_chunks c
  join public.documents d on d.id = c.document_id
  join public.document_versions v on v.id = c.version_id
  where c.owner_id = auth.uid()
    and d.owner_id = auth.uid()
    and d.status = 'ready'
    and v.status in ('ready','superseded')
    and d.active_version = v.version
    and (filter_document_ids is null or c.document_id = any(filter_document_ids))
    and to_tsvector('english', c.content) @@ websearch_to_tsquery('english', query_text)
  order by rank desc, c.page_number asc
  limit greatest(1, least(match_count, 30));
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
