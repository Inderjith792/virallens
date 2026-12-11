-- Indexed passages are trusted output from the ingestion worker.
-- Users may read their own passages but cannot create or alter evidence.
drop policy if exists "owners manage chunks" on public.document_chunks;
drop policy if exists "owners read chunks" on public.document_chunks;

create policy "owners read chunks" on public.document_chunks
  for select to authenticated
  using (
    owner_id = auth.uid()
    and exists (
      select 1 from public.documents d
      where d.id = document_chunks.document_id
        and d.owner_id = auth.uid()
    )
  );

revoke insert, update, delete on public.document_chunks from anon, authenticated;
grant select on public.document_chunks to authenticated;
