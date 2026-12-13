-- An earlier deployed 0002 predates repetition units. Repair that schema
-- additively without replacing exercise UUIDs or editing migration history.
begin;

alter table public.exercises
  add column if not exists rep_unit text;

do $$
begin
  if not exists (select 1 from pg_constraint
    where conname = 'exercises_rep_unit_valid' and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_rep_unit_valid
      check (rep_unit is null or rep_unit in ('repetitions', 'seconds'));
  end if;
end;
$$;

comment on column public.exercises.rep_unit is
  'repetitions for dynamic movements; seconds for timed holds. Null permits legacy unclassified rows.';

notify pgrst, 'reload schema';
commit;
