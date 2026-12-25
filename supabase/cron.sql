-- Run once in the Supabase SQL editor, after deploying the sync function.
-- Replace the two placeholder values here in the editor. Do not commit your real key.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co', 'project_url');
select vault.create_secret('YOUR-SECRET-KEY', 'secret_key');   -- Settings > API Keys, starts sb_secret_

-- mode 'full': teams, players, schedule, every score.  mode 'live': scores only.
create or replace function public.run_sync(p_mode text default 'live') returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
           || '/functions/v1/sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey',
           (select decrypted_secret from vault.decrypted_secrets where name = 'secret_key')),
    body := jsonb_build_object('mode', p_mode),
    timeout_milliseconds := 60000)
$$;
revoke execute on function public.run_sync(text) from public, anon, authenticated;

-- Every 2 minutes, but only while a game is on.
select cron.schedule('sync-live', '*/2 * * * *', $$
  select public.run_sync('live') where exists (
    select 1 from public.games where kickoff <= public.app_now() and status <> 'final')
$$);
-- Hourly: new matchups, kickoff times and stat corrections.
select cron.schedule('sync-hourly', '7 * * * *', $$ select public.run_sync('hourly') $$);
-- Daily at about 5am Eastern: rosters and injuries too.
select cron.schedule('sync-daily', '23 10 * * *', $$ select public.run_sync('full') $$);

-- First load, now.
select public.run_sync('full');
