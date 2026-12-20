-- Forward-only Phase 2A pilot; no legacy values are backfilled or replaced.
begin;

alter table public.profiles
  add column phase1_profile jsonb,
  add column phase1_revision bigint,
  add constraint profiles_phase1_pair check (
    (phase1_profile is null and phase1_revision is null) or
    (phase1_profile is not null and phase1_revision is not null
      and phase1_revision between 1 and 9007199254740991
      and jsonb_typeof(phase1_profile) = 'object'
      and (phase1_profile->>'userId') is not distinct from user_id::text
      and (phase1_profile->'schemaVersion') is not distinct from '1'::jsonb
      and (phase1_profile->'revision') is not distinct from to_jsonb(phase1_revision))
  );

-- Table-wide grants from 0001 would otherwise include these new columns.
-- Preserve all existing column writes, including legacy preference upserts.
revoke insert, update on public.profiles from public, anon, authenticated;
do $$
declare v_columns text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into v_columns
    from pg_attribute where attrelid = 'public.profiles'::regclass
      and attnum > 0 and not attisdropped
      and attname not in ('phase1_profile', 'phase1_revision');
  execute 'grant insert (' || v_columns || '), update (' || v_columns || ') on public.profiles to authenticated';
end;
$$;

-- Prevent deletion/reinsertion from resetting an established revision.
-- Administrative account deletion/cascades still run as the trusted DB role.
create function public.protect_phase1_profile_delete()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') and old.phase1_revision is not null then
    raise exception 'A revision-controlled profile cannot be deleted directly' using errcode = '42501';
  end if;
  return old;
end;
$$;
create trigger protect_phase1_profile_delete before delete on public.profiles
  for each row execute function public.protect_phase1_profile_delete();
revoke all on function public.protect_phase1_profile_delete() from public, anon, authenticated;

create table public.command_receipts (
  receipt_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  command_id uuid not null,
  command_type text not null check (command_type = 'profile.update-display-name'),
  schema_version integer not null check (schema_version = 1),
  command_created_at timestamptz not null,
  payload_fingerprint text not null check (payload_fingerprint ~ '^[0-9a-f]{64}$'),
  outcome text not null check (outcome in ('processing', 'applied', 'conflict', 'rejected')),
  result jsonb,
  error_code text,
  resulting_revision bigint check (resulting_revision between 1 and 9007199254740991),
  created_at timestamptz not null default clock_timestamp(),
  processed_at timestamptz,
  unique (user_id, command_id),
  check (result is null or jsonb_typeof(result) = 'object')
);
create index command_receipts_user_created_idx on public.command_receipts(user_id, created_at desc);
alter table public.command_receipts enable row level security;
revoke all on public.command_receipts from public, anon, authenticated;
grant select on public.command_receipts to authenticated;
create policy "command receipts owner read" on public.command_receipts
  for select to authenticated using ((select auth.uid()) = user_id);

-- A reservation is visible only within its transaction. An incomplete receipt
-- must never commit, even if future code accidentally returns too early.
create function public.require_final_command_receipt()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.command_receipts r where r.receipt_id = new.receipt_id
    and (r.outcome = 'processing' or r.result is null or r.processed_at is null)) then
    raise exception 'A command receipt must be finalized' using errcode = '23514';
  end if;
  return null;
end;
$$;
create constraint trigger command_receipt_finalized after insert or update on public.command_receipts
  deferrable initially deferred for each row execute function public.require_final_command_receipt();
revoke all on function public.require_final_command_receipt() from public, anon, authenticated;

create function public.apply_profile_command(
  p_command_id uuid, p_command_type text, p_expected_revision bigint,
  p_created_at timestamptz, p_schema_version integer, p_payload jsonb
)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  v_owner uuid := auth.uid();
  v_previous public.command_receipts%rowtype;
  v_receipt_id uuid;
  v_fingerprint text;
  v_name text;
  v_units integer;
  v_inserted integer;
  v_revision bigint;
  v_now timestamptz;
  v_outcome text;
  v_code text;
  v_result jsonb;
  v_receipt jsonb;
  v_unknown jsonb := '{"status":"unknown","reason":"not_provided"}'::jsonb;
  v_base jsonb;
  v_field jsonb;
