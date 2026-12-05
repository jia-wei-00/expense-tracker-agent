-- Applied to production: 2026-12-05 (with a one-off repair in the same transaction: expenses 1231-1233 repointed from another user's categories to their owner's same-name ones)
-- Category rename / delete through sync, and one signed-in device per account
-- (docs/superpowers/specs/2026-12-05-category-defaults-and-crud-design.md › Server).
--
-- 1. expense_category gets owner UPDATE and DELETE policies, plan-gated like
--    the other synced writes.
-- 2. import_local_data renames dirty categories and applies the new
--    deletes.categories (move every row to a target, then delete). Everything
--    else is unchanged from 20261203000000_local_first_sync.sql.
-- 3. user_profile.active_device_id and claim_device(p_device_id): the newest
--    sign-in claims the account; other devices sign out when it differs.
-- No data is deleted or rewritten.
begin;

-- 1. expense_category write policies ------------------------------------------
-- Inserts and the select-own policy already exist. Same shape as the
-- plan-gated policies in 20261203000000_local_first_sync.sql › 3.
create policy "users update own categories" on public.expense_category
  for update to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()))
  with check ((select auth.uid()) = user_id and (select public.has_active_plan()));
create policy "users delete own categories" on public.expense_category
  for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.has_active_plan()));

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
--   "deletes":      {"expenses": [client_id], "budgets": [...], "loans": [...], "loan_records": [...],
--                    "categories": [{client_id, move_to_client_id}]}
-- }
-- dirty: true  = changed on the device since its last push: overwrites the cloud row.
-- dirty: false (or missing) = insert if the cloud has no such row, never overwrite.
-- Last write to reach the server wins.
-- Categories: a category is matched by client_id, then merged by name (same
-- name and type), else inserted. A dirty category whose cloud row has another
-- name is renamed (only the name); a rename onto a name the account already
-- uses for the same type merges into that category instead (as a delete with
-- move, listed in category_merges). A category this payload deletes is never
-- a merge target (by name or by rename). deletes.categories run after the upsert,
-- in the order sent: the category's expenses, budget and recurring items move
-- to move_to_client_id (its budget is dropped when the target already has
-- one), then the category is deleted. A delete whose target is unknown, the
-- same category or of the other type is skipped, and so is one that rows the
-- caller cannot move (another user's) still point at; an unknown category is a
-- no-op. The Loan category (name 'Loan', is_expense) is never renamed, deleted
-- or a rename's merge target, and no expense category is renamed to Loan.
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
  -- below only fire for these. (Dirty categories are renamed in step 1a.)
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
  -- categories this payload deletes: never a merge target (step 1a, 1b), or a
  -- new or renamed category would follow the deleted one to its move target.
  del_categories uuid[] := array(
    select (d->>'client_id')::uuid
    from jsonb_array_elements(coalesce(payload #> '{deletes,categories}', '[]'::jsonb)) d
    where d->>'client_id' is not null);
  written_budgets uuid[];
  mv record;
  move_from bigint;
  move_to bigint;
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

  -- 1. categories: renames, then match by client_id, then by name, else
  --    insert, then deletes and merges.
  --    Temp tables are dropped first so a second call in one transaction works.
  drop table if exists pg_temp.cat_in, pg_temp.cat_renames, pg_temp.cat_moves, pg_temp.cat_map;

  create temp table cat_in on commit drop as
    select * from jsonb_to_recordset(coalesce(payload->'categories', '[]'::jsonb))
      as t(client_id uuid, name text, is_expense boolean, created_at timestamptz, dirty boolean);

  -- Moves applied in step 1d, by ord: every row of category from_id moves to
  -- to_id, then from_id is deleted. Merging renames (ord 0) come first, then
  -- deletes.categories in the order sent.
  create temp table cat_moves (
    id bigint generated always as identity,
    ord bigint not null,
    from_id bigint not null,
    to_id bigint
  ) on commit drop;

  -- 1a. renames: a dirty category whose cloud row (same client_id) has another
  --     name. Never the Loan category, never to Loan.
  create temp table cat_renames on commit drop as
    select c.id, c.is_expense, i.name
    from cat_in i
    join public.expense_category c on c.user_id = uid and c.client_id = i.client_id
    where coalesce(i.dirty, false)
      and i.name is not null
      and c.name is distinct from i.name
      and not coalesce(c.name = 'Loan' and c.is_expense, false)
      and not coalesce(lower(i.name) = 'loan' and c.is_expense, false);

  -- A rename onto a name the account already uses for the same type merges
  -- into that category. The target is one that is not being renamed itself
  -- (so swapping two names renames both), not deleted by this payload, and
  -- never Loan.
  insert into cat_moves (ord, from_id, to_id)
  select 0, r.id, into_cat.id
  from cat_renames r
  join lateral (
    select c.id
    from public.expense_category c
    where c.user_id = uid
      and lower(c.name) = lower(r.name)
      and c.is_expense is not distinct from r.is_expense
      and c.id not in (select id from cat_renames)
      and c.client_id <> all(del_categories)
      and not coalesce(c.name = 'Loan' and c.is_expense, false)
    order by c.id
    limit 1
  ) into_cat on true;

  update public.expense_category c
     set name = r.name
    from cat_renames r
   where c.id = r.id
     and r.id not in (select from_id from cat_moves);

  -- 1b. own: the cloud row with this client_id. same_name: only when there is no
  -- such row, a cloud category with the same name and kind that this payload
  -- does not delete; the device merges its category into that one
  -- (merged_into -> category_merges).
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
        and c.client_id <> all(del_categories)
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

  -- 1c. deletes.categories, after the upsert so a new or merged target
  --     resolves through cat_map (then the caller's cloud categories). An
  --     unknown category is a no-op; Loan is never deleted.
  insert into cat_moves (ord, from_id, to_id)
  select d.ord, f.id, coalesce(m.id, cloud_cat.id)
  from jsonb_array_elements(coalesce(payload #> '{deletes,categories}', '[]'::jsonb))
    with ordinality as d(item, ord)
  join public.expense_category f
    on f.user_id = uid and f.client_id = (d.item->>'client_id')::uuid
  left join cat_map m on m.client_id = (d.item->>'move_to_client_id')::uuid
  left join public.expense_category cloud_cat
    on cloud_cat.user_id = uid and cloud_cat.client_id = (d.item->>'move_to_client_id')::uuid
  where not coalesce(f.name = 'Loan' and f.is_expense, false);

  -- 1d. moves, in order. Skipped (the category stays) when the target is
  --     gone, the same category or of the other type. Otherwise the category's
  --     expenses, budget and recurring items move to the target, its budget is
  --     dropped instead when the target already has one (one budget per
  --     category), and the category is deleted. cat_map rows that resolved to
  --     it follow the move, so this payload's expenses and budgets land on the
  --     target and a merging rename shows up in category_merges; later moves
  --     onto it follow too. from_id / to_id are read per row because an
  --     earlier move may have changed to_id (the loop's query does not see it).
  for mv in select id from cat_moves order by ord, id loop
    select from_id, to_id into move_from, move_to from cat_moves where id = mv.id;
    continue when not exists (
      select 1
      from public.expense_category f
      join public.expense_category t
        on t.user_id = uid
       and t.id = move_to
       and t.id <> f.id
       and t.is_expense is not distinct from f.is_expense
      where f.user_id = uid and f.id = move_from
    );

    -- A row the caller cannot move (another user's, or a legacy row without
    -- user_id) that still points at the category makes the delete fail on its
    -- foreign key. Only this category's move is undone and it is skipped, so
    -- the rest of the push still succeeds.
    begin
      update public.expense set category = move_to
       where user_id = uid and category = move_from;
      delete from public.budget
       where user_id = uid and category = move_from
         and exists (select 1 from public.budget t where t.user_id = uid and t.category = move_to);
      update public.budget set category = move_to
       where user_id = uid and category = move_from;
      update public.recurring_expense set category = move_to
       where user_id = uid and category = move_from;
      delete from public.expense_category where user_id = uid and id = move_from;

      update cat_map
         set id = move_to,
             merged_into = (select client_id from public.expense_category where id = move_to)
       where id = move_from;
      update cat_moves set to_id = move_to where to_id = move_from;
    exception when foreign_key_violation then
      null;
    end;
  end loop;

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

-- 3. One device per account -----------------------------------------------------
-- The app generates a device id once per install and calls claim_device on
-- every sign-in; a device whose id differs from active_device_id signs out.
-- Clients read it through the existing "users select own profile" policy.
alter table public.user_profile add column active_device_id text;

create function public.claim_device(p_device_id text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  insert into public.user_profile (user_id, active_device_id)
  values (auth.uid(), p_device_id)
  on conflict (user_id) do update
    set active_device_id = excluded.active_device_id,
        updated_at = now();
end;
$$;

revoke all on function public.claim_device(text) from public, anon;
grant execute on function public.claim_device(text) to authenticated;

commit;
