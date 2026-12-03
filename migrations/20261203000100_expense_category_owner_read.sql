-- Applied to production 2026-12-03 (as migration expense_category_owner_read).
-- Security: the SELECT policy on public.expense_category was `using (true)` for
-- every role, so any client (even anon) could read every user's categories.
-- It now lets an authenticated user read only their own rows, and its name
-- says so. No data change.
alter policy "Enable read access for all users" on public.expense_category
  to authenticated
  using ((select auth.uid()) = user_id);

alter policy "Enable read access for all users" on public.expense_category
  rename to "users select own categories";
