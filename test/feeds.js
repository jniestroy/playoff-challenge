// Stand-ins for nflverse and Sleeper, in their real formats. The bracket, kickoffs and
// scores are the real 2025-26 playoffs; player stat lines are made up to be easy to check.
const HEADER = "game_id,season,game_type,week,gameday,weekday,gametime,away_team,away_score,home_team,home_score,location";
const GAMES = { // round: [type, week, day, time, away, score, home, score]
  0: [ // enough of a regular season to give Denver and Seattle the best records
    ["REG", 1, "2025-09-07", "13:00", "IND", 10, "DEN", 20], ["REG", 1, "2025-09-07", "13:00", "WAS", 3, "SEA", 30],
    ["REG", 2, "2025-09-14", "13:00", "KC", 17, "IND", 17]],
  1: [
    ["WC", 19, "2026-01-10", "16:30", "LA", 34, "CAR", 31], ["WC", 19, "2026-01-10", "20:00", "GB", 27, "CHI", 31],
    ["WC", 19, "2026-01-11", "13:00", "BUF", 27, "JAX", 24], ["WC", 19, "2026-01-11", "16:30", "SF", 23, "PHI", 19],
    ["WC", 19, "2026-01-11", "20:00", "LAC", 3, "NE", 16], ["WC", 19, "2026-01-12", "20:00", "HOU", 30, "PIT", 6]],
  2: [
    ["DIV", 20, "2026-01-17", "16:30", "BUF", 30, "DEN", 33], ["DIV", 20, "2026-01-17", "20:00", "SF", 6, "SEA", 41],
    ["DIV", 20, "2026-01-18", "15:00", "HOU", 16, "NE", 28], ["DIV", 20, "2026-01-18", "18:30", "LA", 20, "CHI", 17]],
  3: [["CON", 21, "2026-01-25", "15:00", "NE", 10, "DEN", 7], ["CON", 21, "2026-01-25", "18:30", "LA", 27, "SEA", 31]],
  4: [["SB", 22, "2026-02-08", "18:30", "SEA", 29, "NE", 13]],
};
const sleeper = (team) => (team === "LA" ? "LAR" : team);
const TEAMS = ["DEN", "NE", "JAX", "PIT", "HOU", "BUF", "LAC", "IND", "SEA", "CHI", "PHI", "CAR", "LAR", "SF", "GB", "WAS"];

// Four players a position per team, plus the defense: "SEA-RB2" is Seattle's second back.
const roster = (team) => ["QB", "RB", "WR", "TE", "K"].flatMap((position) =>
  [1, 2, 3, 4].slice(0, position === "K" ? 1 : 4).map((n) => ({
    player_id: `${team}-${position}${n}`, first_name: team, last_name: `${position}${n}`, position, team,
    injury_status: n === 3 ? "Questionable" : null, search_rank: n * 10 })));
const STATS = {
  QB: { pass_yd: 250, pass_td: 2, pass_int: 1, rush_yd: 20 },                    // 10 + 8 - 2 + 2 = 18
  RB: { rush_yd: 80, rush_td: 1, rec: 3, rec_yd: 20 },                           // 8 + 6 + 3 + 2 = 19
  WR: { rec: 6, rec_yd: 90, rec_td: 1 },                                         // 6 + 9 + 6 = 21
  TE: { rec: 4, rec_yd: 45 },                                                    // 4 + 4.5 = 8.5
  K: { fgm: 3, fgm_50p: 1, xpm: 2 },                                             // 6 + 5 + 2 = 13
};
export const EXPECTED = { QB: 18, RB: 19, WR: 21, TE: 8.5, K: 13 };

// tbd: rounds whose matchups aren't known yet.  playing: games with no final score, as "LA@CAR".
export function feeds({ tbd = [], playing = [] } = {}) {
  const calls = [];
  const getText = async (url) => {
    calls.push(url);
    const rows = Object.entries(GAMES).filter(([round]) => !tbd.includes(Number(round))).flatMap(([, games]) =>
      games.map(([type, week, day, time, away, as, home, hs]) => {
        const over = !playing.includes(`${away}@${home}`);
        return [`2025_${week}_${away}_${home}`, 2025, type, week, day, "Day", time, away, over ? as : "", home, over ? hs : "", "Home"].join(",");
      }));
    return [HEADER, "2024_22_KC_PHI,2024,SB,22,2025-02-09,Sunday,18:30,KC,22,PHI,40,Neutral", ...rows, ""].join("\n");
  };
  const getJson = async (href) => {
    calls.push(href);
    const url = new URL(href);
    if (url.pathname.endsWith("/players/nfl")) {
      const position = url.searchParams.get("position");
      const all = position === "DEF"
        ? TEAMS.map((t) => ({ player_id: t, first_name: "Team", last_name: t, position: "DEF", team: t, injury_status: null }))
        : TEAMS.flatMap(roster).filter((p) => p.position === position);
      return Object.fromEntries([...all, { player_id: "free-agent", position, team: null }].map((p) => [p.player_id, p]));
    }
    const round = Number(url.pathname.split("/").at(-1));
    const sides = GAMES[round].flatMap(([, , , , a, as, h, hs]) => [[sleeper(a), hs], [sleeper(h), as]]);
    return Object.fromEntries(sides.flatMap(([t, allowed]) => [
      ...roster(t).map((p) => [p.player_id, STATS[p.position]]),
      [t, { sack: 3, int: 1, fum_rec: 1, def_td: 1, pts_allow: allowed }],
      [`TEAM_${t}`, { pass_yd: 250 }],
    ]));
  };
  return { getText, getJson, calls };
}
