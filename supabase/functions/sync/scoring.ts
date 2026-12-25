// PPR scoring. Change a number here and redeploy to change the rules.
// If you do, update the "How scoring works" text in docs/app.js too.

type Stats = Record<string, number | undefined>;

export const PLAYER_POINTS: Record<string, number> = {
  pass_yd: 0.04,
  pass_td: 4,
  pass_int: -2,
  pass_2pt: 2,
  rush_yd: 0.1,
  rush_td: 6,
  rush_2pt: 2,
  rec: 1,
  rec_yd: 0.1,
  rec_td: 6,
  rec_2pt: 2,
  st_td: 6, // kick or punt return touchdown
  fum_rec_td: 6,
  fum_lost: -2,
  xpm: 1,
};
const FIELD_GOAL = 3;
const FIELD_GOAL_50_PLUS = 5;

export const DEFENSE_POINTS: Record<string, number> = {
  sack: 1,
  int: 2,
  fum_rec: 2,
  safe: 2,
  blk_kick: 2,
  def_td: 6,
  def_st_td: 6,
};

export function pointsAllowed(allowed: number): number {
  if (allowed <= 0) return 10;
  if (allowed <= 6) return 7;
  if (allowed <= 13) return 4;
  if (allowed <= 20) return 1;
  if (allowed <= 27) return 0;
  if (allowed <= 34) return -1;
  return -4;
}

const sum = (s: Stats, table: Record<string, number>) =>
  Object.entries(table).reduce((t, [key, value]) => t + (s[key] ?? 0) * value, 0);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const fifties = (s: Stats) => s.fgm_50p ?? (s.fgm_50_59 ?? 0) + (s.fgm_60p ?? 0);

export function scorePlayer(s: Stats): number {
  const long = fifties(s);
  const short = (s.fgm ?? 0) - long;
  return round2(sum(s, PLAYER_POINTS) + short * FIELD_GOAL + long * FIELD_GOAL_50_PLUS);
}

export function scoreDefense(s: Stats): number {
  return round2(sum(s, DEFENSE_POINTS) + pointsAllowed(s.pts_allow ?? 0));
}

const count = (n: number | undefined, one: string, many = one) =>
  n ? [`${n} ${n === 1 ? one : many}`] : [];

export function playerLine(s: Stats): string {
  const twoPt = (s.pass_2pt ?? 0) + (s.rush_2pt ?? 0) + (s.rec_2pt ?? 0);
  const otherTd = (s.st_td ?? 0) + (s.fum_rec_td ?? 0);
  return [
    ...count(s.pass_yd, "pass yd", "pass yds"),
    ...count(s.pass_td, "pass TD", "pass TDs"),
    ...count(s.pass_int, "INT", "INTs"),
    ...count(s.rush_yd, "rush yd", "rush yds"),
    ...count(s.rush_td, "rush TD", "rush TDs"),
    ...count(s.rec, "catch", "catches"),
    ...count(s.rec_yd, "rec yd", "rec yds"),
    ...count(s.rec_td, "rec TD", "rec TDs"),
    ...count(otherTd, "return TD", "return TDs"),
    ...count(twoPt, "2-pt"),
    ...count(s.fum_lost, "fumble lost", "fumbles lost"),
    ...count(s.fgm, "FG", "FGs"),
    ...count(fifties(s), "from 50+"),
    ...count(s.xpm, "XP", "XPs"),
  ].join(", ");
}

export function defenseLine(s: Stats): string {
  return [
    ...count(s.sack, "sack", "sacks"),
    ...count(s.int, "INT", "INTs"),
    ...count(s.fum_rec, "fumble rec", "fumble recs"),
    ...count((s.def_td ?? 0) + (s.def_st_td ?? 0), "TD", "TDs"),
    ...count(s.safe, "safety", "safeties"),
    ...count(s.blk_kick, "blocked kick", "blocked kicks"),
    `${s.pts_allow ?? 0} allowed`,
  ].join(", ");
}
