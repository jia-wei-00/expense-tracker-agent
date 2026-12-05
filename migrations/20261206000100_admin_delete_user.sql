-- Applied to production: 2026-12-05
-- Admin dashboard writes. Service role only: both functions are SECURITY
-- DEFINER, so execute is revoked from public, anon and authenticated.
--
-- Storage files are not touched here: storage.objects has a protect_delete
-- trigger that rejects SQL deletes, so the dashboard removes the user's
-- chat-images and chat-audio files through the Storage API afterwards, found
-- by uploader with user_storage_files (20261206000200_purge_without_storage.sql).
begin;

-- Deletes a user and everything they stored, in one transaction. Returns the
-- rows deleted per table, or null when the user does not exist.
-- expense, expense_category, loan and loan_record reference auth.users without
-- ON DELETE CASCADE, so they go first, in the purge_lapsed_user_data order
-- (records before loans, dependants before categories). The rest cascades from
-- auth.users; it is deleted explicitly anyway so the counts are complete.
create or replace function public.admin_delete_user(p_user_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  counts jsonb := '{}'::jsonb;
  n bigint;
begin
  if not exists (select 1 from auth.users where id = p_user_id) then
    return null;
  end if;

  delete from public.loan_record where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('loan_record', n);
  delete from public.loan where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('loan', n);
  delete from public.budget where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('budget', n);
  delete from public.recurring_expense where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('recurring_expense', n);
  delete from public.expense where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('expense', n);
  delete from public.expense_category where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('expense_category', n);
  delete from public.chat_session where user_id = p_user_id; -- chat_message cascades
  get diagnostics n = row_count; counts := counts || jsonb_build_object('chat_session', n);
  delete from public.ai_usage where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('ai_usage', n);
  delete from public.user_profile where user_id = p_user_id;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('user_profile', n);
  delete from public.revenuecat_event where app_user_id = p_user_id::text;
  get diagnostics n = row_count; counts := counts || jsonb_build_object('revenuecat_event', n);
  delete from auth.users where id = p_user_id; -- identities and sessions cascade

  return counts;
end;
$$;

-- Ends a database-only promotional plan (store 'promotional', lowercase; a
-- RevenueCat grant is revoked through RevenueCat instead). Returns false when
-- the user has no such active plan.
create or replace function public.admin_end_plan(p_user_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.user_profile
     set expires_at = now(), grace_expires_at = null, will_renew = false, updated_at = now()
   where user_id = p_user_id
     and store = 'promotional'
     and expires_at > now();
  return found;
end;
$$;

revoke execute on function public.admin_delete_user(uuid) from public, anon, authenticated;
revoke execute on function public.admin_end_plan(uuid) from public, anon, authenticated;
grant execute on function public.admin_delete_user(uuid) to service_role;
grant execute on function public.admin_end_plan(uuid) to service_role;

commit;
