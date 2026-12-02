-- Two-way sync for local-first paid devices
-- (docs/superpowers/specs/2026-12-02-local-first-sync-design.md › 6.1).
--
-- 1. updated_at on the five ledger tables, bumped by a trigger on every update,
--    so devices pull "rows changed since my cursor". Existing rows get now().
-- 2. import_local_data becomes the push endpoint: deletes, dirty rows overwrite
--    the cloud copy, clean rows are insert-if-missing; it returns each row's
--    server id and updated_at plus the category merges.
-- 3. Plan-gated write policies call (select public.has_active_plan()) so
--    Postgres evaluates it once per statement instead of once per row.
-- No data is deleted or rewritten.

-- 1. updated_at ---------------------------------------------------------------
alter table public.expense          add column updated_at timestamptz not null default now();
alter table public.expense_category add column updated_at timestamptz not null default now();
alter table public.budget           add column updated_at timestamptz not null default now();
alter table public.loan             add column updated_at timestamptz not null default now();
alter table public.loan_record      add column updated_at timestamptz not null default now();

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger expense_set_updated_at before update on public.expense
  for each row execute function public.set_updated_at();
create trigger expense_category_set_updated_at before update on public.expense_category
  for each row execute function public.set_updated_at();
create trigger budget_set_updated_at before update on public.budget
  for each row execute function public.set_updated_at();
create trigger loan_set_updated_at before update on public.loan
  for each row execute function public.set_updated_at();
create trigger loan_record_set_updated_at before update on public.loan_record
  for each row execute function public.set_updated_at();

create index expense_user_updated_at_idx          on public.expense (user_id, updated_at);
create index expense_category_user_updated_at_idx on public.expense_category (user_id, updated_at);
create index budget_user_updated_at_idx           on public.budget (user_id, updated_at);
create index loan_user_updated_at_idx             on public.loan (user_id, updated_at);
create index loan_record_user_updated_at_idx      on public.loan_record (user_id, updated_at);

