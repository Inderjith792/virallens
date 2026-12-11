-- Allow summary requests to retrieve all indexed chunks from selected active documents.
-- A blank query is only used for explicit summary intent by the API; row ownership,
-- ready-state, active-version and selected-document filters remain enforced.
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
as $$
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
$$;
