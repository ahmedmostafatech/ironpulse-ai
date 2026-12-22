-- Phase 4.1: the shared TypeScript domain runs in the authenticated server API.
-- Only that trusted server may commit its result. Browser clients have no path
-- to replace materialized state. No historical operation or receipt is rewritten.
begin;

alter table public.workout_sessions
  add column if not exists history_start_revision bigint
    check (history_start_revision between 0 and 9007199254740991);
-- This is a history boundary, not a fabricated historical event. Existing
-- sessions remain readable, and only later hardened events can be undone.
update public.workout_sessions set history_start_revision = revision where history_start_revision is null;
alter table public.workout_session_operations
  add column if not exists protocol_version integer not null default 1 check (protocol_version in (1, 2)),
  add column if not exists revision_before bigint check (revision_before between 1 and 9007199254740991),
  add column if not exists revision_after bigint check (revision_after between 1 and 9007199254740991),
  add column if not exists event jsonb check (event is null or jsonb_typeof(event) = 'object'),
  add column if not exists undo_target_id uuid references public.workout_session_operations(operation_id),
  add column if not exists undone_by uuid references public.workout_session_operations(operation_id);

create unique index if not exists workout_sessions_id_owner_idx
  on public.workout_sessions(id, user_id);
alter table public.workout_session_operations
  add constraint workout_session_operations_session_owner_fk
  foreign key (session_id, user_id) references public.workout_sessions(id, user_id);
create unique index if not exists workout_session_operations_accepted_revision_idx
  on public.workout_session_operations(session_id, revision_after)
  where protocol_version = 2 and outcome = 'applied';
create unique index if not exists workout_session_operations_single_undo_idx
  on public.workout_session_operations(undo_target_id)
  where protocol_version = 2 and outcome = 'applied' and undo_target_id is not null;
create index if not exists workout_session_operations_history_idx
  on public.workout_session_operations(user_id, session_id, revision_after, operation_id)
  where protocol_version = 2 and outcome = 'applied';

-- Fail closed for older browsers. The existing endpoint must never keep a
-- state-replacement capability after the hardened server protocol is installed.
create or replace function public.apply_workout_session_operation(p_session_id uuid, p_operation jsonb)
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object('ok', false, 'error', jsonb_build_object('code',
    case when auth.uid() is null then 'unauthenticated' else 'protocol_upgrade_required' end));
$$;
revoke all on function public.apply_workout_session_operation(uuid, jsonb) from public, anon, authenticated;

