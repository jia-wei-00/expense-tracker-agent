-- Applied to production 2026-12-02 (via supabase db query --linked).
-- Remote on/off switches, one row per feature: key 'chat_assistant' →
-- {"gallery": false, "camera": false, "mic": false}. A missing key or flag means on.
-- Signed-in users can read; only the dashboard / service role can write.
create table public.feature_flags (
  key text primary key,
  value jsonb not null default '{}'::jsonb check (jsonb_typeof(value) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.feature_flags enable row level security;

create policy "signed-in users read feature flags" on public.feature_flags
  for select to authenticated using (true);

revoke all on public.feature_flags from anon, authenticated;
grant select on public.feature_flags to authenticated;

insert into public.feature_flags (key, value)
values ('chat_assistant', '{"gallery": false, "camera": false, "mic": false}');
