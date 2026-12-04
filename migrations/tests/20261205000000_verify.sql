-- Checks 20261205000000_category_crud_and_device.sql. Run it in the Supabase
-- SQL editor after applying the migration. It runs in one transaction that is
-- rolled back, so the throwaway users and rows it creates never persist.
-- Success: NOTICE "all checks passed". Failure: an exception naming the check.
begin;

do $$
declare
  u1 constant uuid := '00000000-0000-4000-8000-0000000000a1';  -- active plan
  u2 constant uuid := '00000000-0000-4000-8000-0000000000a2';  -- no user_profile row
  cat_food   constant uuid := '00000000-0000-4000-8000-00000000c001';
  cat_makan  constant uuid := '00000000-0000-4000-8000-00000000c002';  -- renamed "food": merges into Food
  cat_shop   constant uuid := '00000000-0000-4000-8000-00000000c003';  -- renamed "Groceries"
  cat_bonus  constant uuid := '00000000-0000-4000-8000-00000000c004';  -- renamed "Salary" (income name)
  cat_salary constant uuid := '00000000-0000-4000-8000-00000000c005';  -- income
  cat_old    constant uuid := '00000000-0000-4000-8000-00000000c006';  -- deleted, moved to Groceries
  cat_gone   constant uuid := '00000000-0000-4000-8000-00000000c007';  -- delete to an unknown target
  cat_gone2  constant uuid := '00000000-0000-4000-8000-00000000c008';  -- delete to an income target
  cat_loan   constant uuid := '00000000-0000-4000-8000-00000000c009';  -- Loan: renamed + deleted, untouched
  cat_side   constant uuid := '00000000-0000-4000-8000-00000000c00a';  -- renamed "loan": refused
  cat_extra  constant uuid := '00000000-0000-4000-8000-00000000c00b';  -- delete to Makan (merged away)
  cat_null   constant uuid := '00000000-0000-4000-8000-00000000c00c';  -- null name, renamed "Named"
  cat_cross  constant uuid := '00000000-0000-4000-8000-00000000c00d';  -- u2's expense points at it
  cat_none   constant uuid := '00000000-0000-4000-8000-00000000c0ff';  -- never exists
  cat_others constant uuid := '00000000-0000-4000-8000-00000000c00e';  -- traces A, B: move target
  cat_a_old  constant uuid := '00000000-0000-4000-8000-00000000c010';  -- A: "Snacks", deleted
  cat_a_new  constant uuid := '00000000-0000-4000-8000-00000000c011';  -- A: new "Snacks", same push
  cat_b_old  constant uuid := '00000000-0000-4000-8000-00000000c012';  -- B: "Drinks", deleted
  cat_b_ren  constant uuid := '00000000-0000-4000-8000-00000000c013';  -- B: "Minum" renamed "Drinks"
  exp_makan  constant uuid := '00000000-0000-4000-8000-00000000e001';
  exp_old    constant uuid := '00000000-0000-4000-8000-00000000e002';
  exp_loan   constant uuid := '00000000-0000-4000-8000-00000000e003';
  exp_new1   constant uuid := '00000000-0000-4000-8000-00000000e004';  -- pushed with Makan's client_id
  exp_new2   constant uuid := '00000000-0000-4000-8000-00000000e005';  -- pushed later with Old's client_id
  exp_extra  constant uuid := '00000000-0000-4000-8000-00000000e006';
  exp_cross1 constant uuid := '00000000-0000-4000-8000-00000000e007';  -- u1's, on Cross
  exp_cross2 constant uuid := '00000000-0000-4000-8000-00000000e008';  -- u2's, on u1's Cross
  exp_a_old  constant uuid := '00000000-0000-4000-8000-00000000e009';  -- A: on old Snacks
  exp_a_new  constant uuid := '00000000-0000-4000-8000-00000000e00a';  -- A: pushed with new Snacks
  exp_b_old  constant uuid := '00000000-0000-4000-8000-00000000e00b';  -- B: on old Drinks
  exp_b_ren  constant uuid := '00000000-0000-4000-8000-00000000e00c';  -- B: on Minum
  bud_makan  constant uuid := '00000000-0000-4000-8000-00000000b001';
  bud_old    constant uuid := '00000000-0000-4000-8000-00000000b002';
  bud_shop   constant uuid := '00000000-0000-4000-8000-00000000b003';
  food_id bigint;
  shop_id bigint;
  loan_id bigint;
  cross_id bigint;
  others_id bigint;
  b_ren_id bigint;
  res jsonb;
