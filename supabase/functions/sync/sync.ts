// Pulls the schedule and final scores from nflverse (open data on GitHub) and players
// and stats from Sleeper, turns them into rows, and hands the rows to Postgres.
// Neither needs a key.
import { defenseLine, playerLine, scoreDefense, scorePlayer } from "./scoring.ts";

const SCHEDULE = "https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv";
const SLEEPER = "https://api.sleeper.app/v1";
const POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"];
const ROUNDS: Record<string, number> = { WC: 1, DIV: 2, CON: 3, SB: 4 };

// Team codes follow Sleeper. nflverse calls the Rams LA.
const code = (team: string) => (team === "LA" ? "LAR" : team);
const CONFERENCES: Record<string, Record<string, string>> = {
  AFC: {
    BAL: "Baltimore Ravens", BUF: "Buffalo Bills", CIN: "Cincinnati Bengals", CLE: "Cleveland Browns",
    DEN: "Denver Broncos", HOU: "Houston Texans", IND: "Indianapolis Colts", JAX: "Jacksonville Jaguars",
    KC: "Kansas City Chiefs", LAC: "Los Angeles Chargers", LV: "Las Vegas Raiders", MIA: "Miami Dolphins",
    NE: "New England Patriots", NYJ: "New York Jets", PIT: "Pittsburgh Steelers", TEN: "Tennessee Titans",
  },
  NFC: {
    ARI: "Arizona Cardinals", ATL: "Atlanta Falcons", CAR: "Carolina Panthers", CHI: "Chicago Bears",
    DAL: "Dallas Cowboys", DET: "Detroit Lions", GB: "Green Bay Packers", LAR: "Los Angeles Rams",
    MIN: "Minnesota Vikings", NO: "New Orleans Saints", NYG: "New York Giants", PHI: "Philadelphia Eagles",
    SEA: "Seattle Seahawks", SF: "San Francisco 49ers", TB: "Tampa Bay Buccaneers", WAS: "Washington Commanders",
  },
};

// deno-lint-ignore no-explicit-any
type Json = any;
export type Mode = "live" | "hourly" | "full";
export interface Deps {
  getText: (url: string) => Promise<string>;
  getJson: (url: string) => Promise<Json>;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<Json>;
}

export interface Game {
  id: string;
  type: string; // REG, WC, DIV, CON or SB
  kickoff: string;
  home: string;
  away: string;
  home_score: number | null; // filled in only once the game is over
  away_score: number | null;
}

export function readSchedule(csv: string, season: number): Game[] {
  const lines = csv.split("\n");
  const columns = lines[0].trim().split(",");
  const at = (name: string) => columns.indexOf(name);
  const [id, type, day, time, away, awayScore, home, homeScore] = [
    "game_id", "game_type", "gameday", "gametime", "away_team", "away_score", "home_team", "home_score",
  ].map(at);
  const number = (s: string) => (s === "" || s === "NA" ? null : Number(s));
  return lines.filter((l) => l.startsWith(`${season}_`)).map((l) => {
    const c = l.split(",");
    return {
      id: c[id],
      type: c[type],
      // Times are Eastern, and every playoff game falls in standard time.
      kickoff: `${c[day]}T${/^\d\d:\d\d$/.test(c[time]) ? c[time] : "13:00"}:00-05:00`,
      home: code(c[home]),
      away: code(c[away]),
      home_score: number(c[homeScore]),
      away_score: number(c[awayScore]),
    };
  });
}

// The schedule doesn't list seeds, but only the two teams with a first-round bye need
// one: in each conference, the best record among teams with no Wild Card game.
export function toTeams(schedule: Game[]) {
  const wildCard = schedule.filter((g) => g.type === "WC");
  const playing = new Set(wildCard.flatMap((g) => [g.home, g.away]));
  const winRate = (team: string) => {
    const played = schedule.filter((g) => g.type === "REG" && g.home_score !== null && [g.home, g.away].includes(team));
    const wins = played.reduce((n, g) => {
      const margin = (g.home_score! - g.away_score!) * (g.home === team ? 1 : -1);
      return n + (margin > 0 ? 1 : margin === 0 ? 0.5 : 0);
    }, 0);
    return played.length ? wins / played.length : -1;
  };
  return Object.entries(CONFERENCES).flatMap(([conference, teams]) => {
    const resting = Object.keys(teams).filter((t) => !playing.has(t));
    const top = wildCard.length === 6 ? resting.sort((a, b) => winRate(b) - winRate(a))[0] : null;
    return Object.entries(teams).map(([id, name]) => ({ id, name, conference, seed: id === top ? 1 : null }));
  });
}

export function toGames(schedule: Game[], now = Date.now()) {
  return schedule.filter((g) => g.type in ROUNDS).map((g) => {
    const final = g.home_score !== null && g.away_score !== null;
    return {
      id: g.id,
      round: ROUNDS[g.type],
      home: g.home,
      away: g.away,
      kickoff: g.kickoff,
      status: final ? "final" : Date.parse(g.kickoff) <= now ? "in" : "pre",
      home_score: g.home_score,
      away_score: g.away_score,
      winner: final ? (g.home_score! > g.away_score! ? g.home : g.away) : null,
    };
  });
}

export function toPlayers(players: Json, position: string, field: Set<string>) {
  return Object.values(players as Record<string, Json>)
    .filter((p) => p.position === position && field.has(p.team))
    .map((p) => ({
      id: p.player_id,
      name: [p.first_name, p.last_name].filter(Boolean).join(" "),
      position,
      team: p.team,
      injury: p.injury_status ?? null,
      rank: p.search_rank ?? null,
    }));
}

export function toStats(stats: Json) {
  return Object.entries(stats as Record<string, Json>)
    .filter(([id, s]) => s && !id.startsWith("TEAM_"))
    .map(([id, s]) =>
      /^[A-Z]+$/.test(id)
        ? { id, points: scoreDefense(s), line: defenseLine(s) }
        : { id, points: scorePlayer(s), line: playerLine(s) }
    );
}

export async function runSync(mode: Mode, { getText, getJson, rpc }: Deps) {
  const before = await rpc("sync_state");
  const season = before.season;

  const schedule = readSchedule(await getText(SCHEDULE), season);
  if (!schedule.length) throw new Error(`No ${season} games in the schedule file`);
  await rpc("apply_teams", { p: toTeams(schedule) });
  const games = toGames(schedule);
  await rpc("apply_games", { p: games });

  const after = await rpc("sync_state");
  // Sleeper asks for at most one player download a day, so only the daily run gets
  // them, plus the one time the playoff field changes (the night the bracket is set).
  const field = new Set<string>(after.field);
  const newTeams = after.field.some((id: string) => !before.field.includes(id));
  let players = 0;
  if (field.size === 14 && (mode === "full" || newTeams)) {
    for (const position of POSITIONS) {
      const rows = toPlayers(await getJson(`${SLEEPER}/players/nfl?position=${position}&active=true`), position, field);
      await rpc("apply_players", { p: rows });
      players += rows.length;
    }
  }

  // Live runs score the latest two rounds, so a round's last game still gets its
  // final numbers after the pool has moved on to the next round.
  const toScore: number[] = mode === "live" ? after.started.slice(-2) : after.started;
  for (const r of toScore) {
    const rows = toStats(await getJson(`${SLEEPER}/stats/nfl/post/${season}/${r}`));
    await rpc("apply_stats", { p_round: r, p: rows });
  }
  return { mode, season, round: after.round, games: games.length, players, scored: toScore };
}
