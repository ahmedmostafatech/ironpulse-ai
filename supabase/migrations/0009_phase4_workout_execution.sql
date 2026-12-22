-- Phase 4 durable workout execution.
-- This migration is intentionally additive and must be applied to a controlled
-- Supabase environment before enabling remote workout synchronization.
begin;

create table if not exists public.workout_sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Kept as a reference value only: sessions remain interpretable if the plan
  -- is later deleted or was created offline before its plan syncs.
  source_plan_id uuid,
  status text not null check (status in ('active', 'paused', 'completed', 'cancelled')),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  state jsonb not null check (jsonb_typeof(state) = 'object'),
  revision bigint not null check (revision between 1 and 9007199254740991),
  started_at timestamptz not null,
  updated_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint workout_sessions_snapshot_identity check ((snapshot->>'sessionId') = id::text),
  constraint workout_sessions_state_identity check ((state->>'sessionId') = id::text)
);

create index if not exists workout_sessions_user_updated_idx
  on public.workout_sessions(user_id, updated_at desc);
create index if not exists workout_sessions_user_status_idx
  on public.workout_sessions(user_id, status);

create table if not exists public.workout_session_operations (
  operation_id uuid primary key,
  session_id uuid not null references public.workout_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  expected_revision bigint,
  operation jsonb not null check (jsonb_typeof(operation) = 'object'),
  outcome text not null check (outcome in ('applied', 'conflict', 'rejected')),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null,
  processed_at timestamptz not null default clock_timestamp(),
  unique (user_id, operation_id)
);

create index if not exists workout_session_operations_session_created_idx
  on public.workout_session_operations(user_id, session_id, created_at);

alter table public.workout_sessions enable row level security;
alter table public.workout_session_operations enable row level security;
revoke all on public.workout_sessions, public.workout_session_operations from public, anon, authenticated;
grant select on public.workout_sessions, public.workout_session_operations to authenticated;

drop policy if exists "workout sessions owner read" on public.workout_sessions;
create policy "workout sessions owner read" on public.workout_sessions
  for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "workout session operations owner read" on public.workout_session_operations;
create policy "workout session operations owner read" on public.workout_session_operations
  for select to authenticated using ((select auth.uid()) = user_id);