begin
  if v_owner is null then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'unauthenticated', 'message', 'Sign in to update your profile.'));
  end if;
  -- Validate the complete supported payload at the DB boundary too: browsers
  -- can call PostgREST RPCs directly. Extra keys and implicit defaults fail.
  if p_command_id is null
    or p_command_id::text !~ '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$'
    or p_command_type is distinct from 'profile.update-display-name'
    or p_schema_version is distinct from 1 or p_created_at is null or not isfinite(p_created_at)
    or p_created_at < '0001-01-01 AD'::timestamptz or p_created_at >= '10000-01-01 AD'::timestamptz
    or (p_expected_revision is not null and (p_expected_revision < 0 or p_expected_revision > 9007199254740991))
    or p_payload is null or jsonb_typeof(p_payload) is distinct from 'object'
    or jsonb_typeof(p_payload->'displayName') is distinct from 'string'
    or p_payload - 'displayName' <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input', 'message', 'The profile command is invalid.'));
  end if;
  v_name := p_payload->>'displayName';
  -- Match Phase 1 JavaScript string length (UTF-16 units) and trim whitespace.
  select coalesce(sum(case when ascii(ch) > 65535 then 2 else 1 end), 0) into v_units
    from regexp_split_to_table(v_name, '') as ch;
  if v_name = '' or v_units not between 1 and 200 or v_name <> btrim(v_name,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_input', 'message', 'Supply a normalized nonempty display name of at most 200 characters.'));
  end if;

  -- Built-in PostgreSQL SHA-256, without an extension or a process-local cache.
  -- Identity covers normalized payload, revision, type, schema and creation time.
  v_fingerprint := encode(sha256(convert_to(jsonb_build_object(
    'type', p_command_type, 'schemaVersion', p_schema_version,
    'createdAt', p_created_at, 'expectedRevision', p_expected_revision,
    'payload', p_payload)::text, 'UTF8')), 'hex');
  insert into public.command_receipts(user_id, command_id, command_type, schema_version,
    command_created_at, payload_fingerprint, outcome)
    values(v_owner, p_command_id, p_command_type, p_schema_version, p_created_at, v_fingerprint, 'processing')
    on conflict (user_id, command_id) do nothing returning receipt_id into v_receipt_id;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    select * into strict v_previous from public.command_receipts
      where user_id = v_owner and command_id = p_command_id for update;
    if v_previous.payload_fingerprint <> v_fingerprint or v_previous.command_type <> p_command_type then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'idempotency_key_reuse', 'message', 'The command ID was already used with different command data.'));
    end if;
    return v_previous.result;
  end if;

  v_base := jsonb_build_object('schemaVersion', 1, 'userId', v_owner, 'revision', null,
    'personal', jsonb_build_object('displayName', v_unknown, 'age', v_unknown, 'height', v_unknown,
      'bodyWeight', v_unknown, 'preferredLanguage', v_unknown, 'measurementSystem', v_unknown,
      'timeZone', v_unknown, 'familyRole', v_unknown),
    'training', jsonb_build_object('experience', v_unknown, 'environment', v_unknown, 'availability', v_unknown),
    'goals', v_unknown, 'constraints', v_unknown);
  v_field := jsonb_build_object('status', 'known', 'value', v_name,
    'provenance', jsonb_build_object('source', 'user_reported', 'recordedOn', null));

  -- PostgreSQL rechecks this predicate after waiting for any concurrent writer.
  -- Only one command can consume a given revision (including explicit null).
  update public.profiles
    set phase1_revision = coalesce(phase1_revision, 0) + 1,
        phase1_profile = jsonb_set(jsonb_set(coalesce(phase1_profile, v_base),
          '{personal,displayName}', v_field), '{revision}', to_jsonb(coalesce(phase1_revision, 0) + 1))
    where user_id = v_owner and phase1_revision is not distinct from p_expected_revision
      and (phase1_revision is null or phase1_revision < 9007199254740991)
    returning phase1_revision into v_revision;
  if found then
    v_outcome := 'applied';
  else
    select phase1_revision into v_revision from public.profiles where user_id = v_owner;
    if not found then
      v_outcome := 'rejected'; v_code := 'profile_not_found';
    elsif v_revision = 9007199254740991 and p_expected_revision = v_revision then
      v_outcome := 'rejected'; v_code := 'revision_exhausted';
    else
      v_outcome := 'conflict'; v_code := 'conflict';
    end if;
  end if;
  v_now := clock_timestamp();
  v_receipt := jsonb_build_object('receiptId', v_receipt_id, 'commandId', p_command_id,
    'userId', v_owner, 'commandType', p_command_type, 'outcome', v_outcome,
    'resultingRevision', v_revision, 'commandCreatedAt', p_created_at, 'processedAt', v_now);
  if v_outcome = 'applied' then
    v_result := jsonb_build_object('ok', true, 'value', jsonb_build_object('receipt', v_receipt));
  elsif v_outcome = 'conflict' then
    v_result := jsonb_build_object('ok', false, 'receipt', v_receipt, 'error', jsonb_build_object(
      'code', v_code, 'message', 'The canonical profile revision changed.',
      'details', jsonb_build_object('entityId', v_owner, 'expectedRevision', p_expected_revision, 'currentRevision', v_revision)));
  else
    v_result := jsonb_build_object('ok', false, 'receipt', v_receipt, 'error', jsonb_build_object(
      'code', v_code, 'message', case when v_code = 'profile_not_found' then 'The profile does not exist.' else 'The profile revision cannot advance further.' end));
  end if;
  update public.command_receipts set outcome = v_outcome, result = v_result, error_code = v_code,
    resulting_revision = v_revision, processed_at = v_now where receipt_id = v_receipt_id;
  return v_result;
exception
  when integrity_constraint_violation then
    -- PL/pgSQL rolls back all changes in this block before handling the error.
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'constraint_failure', 'message', 'The command transaction could not be completed.'));
  when serialization_failure or deadlock_detected then raise;
  when others then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'persistence_failure', 'message', 'The command transaction could not be completed.'));
end;
$$;
revoke all on function public.apply_profile_command(uuid, text, bigint, timestamptz, integer, jsonb) from public, anon;
grant execute on function public.apply_profile_command(uuid, text, bigint, timestamptz, integer, jsonb) to authenticated;
commit;
