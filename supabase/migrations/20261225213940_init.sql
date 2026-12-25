-- Playoff Challenge. One shared pool: everyone who signs up is in it.
-- The site can only read tables. Lineups change through set_pick / clear_pick,
-- so every rule (locks, positions, eliminated teams) is enforced here.

-- ---------------------------------------------------------------- tables

create table public.settings (
  id       boolean primary key default true check (id),
  season   int not null,
  fake_now timestamptz            -- rehearsals only: pretend it is this time
);
insert into public.settings (season) values (2026);

create table public.rounds (
  round      int primary key check (round between 1 and 4),
  name       text not null,
  games      int not null,        -- how many games the round has
  carried_at timestamptz          -- when lineups were copied into the next round
);
insert into public.rounds (round, name, games) values
  (1, 'Wild Card', 6), (2, 'Divisional', 4), (3, 'Conference', 2), (4, 'Super Bowl', 1);

-- The roster: one full set per conference, 16 players. The site follows this table.
-- A null conference means a player from any team.
create table public.slots (
  slot       text primary key,
  position   text not null check (position in ('QB', 'RB', 'WR', 'TE', 'K', 'DEF')),
  conference text check (conference in ('AFC', 'NFC')),
  sort       int not null
);
insert into public.slots (slot, position, conference, sort)
select conference || '-' || slot, position, conference, first + sort
  from (values ('AFC', 0), ('NFC', 8)) as c (conference, first)
 cross join (values ('QB', 'QB', 1), ('RB1', 'RB', 2), ('RB2', 'RB', 3), ('WR1', 'WR', 4),
                    ('WR2', 'WR', 5), ('TE', 'TE', 6), ('K', 'K', 7), ('DEF', 'DEF', 8)) as s (slot, position, sort);

-- One row per login. The email itself stays private in auth.users.
create table public.users (
  id         uuid primary key references auth.users (id) on delete cascade,
  team_name  text not null check (char_length(btrim(team_name)) between 1 and 30),
  created_at timestamptz not null default now()
);

create table public.teams (
  id         text primary key,    -- Sleeper code, e.g. WAS
  name       text not null,
  conference text not null check (conference in ('AFC', 'NFC')),
  seed       int
);

create table public.games (
  id         text primary key,    -- nflverse game id
  round      int not null references public.rounds (round),
  home       text not null references public.teams (id),
  away       text not null references public.teams (id),
  kickoff    timestamptz not null,
  status     text not null default 'pre' check (status in ('pre', 'in', 'final')),
  detail     text,                -- optional note, e.g. the quarter
  home_score int,
  away_score int,
  winner     text references public.teams (id)
);

create table public.players (
  id       text primary key,      -- Sleeper player id; a defense uses its team code
  name     text not null,
  position text not null,
  team     text not null references public.teams (id),
  injury   text,
  rank     int
);

create table public.picks (
  user_id   uuid not null references public.users (id) on delete cascade,
  round     int  not null references public.rounds (round),
  slot      text not null references public.slots (slot),
  player_id text not null references public.players (id),
  primary key (user_id, round, slot),
  unique (user_id, round, player_id)
);

create table public.stats (
  player_id text not null references public.players (id),
  round     int  not null references public.rounds (round),
  points    numeric(7, 2) not null,
  line      text not null default '',
  override  numeric(7, 2),        -- type a number here to correct a score by hand
  primary key (player_id, round)
);

-- ---------------------------------------------------------------- helpers

create function public.app_now() returns timestamptz
language sql stable set search_path = '' as $$
  select coalesce((select fake_now from public.settings), now())
$$;

-- The first round that still has games to finish.
create function public.current_round() returns int
language sql stable set search_path = '' as $$
  select coalesce(min(r.round), 4)
  from public.rounds r
  where r.games > (select count(*) from public.games g
                   where g.round = r.round and g.status = 'final')
$$;

-- Picks open once every matchup in the current round is known.
create function public.picks_open() returns boolean
language sql stable set search_path = '' as $$
  select r.games = (select count(*) from public.games g where g.round = r.round)
  from public.rounds r where r.round = public.current_round()
