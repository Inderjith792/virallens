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

create index if not exists ai_usage_events_owner_created_idx
  on public.ai_usage_events(owner_id, created_at desc);

alter table public.ai_usage_events enable row level security;
drop policy if exists "owners read own AI usage" on public.ai_usage_events;
create policy "owners read own AI usage" on public.ai_usage_events
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "owners insert own AI usage" on public.ai_usage_events;
create policy "owners insert own AI usage" on public.ai_usage_events
  for insert to authenticated with check (owner_id = auth.uid());
