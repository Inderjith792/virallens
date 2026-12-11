-- Per-user Bring Your Own Key settings. API keys are AES-256-GCM encrypted by the API before storage.
create table if not exists public.user_ai_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  provider text not null check (provider in ('openai','gemini','anthropic','groq')),
  model text not null,
  api_key_ciphertext text not null,
  api_key_iv text not null,
  api_key_tag text not null,
  updated_at timestamptz not null default now()
);
alter table public.user_ai_settings enable row level security;
drop policy if exists "users manage own AI settings" on public.user_ai_settings;
create policy "users manage own AI settings" on public.user_ai_settings
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.user_ai_settings to authenticated;
