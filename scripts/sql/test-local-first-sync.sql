-- Rollback-only checks for migrations/20261203000000_local_first_sync.sql.
-- Run the whole file as ONE statement batch (e.g. Supabase MCP execute_sql) as
-- the postgres role, after the migration is applied. Plain SQL, no psql
-- meta-commands. Everything happens inside begin ... rollback, so it leaves no
-- data behind; an assertion failure aborts the batch with a message naming the
-- failed check.
--
-- PLACEHOLDERS (replace every occurrence before running; each appears once):
--   00000000-0000-0000-0000-00000000paid  -> a user with an active plan
--                                            (user_entitlement.entitled_until > now())
--   00000000-0000-0000-0000-000000unpaid  -> an existing auth.users id with NO active
--                                            plan (no row in user_entitlement, or
--                                            entitled_until <= now())
-- Left unreplaced, they are not valid uuids and the first cast fails.
--
-- Test rows use client_ids f1e57000-0000-4000-8000-000000000xxx and category
-- names "Sync Test Food 7f3a", so they cannot touch the users' real rows.

begin;

select set_config('test.paid_user',   '00000000-0000-0000-0000-00000000paid', true),
       set_config('test.unpaid_user', '00000000-0000-0000-0000-000000unpaid', true);

-- Schema: columns, triggers, indexes, and the wrapped plan check -------------
do $$
declare
  ledger regclass[] := array['public.expense', 'public.expense_category', 'public.budget',
                             'public.loan', 'public.loan_record']::regclass[];
  unwrapped text;
  wrapped int;
begin
  assert (select count(*) from pg_attribute
           where attrelid = any(ledger) and attname = 'updated_at' and attnotnull
             and atttypid = 'timestamptz'::regtype and not attisdropped) = 5,
    'schema: updated_at timestamptz not null missing on a ledger table';
  assert (select count(*) from pg_trigger
           where tgrelid = any(ledger) and not tgisinternal
             and tgfoid = 'public.set_updated_at()'::regprocedure) = 5,
    'schema: set_updated_at trigger missing on a ledger table';
  assert (select count(*) from pg_indexes
           where schemaname = 'public'
             and indexname in ('expense_user_updated_at_idx', 'expense_category_user_updated_at_idx',
                               'budget_user_updated_at_idx', 'loan_user_updated_at_idx',
                               'loan_record_user_updated_at_idx')) = 5,
    'schema: a <table>_user_updated_at_idx index is missing';

  -- no unwrapped has_active_plan in policies: strip every "SELECT has_active_plan()"
  -- (how pg_policies deparses the wrapped form); any call left is unwrapped.
  select string_agg(format('%s.%s', tablename, policyname), ', ') into unwrapped
  from pg_policies
  where regexp_replace(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
                       'select\s+(public\.)?has_active_plan\(\)', '', 'gi') ~ 'has_active_plan\(';
  assert unwrapped is null, 'no unwrapped has_active_plan in policies: ' || unwrapped;

  select count(*) into wrapped
  from pg_policies
  where schemaname = 'public'
    and (tablename, policyname) in (
      values ('expense', 'plan users insert own expenses'),
             ('expense', 'plan users update own expenses'),
             ('expense', 'plan users delete own expenses'),
             ('chat_session', 'plan users insert own sessions'),
             ('chat_session', 'plan users update own sessions'),
             ('chat_session', 'plan users delete own sessions'),
             ('chat_message', 'plan users delete own messages'),
             ('recurring_expense', 'plan users insert own recurring expenses'),
             ('recurring_expense', 'plan users update own recurring expenses'))
    and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~* 'select\s+(public\.)?has_active_plan\(\)';
  assert wrapped = 9, format('wrapped plan check: expected 9 recreated policies, found %s', wrapped);
end $$;

-- Another user's expense with the same client_id as the paid user's X below
-- (inserted as postgres, bypassing RLS). The paid user's delete must not reach it.
insert into public.expense (user_id, client_id, name, amount, is_expense, spend_date)
values (current_setting('test.unpaid_user')::uuid, 'f1e57000-0000-4000-8000-000000000e01',
        'sync test other user', 1, true, '2026-12-01T12:00:00');

-- Act as the paid user -------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('test.paid_user'), 'role', 'authenticated')::text,
                  true);

do $$
declare
  paid constant uuid := current_setting('test.paid_user')::uuid;
  cat_a constant uuid := 'f1e57000-0000-4000-8000-000000000c01';
  cat_b constant uuid := 'f1e57000-0000-4000-8000-000000000c02';
  x constant uuid := 'f1e57000-0000-4000-8000-000000000e01';
  y constant uuid := 'f1e57000-0000-4000-8000-000000000e02';
  res jsonb;
  ts timestamptz;
  row_id bigint;
