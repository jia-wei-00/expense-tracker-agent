-- Applied to production: 2026-12-05
-- Moves storage cleanup out of SQL. storage.objects has a protect_delete
-- trigger (Supabase) that rejects SQL deletes, so purge_lapsed_user_data has
-- failed every night since it was scheduled and purged nothing. Rows are still
-- purged here; the admin Worker removes the files through the Storage API
-- (which deletes the stored bytes, not only the row), finding them with
-- user_storage_files.
--
-- The purge job is unscheduled here on purpose: switching on a job that
-- deletes user data is a separate step, taken after a dry run.
begin;

select cron.unschedule(jobid) from cron.job where jobname = 'purge-lapsed-user-data';

-- Users whose plan and billing grace ended more than 90 days ago.
create or replace function public.lapsed_user_ids()
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select user_id
  from public.user_profile
  where expires_at is not null  -- has held a plan at some point
    and greatest(
          coalesce(expires_at, 'epoch'::timestamptz),
          coalesce(grace_expires_at, 'epoch'::timestamptz)
        ) < now() - interval '90 days';
$$;

-- The chat files of these users: what they uploaded to chat-images or
-- chat-audio (owner_id, set by Storage from the uploader's JWT), plus
-- chat-audio objects under '<user id>/'. owner_id is not a foreign key, so
-- this still finds the files after the account is deleted.
create or replace function public.user_storage_files(p_user_ids uuid[])
returns table (bucket_id text, name text)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, o.name
  from storage.objects o
  where o.bucket_id in ('chat-images', 'chat-audio')
    and (
      o.owner_id = any (p_user_ids::text[])
      or (o.bucket_id = 'chat-audio' and split_part(o.name, '/', 1) = any (p_user_ids::text[]))
    );
$$;

-- Same as 20261027000200 minus the storage.objects delete (see above).
create or replace function public.purge_lapsed_user_data()
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  lapsed uuid[] := array(select public.lapsed_user_ids());
begin
  -- FK order: records before loans, dependants before categories.
  delete from public.loan_record       where user_id = any (lapsed);
  delete from public.loan              where user_id = any (lapsed);
  delete from public.budget            where user_id = any (lapsed);
  delete from public.recurring_expense where user_id = any (lapsed);
  delete from public.expense           where user_id = any (lapsed);
  delete from public.expense_category  where user_id = any (lapsed);
  delete from public.chat_session      where user_id = any (lapsed); -- chat_message cascades
  raise log 'purge_lapsed_user_data purged % users', cardinality(lapsed);

  -- Webhook audit log is for debugging only; cap it so it does not grow with time.
  delete from public.revenuecat_event where received_at < now() - interval '90 days';

  return cardinality(lapsed);
end;
$$;

revoke execute on function public.lapsed_user_ids() from public, anon, authenticated;
revoke execute on function public.user_storage_files(uuid[]) from public, anon, authenticated;
revoke execute on function public.purge_lapsed_user_data() from public, anon, authenticated;
grant execute on function public.lapsed_user_ids() to service_role;
grant execute on function public.user_storage_files(uuid[]) to service_role;

commit;
