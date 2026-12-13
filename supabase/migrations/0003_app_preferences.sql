-- Persist the application profile under the existing owner-scoped profile policies.
begin;
alter table public.profiles
  add column if not exists preferences jsonb not null default '{}'::jsonb;
alter table public.profiles add constraint profiles_preferences_object
  check (jsonb_typeof(preferences) = 'object');
commit;
