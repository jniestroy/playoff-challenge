# Playoff Challenge

A family version of the old NFL.com game. Pick a QB, 2 RB, 2 WR, TE, K and DEF
from each conference, 16 players in all. Keep a player while his team keeps winning and his points count 1×, 2×, 3×, then 4×.
PPR scoring. One shared pool: anyone who makes a login on the site is in it.

- `docs/` is the website, served by GitHub Pages. Plain HTML, CSS and JavaScript, no build step.
- `supabase/migrations/` is the database: tables, lineup rules, locks and standings.
- `supabase/functions/sync/` pulls the schedule and final scores from
  [nflverse](https://github.com/nflverse/nflverse-data) and players and stats from Sleeper.
- `supabase/cron.sql` runs the sync every 2 minutes during games, hourly, and daily.

## Set it up

This copy is already connected to the Supabase project `rntuwedaaaikfkrciiwc`, with steps 1, 3, 4
and 5 done. The full list is here in case you ever need to rebuild it.

1. **Make a free project** at <https://supabase.com/dashboard>. Note its project ref, the
   random part of its URL.
2. **Turn off email confirmation**: Authentication > Sign In / Providers > Email > Confirm email.
   Supabase's built-in email only reaches your own Supabase team, so nobody else could finish signing up.
3. **Create the database and deploy the sync**, from this folder:

   ```sh
   npx supabase login
   npx supabase link --project-ref YOUR-PROJECT-REF
   npx supabase db push
   npx supabase functions deploy sync
   ```

4. **Start the schedule**: open `supabase/cron.sql`, change `YOUR-PROJECT-REF`, and run it in
   the Supabase SQL editor. A minute later the `teams` table should have 32 rows.
5. **Connect the site**: put the project URL and *publishable* key (Settings > API Keys) in
   `docs/config.js` and push. That key is meant to be public. Never put a secret key in this repo.
6. **Turn on GitHub Pages**: repo Settings > Pages > Deploy from a branch > `main`, `/docs`.
   The site will be at <https://jniestroy.github.io/playoff-challenge/>.

Picks open by themselves once nflverse lists all six Wild Card games.

## Rehearse before the real thing

This replays last season's playoffs. It clears picks and scores but keeps logins, so do it
before anyone makes real picks. Players show up on their current teams, so anyone who has
moved since last January may look out of place. Run these in the SQL editor:

```sql
select reset_pool(2025, '2026-01-09 12:00-05');   -- pretend it is the Friday before Wild Card
select run_sync('full');                          -- now make picks on the site
update settings set fake_now = '2026-01-13 08:00-05';   -- jump past Wild Card weekend
select run_sync('hourly');                        -- scores appear, survivors carry over at 2x
-- later jumps: 2026-01-19, 2026-01-26, 2026-02-09

select reset_pool(2026);                          -- back to the real season
select run_sync('full');
```

## Running it

- **Someone forgot their password** (SQL editor):

  ```sql
  update auth.users set encrypted_password = extensions.crypt('new-password', extensions.gen_salt('bf'))
  where email = 'them@example.com';
  ```

- **A score is wrong**: type the right number in the `override` column of the `stats` table.
- **Remove someone**: delete them under Authentication > Users. Their picks go too.
- **Close sign-ups** once everyone is in: Authentication > Sign In / Providers > Allow new users to sign up.
- **Change scoring**: edit `supabase/functions/sync/scoring.ts`, redeploy, and update the text in `docs/app.js`.
- **Change the roster**: edit the `slots` table before picks open. Leave `conference` empty for a
  spot that can hold a player from any team.
- **Check the sync**: Edge Functions > sync > Logs.
- **Before the Super Bowl**: free Supabase projects pause after a quiet week, and there are two weeks
  with no games. The hourly sync should keep it awake, but open the site that week to be sure.
- **Next year**: `select reset_pool(2027); select run_sync('full');`

Sleeper's stats feed is free but undocumented, so it could change without notice. ESPN's feed is not
used because ESPN blocks requests from cloud servers, which is also why there is no live game clock.

## Tests

`npm install && npm test` plays a full postseason through the real database code. It uses last
season's real bracket with made-up player stats, and needs no accounts or network.
