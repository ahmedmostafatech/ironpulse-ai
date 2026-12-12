-- IronPulse AI foundation schema. Personal rows are scoped to their authenticated owner.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  preferred_language text not null default 'en' check (preferred_language in ('en', 'ar')),
  preferred_units text not null default 'kg' check (preferred_units in ('kg', 'lb')),
  high_contrast boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.health_conditions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  condition_code text,
  label text not null,
  affected_area text,
  severity text not null default 'unspecified'
    check (severity in ('unspecified', 'mild', 'moderate', 'severe')),
  status text not null default 'active' check (status in ('active', 'managed', 'resolved')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.medical_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  injury_notes text,
  movement_restrictions text[] not null default '{}',
  coaching_notes text,
  updated_at timestamptz not null default now()
);

-- Shared read-only catalog; it holds no user data.
create table if not exists public.exercises (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name_en text not null,
  name_ar text not null,
  target_muscles text[] not null default '{}',
  instructions_en text not null,
  instructions_ar text not null,
  contraindications text[] not null default '{}',
  equipment text[] not null default '{}',
  difficulty text not null default 'beginner'
    check (difficulty in ('beginner', 'intermediate', 'advanced')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.workout_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  goal text,
  plan jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('draft', 'active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workout_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  workout_plan_id uuid references public.workout_plans (id) on delete set null,
  exercise_id uuid references public.exercises (id) on delete set null,
  exercise_name_en text not null,
  exercise_name_ar text,
  set_number integer not null check (set_number > 0),
  weight_kg numeric(7, 2) not null default 0 check (weight_kg >= 0),
  reps integer not null default 0 check (reps >= 0),
  rpe numeric(3, 1) check (rpe between 1 and 10),
  performed_at timestamptz not null default now(),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.daily_trackers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  tracked_on date not null default current_date,
  water_ml integer not null default 0 check (water_ml >= 0),
  creatine_g numeric(6, 2) not null default 0 check (creatine_g >= 0),
  protein_g numeric(6, 2) not null default 0 check (protein_g >= 0),
  calories integer not null default 0 check (calories >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint daily_trackers_user_day_unique unique (user_id, tracked_on)
);

create table if not exists public.daily_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  log_type text not null,
  amount numeric(10, 2),
  unit text,
  details jsonb not null default '{}'::jsonb,
  logged_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- RAG documents have RLS enabled with no browser role policy.
create table if not exists public.rag_documents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  content text not null,
  source text not null,
  source_url text,
  embedding extensions.vector(768),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists health_conditions_user_id_idx on public.health_conditions (user_id);
create index if not exists workout_plans_user_status_idx on public.workout_plans (user_id, status);
create index if not exists workout_logs_user_performed_idx on public.workout_logs (user_id, performed_at desc);
create index if not exists workout_logs_plan_id_idx on public.workout_logs (workout_plan_id);
create index if not exists daily_trackers_user_day_idx on public.daily_trackers (user_id, tracked_on desc);
create index if not exists daily_logs_user_logged_idx on public.daily_logs (user_id, logged_at desc);
create index if not exists exercises_active_slug_idx on public.exercises (is_active, slug);
create index if not exists rag_documents_embedding_idx on public.rag_documents
  using ivfflat (embedding extensions.vector_cosine_ops) with (lists = 100);

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
drop trigger if exists health_conditions_set_updated_at on public.health_conditions;
create trigger health_conditions_set_updated_at before update on public.health_conditions
  for each row execute function public.set_updated_at();
drop trigger if exists medical_profiles_set_updated_at on public.medical_profiles;
create trigger medical_profiles_set_updated_at before update on public.medical_profiles
  for each row execute function public.set_updated_at();
drop trigger if exists workout_plans_set_updated_at on public.workout_plans;
create trigger workout_plans_set_updated_at before update on public.workout_plans
  for each row execute function public.set_updated_at();
drop trigger if exists daily_trackers_set_updated_at on public.daily_trackers;
create trigger daily_trackers_set_updated_at before update on public.daily_trackers
  for each row execute function public.set_updated_at();
drop trigger if exists rag_documents_set_updated_at on public.rag_documents;
create trigger rag_documents_set_updated_at before update on public.rag_documents
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.health_conditions enable row level security;
alter table public.medical_profiles enable row level security;
alter table public.exercises enable row level security;
alter table public.workout_plans enable row level security;
alter table public.workout_logs enable row level security;
alter table public.daily_trackers enable row level security;
alter table public.daily_logs enable row level security;
alter table public.rag_documents enable row level security;

drop policy if exists "profiles owner access" on public.profiles;
create policy "profiles owner access" on public.profiles
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "health conditions owner access" on public.health_conditions;
create policy "health conditions owner access" on public.health_conditions
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "medical profiles owner access" on public.medical_profiles;
create policy "medical profiles owner access" on public.medical_profiles
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "public exercise catalog read" on public.exercises;
create policy "public exercise catalog read" on public.exercises
  for select to anon, authenticated using (is_active);
drop policy if exists "workout plans owner access" on public.workout_plans;
create policy "workout plans owner access" on public.workout_plans
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "workout logs owner access" on public.workout_logs;
create policy "workout logs owner access" on public.workout_logs
  for all to authenticated using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and (
      workout_plan_id is null
      or exists (
        select 1 from public.workout_plans as owner_plan
        where owner_plan.id = workout_logs.workout_plan_id
          and owner_plan.user_id = (select auth.uid())
      )
    )
  );
drop policy if exists "daily trackers owner access" on public.daily_trackers;
create policy "daily trackers owner access" on public.daily_trackers
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "daily logs owner access" on public.daily_logs;
create policy "daily logs owner access" on public.daily_logs
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select on public.exercises to anon, authenticated;
grant select, insert, update, delete on
  public.profiles, public.health_conditions, public.medical_profiles,
  public.workout_plans, public.workout_logs, public.daily_trackers, public.daily_logs
to authenticated;
grant all on public.rag_documents to service_role;
