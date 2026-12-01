-- Applied to production 2026-12-02 (via supabase db query --linked).
begin;

-- Recurring transactions are Plus / Pro. Creating or changing one needs an active plan, the same
-- has_active_plan() rule as public.expense. Reading and deleting stay ownership-only, so a free or
-- lapsed user can still see and remove old items (the cron already skips them).
drop policy "Users can create their own recurring expenses" on public.recurring_expense;
drop policy "Users can update their own recurring expenses" on public.recurring_expense;

create policy "plan users insert own recurring expenses" on public.recurring_expense
  for insert to authenticated
  with check ((select auth.uid()) = user_id and public.has_active_plan());
create policy "plan users update own recurring expenses" on public.recurring_expense
  for update to authenticated
  using ((select auth.uid()) = user_id and public.has_active_plan())
  with check ((select auth.uid()) = user_id and public.has_active_plan());

-- Budgets feature flag (Home card + Settings → Manage budgets); starts on.
insert into public.feature_flags (key, value) values ('budget', '{"enabled": true}');

commit;
