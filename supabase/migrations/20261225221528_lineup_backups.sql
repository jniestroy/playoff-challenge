-- Lineup backups. Everyone's picks are saved 10 minutes before each kickoff, again at
-- kickoff once those players lock, daily when something changed, and before any reset
-- or restore. Nobody can read these from the site, since they hold hidden picks.

create table public.lineup_backups (
  id       bigint generated always as identity primary key,
  taken_at timestamptz not null default now(),
  kind     text not null,
  kickoff  timestamptz,           -- which kickoff it was taken for, if any
  season   int not null,
  round    int not null,
  picks    jsonb not null,
  unique (kind, kickoff)
);
alter table public.lineup_backups enable row level security;

create function public.backup_lineups(p_kind text default 'by hand', p_kickoff timestamptz default null)
returns bigint language plpgsql set search_path = '' as $$
declare
  saved  jsonb;
  new_id bigint;
begin
  select jsonb_agg(jsonb_build_object(
           'user_id', k.user_id, 'team_name', u.team_name, 'round', k.round, 'slot', k.slot,
           'player_id', k.player_id, 'player', p.name, 'team', p.team)
         order by k.user_id, k.round, k.slot)
    into saved
    from public.picks k
    join public.users u on u.id = k.user_id
    join public.players p on p.id = k.player_id;
  if saved is null then return null; end if;   -- nothing to save yet
  if p_kind = 'daily' and saved = (select picks from public.lineup_backups order by id desc limit 1) then
    return null;                               -- nothing changed since the last one
  end if;
  insert into public.lineup_backups (kind, kickoff, season, round, picks)
  values (p_kind, p_kickoff, (select season from public.settings), public.current_round(), saved)
  on conflict (kind, kickoff) do nothing
  returning id into new_id;
  return new_id;
end $$;

-- Runs every minute. Does nothing unless a kickoff is close.
create function public.backup_tick() returns void
language sql set search_path = '' as $$
  select public.backup_lineups(w.kind, w.kickoff)
    from (select distinct kickoff, case when kickoff > public.app_now()
                 then 'before kickoff' else 'at kickoff' end as kind
            from public.games
           where kickoff > public.app_now() - interval '10 minutes'
             and kickoff <= public.app_now() + interval '10 minutes') w
   where not exists (select 1 from public.lineup_backups b
                      where b.kind = w.kind and b.kickoff = w.kickoff)
$$;

-- The list to choose from: select * from backup_list;
create view public.backup_list with (security_invoker = true) as
select b.id, to_char(b.taken_at at time zone 'America/New_York', 'Dy Mon DD, HH12:MI AM') as taken_eastern,
       b.kind, b.season, b.round,
       (select count(distinct x ->> 'user_id') from jsonb_array_elements(b.picks) x) as teams,
       jsonb_array_length(b.picks) as picks
  from public.lineup_backups b
 order by b.id desc;

-- Put lineups back:  select restore_lineups(12);            everyone
--                    select restore_lineups(12, 'Big Dad');  one team
-- It saves the current lineups first, so a restore can be undone the same way.
-- Rounds later than the backup are left alone.
create function public.restore_lineups(p_backup bigint, p_team text default null) returns text
language plpgsql set search_path = '' as $$
declare
  b        public.lineup_backups;
  undo     bigint;
  wanted   int;
  restored int;
begin
  select * into b from public.lineup_backups where id = p_backup;
  if not found then raise exception 'There is no backup %.', p_backup; end if;
  if p_team is not null and not exists (select 1 from public.users where team_name = p_team) then
    raise exception 'There is no team called "%".', p_team;
  end if;
  undo := public.backup_lineups('before restore');

  delete from public.picks k
   where k.round <= b.round
     and (p_team is null or k.user_id in (select id from public.users where team_name = p_team));

  select count(*) into wanted
    from jsonb_to_recordset(b.picks) as x(user_id uuid)
   where p_team is null or x.user_id in (select id from public.users where team_name = p_team);

  insert into public.picks (user_id, round, slot, player_id)
  select x.user_id, x.round, x.slot, x.player_id
    from jsonb_to_recordset(b.picks) as x(user_id uuid, round int, slot text, player_id text)
    join public.users u on u.id = x.user_id
    join public.players p on p.id = x.player_id
    join public.slots s on s.slot = x.slot
   where (p_team is null or u.team_name = p_team) and x.round <= b.round
  on conflict do nothing;
  get diagnostics restored = row_count;

  return format('Restored %s of %s picks from backup %s. %s', restored, wanted, p_backup,
    case when undo is null then 'There were no lineups to save first.'
         else format('To undo this, run: select restore_lineups(%s);', undo) end);
end $$;

-- A reset now saves lineups first.
create or replace function public.reset_pool(p_season int, p_fake_now timestamptz default null) returns void
language plpgsql set search_path = '' as $$
begin
  perform public.backup_lineups('before reset');
  truncate public.picks, public.stats, public.games, public.players, public.teams;
  update public.rounds set carried_at = null where true;
  update public.settings set season = p_season, fake_now = p_fake_now where true;
end $$;

revoke all on public.lineup_backups, public.backup_list from public, anon, authenticated;
revoke execute on function public.backup_lineups(text, timestamptz), public.backup_tick(),
  public.restore_lineups(bigint, text) from public, anon, authenticated;
