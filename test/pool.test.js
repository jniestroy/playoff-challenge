// Plays a whole postseason through the real migration and the real sync code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { runSync } from "../supabase/functions/sync/sync.ts";
import { EXPECTED, feeds } from "./feeds.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

async function pool() {
  const db = new PGlite();
  await db.exec(read("./supabase_stub.sql"));
  const migrations = readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort();
  for (const file of migrations) await db.exec(read(`../supabase/migrations/${file}`));
  const as = async (role, claims, sql, args) => db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    return (await tx.query(sql, args)).rows;
  });
  const rpc = async (name, args = {}) => {
    const keys = Object.keys(args);
    const values = Object.values(args).map((v) => (typeof v === "object" ? JSON.stringify(v) : v));
    const rows = await as("service_role", {}, `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`)}) as out`, values);
    return rows[0].out;
  };
  const signUp = async (team) => (await db.query(
    "insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id",
    [`${team}@example.com`, JSON.stringify({ team_name: team })])).rows[0].id;
  return {
    db, rpc, signUp,
    query: (user, sql, args) => as("authenticated", { sub: user }, sql, args),
    pick: (user, slot, player) => as("authenticated", { sub: user }, "select set_pick($1, $2)", [slot, player]),
    clear: (user, slot) => as("authenticated", { sub: user }, "select clear_pick($1)", [slot]),
    at: (time) => db.query("update settings set fake_now = $1", [time]),
    lineup: async (user, round, viewer = user) => Object.fromEntries((await as("authenticated", { sub: viewer },
      "select * from pick_scores where user_id = $1 and round = $2", [user, round])).map((p) => [p.slot, p])),
  };
}

test("a full postseason", async (t) => {
  const p = await pool();
  await p.db.query("select reset_pool(2025, '2026-01-06T12:00Z')");
  const mom = await p.signUp("Mom"), dad = await p.signUp("Dad"), late = await p.signUp("Late");
  const sync = (mode, options) => runSync(mode, { ...feeds(options), rpc: p.rpc });

  await t.test("picks stay closed until every matchup is set", async () => {
    await sync("full", { tbd: [1, 2, 3, 4] });
    await assert.rejects(p.pick(mom, "QB", "NE-QB1"), /matchups are set|not available/);
  });

  await t.test("the field is the 12 Wild Card teams plus the two byes", async () => {
    await sync("full", { tbd: [2, 3, 4] });
    const teams = await p.query(mom, "select distinct team from available_players order by 1");
    assert.equal(teams.length, 14);
    assert.ok(!teams.some((r) => ["IND", "WAS", "KC"].includes(r.team)));
    const byes = await p.query(mom, "select id from teams where seed = 1 order by 1");
    assert.deepEqual(byes.map((r) => r.id), ["DEN", "SEA"]);
  });

  await t.test("lineup rules", async () => {
    assert.equal((await p.query(mom, "select * from slots where conference is null")).length, 8);
    await assert.rejects(p.pick(mom, "QB", "NE-RB1"), /plays RB, not QB/);
    await assert.rejects(p.pick(mom, "FLEX", "NE-RB1"), /does not exist/);
    await p.pick(mom, "RB1", "SEA-RB1");
    await assert.rejects(p.pick(mom, "RB2", "SEA-RB1"), /already in your lineup/);
    for (const [slot, id] of [["QB", "NE-QB1"], ["RB2", "LAR-RB1"], ["WR1", "PIT-WR1"], ["WR2", "SEA-WR1"], ["TE", "GB-TE1"], ["K", "SEA-K1"], ["DEF", "NE"]]) {
      await p.pick(mom, slot, id);
    }
    await p.pick(dad, "QB", "LAR-QB1");
    await p.pick(dad, "RB1", "PIT-RB1");
  });

  await t.test("nobody can write tables directly or read hidden picks", async () => {
    await assert.rejects(p.query(dad, "insert into picks values ($1, 1, 'TE', 'NE-TE1')", [dad]), /permission denied/);
    await assert.rejects(p.query(dad, "update picks set player_id = 'NE-QB2'"), /permission denied/);
    await assert.rejects(p.query(dad, "update settings set fake_now = null"), /permission denied/);
    await assert.rejects(p.query(dad, "select apply_stats(1, '[]')"), /permission denied/);
    await assert.rejects(p.query(dad, "select reset_pool(2025)"), /permission denied/);
    assert.deepEqual(await p.lineup(mom, 1, dad), {});
    await p.query(dad, "update users set team_name = 'Hacked' where id = $1", [mom]);
    await p.query(dad, "update users set team_name = 'Big Dad' where id = $1", [dad]);
    const names = (await p.query(dad, "select team_name from users order by 1")).map((r) => r.team_name);
    assert.deepEqual(names, ["Big Dad", "Late", "Mom"]);
  });

  await t.test("each player locks at his own kickoff", async () => {
    await p.at("2026-01-10T22:00Z"); // Rams at Panthers under way
    await sync("live", { tbd: [2, 3, 4], playing: ["LA@CAR"] });
    await assert.rejects(p.pick(dad, "QB", "NE-QB1"), /spot is locked/);
    await assert.rejects(p.clear(dad, "QB"), /spot is locked/);
    await assert.rejects(p.pick(late, "QB", "LAR-QB1"), /is locked/);
    await p.pick(late, "QB", "NE-QB1");
    await p.pick(late, "RB1", "SEA-RB1"); // bye teams stay open until Monday's game
    const seen = await p.lineup(mom, 1, dad);
    assert.deepEqual(Object.keys(seen), ["RB2"]); // only the Rams back has kicked off
    assert.equal(seen.RB2.status, "in");
    assert.equal(Number(seen.RB2.points), EXPECTED.RB);
  });

  await t.test("after the round: survivors carry over, losers drop, byes scored nothing", async () => {
    await p.at("2026-01-13T06:00Z");
    await sync("live", { tbd: [2, 3, 4] });
    const one = await p.lineup(mom, 1);
    assert.equal(Number(one.RB1.points), 0); // Seattle bye
    assert.equal(Number(one.QB.points), EXPECTED.QB);
    assert.equal(Number(one.DEF.points), 3 + 2 + 2 + 6 + 7); // 3 allowed
    const two = await p.lineup(mom, 2);
    assert.deepEqual(Object.keys(two).sort(), ["DEF", "K", "QB", "RB1", "RB2", "WR2"]); // lost PIT and GB
    assert.ok(Object.values(two).every((x) => x.multiplier === 2));
    await assert.rejects(p.pick(mom, "TE", "DEN-TE1"), /matchups are set/);
  });

  await t.test("round 2: replacements start at 1x, a removed player is not brought back", async () => {
    await sync("hourly", { tbd: [3, 4] });
    await assert.rejects(p.pick(mom, "WR1", "PIT-WR2"), /out of the playoffs/);
    await p.pick(mom, "WR1", "DEN-WR1");
    await p.pick(mom, "TE", "SEA-TE1");
    await p.clear(mom, "K");
    await sync("hourly", { tbd: [3, 4] });
    assert.equal((await p.lineup(mom, 2)).K, undefined);
    await p.pick(mom, "K", "NE-K1");
    // Trade slots: Seattle's receiver keeps his streak wherever he sits.
    await p.clear(mom, "WR2"); await p.clear(mom, "WR1");
    await p.pick(mom, "WR1", "SEA-WR1"); await p.pick(mom, "WR2", "DEN-WR1");
    await p.at("2026-01-19T06:00Z");
    await sync("live", { tbd: [3, 4] });
    const two = await p.lineup(mom, 2);
    assert.equal(two.WR1.multiplier, 2);
    assert.equal(Number(two.WR1.points), EXPECTED.WR * 2);
    assert.equal(two.WR2.multiplier, 1);
    assert.equal(two.K.multiplier, 1);
  });

  await t.test("conference round and Super Bowl reach 3x and 4x", async () => {
    await sync("hourly", { tbd: [4] });
    await p.at("2026-01-26T06:00Z");
    await sync("live", { tbd: [4] });
    await sync("hourly");
    await p.at("2026-02-09T06:00Z");
    await sync("live");
    const four = await p.lineup(mom, 4);
    assert.deepEqual(Object.fromEntries(Object.entries(four).map(([slot, x]) => [slot, x.multiplier])),
      { QB: 4, RB1: 4, WR1: 4, TE: 3, K: 3, DEF: 4 });
    assert.equal(Number(four.QB.points), EXPECTED.QB * 4);
    await assert.rejects(p.pick(mom, "RB2", "SEA-RB2"), /locked/);
    assert.equal((await p.query(mom, "select pool_state() as s"))[0].s.open, false);
  });

  await t.test("standings add up, and a hand correction flows through", async () => {
    const before = await p.query(dad, "select * from standings order by total desc");
    const m = before.find((r) => r.team_name === "Mom");
    assert.equal(Number(m.total), [m.r1, m.r2, m.r3, m.r4].reduce((s, x) => s + Number(x), 0));
    // Worked by hand: see the lineup in each round above.
    const D = (allowed) => 13 + allowed; // 3 sacks, INT, fumble, TD, then points allowed
    const { QB, RB, WR, TE, K } = EXPECTED;
    assert.equal(Number(m.r1), QB + RB + WR + TE + D(7));                                   // QB, Rams RB, PIT WR, GB TE, DEF
    assert.equal(Number(m.r2), 2 * (QB + RB + RB + WR + D(1)) + WR + TE + K);
    assert.equal(Number(m.r3), 3 * (QB + RB + RB + WR + D(4)) + 2 * (WR + TE + K));
    assert.equal(Number(m.r4), 4 * (QB + RB + WR + D(-1)) + 3 * (TE + K));
    await p.db.query("update stats set override = 20 where player_id = 'NE-QB1' and round = 4");
    await sync("full");
    const after = (await p.query(dad, "select total from standings where team_name = 'Mom'"))[0];
    assert.equal(Number(after.total) - Number(m.total), (20 - QB) * 4);
  });
});

test("lineups are backed up around each kickoff and can be restored", async (t) => {
  const p = await pool();
  const one = async (sql, args) => Object.values((await p.db.query(sql, args)).rows[0])[0];
  const kinds = async () => (await p.db.query("select kind from lineup_backups order by id")).rows.map((r) => r.kind);
  await p.db.query("select reset_pool(2025, '2026-01-10T12:00Z')");
  const mom = await p.signUp("Mom"), dad = await p.signUp("Dad");
  await runSync("full", { ...feeds(), rpc: p.rpc });
  await p.db.query("select backup_tick()");
  assert.deepEqual(await kinds(), []); // no picks and no kickoff near

  await p.pick(mom, "QB", "NE-QB1"); await p.pick(mom, "RB1", "LAR-RB1"); await p.pick(dad, "QB", "SEA-QB1");

  await t.test("saves 10 minutes before and again at kickoff, once each", async () => {
    await p.at("2026-01-10T21:22Z"); // kickoff is 21:30
    await p.db.query("select backup_tick()"); await p.db.query("select backup_tick()");
    assert.deepEqual(await kinds(), ["before kickoff"]);
    await p.pick(dad, "RB1", "LAR-RB1"); // a last-minute change
    await p.at("2026-01-10T21:30Z");
    await p.db.query("select backup_tick()"); await p.db.query("select backup_tick()");
    assert.deepEqual(await kinds(), ["before kickoff", "at kickoff"]);
    assert.deepEqual((await p.db.query("select picks from backup_list order by id")).rows.map((r) => Number(r.picks)), [3, 4]);
  });

  await t.test("nobody can see or run them from the site", async () => {
    for (const sql of ["select * from lineup_backups", "select * from backup_list", "select restore_lineups(1)", "select backup_lineups()", "select backup_tick()"]) {
      await assert.rejects(p.query(dad, sql), /permission denied/, sql);
    }
  });

  await t.test("restores everyone, or just one team, and can be undone", async () => {
    const good = await one("select max(id) from lineup_backups");
    await p.db.exec("delete from picks");
    assert.match(await one("select restore_lineups($1)", [good]), /Restored 4 of 4/);
    assert.equal((await p.lineup(dad, 1)).RB1.player_id, "LAR-RB1");
    await p.db.exec("update picks set player_id = 'NE-QB2' where slot = 'QB'"); // both teams damaged
    const message = await one("select restore_lineups($1, 'Mom')", [good]);
    assert.match(message, /Restored 2 of 2/);
    assert.equal((await p.lineup(mom, 1)).QB.player_id, "NE-QB1");
    assert.equal((await p.lineup(dad, 1)).QB?.player_id ?? "NE-QB2", "NE-QB2"); // Dad untouched
    await p.db.query(message.match(/select restore_lineups\(\d+\)/)[0]); // undo
    assert.equal((await p.lineup(mom, 1)).QB.player_id, "NE-QB2");
    await assert.rejects(p.db.query("select restore_lineups($1, 'Nobody')", [good]), /no team called/);
    await assert.rejects(p.db.query("select restore_lineups(999)"), /no backup 999/);
  });

  await t.test("an older backup leaves later rounds alone", async () => {
    const good = await one("select id from lineup_backups where kind = 'at kickoff'");
    await p.db.query("select restore_lineups($1)", [good]);
    await p.at("2026-01-13T06:00Z");
    await runSync("live", { ...feeds(), rpc: p.rpc });
    assert.equal(Object.keys(await p.lineup(mom, 2)).length, 2);
    await p.db.query("select restore_lineups($1)", [good]);
    assert.equal(Object.keys(await p.lineup(mom, 2)).length, 2);
    assert.equal((await p.lineup(mom, 2)).QB.multiplier, 2);
  });

  await t.test("survives an accidental reset", async () => {
    await p.db.query("select reset_pool(2025, '2026-01-13T06:00Z')");
    assert.equal(await one("select count(*)::int from picks"), 0);
    await runSync("full", { ...feeds(), rpc: p.rpc });
    const saved = await one("select id from lineup_backups where kind = 'before reset' order by id desc limit 1");
    assert.match(await one("select restore_lineups($1)", [saved]), /Restored (\d+) of \1/);
    assert.equal((await p.lineup(mom, 2)).QB.multiplier, 2);
  });
});

test("live syncs stay small and never refetch the player list", async () => {
  const p = await pool();
  await p.db.query("select reset_pool(2025, '2026-01-10T22:00Z')");
  await runSync("full", { ...feeds(), rpc: p.rpc });
  const { calls, ...feed } = feeds();
  await runSync("live", { ...feed, rpc: p.rpc });
  assert.equal(calls.length, 2); // the schedule and one stats file
  assert.ok(!calls.some((c) => c.includes("/players/")));
});

test("players load the hour the bracket is set, and only once", async () => {
  const p = await pool();
  await p.db.query("select reset_pool(2025, '2026-01-05T04:00Z')");
  await runSync("full", { ...feeds({ tbd: [1, 2, 3, 4] }), rpc: p.rpc });
  const set = await runSync("hourly", { ...feeds({ tbd: [2, 3, 4] }), rpc: p.rpc });
  assert.equal(set.players, 14 * 18); // 17 players and a defense for all 14 teams
  assert.equal((await runSync("hourly", { ...feeds({ tbd: [2, 3, 4] }), rpc: p.rpc })).players, 0);
});

test("per-conference rosters work by editing the slots table", async () => {
  const p = await pool();
  await p.db.query("select reset_pool(2025, '2026-01-10T12:00Z')");
  await p.db.exec("insert into slots values ('QB-NFC', 'QB', 'NFC', 9)");
  const u = await p.signUp("Two QBs");
  await runSync("full", { ...feeds(), rpc: p.rpc });
  await assert.rejects(p.pick(u, "QB-NFC", "NE-QB1"), /for NFC players/);
  await p.pick(u, "QB-NFC", "SEA-QB1");
});
