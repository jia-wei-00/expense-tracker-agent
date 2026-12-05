-- Applied to production: 2026-12-05
-- Read-only numbers for the admin dashboard's Overview page. Service role only:
-- SECURITY DEFINER (reads auth.users and every user's plan), so execute is
-- revoked from public, anon and authenticated.
--
-- Returns one jsonb object:
--   total_users, new_users_30d, new_users_prev_30d   accounts (auth.users)
--   active_plans  [{store, tier, product_id, count}]  active = user_entitlement.entitled_until > now()
--   ai_period, ai_chats, ai_scans                    this Asia/Kuala_Lumpur month
--   signups_daily [{date 'YYYY-MM-DD', count}]       last 90 Malaysia days, oldest first, zero-filled
-- Revenue is estimated by the dashboard from active_plans (prices live in code).
begin;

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
      select p.store, e.tier, p.product_id, count(*) as n
      from public.user_entitlement e
      join public.user_profile p on p.user_id = e.user_id
      where e.entitled_until > now()
      group by 1, 2, 3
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
         'store', store, 'tier', tier, 'product_id', product_id, 'count', n)) from plans),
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

revoke execute on function public.admin_overview() from public, anon, authenticated;
grant execute on function public.admin_overview() to service_role;

commit;
