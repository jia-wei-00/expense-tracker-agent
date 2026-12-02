-- Reads stay ownership-only so a free or lapsed user can still see (and export)
-- their rows; insert, update and delete keep requiring an active Plus/Pro plan
-- (see 20261102000000_require_plan_rls.sql).

drop policy "plan users select own expenses" on public.expense;
create policy "users select own expenses" on public.expense
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy "plan users select own sessions" on public.chat_session;
create policy "users select own sessions" on public.chat_session
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy "plan users select own messages" on public.chat_message;
create policy "users select own messages" on public.chat_message
  for select to authenticated
  using (
    exists (
      select 1 from public.chat_session s
      where s.id = chat_message.session_id and s.user_id = (select auth.uid())
    )
  );