$$;

-- A player locks when his game kicks off. A team on a bye locks when the last
-- game of the round kicks off.
create function public.team_locked(p_team text, p_round int) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(
    coalesce(
      (select min(kickoff) from public.games
        where round = p_round and p_team in (home, away)),
      (select max(kickoff) from public.games where round = p_round)
    ) <= public.app_now(), false)
$$;

-- In the playoffs (played in round 1, or had the bye) and has not lost.
create function public.team_alive(p_team text) returns boolean
language sql stable set search_path = '' as $$
  select (exists (select 1 from public.teams where id = p_team and seed = 1)
          or exists (select 1 from public.games where round = 1 and p_team in (home, away)))
     and not exists (select 1 from public.games
                      where status = 'final' and p_team in (home, away) and winner <> p_team)
$$;

create function public.player_locked(p_player text, p_round int) returns boolean
language sql stable set search_path = '' as $$
  select public.team_locked(team, p_round) from public.players where id = p_player
$$;

create function public.pool_state() returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    'round', public.current_round(),
    'open', public.picks_open() and exists (          -- something can still be picked
      select 1 from public.games
       where round = public.current_round() and kickoff > public.app_now()),
    'set', public.picks_open(),
    'now', public.app_now(),
    'live', exists (select 1 from public.games where status = 'in'))
$$;

-- ---------------------------------------------------------------- sign-up

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.users (id, team_name)
  values (new.id, coalesce(
    nullif(left(btrim(new.raw_user_meta_data ->> 'team_name'), 30), ''),
    'Team ' || left(new.id::text, 4)));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- lineups

