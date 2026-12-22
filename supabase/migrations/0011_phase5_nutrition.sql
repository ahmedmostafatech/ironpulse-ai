-- Phase 5: additive, owner-scoped nutrition aggregates and atomic receipts.
-- Domain calculations run in the authenticated TypeScript server. Only that
-- trusted server can commit; browser roles have owner-scoped SELECT access.
begin;

create table public.nutrition_records (
  id uuid primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  entity_type text not null check (entity_type in ('food', 'recipe', 'meal', 'goals')),
  revision bigint not null check (revision between 1 and 9007199254740991),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  updated_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint nutrition_record_identity check (
    document->>'schemaVersion' is not distinct from '1'
    and document->>'id' is not distinct from id::text
    and document->>'ownerUserId' is not distinct from owner_user_id::text
    and document->>'kind' is not distinct from entity_type),
  constraint nutrition_goals_identity check (entity_type <> 'goals' or id = owner_user_id)
);
create index nutrition_records_owner_type_updated_idx
  on public.nutrition_records(owner_user_id, entity_type, updated_at desc, id);
create unique index nutrition_records_owner_goals_idx
  on public.nutrition_records(owner_user_id) where entity_type = 'goals';

-- Receipts also preserve rejected creates, so entity_id intentionally has no
-- aggregate FK. Accepted state and its receipt still commit in one transaction.
create table public.nutrition_operations (
  operation_id uuid primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  entity_id uuid not null,
  entity_type text not null check (entity_type in ('food', 'recipe', 'meal', 'goals')),
  expected_revision bigint check (expected_revision between 1 and 9007199254740991),
  revision_after bigint check (revision_after between 1 and 9007199254740991),
  operation jsonb not null check (jsonb_typeof(operation) = 'object'),
  outcome text not null check (outcome in ('applied', 'conflict', 'rejected')),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null,
  processed_at timestamptz not null default clock_timestamp(),
  check ((outcome = 'applied') = (revision_after is not null))
);
create index nutrition_operations_owner_entity_idx
  on public.nutrition_operations(owner_user_id, entity_id, processed_at, operation_id);
create unique index nutrition_operations_accepted_revision_idx
  on public.nutrition_operations(entity_id, revision_after) where outcome = 'applied';

alter table public.nutrition_records enable row level security;
alter table public.nutrition_operations enable row level security;
revoke all on public.nutrition_records, public.nutrition_operations from public, anon, authenticated, service_role;
grant select on public.nutrition_records, public.nutrition_operations to authenticated, service_role;
create policy "nutrition records owner read" on public.nutrition_records
  for select to authenticated using ((select auth.uid()) = owner_user_id);
create policy "nutrition operations owner read" on public.nutrition_operations
  for select to authenticated using ((select auth.uid()) = owner_user_id);

