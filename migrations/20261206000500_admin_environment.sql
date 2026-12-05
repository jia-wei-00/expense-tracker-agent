-- Applied to production: 2026-12-06
-- Adds the RevenueCat environment of each plan to the admin dashboard
-- functions, so the dashboard can show Production and Sandbox plans apart
-- (sandbox purchases are applied to real accounts since PR #8).
-- `environment` is user_profile.environment, 'PRODUCTION' when null: the
-- profile was never written by a webhook (free) or holds the database promo.
-- admin_search_users and admin_user_detail change their result columns, so
-- they are dropped and recreated; admin_overview still returns jsonb, each
-- active_plans entry gaining an `environment` key.
begin;

drop function public.admin_search_users(text);
drop function public.admin_user_detail(uuid);

-- Search by email substring or exact user id (any case); an empty query
-- lists every account. Newest accounts first, max 50.
-- `tier` is the stored tier ('free' when no profile row); `entitled_until`
-- tells whether it is still active (see the user_entitlement view).
create function public.admin_search_users(p_query text)
returns table (
  user_id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  tier text,
  entitled_until timestamptz,
  store text,
  period_type text,
  environment text
)
language sql stable security definer set search_path = '' as $$
  select
    u.id,
    u.email::text,
    u.created_at,
    u.last_sign_in_at,
    coalesce(p.tier, 'free'),
    e.entitled_until,
    p.store,
    p.period_type,
    coalesce(p.environment, 'PRODUCTION')
  from auth.users u
  left join public.user_profile p on p.user_id = u.id
  left join public.user_entitlement e on e.user_id = u.id
  where p_query = ''
     or u.email ilike '%' || p_query || '%'
     or u.id::text = lower(p_query)
  order by u.created_at desc
  limit 50;
$$;

-- One user's subscription state, this month's AI usage (Asia/Kuala_Lumpur
-- month, the same period rule as consume_ai_usage) and row counts.
-- Zero rows when the user does not exist.
create function public.admin_user_detail(p_user_id uuid)
returns table (
  user_id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  tier text,
  entitled_until timestamptz,
  store text,
  period_type text,
  environment text,
  will_renew boolean,
  billing_issue boolean,
  product_id text,
  last_event_at timestamptz,
  ai_period text,
  ai_chat_count int,
  ai_scan_count int,
  expense_count bigint,
  budget_count bigint,
  recurring_count bigint,
  chat_session_count bigint
)
language sql stable security definer set search_path = '' as $$
  select
    u.id,
    u.email::text,
    u.created_at,
    u.last_sign_in_at,
    coalesce(p.tier, 'free'),
    e.entitled_until,
    p.store,
    p.period_type,
    coalesce(p.environment, 'PRODUCTION'),
    p.will_renew,
    p.billing_issue,
    p.product_id,
    p.last_event_at,
    per.period,
    coalesce(a.chat_count, 0),
    coalesce(a.scan_count, 0),
    (select count(*) from public.expense x where x.user_id = u.id),
    (select count(*) from public.budget b where b.user_id = u.id),
    (select count(*) from public.recurring_expense r where r.user_id = u.id),
    (select count(*) from public.chat_session s where s.user_id = u.id)
  from auth.users u
  cross join (
    select to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM') as period
  ) per
  left join public.user_profile p on p.user_id = u.id
  left join public.user_entitlement e on e.user_id = u.id
  left join public.ai_usage a on a.user_id = u.id and a.period = per.period
  where u.id = p_user_id;
$$;

-- Returns one jsonb object:
--   total_users, new_users_30d, new_users_prev_30d   accounts (auth.users)
--   active_plans  [{environment, store, tier, product_id, count}]
--                 active = user_entitlement.entitled_until > now()
--   ai_period, ai_chats, ai_scans                    this Asia/Kuala_Lumpur month
--   signups_daily [{date 'YYYY-MM-DD', count}]       last 90 Malaysia days, oldest first, zero-filled
-- Revenue is estimated by the dashboard from active_plans (prices live in code).
create or replace function public.admin_overview()
returns jsonb
language sql stable security definer set search_path = '' as $$
  with
    kl as (
      select (now() at time zone 'Asia/Kuala_Lumpur')::date as today,
             to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM') as period
    ),
    days as (
      select generate_series(kl.today - 89, kl.today, interval '1 day')::date as day from kl
    ),
    signups as (
      select (u.created_at at time zone 'Asia/Kuala_Lumpur')::date as day, count(*) as n
      from auth.users u
      where u.created_at >= now() - interval '91 days'
      group by 1
    ),
    plans as (
      select coalesce(p.environment, 'PRODUCTION') as environment,
             p.store, e.tier, p.product_id, count(*) as n
      from public.user_entitlement e
      join public.user_profile p on p.user_id = e.user_id
      where e.entitled_until > now()
      group by 1, 2, 3, 4
    ),
    usage as (
      select coalesce(sum(a.chat_count), 0) as chats, coalesce(sum(a.scan_count), 0) as scans
      from public.ai_usage a, kl
      where a.period = kl.period
    )
  select jsonb_build_object(
    'total_users', (select count(*) from auth.users),
    'new_users_30d',
      (select count(*) from auth.users where created_at >= now() - interval '30 days'),
    'new_users_prev_30d',
      (select count(*) from auth.users
        where created_at >= now() - interval '60 days' and created_at < now() - interval '30 days'),
    'active_plans', coalesce(
      (select jsonb_agg(jsonb_build_object(
         'environment', environment, 'store', store, 'tier', tier,
         'product_id', product_id, 'count', n)) from plans),
      '[]'::jsonb),
    'ai_period', (select period from kl),
    'ai_chats', (select chats from usage),
    'ai_scans', (select scans from usage),
    'signups_daily', (
      select jsonb_agg(jsonb_build_object(
               'date', to_char(d.day, 'YYYY-MM-DD'), 'count', coalesce(s.n, 0)) order by d.day)
      from days d left join signups s on s.day = d.day)
  );
$$;

revoke execute on function public.admin_search_users(text)
  from public, anon, authenticated;
grant execute on function public.admin_search_users(text) to service_role;
revoke execute on function public.admin_user_detail(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_user_detail(uuid) to service_role;
revoke execute on function public.admin_overview() from public, anon, authenticated;
grant execute on function public.admin_overview() to service_role;

commit;
