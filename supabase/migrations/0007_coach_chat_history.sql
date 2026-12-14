begin;

create table public.coach_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (
    char_length(btrim(content)) between 1 and (case when role = 'user' then 2000 else 8000 end)
  ),
  citations jsonb not null default '[]'::jsonb check (
    jsonb_typeof(citations) = 'array' and jsonb_array_length(citations) <= 8
    and (role = 'assistant' or citations = '[]'::jsonb)
  ),
  created_at timestamptz not null default now()
);

create index coach_messages_user_time_idx
  on public.coach_messages (user_id, created_at desc, id desc);

alter table public.coach_messages enable row level security;
revoke all on public.coach_messages from public, anon, authenticated;
grant select, insert, delete on public.coach_messages to authenticated;

create policy "coach messages owner access" on public.coach_messages
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

commit;