create function public.commit_nutrition_operation(
  p_owner uuid, p_operation jsonb, p_state jsonb, p_error jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  v_id uuid;
  v_entity uuid;
  v_type text;
  v_expected bigint;
  v_created timestamptz;
  v_processed timestamptz := clock_timestamp();
  v_previous public.nutrition_operations%rowtype;
  v_current public.nutrition_records%rowtype;
  v_state jsonb;
  v_result jsonb;
  v_outcome text;
  v_after bigint;
begin
  if p_owner is null or jsonb_typeof(p_operation) is distinct from 'object'
    or p_operation->>'schemaVersion' is distinct from '1'
    or p_operation->>'type' is distinct from 'nutrition.put'
    or p_operation->>'ownerUserId' is distinct from p_owner::text
    or jsonb_typeof(p_operation#>'{payload,document}') is distinct from 'object' then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;
  v_id := (p_operation->>'operationId')::uuid;
  v_entity := (p_operation->>'entityId')::uuid;
  v_type := p_operation->>'entityType';
  v_expected := (p_operation->>'expectedRevision')::bigint;
  v_created := (p_operation->>'createdAt')::timestamptz;
  if v_id is null or v_entity is null or v_created is null or v_type is null
    or v_type not in ('food','recipe','meal','goals')
    or not (p_operation ? 'expectedRevision')
    or (v_expected is not null and (v_expected < 1 or v_expected > 9007199254740991)) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  end if;

  -- Identity first, aggregate second, always in this order. Concurrent creates
  -- and duplicate deliveries serialize before either row necessarily exists.
  perform pg_catalog.pg_advisory_xact_lock(5101, pg_catalog.hashtext(v_id::text));
  perform pg_catalog.pg_advisory_xact_lock(5102, pg_catalog.hashtext(v_entity::text));
  select * into v_previous from public.nutrition_operations where operation_id = v_id;
  if found then
    if v_previous.owner_user_id <> p_owner or v_previous.entity_id <> v_entity
      or v_previous.operation <> p_operation then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'idempotency_key_reuse'));
    end if;
    return v_previous.result;
  end if;
  select * into v_current from public.nutrition_records where id = v_entity for update;
  if found and (v_current.owner_user_id <> p_owner or v_current.entity_type <> v_type) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'entity_not_found'));
  end if;
  if v_current.id is not null then
    v_state := jsonb_build_object('id', v_current.id, 'owner_user_id', p_owner,
      'entity_type', v_type, 'revision', v_current.revision, 'document', v_current.document,
      'updated_at', v_current.document->>'updatedAt');
  end if;
  if (v_current.id is null and v_expected is not null)
    or (v_current.id is not null and (v_expected is null or v_expected <> v_current.revision)) then
    v_outcome := 'conflict';
    v_result := jsonb_build_object('ok', false, 'protocolVersion', 1,
      'error', jsonb_build_object('code', 'conflict'), 'currentRevision', v_current.revision, 'state', v_state);
  elsif p_error is not null then
    if jsonb_typeof(p_error) is distinct from 'object' or p_error->>'code' is null then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    v_outcome := 'rejected';
    v_result := jsonb_build_object('ok', false, 'protocolVersion', 1, 'error', p_error);
  else
    v_after := coalesce(v_current.revision, 0) + 1;
    if jsonb_typeof(p_state) is distinct from 'object'
      or p_state->>'id' is distinct from v_entity::text
      or p_state->>'owner_user_id' is distinct from p_owner::text
      or p_state->>'entity_type' is distinct from v_type
      or (p_state->>'revision')::bigint is distinct from v_after
      or v_after > 9007199254740991
      or p_state#>>'{document,id}' is distinct from v_entity::text
      or p_state#>>'{document,ownerUserId}' is distinct from p_owner::text
      or p_state#>>'{document,kind}' is distinct from v_type
      or p_state#>>'{document,schemaVersion}' is distinct from '1'
      or p_state#>>'{document,updatedAt}' is distinct from p_operation->>'createdAt'
      or p_state->>'updated_at' is distinct from p_operation->>'createdAt'
      or (v_current.id is not null and p_state#>>'{document,createdAt}' is distinct from v_current.document->>'createdAt') then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
    end if;
    insert into public.nutrition_records(id,owner_user_id,entity_type,revision,document,updated_at)
      values(v_entity,p_owner,v_type,v_after,p_state->'document',v_created)
      on conflict(id) do update set revision=excluded.revision,document=excluded.document,updated_at=excluded.updated_at;
    v_outcome := 'applied';
    v_result := jsonb_build_object('ok', true, 'protocolVersion', 1, 'operation', p_operation, 'state', p_state,
      'receipt', jsonb_build_object('receiptId',v_id,'operationId',v_id,'entityId',v_entity,'entityType',v_type,
        'ownerUserId',p_owner,'revisionBefore',v_expected,'resultingRevision',v_after,
        'processedAt',to_char(v_processed at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  end if;
  insert into public.nutrition_operations(operation_id,owner_user_id,entity_id,entity_type,expected_revision,
    revision_after,operation,outcome,result,created_at,processed_at)
    values(v_id,p_owner,v_entity,v_type,v_expected,v_after,p_operation,v_outcome,v_result,v_created,v_processed);
  return v_result;
exception
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input'));
  when integrity_constraint_violation then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'constraint_failure'));
  when others then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'persistence_failure'));
end;
$$;
revoke all on function public.commit_nutrition_operation(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.commit_nutrition_operation(uuid,jsonb,jsonb,jsonb) to service_role;
commit;
