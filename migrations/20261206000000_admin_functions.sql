-- Applied to production: 2026-12-05
-- Read-only user lookups for the admin dashboard. Service role only: the
-- functions are SECURITY DEFINER (they read auth.users and every user's rows),
-- so execute is revoked from public, anon and authenticated.
begin;

-- Search by email substring or exact user id (any case); an empty query
-- lists every account. Newest accounts first, max 50.
-- `tier` is the stored tier ('free' when no profile row); `entitled_until`
-- tells whether it is still active (see the user_entitlement view).
create or replace function public.admin_search_users(p_query text)
returns table (
  user_id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  tier text,
  entitled_until timestamptz,
  store text,
  period_type text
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
    p.period_type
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
create or replace function public.admin_user_detail(p_user_id uuid)
returns table (
  user_id uuid,
  email text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  tier text,
  entitled_until timestamptz,
  store text,
  period_type text,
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

revoke execute on function public.admin_search_users(text)
  from public, anon, authenticated;
grant execute on function public.admin_search_users(text) to service_role;
revoke execute on function public.admin_user_detail(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_user_detail(uuid) to service_role;

commit;
