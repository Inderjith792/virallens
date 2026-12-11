create table if not exists public.platform_ai_settings (
  id integer primary key check (id = 1),
  provider text not null check (provider in ('openai','gemini','anthropic','groq')),
  model text not null,
  api_key_ciphertext text not null,
  api_key_iv text not null,
  api_key_tag text not null,
  updated_at timestamptz not null default now()
);
alter table public.platform_ai_settings enable row level security;
revoke all on public.platform_ai_settings from anon, authenticated;
grant all on public.platform_ai_settings to service_role;
