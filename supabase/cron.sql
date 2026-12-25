-- Run once in the Supabase SQL editor, after deploying the sync function.
-- Change YOUR-PROJECT-REF below first. There are no keys to paste: the database
-- makes its own random token and the sync function checks it.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co', 'project_url');
select vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'sync_token');

create or replace function public.sync_allowed(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets
                  where name = 'sync_token' and decrypted_secret = p_token)
$$;

-- live: scores for the current round.  hourly: seeds, matchups and stat corrections.
-- full: all of that plus the player list.
create or replace function public.run_sync(p_mode text default 'live') returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-token',
           (select decrypted_secret from vault.decrypted_secrets where name = 'sync_token')),
    body := jsonb_build_object('mode', p_mode),
    timeout_milliseconds := 60000)
$$;

revoke execute on function public.sync_allowed(text), public.run_sync(text) from public, anon, authenticated;
grant execute on function public.sync_allowed(text) to service_role;

-- Every 2 minutes, but only while a game is on.
select cron.schedule('sync-live', '*/2 * * * *', $$
  select public.run_sync('live') where exists (
    select 1 from public.games where kickoff <= public.app_now() and status <> 'final')
$$);
select cron.schedule('sync-hourly', '7 * * * *', $$ select public.run_sync('hourly') $$);
select cron.schedule('sync-daily', '23 10 * * *', $$ select public.run_sync('full') $$);

-- Save everyone's lineups around each kickoff, and daily when something changed.
select cron.schedule('backup-kickoffs', '* * * * *', $$ select public.backup_tick() $$);
select cron.schedule('backup-daily', '30 9 * * *', $$ select public.backup_lineups('daily') $$);

-- These jobs log every run. Keep a week of that log so it never fills the free storage.
select cron.schedule('tidy-job-history', '45 9 * * *', $$
  delete from cron.job_run_details where start_time < now() - interval '7 days'
$$);

-- First load, now.
select public.run_sync('full');