begin
  -- Setup, as the SQL editor's role ------------------------------------------
  insert into auth.users (id, aud, role, email) values
    (u1, 'authenticated', 'authenticated', 'category-verify-1@example.invalid'),
    (u2, 'authenticated', 'authenticated', 'category-verify-2@example.invalid');

  -- An active plan for u1 (user_entitlement: tier <> 'free', expires_at > now()).
  insert into public.user_profile (user_id, tier, expires_at)
  values (u1, 'pro', now() + interval '1 day')
  on conflict (user_id) do update
    set tier = excluded.tier, expires_at = excluded.expires_at, grace_expires_at = null;
  delete from public.user_profile where user_id = u2;  -- in case a trigger created one

  insert into public.expense_category (user_id, client_id, name, is_expense) values
    (u1, cat_food,   'Food',   true),
    (u1, cat_makan,  'Makan',  true),
    (u1, cat_shop,   'Shop',   true),
    (u1, cat_bonus,  'Bonus',  true),
    (u1, cat_salary, 'Salary', false),
    (u1, cat_old,    'Old',    true),
    (u1, cat_gone,   'Gone',   true),
    (u1, cat_gone2,  'Gone2',  true),
    (u1, cat_loan,   'Loan',   true),
    (u1, cat_side,   'Side',   true),
    (u1, cat_extra,  'Extra',  true),
    (u1, cat_null,   null,     true),
    (u1, cat_cross,  'Cross',  true),
    (u1, cat_others, 'Others', true),
    (u1, cat_a_old,  'Snacks', true),
    (u1, cat_b_old,  'Drinks', true),
    (u1, cat_b_ren,  'Minum',  true);

  insert into public.expense (user_id, client_id, name, amount, is_expense, spend_date, category)
  select u1, e.client_id, 'verify', 10, true, now(), c.id
  from (values (exp_makan, cat_makan), (exp_old, cat_old), (exp_loan, cat_loan),
               (exp_extra, cat_extra), (exp_cross1, cat_cross),
               (exp_a_old, cat_a_old), (exp_b_old, cat_b_old), (exp_b_ren, cat_b_ren)) as e(client_id, cat)
  join public.expense_category c on c.user_id = u1 and c.client_id = e.cat;

  -- A row u1 cannot move: another user's expense on u1's Cross category.
  insert into public.expense (user_id, client_id, name, amount, is_expense, spend_date, category)
  select u2, exp_cross2, 'verify', 1, true, now(), id
  from public.expense_category where user_id = u1 and client_id = cat_cross;

  insert into public.budget (user_id, client_id, category, amount)
  select u1, b.client_id, c.id, b.amount
  from (values (bud_makan, cat_makan, 100), (bud_old, cat_old, 200), (bud_shop, cat_shop, 300))
    as b(client_id, cat, amount)
  join public.expense_category c on c.user_id = u1 and c.client_id = b.cat;

  insert into public.recurring_expense (user_id, name, amount, category, day_of_month, is_expense)
  select u1, 'verify-old-recurring', 50, id, 1, true
  from public.expense_category where user_id = u1 and client_id = cat_old;

  select id into food_id from public.expense_category where client_id = cat_food;
  select id into shop_id from public.expense_category where client_id = cat_shop;
  select id into loan_id from public.expense_category where client_id = cat_loan;
  select id into cross_id from public.expense_category where client_id = cat_cross;
  select id into others_id from public.expense_category where client_id = cat_others;
  select id into b_ren_id from public.expense_category where client_id = cat_b_ren;

  -- Act as u1 through RLS ----------------------------------------------------
  set local role authenticated;
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', u1, 'role', 'authenticated')::text, true);

  if not public.has_active_plan() then
    raise exception 'setup: u1 has no active plan';
  end if;

  res := public.import_local_data(jsonb_build_object(
    'categories', jsonb_build_array(
      jsonb_build_object('client_id', cat_makan, 'name', 'food',      'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_shop,  'name', 'Groceries', 'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_bonus, 'name', 'Salary',    'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_loan,  'name', 'Debt',      'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_side,  'name', 'loan',      'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_null,  'name', 'Named',     'is_expense', true, 'dirty', true)),
    'expenses', jsonb_build_array(
      jsonb_build_object('client_id', exp_new1, 'name', 'verify', 'amount', 5, 'is_expense', true,
                         'spend_date', now(), 'category_client_id', cat_makan, 'dirty', true)),
    'deletes', jsonb_build_object('categories', jsonb_build_array(
      jsonb_build_object('client_id', cat_old,   'move_to_client_id', cat_shop),
      jsonb_build_object('client_id', cat_gone,  'move_to_client_id', cat_none),
      jsonb_build_object('client_id', cat_gone2, 'move_to_client_id', cat_salary),
      jsonb_build_object('client_id', cat_loan,  'move_to_client_id', cat_food),
      jsonb_build_object('client_id', cat_extra, 'move_to_client_id', cat_makan),
      jsonb_build_object('client_id', cat_cross, 'move_to_client_id', cat_food)))));

  -- Rename (dirty overwrite)
  if not exists (select 1 from public.expense_category where id = shop_id and name = 'Groceries') then
    raise exception 'rename: Shop was not renamed to Groceries';
  end if;

  -- Rename onto an existing same-type name merges (delete with move)
  if exists (select 1 from public.expense_category where client_id = cat_makan) then
    raise exception 'rename-merge: Makan still exists';
  end if;
  if not exists (select 1 from public.expense_category where id = food_id and name = 'Food') then
    raise exception 'rename-merge: Food changed or disappeared';
  end if;
  if res #>> array['category_merges', cat_makan::text] is distinct from cat_food::text then
    raise exception 'rename-merge: category_merges is %', res->'category_merges';
  end if;
  if (res #>> array['categories', cat_makan::text, 'id'])::bigint is distinct from food_id then
    raise exception 'rename-merge: categories result for Makan is %', res #> array['categories', cat_makan::text];
  end if;
  if not exists (select 1 from public.expense where client_id = exp_makan and category = food_id) then
    raise exception 'rename-merge: Makan''s expense did not move to Food';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_new1 and category = food_id) then
    raise exception 'rename-merge: an expense pushed with Makan''s client_id did not land on Food';
  end if;
  if not exists (select 1 from public.budget where client_id = bud_makan and category = food_id) then
    raise exception 'rename-merge: Makan''s budget did not move to Food (Food had none)';
  end if;

  -- A delete whose target is merged away by a rename in the same push follows it
  if exists (select 1 from public.expense_category where client_id = cat_extra) then
    raise exception 'delete onto merged target: Extra still exists';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_extra and category = food_id) then
    raise exception 'delete onto merged target: Extra''s expense did not move to Food';
  end if;

  -- A category with a null name can be renamed
  if not exists (select 1 from public.expense_category where client_id = cat_null and name = 'Named') then
    raise exception 'rename null name: category was not renamed to Named';
  end if;

  -- Another user's row on the category: the push succeeded (we got here). With a
  -- blocking foreign key the delete is skipped whole; otherwise it went through.
  if exists (select 1 from public.expense_category where id = cross_id) then
    if not exists (select 1 from public.expense where client_id = exp_cross1 and category = cross_id) then
      raise exception 'cross-user: Cross was kept but u1''s expense moved anyway';
    end if;
    raise notice 'cross-user: delete skipped (foreign key blocks it)';
  else
    if not exists (select 1 from public.expense where client_id = exp_cross1 and category = food_id) then
      raise exception 'cross-user: Cross was deleted but u1''s expense did not move to Food';
    end if;
    raise notice 'cross-user: delete went through (foreign key does not block it)';
  end if;

  -- Rename onto a name of the other type: plain rename, no merge
  if not exists (
    select 1 from public.expense_category where client_id = cat_bonus and name = 'Salary' and is_expense
  ) then
    raise exception 'rename other type: Bonus was not renamed to Salary';
  end if;
  if not exists (
    select 1 from public.expense_category where client_id = cat_salary and name = 'Salary' and not is_expense
  ) then
    raise exception 'rename other type: income Salary changed or disappeared';
  end if;
  if res->'category_merges' ? cat_bonus::text then
    raise exception 'rename other type: Bonus was reported as merged';
  end if;

  -- Rename onto "loan" is refused
  if not exists (select 1 from public.expense_category where client_id = cat_side and name = 'Side') then
    raise exception 'rename to Loan: Side was renamed or merged';
  end if;

  -- Delete with move: expense, recurring item and budget (target has one)
  if exists (select 1 from public.expense_category where client_id = cat_old) then
    raise exception 'delete: Old still exists';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_old and category = shop_id) then
    raise exception 'delete: Old''s expense did not move to Groceries';
  end if;
  if not exists (
    select 1 from public.recurring_expense where name = 'verify-old-recurring' and category = shop_id
  ) then
    raise exception 'delete: Old''s recurring item did not move to Groceries';
  end if;
  if exists (select 1 from public.budget where client_id = bud_old) then
    raise exception 'delete: Old''s budget was kept although Groceries has one';
  end if;
  if not exists (select 1 from public.budget where client_id = bud_shop and category = shop_id and amount = 300) then
    raise exception 'delete: Groceries'' own budget changed or disappeared';
  end if;

  -- Delete with an unknown or other-type target is skipped
  if not exists (select 1 from public.expense_category where client_id = cat_gone) then
    raise exception 'delete unknown target: Gone was deleted';
  end if;
  if not exists (select 1 from public.expense_category where client_id = cat_gone2) then
    raise exception 'delete other-type target: Gone2 was deleted';
  end if;

  -- Loan is never renamed or deleted
  if not exists (select 1 from public.expense_category where id = loan_id and name = 'Loan' and is_expense) then
    raise exception 'Loan: renamed or deleted';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_loan and category = loan_id) then
    raise exception 'Loan: its expense moved';
  end if;

  -- A later push pointing at the deleted category resolves to null (Uncategorized).
  -- Also covers a second call in one transaction (the temp tables).
  res := public.import_local_data(jsonb_build_object(
    'expenses', jsonb_build_array(
      jsonb_build_object('client_id', exp_new2, 'name', 'verify', 'amount', 7, 'is_expense', true,
                         'spend_date', now(), 'category_client_id', cat_old, 'dirty', true))));
  if not exists (select 1 from public.expense where client_id = exp_new2 and category is null) then
    raise exception 'later push: expense for the deleted category is not uncategorized';
  end if;

  -- A category the same push deletes is never a merge target.
  -- Trace A: delete Snacks -> Others, and a new "Snacks" in the same push.
  -- Trace B: delete Drinks -> Others, and rename Minum -> "Drinks".
  res := public.import_local_data(jsonb_build_object(
    'categories', jsonb_build_array(
      jsonb_build_object('client_id', cat_a_new, 'name', 'Snacks', 'is_expense', true, 'dirty', true),
      jsonb_build_object('client_id', cat_b_ren, 'name', 'Drinks', 'is_expense', true, 'dirty', true)),
    'expenses', jsonb_build_array(
      jsonb_build_object('client_id', exp_a_new, 'name', 'verify', 'amount', 3, 'is_expense', true,
                         'spend_date', now(), 'category_client_id', cat_a_new, 'dirty', true)),
    'deletes', jsonb_build_object('categories', jsonb_build_array(
      jsonb_build_object('client_id', cat_a_old, 'move_to_client_id', cat_others),
      jsonb_build_object('client_id', cat_b_old, 'move_to_client_id', cat_others)))));

  if res->'category_merges' ? cat_a_new::text or res->'category_merges' ? cat_b_ren::text then
    raise exception 'deleted merge target: category_merges is %', res->'category_merges';
  end if;
  if exists (select 1 from public.expense_category where client_id in (cat_a_old, cat_b_old)) then
    raise exception 'deleted merge target: old Snacks or old Drinks still exists';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_a_old and category = others_id)
     or not exists (select 1 from public.expense where client_id = exp_b_old and category = others_id) then
    raise exception 'deleted merge target: old Snacks'' or old Drinks'' expense did not move to Others';
  end if;
  -- Trace A: the new Snacks is its own category and keeps its expense
  if not exists (
    select 1 from public.expense_category c
    where c.client_id = cat_a_new and c.name = 'Snacks'
      and c.id = (res #>> array['categories', cat_a_new::text, 'id'])::bigint
  ) then
    raise exception 'trace A: new Snacks was not inserted as its own category';
  end if;
  if not exists (
    select 1 from public.expense e join public.expense_category c on c.id = e.category
    where e.client_id = exp_a_new and c.client_id = cat_a_new
  ) then
    raise exception 'trace A: the new Snacks expense is not on the new Snacks';
  end if;
  -- Trace B: Minum is renamed to Drinks in place and keeps its expense
  if not exists (select 1 from public.expense_category where id = b_ren_id and name = 'Drinks') then
    raise exception 'trace B: Minum was not renamed to Drinks';
  end if;
  if not exists (select 1 from public.expense where client_id = exp_b_ren and category = b_ren_id) then
    raise exception 'trace B: Minum''s expense moved';
  end if;

  -- claim_device: updates u1's existing row, keeps the plan
  perform public.claim_device('device-a');
  perform public.claim_device('device-b');
  if not exists (
    select 1 from public.user_profile where user_id = u1 and active_device_id = 'device-b' and tier = 'pro'
  ) then
    raise exception 'claim_device: u1 row is not device-b with its plan kept';
  end if;

  -- claim_device: creates the row for a user without one (free by default)
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', u2, 'role', 'authenticated')::text, true);
  perform public.claim_device('device-c');
  if not exists (
    select 1 from public.user_profile where user_id = u2 and active_device_id = 'device-c' and tier = 'free'
  ) then
    raise exception 'claim_device: no free u2 row with device-c';
  end if;

  raise notice 'all checks passed';
end;
$$;

rollback;