-- 2. import_local_data: push endpoint ------------------------------------------
-- Called by paid devices with their dirty rows and pending deletes (and, on a
-- plan start, every local row). SECURITY INVOKER so RLS scopes every statement
-- to the caller. Idempotent on (user_id, client_id).
--
-- payload = {
--   "categories":   [{client_id, name, is_expense, created_at, dirty}],
--   "loans":        [{client_id, name, total_amount, interest_rate, created_at, dirty}],
--   "expenses":     [{client_id, name, amount, is_expense, spend_date, category_client_id, created_at, dirty}],
--   "budgets":      [{client_id, category_client_id | null, amount, created_at, dirty}],
--   "loan_records": [{client_id, loan_client_id, amount (text), pay_date, created_at, dirty}],
--   "deletes":      {"expenses": [client_id], "budgets": [...], "loans": [...], "loan_records": [...]}
-- }
-- dirty: true  = changed on the device since its last push: overwrites the cloud row.
-- dirty: false (or missing) = insert if the cloud has no such row, never overwrite.
-- Last write to reach the server wins.
-- Categories are insert-only: never updated (the app never edits a category and
-- expense_category has no UPDATE policy) and never deleted. A category, dirty or
-- not, is matched by client_id, then merged by name, else inserted.
-- Deleting a loan also deletes its loan records, listed or not.
--
-- returns {
--   "<table>": {"<client_id>": {"id": <bigint>, "updated_at": <timestamptz>}},  -- five tables
--   "category_merges": {"<sent client_id>": "<cloud client_id>"}
-- }
-- A category merged by name is listed under the sent client_id with the cloud
-- row's id. Rows that were skipped (a new or dirty budget for a category that
-- another budget already holds, a loan record whose loan is unknown) or deleted
-- are not in the result, so the device keeps them dirty.
create or replace function public.import_local_data(payload jsonb) returns jsonb
language plpgsql security invoker set search_path = 'public' as $$
declare
  uid uuid := auth.uid();
  -- client_ids of every row the device marked dirty; the ON CONFLICT updates
  -- below only fire for these. (Categories are insert-only, see above.)
  dirty_ids uuid[] := array(
    select (e->>'client_id')::uuid
    from unnest(array['loans', 'expenses', 'budgets', 'loan_records']) as k(name)
    cross join lateral jsonb_array_elements(coalesce(payload->k.name, '[]'::jsonb)) e
    where coalesce((e->>'dirty')::boolean, false)
  );
  del_expenses uuid[] := array(
    select jsonb_array_elements_text(coalesce(payload #> '{deletes,expenses}', '[]'::jsonb))::uuid);
  del_budgets uuid[] := array(
    select jsonb_array_elements_text(coalesce(payload #> '{deletes,budgets}', '[]'::jsonb))::uuid);
  del_loans uuid[] := array(
    select jsonb_array_elements_text(coalesce(payload #> '{deletes,loans}', '[]'::jsonb))::uuid);
  del_loan_records uuid[] := array(
    select jsonb_array_elements_text(coalesce(payload #> '{deletes,loan_records}', '[]'::jsonb))::uuid);
  written_budgets uuid[];
  result jsonb;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;
  if not exists (
    select 1 from public.user_entitlement where user_id = uid and entitled_until > now()
  ) then
    raise exception 'plan_required' using errcode = 'P0402';
  end if;

  -- 0. deletes, in FK order (records before loans). Only the caller's rows.
  --    loan_record.loan is ON DELETE NO ACTION, so a deleted loan's records go
  --    too, even those not listed (otherwise the loan delete fails every push).
  delete from public.loan_record where user_id = uid and client_id = any(del_loan_records);
  delete from public.loan_record
   where user_id = uid
     and loan in (select id from public.loan where user_id = uid and client_id = any(del_loans));
  delete from public.loan        where user_id = uid and client_id = any(del_loans);
  delete from public.budget      where user_id = uid and client_id = any(del_budgets);
  delete from public.expense     where user_id = uid and client_id = any(del_expenses);

  -- 1. categories: match by client_id, then by name, else insert.
  --    Temp tables are dropped first so a second call in one transaction works.
  drop table if exists pg_temp.cat_in, pg_temp.cat_map;

  create temp table cat_in on commit drop as
    select * from jsonb_to_recordset(coalesce(payload->'categories', '[]'::jsonb))
      as t(client_id uuid, name text, is_expense boolean, created_at timestamptz);

  -- own: the cloud row with this client_id. same_name: only when there is no
  -- such row, a cloud category with the same name and kind; the device merges
  -- its category into that one (merged_into -> category_merges).
  create temp table cat_map on commit drop as
    select i.client_id,
           coalesce(own.id, same_name.id) as id,
           same_name.client_id as merged_into
    from cat_in i
    left join public.expense_category own
      on own.user_id = uid and own.client_id = i.client_id
    left join lateral (
      select c.id, c.client_id
      from public.expense_category c
      where c.user_id = uid
        and lower(c.name) = lower(i.name)
        and c.is_expense is not distinct from i.is_expense
      order by c.id
      limit 1
    ) same_name on own.id is null;

  with ins as (
    insert into public.expense_category (user_id, client_id, name, is_expense, created_at)
    select uid, i.client_id, i.name, i.is_expense, coalesce(i.created_at, now())
    from cat_in i join cat_map m using (client_id)
    where m.id is null
    returning id, client_id
  )
  update cat_map m set id = ins.id from ins where ins.client_id = m.client_id;

  -- 2. loans
  insert into public.loan (user_id, client_id, name, total_amount, interest_rate, created_at)
  select uid, t.client_id, t.name, t.total_amount, t.interest_rate, coalesce(t.created_at, now())
  from jsonb_to_recordset(coalesce(payload->'loans', '[]'::jsonb))
    as t(client_id uuid, name text, total_amount float8, interest_rate float8, created_at timestamptz)
  on conflict (user_id, client_id) do update
    set name = excluded.name,
        total_amount = excluded.total_amount,
        interest_rate = excluded.interest_rate
    where excluded.client_id = any(dirty_ids);

  -- 3. expenses (category_client_id -> bigint id; unknown category -> null).
  --    A push carries only dirty rows (and only the first chunk has categories),
  --    so a category missing from cat_map is looked up among the caller's
  --    cloud categories (cloud_cat) before falling back to null.
  insert into public.expense (user_id, client_id, name, amount, is_expense, spend_date, category, created_at)
  select uid, t.client_id, t.name, t.amount, t.is_expense, t.spend_date,
         coalesce(m.id, cloud_cat.id), coalesce(t.created_at, now())
  from jsonb_to_recordset(coalesce(payload->'expenses', '[]'::jsonb))
    as t(client_id uuid, name text, amount float8, is_expense boolean, spend_date timestamptz,
         category_client_id uuid, created_at timestamptz)
  left join cat_map m on m.client_id = t.category_client_id
  left join public.expense_category cloud_cat
    on cloud_cat.user_id = uid and cloud_cat.client_id = t.category_client_id
  on conflict (user_id, client_id) do update
    set name = excluded.name,
        amount = excluded.amount,
        is_expense = excluded.is_expense,
        spend_date = excluded.spend_date,
        category = excluded.category
    where excluded.client_id = any(dirty_ids);

  -- 4. budgets. One budget per category (unique user + category, nulls not
  --    distinct), so a conflict can be on either unique key. Dirty budgets the
  --    cloud already has are updated first, skipping a move onto a category that
  --    another budget holds; then the bare ON CONFLICT inserts only new budgets
  --    and skips a second budget for a category instead of failing.
  --    Categories resolve as for expenses (cat_map, then cloud_cat).
  --    written_budgets collects what was updated or inserted: a skipped dirty
  --    budget must stay out of the result so the device keeps it dirty.
  with updated as (
    update public.budget b
       set category = coalesce(m.id, cloud_cat.id), amount = t.amount
      from jsonb_to_recordset(coalesce(payload->'budgets', '[]'::jsonb))
             as t(client_id uuid, category_client_id uuid, amount float8, created_at timestamptz, dirty boolean)
      left join cat_map m on m.client_id = t.category_client_id
      left join public.expense_category cloud_cat
        on cloud_cat.user_id = uid and cloud_cat.client_id = t.category_client_id
     where b.user_id = uid
       and b.client_id = t.client_id
       and coalesce(t.dirty, false)
       and not exists (
         select 1 from public.budget other
         where other.user_id = uid
           and other.category is not distinct from coalesce(m.id, cloud_cat.id)
           and other.client_id <> t.client_id
       )
    returning b.client_id
  )
  select coalesce(array_agg(client_id), '{}') into written_budgets from updated;

  with inserted as (
    insert into public.budget (user_id, client_id, category, amount, created_at)
    select uid, t.client_id, coalesce(m.id, cloud_cat.id), t.amount, coalesce(t.created_at, now())
    from jsonb_to_recordset(coalesce(payload->'budgets', '[]'::jsonb))
      as t(client_id uuid, category_client_id uuid, amount float8, created_at timestamptz)
    left join cat_map m on m.client_id = t.category_client_id
    left join public.expense_category cloud_cat
      on cloud_cat.user_id = uid and cloud_cat.client_id = t.category_client_id
    on conflict do nothing
    returning client_id
  )
  select written_budgets || coalesce(array_agg(client_id), '{}') into written_budgets from inserted;

  -- 5. loan records (loan_client_id -> bigint id). amount is TEXT in this table.
  --    Records whose loan is unknown are skipped.
  insert into public.loan_record (user_id, client_id, loan, amount, pay_date, created_at)
  select uid, t.client_id, l.id, t.amount, t.pay_date, coalesce(t.created_at, now())
  from jsonb_to_recordset(coalesce(payload->'loan_records', '[]'::jsonb))
    as t(client_id uuid, loan_client_id uuid, amount text, pay_date timestamptz, created_at timestamptz)
  join public.loan l on l.user_id = uid and l.client_id = t.loan_client_id
  on conflict (user_id, client_id) do update
    set loan = excluded.loan,
        amount = excluded.amount,
        pay_date = excluded.pay_date
    where excluded.client_id = any(dirty_ids);

  -- 6. {id, updated_at} for every client_id in the payload, plus category merges
  select jsonb_build_object(
    'categories', (select coalesce(jsonb_object_agg(m.client_id,
                            jsonb_build_object('id', c.id, 'updated_at', c.updated_at)), '{}'::jsonb)
                     from cat_map m join public.expense_category c on c.id = m.id),
    'category_merges', (select coalesce(jsonb_object_agg(client_id, merged_into), '{}'::jsonb)
                          from cat_map where merged_into is not null),
    'loans', (select coalesce(jsonb_object_agg(r.client_id,
                       jsonb_build_object('id', r.id, 'updated_at', r.updated_at)), '{}'::jsonb)
                from public.loan r
               where r.user_id = uid and r.client_id in (
                 select (e->>'client_id')::uuid
                 from jsonb_array_elements(coalesce(payload->'loans', '[]'::jsonb)) e)),
    'expenses', (select coalesce(jsonb_object_agg(r.client_id,
                          jsonb_build_object('id', r.id, 'updated_at', r.updated_at)), '{}'::jsonb)
                   from public.expense r
                  where r.user_id = uid and r.client_id in (
                    select (e->>'client_id')::uuid
                    from jsonb_array_elements(coalesce(payload->'expenses', '[]'::jsonb)) e)),
    'budgets', (select coalesce(jsonb_object_agg(r.client_id,
                         jsonb_build_object('id', r.id, 'updated_at', r.updated_at)), '{}'::jsonb)
                  from public.budget r
                 where r.user_id = uid and r.client_id in (
                   select (e->>'client_id')::uuid
                   from jsonb_array_elements(coalesce(payload->'budgets', '[]'::jsonb)) e)
                   -- clean budgets the cloud has, and dirty ones only if written
                   and (r.client_id = any(written_budgets) or r.client_id <> all(dirty_ids))),
    'loan_records', (select coalesce(jsonb_object_agg(r.client_id,
                              jsonb_build_object('id', r.id, 'updated_at', r.updated_at)), '{}'::jsonb)
                       from public.loan_record r
                      where r.user_id = uid and r.client_id in (
                        select (e->>'client_id')::uuid
                        from jsonb_array_elements(coalesce(payload->'loan_records', '[]'::jsonb)) e))
  ) into result;

  return result;
end;
$$;

revoke execute on function public.import_local_data(jsonb) from public, anon;
grant execute on function public.import_local_data(jsonb) to authenticated;

-- 3. Wrap has_active_plan() in every plan-gated policy --------------------------
-- Same names, tables, commands, roles and ownership checks as
-- 20261102000000_require_plan_rls.sql and 20261202000100_recurring_plan_and_budget_flag.sql.

-- expense
drop policy "plan users insert own expenses" on public.expense;
drop policy "plan users update own expenses" on public.expense;
drop policy "plan users delete own expenses" on public.expense;

create policy "plan users insert own expenses" on public.expense
  for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "plan users update own expenses" on public.expense
  for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()))
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "plan users delete own expenses" on public.expense
  for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()));

-- chat_session
drop policy "plan users insert own sessions" on public.chat_session;
drop policy "plan users update own sessions" on public.chat_session;
drop policy "plan users delete own sessions" on public.chat_session;

create policy "plan users insert own sessions" on public.chat_session
  for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "plan users update own sessions" on public.chat_session
  for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()))
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "plan users delete own sessions" on public.chat_session
  for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()));

-- chat_message (the Worker writes via the service role; clients read/delete)
drop policy "plan users delete own messages" on public.chat_message;

create policy "plan users delete own messages" on public.chat_message
  for delete to authenticated
  using (
    (select public.has_active_plan())
    and exists (
      select 1 from public.chat_session s
      where s.id = chat_message.session_id and s.user_id = (select auth.uid())
    )
  );

-- recurring_expense
drop policy "plan users insert own recurring expenses" on public.recurring_expense;
drop policy "plan users update own recurring expenses" on public.recurring_expense;

create policy "plan users insert own recurring expenses" on public.recurring_expense
  for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "plan users update own recurring expenses" on public.recurring_expense
  for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()))
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