create function public.set_pick(p_slot text, p_player text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me       uuid := auth.uid();
  r        int  := public.current_round();
  s        public.slots;
  p        public.players;
  conf     text;
  existing text;
begin
  if me is null then raise exception 'Sign in first.'; end if;
  if not public.picks_open() then
    raise exception 'Picks open once all of this round''s matchups are set.';
  end if;

  select * into s from public.slots where slot = p_slot;
  if not found then raise exception 'That roster spot does not exist.'; end if;
  select * into p from public.players where id = p_player;
  if not found then raise exception 'That player is not available.'; end if;
  select conference into conf from public.teams where id = p.team;

  if p.position <> s.position then
    raise exception '% plays %, not %.', p.name, p.position, s.position;
  end if;
  if s.conference is not null and s.conference <> conf then
    raise exception 'That spot is for % players.', s.conference;
  end if;
  if not public.team_alive(p.team) then
    raise exception '% is out of the playoffs.', p.name;
  end if;
  if public.team_locked(p.team, r) then
    raise exception '% is locked. His game has started.', p.name;
  end if;

  select player_id into existing from public.picks
   where user_id = me and round = r and slot = p_slot for update;
  if existing is not null and public.player_locked(existing, r) then
    raise exception 'That spot is locked for this round.';
  end if;
  if exists (select 1 from public.picks
              where user_id = me and round = r and player_id = p_player and slot <> p_slot) then
    raise exception '% is already in your lineup.', p.name;
  end if;

  insert into public.picks (user_id, round, slot, player_id)
  values (me, r, p_slot, p_player)
  on conflict (user_id, round, slot) do update set player_id = excluded.player_id;
end $$;

create function public.clear_pick(p_slot text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  r  int  := public.current_round();
  existing text;
begin
  if me is null then raise exception 'Sign in first.'; end if;
  select player_id into existing from public.picks
   where user_id = me and round = r and slot = p_slot for update;
  if existing is null then return; end if;
  if public.player_locked(existing, r) then
    raise exception 'That spot is locked for this round.';
  end if;
  delete from public.picks where user_id = me and round = r and slot = p_slot;
end $$;

-- When a round finishes, copy every surviving pick into the next round, once.
create function public.carry_over() returns void
language plpgsql set search_path = '' as $$
declare r int;
begin
  for r in
    update public.rounds set carried_at = now()
     where round < public.current_round() and carried_at is null
    returning round
  loop
    insert into public.picks (user_id, round, slot, player_id)
    select k.user_id, r + 1, k.slot, k.player_id
      from public.picks k join public.players p on p.id = k.player_id
     where k.round = r and public.team_alive(p.team)
    on conflict do nothing;
  end loop;
end $$;

-- ---------------------------------------------------------------- views

-- Every visible pick with its multiplier: how many rounds in a row, ending with
-- this one, the player has been in the lineup. Changing slots does not reset it.
create view public.pick_scores with (security_invoker = true) as
with runs as (
  select k.*, k.round - row_number() over (
           partition by k.user_id, k.player_id order by k.round) as run
    from public.picks k
), mult as (
  select runs.*, row_number() over (
           partition by user_id, player_id, run order by round)::int as multiplier
    from runs
)
select m.user_id, m.round, m.slot, m.player_id,
       p.name, p.position, p.team, p.injury,
       m.multiplier,
       coalesce(s.override, s.points, 0) as base,
       coalesce(s.override, s.points, 0) * m.multiplier as points,
       coalesce(s.line, '') as line,
       case when g.home = p.team then g.away else g.home end as opponent,
       g.home = p.team as at_home,
       g.kickoff, g.status, g.detail,
       case when g.home = p.team then g.home_score else g.away_score end as team_score,
       case when g.home = p.team then g.away_score else g.home_score end as opponent_score,
       public.team_locked(p.team, m.round) as locked,
       public.team_alive(p.team) as alive
  from mult m
  join public.players p on p.id = m.player_id
  left join public.stats s on s.player_id = m.player_id and s.round = m.round
  left join public.games g on g.round = m.round and p.team in (g.home, g.away);

create view public.standings with (security_invoker = true) as
select u.id as user_id, u.team_name,
       coalesce(sum(k.points), 0) as total,
       coalesce(sum(k.points) filter (where k.round = 1), 0) as r1,
       coalesce(sum(k.points) filter (where k.round = 2), 0) as r2,
       coalesce(sum(k.points) filter (where k.round = 3), 0) as r3,
       coalesce(sum(k.points) filter (where k.round = 4), 0) as r4
  from public.users u left join public.pick_scores k on k.user_id = u.id
 group by u.id, u.team_name;

-- Who can be picked in the current round.
create view public.available_players with (security_invoker = true) as
select p.id, p.name, p.position, p.team, t.conference, p.injury, p.rank,
       case when g.home = p.team then g.away else g.home end as opponent,
       g.home = p.team as at_home, g.kickoff,
       public.team_locked(p.team, c.round) as locked
  from (select public.current_round() as round) c
  cross join public.players p
  join public.teams t on t.id = p.team
  left join public.games g on g.round = c.round and p.team in (g.home, g.away)
 where public.team_alive(p.team);

-- ---------------------------------------------------------------- used by the sync function

create function public.sync_state() returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    'season', (select season from public.settings),
    'round', public.current_round(),
    'teams', (select coalesce(json_agg(id), '[]'::json) from public.teams),
    'started', (select coalesce(json_agg(distinct round order by round), '[]'::json)
                  from public.games where status <> 'pre'),
    'field', (select coalesce(json_agg(id), '[]'::json) from public.teams t
               where t.seed = 1 or exists (select 1 from public.games g
                      where g.round = 1 and t.id in (g.home, g.away))))
$$;

create function public.apply_teams(p jsonb) returns void
language sql set search_path = '' as $$
  insert into public.teams (id, name, conference, seed)
  select id, name, conference, seed
    from jsonb_to_recordset(p) as x(id text, name text, conference text, seed int)
  on conflict (id) do update
    set name = excluded.name, conference = excluded.conference, seed = excluded.seed
$$;

create function public.apply_games(p jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.games (id, round, home, away, kickoff, status, detail, home_score, away_score, winner)
  select x.id, x.round, x.home, x.away, x.kickoff,
         case when f.future then 'pre' else x.status end,
         case when f.future then null else x.detail end,
         case when f.future then null else x.home_score end,
         case when f.future then null else x.away_score end,
         case when f.future then null else x.winner end
    from jsonb_to_recordset(p) as x(id text, round int, home text, away text, kickoff timestamptz,
           status text, detail text, home_score int, away_score int, winner text)
    -- During a rehearsal, hide results of games "later" than the pretend time.
    cross join lateral (select exists (select 1 from public.settings
           where fake_now is not null and x.kickoff > fake_now) as future) f
  on conflict (id) do update
    set round = excluded.round, home = excluded.home, away = excluded.away,
        kickoff = excluded.kickoff, status = excluded.status, detail = excluded.detail,
        home_score = excluded.home_score, away_score = excluded.away_score, winner = excluded.winner;
  perform public.carry_over();
end $$;

create function public.apply_players(p jsonb) returns void
language sql set search_path = '' as $$
  insert into public.players (id, name, position, team, injury, rank)
  select x.id, x.name, x.position, x.team, x.injury, x.rank
    from jsonb_to_recordset(p) as x(id text, name text, position text, team text, injury text, rank int)
    join public.teams t on t.id = x.team
  on conflict (id) do update
    set name = excluded.name, position = excluded.position, team = excluded.team,
        injury = excluded.injury, rank = excluded.rank
$$;

create function public.apply_stats(p_round int, p jsonb) returns void
language sql set search_path = '' as $$
  insert into public.stats (player_id, round, points, line)
  select x.id, p_round, x.points, x.line
    from jsonb_to_recordset(p) as x(id text, points numeric, line text)
    join public.players pl on pl.id = x.id
   where exists (select 1 from public.games g where g.round = p_round
                  and g.status <> 'pre' and pl.team in (g.home, g.away))
  on conflict (player_id, round) do update
    set points = excluded.points, line = excluded.line
$$;

-- Wipe the season and start another. Logins stay. Run from the SQL editor:
--   select reset_pool(2027);
create function public.reset_pool(p_season int, p_fake_now timestamptz default null) returns void
language plpgsql set search_path = '' as $$
begin
  truncate public.picks, public.stats, public.games, public.players, public.teams;
  update public.rounds set carried_at = null where true;
  update public.settings set season = p_season, fake_now = p_fake_now where true;
end $$;

-- ---------------------------------------------------------------- permissions

alter table public.settings enable row level security;
alter table public.rounds   enable row level security;
alter table public.slots    enable row level security;
alter table public.users    enable row level security;
alter table public.teams    enable row level security;
alter table public.games    enable row level security;
alter table public.players  enable row level security;
alter table public.picks    enable row level security;
alter table public.stats    enable row level security;

create policy "read" on public.settings for select to authenticated using (true);
create policy "read" on public.rounds   for select to authenticated using (true);
create policy "read" on public.slots    for select to authenticated using (true);
create policy "read" on public.users    for select to authenticated using (true);
create policy "read" on public.teams    for select to authenticated using (true);
create policy "read" on public.games    for select to authenticated using (true);
create policy "read" on public.players  for select to authenticated using (true);
create policy "read" on public.stats    for select to authenticated using (true);
create policy "rename own team" on public.users for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Other people's picks stay hidden until that player locks.
create policy "own picks, or locked ones" on public.picks for select to authenticated
  using (user_id = (select auth.uid()) or public.player_locked(player_id, round));

revoke all on all tables in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant usage on schema public to authenticated, service_role;
grant select on all tables in schema public to authenticated;
grant update (team_name) on public.users to authenticated;
grant execute on function public.app_now(), public.current_round(), public.picks_open(),
  public.pool_state(), public.team_locked(text, int), public.team_alive(text),
  public.player_locked(text, int), public.set_pick(text, text), public.clear_pick(text)
  to authenticated;

grant all on all tables in schema public to service_role;
grant execute on all functions in schema public to service_role;
