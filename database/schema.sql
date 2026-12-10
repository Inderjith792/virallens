create extension if not exists vector;
create extension if not exists pgcrypto;
create table if not exists public.documents(id uuid primary key default gen_random_uuid(),owner_id uuid not null references auth.users(id) on delete cascade,name text not null,mime_type text not null,storage_key text not null unique,status text not null default 'uploaded' check(status in('uploaded','processing','ready','failed','deleting')),active_version integer,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create table if not exists public.document_versions(id uuid primary key default gen_random_uuid(),document_id uuid not null references public.documents(id) on delete cascade,version integer not null check(version>0),storage_key text not null unique,sha256 text not null,status text not null default 'uploaded' check(status in('uploaded','processing','ready','failed','superseded')),page_count integer,extraction_warning text,created_at timestamptz not null default now(),unique(document_id,version));
create table if not exists public.document_chunks(id uuid primary key default gen_random_uuid(),document_id uuid not null references public.documents(id) on delete cascade,version_id uuid not null references public.document_versions(id) on delete cascade,owner_id uuid not null references auth.users(id) on delete cascade,page_number integer not null check(page_number>0),chunk_index integer not null,content text not null,embedding vector(768),created_at timestamptz not null default now(),unique(version_id,chunk_index));
create index if not exists document_chunks_embedding_idx on public.document_chunks using ivfflat(embedding vector_cosine_ops) with(lists=100);
create index if not exists document_chunks_owner_idx on public.document_chunks(owner_id,document_id);
alter table public.documents enable row level security;alter table public.document_versions enable row level security;alter table public.document_chunks enable row level security;
drop policy if exists "owners manage documents" on public.documents;
create policy "owners manage documents" on public.documents for all using(owner_id=auth.uid()) with check(owner_id=auth.uid());
drop policy if exists "owners manage versions" on public.document_versions;
create policy "owners manage versions" on public.document_versions for all using(exists(select 1 from public.documents d where d.id=document_id and d.owner_id=auth.uid())) with check(exists(select 1 from public.documents d where d.id=document_id and d.owner_id=auth.uid()));
drop policy if exists "owners manage chunks" on public.document_chunks;
create policy "owners manage chunks" on public.document_chunks for all using(owner_id=auth.uid()) with check(owner_id=auth.uid());
create or replace function public.match_document_chunks(query_embedding vector(768),match_count int default 8,filter_document_ids uuid[] default null)
returns table(chunk_id uuid,document_id uuid,document_name text,version int,page_number int,content text,similarity float)
language sql stable security invoker set search_path=public as $$
 select c.id,c.document_id,d.name,v.version,c.page_number,c.content,1-(c.embedding <=> query_embedding) as similarity
 from public.document_chunks c join public.documents d on d.id=c.document_id join public.document_versions v on v.id=c.version_id
 where c.owner_id=auth.uid() and d.owner_id=auth.uid() and d.status='ready' and v.status='ready' and d.active_version=v.version
 and (filter_document_ids is null or c.document_id=any(filter_document_ids))
 order by c.embedding <=> query_embedding limit least(match_count,20);
$$;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('documents','documents',false,20971520,array['application/pdf'])
on conflict(id) do update set public=false,file_size_limit=20971520,allowed_mime_types=array['application/pdf'];
drop policy if exists "users upload own PDFs" on storage.objects;
create policy "users upload own PDFs" on storage.objects for insert to authenticated with check(bucket_id='documents' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists "users read own PDFs" on storage.objects;
create policy "users read own PDFs" on storage.objects for select to authenticated using(bucket_id='documents' and (storage.foldername(name))[1]=auth.uid()::text);
drop policy if exists "users delete own PDFs" on storage.objects;
create policy "users delete own PDFs" on storage.objects for delete to authenticated using(bucket_id='documents' and (storage.foldername(name))[1]=auth.uid()::text);
