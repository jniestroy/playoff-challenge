import { test } from "node:test";
import assert from "node:assert/strict";
import { playerLine, pointsAllowed, scoreDefense, scorePlayer } from "../supabase/functions/sync/scoring.ts";

test("real 2025-26 playoff lines score as PPR", () => {
  // Super Bowl quarterback: 202 yards, 1 TD, 5 rushing. Sleeper's own PPR total is 12.58.
  assert.equal(scorePlayer({ pass_yd: 202, pass_td: 1, rush_yd: 5 }), 12.58);
  // Super Bowl running back: 135 rushing, 26 receiving on 2 catches. Sleeper says 18.1.
  assert.equal(scorePlayer({ rush_yd: 135, rec: 2, rec_yd: 26 }), 18.1);
  // Wild Card: 264 yards, 1 TD, 1 INT, 24 and a TD rushing. Sleeper says 21.96 at -1 per INT; ours is -2.
  assert.equal(scorePlayer({ pass_yd: 264, pass_td: 1, pass_int: 1, rush_yd: 24, rush_td: 1 }), 20.96);
});

test("kickers: 3 per field goal, 5 from 50 or more, 1 per extra point", () => {
  assert.equal(scorePlayer({ fgm: 2, fgm_40_49: 1, fgm_50p: 1, fgm_50_59: 1, xpm: 3 }), 11);
});

test("defense: Houston at Pittsburgh, 4 sacks, 1 INT, 1 fumble, 2 TDs, 6 allowed", () => {
  assert.equal(scoreDefense({ sack: 4, int: 1, fum_rec: 1, ff: 2, def_td: 2, pts_allow: 6 }), 27);
});

test("points allowed tiers", () => {
  const at = [[0, 10], [1, 7], [6, 7], [7, 4], [13, 4], [14, 1], [20, 1], [21, 0], [27, 0], [28, -1], [34, -1], [35, -4]];
  for (const [allowed, points] of at) assert.equal(pointsAllowed(allowed), points, `${allowed} allowed`);
});

test("stat lines read naturally", () => {
  assert.equal(playerLine({ rec: 1, rec_yd: 12, rec_td: 1 }), "1 catch, 12 rec yds, 1 rec TD");
  assert.equal(playerLine({}), "");
});