create or replace function public.commit_workout_session_operation(
  p_owner uuid,
  p_operation jsonb,
  p_state jsonb,
  p_event jsonb,
  p_snapshot jsonb default null,
  p_error jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  v_id uuid;
  v_session_id uuid;
  v_expected bigint;
  v_type text;
  v_created timestamptz;
  v_processed timestamptz := clock_timestamp();
  v_current public.workout_sessions%rowtype;
  v_previous public.workout_session_operations%rowtype;
  v_target public.workout_session_operations%rowtype;
  v_target_id uuid;
  v_result jsonb;
  v_receipt jsonb;
  v_event jsonb;
  v_outcome text;
  v_before bigint;
  v_after bigint;
begin
  if p_owner is null or p_operation is null or jsonb_typeof(p_operation) <> 'object'
    or p_operation->>'schemaVersion' is distinct from '1'
    or p_operation->>'ownerUserId' is distinct from p_owner::text
    or jsonb_typeof(p_operation->'payload') is distinct from 'object'
    or p_operation ? 'materializedState' then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;
  v_id := (p_operation->>'operationId')::uuid;
  v_session_id := (p_operation->>'sessionId')::uuid;
  v_expected := (p_operation->>'expectedRevision')::bigint;
  v_type := p_operation->>'type';
  v_created := (p_operation->>'createdAt')::timestamptz;
  if v_id is null or v_session_id is null or v_created is null or v_type is null
    or v_type not in ('session.create', 'session.pause', 'session.resume', 'session.complete',
      'session.cancel', 'set.complete', 'set.edit', 'exercise.skip', 'exercise.replace', 'operation.undo') then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;

  -- Always lock operation identity before session identity. This serializes
  -- duplicate deliveries even before a session/receipt exists. Hash collisions
  -- only cause extra serialization; they do not change identity comparisons.
  perform pg_catalog.pg_advisory_xact_lock(4101, pg_catalog.hashtext(v_id::text));
  perform pg_catalog.pg_advisory_xact_lock(4102, pg_catalog.hashtext(v_session_id::text));
  select * into v_previous from public.workout_session_operations where operation_id = v_id;
  if found then
    if v_previous.user_id <> p_owner or v_previous.session_id <> v_session_id
      or v_previous.operation <> p_operation then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'idempotency_key_reuse'));
    end if;
    return v_previous.result;
  end if;

  select * into v_current from public.workout_sessions where id = v_session_id for update;
  if found and v_current.user_id <> p_owner then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'session_not_found'));
  end if;
  if v_current.id is null and v_type <> 'session.create' then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'session_not_found'));
  end if;
  if (v_type = 'session.create' and v_expected is not null)
    or (v_type <> 'session.create' and (v_expected is null or v_expected < 1 or v_expected > 9007199254740991)) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;

  v_before := v_current.revision;
  if (v_type = 'session.create' and v_current.id is not null)
    or (v_type <> 'session.create' and v_expected <> v_current.revision) then
    v_outcome := 'conflict';
    v_result := jsonb_build_object('ok', false, 'protocolVersion', 2,
      'error', jsonb_build_object('code', 'conflict'),
      'currentRevision', v_current.revision, 'state', v_current.state);
  elsif p_error is not null then
    -- Domain rejections can only be recorded for an existing owned session.
    -- A rejected create has no session FK target and leaves no mutation.
    if v_current.id is null then
      return jsonb_build_object('ok', false, 'protocolVersion', 2, 'error', p_error);
    end if;
    v_outcome := 'rejected';
    v_result := jsonb_build_object('ok', false, 'protocolVersion', 2, 'error', p_error);
  else
    if p_state is null or jsonb_typeof(p_state) <> 'object' or p_event is null
      or jsonb_typeof(p_event) <> 'object'
      or p_state->>'sessionId' is distinct from v_session_id::text
      or p_state->>'schemaVersion' is distinct from '1'
      or p_state->>'status' not in ('active', 'paused', 'completed', 'cancelled')
      or p_event->>'id' is distinct from v_id::text
      or p_event->>'sessionId' is distinct from v_session_id::text
      or p_event->>'ownerUserId' is distinct from p_owner::text
      or p_event->'operation' is distinct from p_operation then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    v_after := case when v_type = 'session.create' then 1 else v_current.revision + 1 end;
    if v_after > 9007199254740991 or (p_state->>'revision')::bigint is distinct from v_after then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    if v_type = 'session.create' then
      if p_snapshot is null or jsonb_typeof(p_snapshot) <> 'object'
        or p_snapshot->>'sessionId' is distinct from v_session_id::text
        or p_snapshot is distinct from p_operation#>'{payload,snapshot}' then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
      end if;
      insert into public.workout_sessions(id, user_id, source_plan_id, status, snapshot, state,
        revision, started_at, updated_at, history_start_revision)
      values (v_session_id, p_owner, (p_snapshot->>'sourcePlanId')::uuid, p_state->>'status',
        p_snapshot, p_state, v_after, (p_state->>'startedAt')::timestamptz,
        (p_state->>'updatedAt')::timestamptz, 0);
    else
      if v_type = 'operation.undo' then
        v_target_id := (p_operation#>>'{payload,targetOperationId}')::uuid;
        select * into v_target from public.workout_session_operations
          where operation_id = v_target_id and session_id = v_session_id and user_id = p_owner;
        if not found or v_target.protocol_version <> 2 or v_target.outcome <> 'applied'
          or v_target.event is null or v_target.event->'inverse' = 'null'::jsonb
          or v_target.event->'inverse' is null or v_target.undone_by is not null then
          return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'operation_not_undoable'));
        end if;
      end if;
      update public.workout_sessions set state = p_state, status = p_state->>'status', revision = v_after,
        updated_at = (p_state->>'updatedAt')::timestamptz,
        history_start_revision = coalesce(history_start_revision, v_before)
        where id = v_session_id and user_id = p_owner;
    end if;
    v_event := p_event || jsonb_build_object('status', 'synced', 'undoneBy', null);
    v_receipt := jsonb_build_object('receiptId', v_id, 'operationId', v_id,
      'sessionId', v_session_id, 'ownerUserId', p_owner, 'revisionBefore', v_before,
      'resultingRevision', v_after, 'processedAt', v_processed);
    v_result := jsonb_build_object('ok', true, 'protocolVersion', 2, 'operation', p_operation,
      'event', v_event, 'receipt', v_receipt, 'state', p_state);
    v_outcome := 'applied';
  end if;

  insert into public.workout_session_operations(operation_id, session_id, user_id,
    expected_revision, operation, outcome, result, created_at, processed_at,
    protocol_version, revision_before, revision_after, event, undo_target_id)
  values (v_id, v_session_id, p_owner, v_expected, p_operation, v_outcome, v_result,
    v_created, v_processed, 2, v_before, case when v_outcome = 'applied' then v_after else null end,
    v_event, v_target_id);
  if v_target_id is not null then
    update public.workout_session_operations set undone_by = v_id,
      event = event || jsonb_build_object('undoneBy', v_id)
      where operation_id = v_target_id and user_id = p_owner and session_id = v_session_id;
  end if;
  return v_result;
exception
  -- The exception block rolls back state, history and undo linkage together.
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  when integrity_constraint_violation then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'constraint_failure'));
  when others then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'persistence_failure'));
end;
$$;

revoke all on function public.commit_workout_session_operation(uuid,jsonb,jsonb,jsonb,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.commit_workout_session_operation(uuid,jsonb,jsonb,jsonb,jsonb,jsonb) to service_role;
grant select on public.workout_sessions, public.workout_session_operations to service_role;

commit;
