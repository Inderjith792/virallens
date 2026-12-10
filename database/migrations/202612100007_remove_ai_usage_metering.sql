-- Retire the unused AI token metering table from earlier builds.
-- ViralLens runs without generative model providers.
drop table if exists public.ai_usage_events cascade;
