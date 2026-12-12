-- Apply in the Supabase SQL editor AFTER 0001_init_security_and_schema.sql.
-- Can also run after the AI/RAG branch's 0002; its retrieval RPC is preserved.
begin;

alter table public.workout_logs add column if not exists client_mutation_id uuid;
alter table public.daily_trackers add column if not exists client_mutation_id uuid;
create unique index if not exists workout_logs_owner_mutation_key
  on public.workout_logs (user_id, client_mutation_id);
create unique index if not exists daily_trackers_owner_mutation_key
  on public.daily_trackers (user_id, client_mutation_id);

-- Receipts must outlive retries: do not expire them while offline queues exist.
create table if not exists public.offline_mutation_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_mutation_id uuid not null,
  payload jsonb not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, client_mutation_id)
);
alter table public.offline_mutation_receipts enable row level security;
revoke all on public.offline_mutation_receipts from public, anon, authenticated;

-- A receipt and its update commit together; concurrent retries serialize on the
-- unique receipt key. Hydration deltas preserve increments from other devices.
create or replace function public.apply_daily_tracker_mutation(
  p_user_id uuid,
  p_client_mutation_id uuid,
  p_tracked_on date,
  p_water_ml_delta integer default 0,
  p_creatine_g numeric default null,
  p_protein_g numeric default null,
  p_calories integer default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
  v_previous_payload jsonb;
  v_result jsonb;
  v_inserted integer;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'Authentication owner mismatch' using errcode = '42501';
  end if;
  if p_client_mutation_id is null or p_tracked_on is null
    or p_water_ml_delta is null or p_water_ml_delta not between -1000000 and 1000000
    or (p_creatine_g is not null and not (p_creatine_g between 0 and 100))
    or (p_protein_g is not null and not (p_protein_g between 0 and 9999.99))
    or (p_calories is not null and p_calories not between 0 and 100000) then
    raise exception 'Invalid tracker mutation' using errcode = '22023';
  end if;
  v_payload := jsonb_build_object(
    'tracked_on', p_tracked_on, 'water_ml_delta', p_water_ml_delta,
    'creatine_g', p_creatine_g, 'protein_g', p_protein_g, 'calories', p_calories
  );
  insert into public.offline_mutation_receipts(user_id, client_mutation_id, payload)
    values (p_user_id, p_client_mutation_id, v_payload)
    on conflict (user_id, client_mutation_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select r.payload, r.result into v_previous_payload, v_result
      from public.offline_mutation_receipts r
      where r.user_id = p_user_id and r.client_mutation_id = p_client_mutation_id;
    if v_previous_payload is distinct from v_payload then
      raise exception 'Mutation key cannot be reused with a different payload' using errcode = '22023';
    end if;
    -- A response can be lost before another device updates the same day. Return
    -- today's current totals, so an idempotent replay cannot roll the cache back.
    select to_jsonb(tracker) into v_result from public.daily_trackers tracker
      where tracker.user_id = p_user_id and tracker.tracked_on = p_tracked_on;
    return v_result;
  end if;

  insert into public.daily_trackers as tracker (
    user_id, tracked_on, water_ml, creatine_g, protein_g, calories, client_mutation_id
  ) values (
    p_user_id, p_tracked_on, greatest(0, p_water_ml_delta),
    coalesce(p_creatine_g, 0), coalesce(p_protein_g, 0), coalesce(p_calories, 0), p_client_mutation_id
  ) on conflict (user_id, tracked_on) do update set
    water_ml = greatest(0, tracker.water_ml + p_water_ml_delta),
    creatine_g = coalesce(p_creatine_g, tracker.creatine_g),
    protein_g = coalesce(p_protein_g, tracker.protein_g),
    calories = coalesce(p_calories, tracker.calories),
    client_mutation_id = p_client_mutation_id
  returning to_jsonb(tracker) into v_result;

  update public.offline_mutation_receipts set result = v_result
    where user_id = p_user_id and client_mutation_id = p_client_mutation_id;
  return v_result;
end;
$$;
revoke all on function public.apply_daily_tracker_mutation(uuid, uuid, date, integer, numeric, numeric, integer)
  from public, anon;
grant execute on function public.apply_daily_tracker_mutation(uuid, uuid, date, integer, numeric, numeric, integer)
  to authenticated;

-- A shared, atomic per-user limiter works across server instances and restarts.
create table if not exists public.ai_rate_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null check (scope in ('generate-plan', 'coach')),
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (user_id, scope)
);
alter table public.ai_rate_limits enable row level security;
revoke all on public.ai_rate_limits from public, anon, authenticated;

create or replace function public.consume_ai_rate_limit(
  p_user_id uuid, p_scope text, p_limit integer, p_window_seconds integer
)
returns table(allowed boolean, retry_after_seconds integer)
language plpgsql security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window interval;
  v_row public.ai_rate_limits%rowtype;
begin
  if p_user_id is null or p_scope is null or p_scope not in ('generate-plan', 'coach')
    or p_limit is null or p_limit not between 1 and 1000
    or p_window_seconds is null or p_window_seconds not between 1 and 86400 then
    raise exception 'Invalid rate limit parameters' using errcode = '22023';
  end if;
  v_window := make_interval(secs => p_window_seconds);
  insert into public.ai_rate_limits as limiter(user_id, scope, window_started_at, request_count)
    values (p_user_id, p_scope, v_now, 1)
    on conflict (user_id, scope) do update set
      window_started_at = case when limiter.window_started_at + v_window <= v_now
        then v_now else limiter.window_started_at end,
      request_count = case when limiter.window_started_at + v_window <= v_now
        then 1 else least(limiter.request_count + 1, p_limit + 1) end
    returning * into v_row;
  return query select v_row.request_count <= p_limit,
    greatest(1, ceil(extract(epoch from (v_row.window_started_at + v_window - v_now)))::integer);
end;
$$;
revoke all on function public.consume_ai_rate_limit(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_rate_limit(uuid, text, integer, integer) to service_role;

-- Supply retrieval on the foundation schema, without replacing the RAG branch's
-- richer function or introducing overloads that make PostgREST RPC ambiguous.
do $setup$
begin
  if to_regprocedure('public.match_rag_documents(extensions.vector,integer,double precision,text,text)') is null then
    execute $definition$
      create function public.match_rag_documents(
        query_embedding extensions.vector(768),
        match_count integer default 6,
        match_threshold double precision default 0.45,
        filter_topic text default null,
        filter_embedding_model text default 'gemini-embedding-001'
      ) returns table(id uuid, title text, content text, source text, source_url text, similarity double precision)
      language plpgsql stable security invoker set search_path = ''
      as $body$
      begin
        if query_embedding is null or extensions.vector_dims(query_embedding) <> 768
          or (query_embedding operator(extensions.<#>) query_embedding) = 0
          or match_count is null or match_count not between 1 and 30
          or match_threshold is null or not (match_threshold between -1 and 1)
          or filter_embedding_model is null or length(trim(filter_embedding_model)) = 0 then
          raise exception 'Invalid retrieval parameters' using errcode = '22023';
        end if;
        return query select d.id, d.title, d.content, d.source, d.source_url,
          (1 - (d.embedding operator(extensions.<=>) query_embedding))::double precision
          from public.rag_documents d
          where d.embedding is not null
            and coalesce(d.metadata->>'embedding_model', 'gemini-embedding-001') = filter_embedding_model
            and (filter_topic is null or d.metadata->>'topic' = filter_topic)
            and 1 - (d.embedding operator(extensions.<=>) query_embedding) >= match_threshold
          order by d.embedding operator(extensions.<=>) query_embedding
          limit match_count;
      end;
      $body$
    $definition$;
  end if;
end;
$setup$;
revoke all on function public.match_rag_documents(extensions.vector, integer, double precision, text, text)
  from public, anon, authenticated;
grant execute on function public.match_rag_documents(extensions.vector, integer, double precision, text, text) to service_role;

notify pgrst, 'reload schema';
commit;