create or replace function public.apply_workout_session_operation(
  p_session_id uuid,
  p_operation jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_owner uuid := auth.uid();
  v_operation_id uuid;
  v_operation_owner uuid;
  v_type text;
  v_expected bigint;
  v_created timestamptz;
  v_materialized jsonb;
  v_snapshot jsonb;
  v_session public.workout_sessions%rowtype;
  v_previous public.workout_session_operations%rowtype;
  v_result jsonb;
  v_receipt jsonb;
  v_outcome text;
begin
  if v_owner is null then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'unauthenticated'));
  end if;
  if p_session_id is null or p_operation is null or jsonb_typeof(p_operation) <> 'object'
    or p_operation->>'schemaVersion' <> '1'
    or (p_operation->>'operationId') is null
    or (p_operation->>'sessionId') is distinct from p_session_id::text
    or (p_operation->>'ownerUserId') is distinct from v_owner::text
    or (p_operation->>'type') is null
    or (p_operation->>'createdAt') is null
    or (p_operation->'materializedState') is null
    or jsonb_typeof(p_operation->'materializedState') <> 'object' then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;

  v_operation_id := (p_operation->>'operationId')::uuid;
  v_operation_owner := (p_operation->>'ownerUserId')::uuid;
  v_type := p_operation->>'type';
  v_created := (p_operation->>'createdAt')::timestamptz;
  v_materialized := p_operation->'materializedState';
  v_snapshot := p_operation#>'{payload,snapshot}';
  if v_operation_owner <> v_owner
    or (v_materialized->>'sessionId') is distinct from p_session_id::text
    or (v_materialized->>'schemaVersion') <> '1'
    or (v_materialized->>'revision') is null
    or jsonb_typeof(v_materialized->'exercises') <> 'array'
    or jsonb_typeof(v_materialized->'lastOperationByKey') <> 'object'
    or (v_materialized->>'status') not in ('active', 'paused', 'completed', 'cancelled')
    or v_type not in ('session.create', 'session.pause', 'session.resume', 'session.complete',
      'session.cancel', 'set.complete', 'set.edit', 'exercise.skip', 'exercise.replace', 'operation.undo') then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;
  if p_operation->>'expectedRevision' is not null then
    v_expected := (p_operation->>'expectedRevision')::bigint;
  end if;

  -- Idempotency is durable. A retry returns exactly the original result; a
  -- reused UUID with different bytes is rejected instead of being overwritten.
  select * into v_previous from public.workout_session_operations
    where operation_id = v_operation_id and user_id = v_owner for update;
  if found then
    if v_previous.operation <> p_operation then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'idempotency_key_reuse'));
    end if;
    return v_previous.result;
  end if;

  if v_type = 'session.create' then
    if v_expected is not null or v_snapshot is null or jsonb_typeof(v_snapshot) <> 'object'
      or jsonb_typeof(v_snapshot->'exercises') <> 'array'
      or (v_snapshot->>'sessionId') is distinct from p_session_id::text
      or (v_materialized->>'revision')::bigint <> 1 then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    select * into v_session from public.workout_sessions where id = p_session_id for update;
    if found then
      if v_session.user_id <> v_owner then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'unauthorized'));
      end if;
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'conflict'),
        'currentRevision', v_session.revision, 'state', v_session.state);
    end if;
    insert into public.workout_sessions(id, user_id, source_plan_id, status, snapshot, state,
      revision, started_at, updated_at)
    values (p_session_id, v_owner,
      case when v_snapshot->>'sourcePlanId' ~ '^[0-9a-fA-F-]{36}$' then (v_snapshot->>'sourcePlanId')::uuid else null end,
      v_materialized->>'status', v_snapshot, v_materialized,
      (v_materialized->>'revision')::bigint, (v_materialized->>'startedAt')::timestamptz,
      (v_materialized->>'updatedAt')::timestamptz);
  else
    select * into v_session from public.workout_sessions where id = p_session_id and user_id = v_owner for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'session_not_found'));
    end if;
    if v_expected is null or v_expected <> v_session.revision then
      v_result := jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'conflict'),
        'currentRevision', v_session.revision, 'state', v_session.state);
      insert into public.workout_session_operations(operation_id, session_id, user_id, expected_revision,
        operation, outcome, result, created_at)
      values (v_operation_id, p_session_id, v_owner, v_expected, p_operation, 'conflict', v_result, v_created);
      return v_result;
    end if;
    if (v_materialized->>'revision')::bigint <> v_session.revision + 1 then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    update public.workout_sessions set state = v_materialized,
      status = v_materialized->>'status', revision = (v_materialized->>'revision')::bigint,
      updated_at = (v_materialized->>'updatedAt')::timestamptz
      where id = p_session_id and user_id = v_owner;
  end if;

  v_receipt := jsonb_build_object('receiptId', v_operation_id, 'operationId', v_operation_id,
    'sessionId', p_session_id, 'resultingRevision', (v_materialized->>'revision')::bigint,
    'processedAt', clock_timestamp());
  v_result := jsonb_build_object('ok', true, 'receipt', v_receipt, 'state', v_materialized);
  insert into public.workout_session_operations(operation_id, session_id, user_id, expected_revision,
    operation, outcome, result, created_at)
  values (v_operation_id, p_session_id, v_owner, v_expected, p_operation, 'applied', v_result, v_created);
  return v_result;
exception
  when unique_violation then
    select result into v_result from public.workout_session_operations
      where operation_id = v_operation_id and user_id = v_owner;
    if v_result is not null then return v_result; end if;
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'persistence_failure'));
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  when others then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'persistence_failure'));
end;
$$;

revoke all on function public.apply_workout_session_operation(uuid, jsonb) from public, anon;
grant execute on function public.apply_workout_session_operation(uuid, jsonb) to authenticated;

commit;