begin
  -- seed: category "Sync Test Food 7f3a" and expense X named 'A'
  res := public.import_local_data(jsonb_build_object(
    'categories', jsonb_build_array(jsonb_build_object(
      'client_id', cat_a, 'name', 'Sync Test Food 7f3a', 'is_expense', true, 'dirty', true)),
    'expenses', jsonb_build_array(jsonb_build_object(
      'client_id', x, 'name', 'A', 'amount', 10, 'is_expense', true,
      'spend_date', '2026-12-01T12:00:00', 'category_client_id', cat_a, 'dirty', true))));
  assert (select name from public.expense where user_id = paid and client_id = x) = 'A',
    'seed: expense X was not inserted as A';

  -- updated_at bumps on update (now() is fixed in a transaction, so prove the
  -- trigger overrides an explicit old value)
  update public.expense set amount = 11, updated_at = '2000-01-01'
   where user_id = paid and client_id = x
  returning updated_at into ts;
  assert ts = now(), format('updated_at bumps on update: got %s', ts);

  -- clean row never overwrites cloud
  res := public.import_local_data(jsonb_build_object(
    'expenses', jsonb_build_array(jsonb_build_object(
      'client_id', x, 'name', 'B', 'amount', 10, 'is_expense', true,
      'spend_date', '2026-12-01T12:00:00', 'category_client_id', cat_a, 'dirty', false))));
  assert (select name from public.expense where user_id = paid and client_id = x) = 'A',
    'clean row never overwrites cloud: X changed';

  -- dirty row overwrites cloud
  res := public.import_local_data(jsonb_build_object(
    'expenses', jsonb_build_array(jsonb_build_object(
      'client_id', x, 'name', 'B', 'amount', 12, 'is_expense', true,
      'spend_date', '2026-12-01T12:00:00', 'category_client_id', cat_a, 'dirty', true))));
  assert (select name from public.expense where user_id = paid and client_id = x) = 'B',
    'dirty row overwrites cloud: X is not B';
  -- (extra) the category was not in that payload; it must resolve from the cloud, not become null
  assert (select category from public.expense where user_id = paid and client_id = x)
         = (select id from public.expense_category where user_id = paid and client_id = cat_a),
    'dirty row keeps a category that is not in the payload';

  -- result carries updated_at (and the server id)
  select id, updated_at into row_id, ts from public.expense where user_id = paid and client_id = x;
  assert (res #>> array['expenses', x::text, 'id'])::bigint = row_id,
    format('result carries updated_at: wrong id in %s', res);
  assert (res #>> array['expenses', x::text, 'updated_at'])::timestamptz = ts,
    format('result carries updated_at: missing or wrong updated_at in %s', res);

  -- clean row is inserted when missing
  res := public.import_local_data(jsonb_build_object(
    'expenses', jsonb_build_array(jsonb_build_object(
      'client_id', y, 'name', 'Y', 'amount', 5, 'is_expense', true,
      'spend_date', '2026-12-02T09:00:00', 'dirty', false))));
  assert exists (select 1 from public.expense where user_id = paid and client_id = y and name = 'Y'),
    'clean row is inserted when missing: Y not inserted';
  assert res #> array['expenses', y::text, 'id'] is not null,
    format('clean row is inserted when missing: Y missing from result %s', res);

  -- category merge is reported
  res := public.import_local_data(jsonb_build_object(
    'categories', jsonb_build_array(jsonb_build_object(
      'client_id', cat_b, 'name', 'sync test food 7F3A', 'is_expense', true, 'dirty', false))));
  assert res #>> array['category_merges', cat_b::text] = cat_a::text,
    format('category merge is reported: %s', res);
  assert (res #>> array['categories', cat_b::text, 'id'])::bigint
         = (select id from public.expense_category where user_id = paid and client_id = cat_a),
    format('category merge is reported: merged id is not the existing category in %s', res);
  assert not exists (select 1 from public.expense_category where user_id = paid and client_id = cat_b),
    'category merge is reported: a duplicate category was inserted';
end $$;

-- deletes remove only the caller's rows (all four tables in one call, FK order)
do $$
declare
  paid constant uuid := current_setting('test.paid_user')::uuid;
  cat_a constant uuid := 'f1e57000-0000-4000-8000-000000000c01';
  x constant uuid := 'f1e57000-0000-4000-8000-000000000e01';
  cat_c constant uuid := 'f1e57000-0000-4000-8000-000000000c03';
  budget_id constant uuid := 'f1e57000-0000-4000-8000-000000000b01';
  budget_c constant uuid := 'f1e57000-0000-4000-8000-000000000b02';
  loan_id constant uuid := 'f1e57000-0000-4000-8000-000000000a01';
  record_id constant uuid := 'f1e57000-0000-4000-8000-000000000a02';
  loan_2 constant uuid := 'f1e57000-0000-4000-8000-000000000a03';
  record_2 constant uuid := 'f1e57000-0000-4000-8000-000000000a04';
  res jsonb;
begin
  -- seed: a new category cat_c with its own budget, a budget on cat_a (already
  -- in the cloud), and two loans with one record each
  res := public.import_local_data(jsonb_build_object(
    'categories', jsonb_build_array(
      jsonb_build_object('client_id', cat_a, 'name', 'Sync Test Food 7f3a', 'is_expense', true, 'dirty', false),
      jsonb_build_object('client_id', cat_c, 'name', 'Sync Test Other 7f3a', 'is_expense', true, 'dirty', true)),
    'loans', jsonb_build_array(
      jsonb_build_object('client_id', loan_id, 'name', 'Sync Test Loan', 'total_amount', 100,
                         'interest_rate', 0, 'dirty', true),
      jsonb_build_object('client_id', loan_2, 'name', 'Sync Test Loan 2', 'total_amount', 200,
                         'interest_rate', 0, 'dirty', true)),
    'budgets', jsonb_build_array(
      jsonb_build_object('client_id', budget_id, 'category_client_id', cat_a, 'amount', 50, 'dirty', true),
      jsonb_build_object('client_id', budget_c, 'category_client_id', cat_c, 'amount', 70, 'dirty', true)),
    'loan_records', jsonb_build_array(
      jsonb_build_object('client_id', record_id, 'loan_client_id', loan_id, 'amount', '10',
                         'pay_date', '2026-12-01T12:00:00', 'dirty', true),
      jsonb_build_object('client_id', record_2, 'loan_client_id', loan_2, 'amount', '20',
                         'pay_date', '2026-12-01T12:00:00', 'dirty', true))));
  assert res #> array['loans', loan_id::text] is not null
     and res #> array['loans', loan_2::text] is not null
     and res #> array['budgets', budget_id::text] is not null
     and res #> array['budgets', budget_c::text] is not null
     and res #> array['loan_records', record_id::text] is not null
     and res #> array['loan_records', record_2::text] is not null,
    format('deletes remove only the caller''s rows: seed failed %s', res);

  -- (extra) a dirty budget overwrites its cloud copy (budgets use UPDATE, not ON
  -- CONFLICT); its category is not in this payload and must resolve from the cloud
  res := public.import_local_data(jsonb_build_object(
    'budgets', jsonb_build_array(jsonb_build_object(
      'client_id', budget_id, 'category_client_id', cat_a, 'amount', 60, 'dirty', true))));
  assert (select amount from public.budget where user_id = paid and client_id = budget_id) = 60,
    'dirty budget overwrites cloud: amount is not 60';
  assert (select category from public.budget where user_id = paid and client_id = budget_id)
         = (select id from public.expense_category where user_id = paid and client_id = cat_a),
    'dirty budget keeps a category that is not in the payload';

  -- skipped dirty budget is not reported: moving budget_c onto cat_a, which
  -- budget_id holds, is skipped and budget_c stays out of the result
  res := public.import_local_data(jsonb_build_object(
    'budgets', jsonb_build_array(jsonb_build_object(
      'client_id', budget_c, 'category_client_id', cat_a, 'amount', 80, 'dirty', true))));
  assert res #> array['budgets', budget_c::text] is null,
    format('skipped dirty budget is not reported: %s', res);
  assert (select category from public.budget where user_id = paid and client_id = budget_c)
         = (select id from public.expense_category where user_id = paid and client_id = cat_c)
     and (select amount from public.budget where user_id = paid and client_id = budget_c) = 70,
    'skipped dirty budget is not reported: budget_c was changed';

  -- deleting a loan removes its unlisted records (loan_record.loan is NO ACTION)
  res := public.import_local_data(jsonb_build_object('deletes', jsonb_build_object(
    'loans', jsonb_build_array(loan_2))));
  assert not exists (select 1 from public.loan where user_id = paid and client_id = loan_2),
    'deleting a loan removes its unlisted records: loan still exists';
  assert not exists (select 1 from public.loan_record where user_id = paid and client_id = record_2),
    'deleting a loan removes its unlisted records: record still exists';

  res := public.import_local_data(jsonb_build_object('deletes', jsonb_build_object(
    'expenses', jsonb_build_array(x),
    'budgets', jsonb_build_array(budget_id),
    'loans', jsonb_build_array(loan_id),
    'loan_records', jsonb_build_array(record_id))));
  assert not exists (select 1 from public.expense where user_id = paid and client_id = x),
    'deletes remove only the caller''s rows: X still exists';
  assert not exists (select 1 from public.budget where user_id = paid and client_id = budget_id),
    'deletes remove only the caller''s rows: budget still exists';
  assert not exists (select 1 from public.loan where user_id = paid and client_id = loan_id),
    'deletes remove only the caller''s rows: loan still exists';
  assert not exists (select 1 from public.loan_record where user_id = paid and client_id = record_id),
    'deletes remove only the caller''s rows: loan record still exists';
end $$;

-- The other user's row with the same client_id is untouched (checked as postgres).
reset role;
do $$
begin
  assert exists (select 1 from public.expense
                  where user_id = current_setting('test.unpaid_user')::uuid
                    and client_id = 'f1e57000-0000-4000-8000-000000000e01'),
    'deletes remove only the caller''s rows: another user''s row was deleted';
end $$;

-- plan required: a user without an active plan gets P0402 ---------------------
set local role authenticated;
select set_config('request.jwt.claims',
                  json_build_object('sub', current_setting('test.unpaid_user'), 'role', 'authenticated')::text,
                  true);
do $$
begin
  perform public.import_local_data('{}'::jsonb);
  raise exception 'plan required: user without a plan was not rejected';
exception when sqlstate 'P0402' then
  null;
end $$;

rollback;
