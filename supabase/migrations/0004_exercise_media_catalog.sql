-- Local media paths and provenance for the full free-exercise-db catalog.
-- Additive only: existing UUIDs, workout references and RLS remain unchanged.
begin;

alter table public.exercises
  add column if not exists image_urls text[] not null default '{}',
  add column if not exists primary_muscle_ar text,
  add column if not exists secondary_muscles_ar text[] not null default '{}',
  add column if not exists equipment_ar text[] not null default '{}',
  add column if not exists source_id text,
  add column if not exists source text not null default 'ironpulse-curated',
  add column if not exists force text,
  add column if not exists mechanic text,
  add column if not exists category text not null default 'strength',
  add column if not exists source_primary_muscles text[] not null default '{}',
  add column if not exists source_secondary_muscles text[] not null default '{}',
  add column if not exists media_status text not null default 'unavailable',
  add column if not exists translation_status text not null default 'core-cues',
  add column if not exists load_review_status text not null default 'curated',
  add column if not exists source_metadata jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint
    where conname = 'exercises_local_image_pair_valid' and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_local_image_pair_valid check (
      cardinality(image_urls) = 0
      or (cardinality(image_urls) = 2
        and image_urls = array['/exercises/' || slug || '/0.jpg', '/exercises/' || slug || '/1.jpg'])
    );
  end if;
  if not exists (select 1 from pg_constraint
    where conname = 'exercises_media_status_valid' and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_media_status_valid
      check (media_status in ('available', 'unavailable'));
  end if;
  if not exists (select 1 from pg_constraint
    where conname = 'exercises_load_review_status_valid' and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_load_review_status_valid
      check (load_review_status in ('curated', 'requires_calibration'));
  end if;
end;
$$;

create index if not exists exercises_primary_difficulty_idx
  on public.exercises (primary_muscle, difficulty) where is_active;
create index if not exists exercises_equipment_gin_idx
  on public.exercises using gin (equipment);
create index if not exists exercises_source_id_idx
  on public.exercises (source, source_id);

comment on column public.exercises.image_urls is
  'Same-origin local paths to verified downloaded JPEGs. Empty when the source has no photo; never a placeholder.';
comment on column public.exercises.load_review_status is
  'Imported movements require observed calibration. Imported zero multipliers do not authorize external loading.';
comment on column public.exercises.safe_alternatives is
  'Heuristic substitution candidates. Every candidate must be screened against all user restrictions; not medical clearance.';

-- Catalog remains public-read and trusted-server-write; personal tables are untouched.
alter table public.exercises enable row level security;
revoke insert, update, delete on public.exercises from anon, authenticated;
grant select on public.exercises to anon, authenticated;
grant all on public.exercises to service_role;

commit;
