-- Only users with an active Plus or Pro plan may use their cloud expense and
-- chat rows. Every policy keeps the per-user ownership check and adds
-- has_active_plan(), which reads the user_entitlement view
-- (entitled_until > now()), so a lapsed plan is rejected even while
-- user_profile.tier still says plus/pro. Free users keep their data on the
-- device only (docs/subscription-api.md › Retention).

create or replace function public.has_active_plan()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_entitlement
    where user_id = (select auth.uid()) and entitled_until > now()
  );
$$;
revoke all on function public.has_active_plan() from public;
grant execute on function public.has_active_plan() to authenticated;

-- expense -------------------------------------------------------------------
drop policy "Authenticated users can view their own profiles" on public.expense;
drop policy "Authenticated users can create profiles" on public.expense;
drop policy "Authenticated users can update their own profiles" on public.expense;
drop policy "Authenticated users can update their own records" on public.expense;
drop policy "Authenticated users can delete their own profiles" on public.expense;

create policy "plan users select own expenses" on public.expense
  for select to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users insert own expenses" on public.expense
  for insert to authenticated
  with check ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users update own expenses" on public.expense
  for update to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan())
  with check ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users delete own expenses" on public.expense
  for delete to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan());

-- chat_session --------------------------------------------------------------
drop policy "users select own sessions" on public.chat_session;
drop policy "users insert own sessions" on public.chat_session;
drop policy "users update own sessions" on public.chat_session;
drop policy "users delete own sessions" on public.chat_session;

create policy "plan users select own sessions" on public.chat_session
  for select to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users insert own sessions" on public.chat_session
  for insert to authenticated
  with check ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users update own sessions" on public.chat_session
  for update to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan())
  with check ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users delete own sessions" on public.chat_session
  for delete to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan());

-- chat_message (the Worker writes via the service role; clients read/delete) --
drop policy "users select own messages" on public.chat_message;
drop policy "users delete own messages" on public.chat_message;

create policy "plan users select own messages" on public.chat_message
  for select to authenticated
  using (
    public.has_active_plan()
    and exists (
      select 1 from public.chat_session s
      where s.id = chat_message.session_id and s.user_id = (select auth.uid())
    )
  );
create policy "plan users delete own messages" on public.chat_message
  for delete to authenticated
  using (
    public.has_active_plan()
    and exists (
      select 1 from public.chat_session s
      where s.id = chat_message.session_id and s.user_id = (select auth.uid())
    )
  );
