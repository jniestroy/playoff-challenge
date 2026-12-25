// Stand-ins for ESPN and Sleeper, in their real JSON shapes. The bracket, kickoffs and
// scores are the real 2025-26 playoffs; player stat lines are made up to be easy to check.
const TEAMS = {
  AFC: ["DEN", "NE", "JAX", "PIT", "HOU", "BUF", "LAC", "IND"],
  NFC: ["SEA", "CHI", "PHI", "CAR", "LAR", "SF", "GB", "WSH"],
};
const GAMES = { // week: [id, kickoff, away, score, home, score]
  1: [
    ["401772979", "2026-01-10T21:30Z", "LAR", 34, "CAR", 31], ["401772981", "2026-01-11T01:00Z", "GB", 27, "CHI", 31],
    ["401772977", "2026-01-11T18:00Z", "BUF", 27, "JAX", 24], ["401772980", "2026-01-11T21:30Z", "SF", 23, "PHI", 19],
    ["401772978", "2026-01-12T01:15Z", "LAC", 3, "NE", 16], ["401772976", "2026-01-13T01:15Z", "HOU", 30, "PIT", 6]],
  2: [
    ["401772982", "2026-01-17T21:30Z", "BUF", 30, "DEN", 33], ["401772984", "2026-01-18T01:00Z", "SF", 6, "SEA", 41],
    ["401772983", "2026-01-18T20:00Z", "HOU", 16, "NE", 28], ["401772985", "2026-01-18T23:30Z", "LAR", 20, "CHI", 17]],
  3: [["401772986", "2026-01-25T20:00Z", "NE", 10, "DEN", 7], ["401772987", "2026-01-25T23:30Z", "LAR", 27, "SEA", 31]],
  5: [["401772988", "2026-02-08T23:30Z", "SEA", 29, "NE", 13]],
};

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

// tbd: weeks whose matchups ESPN has not filled in yet.
export function feeds({ tbd = [], live = {} } = {}) {
  const calls = [];
  const getJson = async (href) => {
    calls.push(href);
    const url = new URL(href);
    if (url.pathname.endsWith("/standings")) {
      return { children: Object.entries(TEAMS).map(([abbreviation, teams]) => ({ abbreviation, standings: { entries:
        teams.map((t, i) => ({ team: { abbreviation: t, displayName: `Team ${t}` }, stats: [{ name: "wins", value: 9 }, { name: "playoffSeed", value: i + 1 }] })) } })) };
    }
    if (url.pathname.endsWith("/scoreboard")) {
      const week = Number(url.searchParams.get("week"));
      return { events: GAMES[week].map(([id, date, away, as, home, hs]) => {
        const side = (homeAway, abbreviation, score, winner) => ({ homeAway, score: String(score), winner, team: { abbreviation: tbd.includes(week) ? "TBD" : abbreviation } });
        const playing = live[id];
        return { id, date, competitions: [{ competitors: playing
          ? [side("home", home, playing[1], false), side("away", away, playing[0], false)]
          : [side("home", home, hs, hs > as), side("away", away, as, as > hs)] }],
        status: { type: playing ? { state: "in", completed: false, shortDetail: "4:12 - 3rd" } : { state: "post", completed: true, shortDetail: "Final" } } };
      }) };
    }
    const teams = Object.values(TEAMS).flat().map((t) => (t === "WSH" ? "WAS" : t));
    if (url.pathname.endsWith("/players/nfl")) {
      const position = url.searchParams.get("position");
      const all = position === "DEF"
        ? teams.map((t) => ({ player_id: t, first_name: "Team", last_name: t, position: "DEF", team: t, injury_status: null }))
        : teams.flatMap(roster).filter((p) => p.position === position);
      return Object.fromEntries([...all, { player_id: "free-agent", position, team: null }].map((p) => [p.player_id, p]));
    }
    const round = Number(url.pathname.split("/").at(-1));
    const playing = GAMES[round === 4 ? 5 : round].flatMap(([, , a, as, h, hs]) => [[a, hs], [h, as]]);
    return Object.fromEntries(playing.flatMap(([t, allowed]) => [
      ...roster(t).map((p) => [p.player_id, STATS[p.position]]),
      [t, { sack: 3, int: 1, fum_rec: 1, def_td: 1, pts_allow: allowed }],
      [`TEAM_${t}`, { pass_yd: 250 }],
    ]));
  };
  return { getJson, calls };
}
