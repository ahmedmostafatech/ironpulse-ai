-- Apply after 0001. Additive changes preserve UUIDs referenced by existing logs.
begin;

create schema if not exists extensions;
create extension if not exists vector with schema extensions;

-- These definitions also make this migration usable on a new Supabase project.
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

alter table public.rag_documents
  add column if not exists source_chunk_id text,
  add column if not exists authors_or_org text,
  add column if not exists year integer,
  add column if not exists topic text,
  add column if not exists evidence_level text,
  add column if not exists content_en text,
  add column if not exists content_ar text,
  add column if not exists citation_label text,
  add column if not exists embedding_model text;

-- Nullable identifiers permit legacy rows; all curated rows receive a stable ID.
create unique index if not exists rag_documents_source_chunk_id_key
  on public.rag_documents (source_chunk_id);
create index if not exists rag_documents_model_topic_idx
  on public.rag_documents (embedding_model, topic);

-- HNSW works without an IVFFlat training population for this small corpus.
drop index if exists public.rag_documents_embedding_idx;
create index if not exists rag_documents_embedding_hnsw_idx
  on public.rag_documents using hnsw (embedding extensions.vector_cosine_ops)
  with (m = 16, ef_construction = 64);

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

-- New scalar fields remain nullable so 0001's original catalog stays valid.
alter table public.exercises
  add column if not exists primary_muscle text,
  add column if not exists secondary_muscles text[] not null default '{}',
  add column if not exists movement_pattern text,
  add column if not exists safe_alternatives text[] not null default '{}',
  add column if not exists cues_ar text[] not null default '{}',
  add column if not exists bodyweight_multiplier_male numeric(8, 4),
  add column if not exists bodyweight_multiplier_female numeric(8, 4),
  add column if not exists load_unit text,
  add column if not exists load_increment_kg numeric(7, 3),
  add column if not exists rep_unit text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'exercises_primary_muscle_valid'
    and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_primary_muscle_valid
      check (primary_muscle in ('Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps',
        'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Core'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'exercises_load_metadata_valid'
    and conrelid = 'public.exercises'::regclass) then
    alter table public.exercises add constraint exercises_load_metadata_valid check (
      (bodyweight_multiplier_male is null or bodyweight_multiplier_male between 0 and 2)
      and (bodyweight_multiplier_female is null or bodyweight_multiplier_female between 0 and 2)
      and (load_increment_kg is null or load_increment_kg > 0 and load_increment_kg < 100)
      and (load_unit is null or load_unit in
        ('total_external_kg', 'per_hand_kg', 'added_kg', 'assistance_kg'))
      and (rep_unit is null or rep_unit in ('repetitions', 'seconds'))
    );
  end if;
end;
$$;

alter table public.rag_documents enable row level security;
alter table public.exercises enable row level security;

drop policy if exists "public exercise catalog read" on public.exercises;
create policy "public exercise catalog read" on public.exercises
  for select to anon, authenticated using (is_active);

-- Catalog reads are public; ingestion and retrieval run only on a trusted server.
grant select on public.exercises to anon, authenticated;
revoke insert, update, delete on public.exercises from anon, authenticated;
revoke all on public.rag_documents from anon, authenticated;
grant all on public.exercises, public.rag_documents to service_role;
grant usage on schema extensions to service_role;

create or replace function public.match_rag_documents(
  query_embedding extensions.vector(768),
  match_count integer default 6,
  match_threshold double precision default 0.2,
  filter_topic text default null,
  filter_embedding_model text default 'gemini-embedding-001'
)
returns table (
  id uuid,
  source_chunk_id text,
  title text,
  authors_or_org text,
  year integer,
  topic text,
  evidence_level text,
  content_en text,
  content_ar text,
  citation_label text,
  source_url text,
  embedding_model text,
  metadata jsonb,
  similarity double precision
)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  if query_embedding is null or extensions.vector_dims(query_embedding) <> 768 then
    raise exception 'query_embedding must contain exactly 768 dimensions';
  end if;
  if (query_embedding operator(extensions.<#>) query_embedding) = 0 then
    raise exception 'query_embedding must have a nonzero norm';
  end if;
  if match_count is null or match_count < 1 or match_count > 30 then
    raise exception 'match_count must be between 1 and 30';
  end if;
  if match_threshold is null or not (match_threshold between -1 and 1) then
    raise exception 'match_threshold must be between -1 and 1';
  end if;
  if filter_embedding_model is null or length(trim(filter_embedding_model)) = 0 then
    raise exception 'filter_embedding_model is required; embedding spaces must not be mixed';
  end if;

  return query
    select d.id, d.source_chunk_id, d.title, d.authors_or_org, d.year, d.topic,
      d.evidence_level, d.content_en, d.content_ar, d.citation_label, d.source_url,
      d.embedding_model, d.metadata,
      (1 - (d.embedding operator(extensions.<=>) query_embedding))::double precision
    from public.rag_documents as d
    where d.embedding is not null
      and d.source_chunk_id is not null
      and d.embedding_model = filter_embedding_model
      and (filter_topic is null or d.topic = filter_topic)
      and 1 - (d.embedding operator(extensions.<=>) query_embedding) >= match_threshold
    order by d.embedding operator(extensions.<=>) query_embedding
    limit match_count;
end;
$$;

revoke all on function public.match_rag_documents(extensions.vector, integer,
  double precision, text, text) from public, anon, authenticated;
grant execute on function public.match_rag_documents(extensions.vector, integer,
  double precision, text, text) to service_role;

comment on function public.match_rag_documents(extensions.vector, integer,
  double precision, text, text) is
  'Server-only cosine retrieval. Embed queries with RETRIEVAL_QUERY, the same model and 768 dimensions.';

commit;
