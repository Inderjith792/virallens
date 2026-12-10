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
  unique (document_id, version)
);

create table if not exists public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  version_id uuid not null references public.document_versions(id) on delete cascade,
  owner_id uuid not null,
  page_number integer not null check (page_number > 0),
  chunk_index integer not null,
  content text not null,
  created_at timestamptz not null default now(),
  unique (version_id, chunk_index)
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
create policy "owners manage chunks" on public.document_chunks for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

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

create table if not exists public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  provider text not null check (provider in ('openai','anthropic','gemini','openai-compatible')),
  model text not null,
  prompt_tokens integer,
  completion_tokens integer,
  total_tokens integer,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_events_owner_created_idx on public.ai_usage_events(owner_id, created_at desc);
alter table public.ai_usage_events enable row level security;
drop policy if exists "owners read own AI usage" on public.ai_usage_events;
create policy "owners read own AI usage" on public.ai_usage_events for select to authenticated using (owner_id = auth.uid());
drop policy if exists "owners insert own AI usage" on public.ai_usage_events;
create policy "owners insert own AI usage" on public.ai_usage_events for insert to authenticated with check (owner_id = auth.uid());
