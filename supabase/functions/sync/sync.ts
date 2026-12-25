// Pulls ESPN (schedule, scores, seeds) and Sleeper (players, stats), turns them
// into rows, and hands the rows to Postgres. Neither API needs a key.
import { defenseLine, playerLine, scoreDefense, scorePlayer } from "./scoring.ts";

const ESPN = "https://site.api.espn.com/apis";
const SLEEPER = "https://api.sleeper.app/v1";
const POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF"];

// ESPN's postseason week 4 is the Pro Bowl, so the Super Bowl is week 5.
const ESPN_WEEK: Record<number, number> = { 1: 1, 2: 2, 3: 3, 4: 5 };
// Team codes follow Sleeper. Washington is the one that differs.
const ESPN_TO_SLEEPER: Record<string, string> = { WSH: "WAS" };
const code = (abbreviation: string) => ESPN_TO_SLEEPER[abbreviation] ?? abbreviation;

// deno-lint-ignore no-explicit-any
type Json = any;
export type Mode = "live" | "hourly" | "full";
export interface Deps {
  getJson: (url: string) => Promise<Json>;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<Json>;
}

export function toTeams(standings: Json) {
  return standings.children.flatMap((conf: Json) =>
    conf.standings.entries.map((e: Json) => ({
      id: code(e.team.abbreviation),
      name: e.team.displayName,
      conference: conf.abbreviation,
      seed: e.stats.find((s: Json) => s.name === "playoffSeed")?.value ?? null,
    }))
  );
}

export function toGames(scoreboard: Json, round: number, known: Set<string>) {
  return scoreboard.events.flatMap((event: Json) => {
    const sides = event.competitions[0].competitors;
    const home = sides.find((c: Json) => c.homeAway === "home");
    const away = sides.find((c: Json) => c.homeAway === "away");
    const [h, a] = [code(home.team.abbreviation), code(away.team.abbreviation)];
    if (!known.has(h) || !known.has(a)) return []; // matchup still TBD
    const { state, completed, shortDetail } = event.status.type;
    const status = completed ? "final" : state === "in" ? "in" : "pre";
    return [{
      id: event.id,
      round,
      home: h,
      away: a,
      kickoff: event.date,
      status,
      detail: status === "in" ? shortDetail ?? null : null,
      home_score: status === "pre" ? null : Number(home.score),
      away_score: status === "pre" ? null : Number(away.score),
      winner: status !== "final" ? null : home.winner ? h : away.winner ? a : null,
    }];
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

export async function runSync(mode: Mode, { getJson, rpc }: Deps) {
  const before = await rpc("sync_state");
  const season = before.season;

  let known = new Set<string>(before.teams);
  if (mode !== "live") {
    const teams = toTeams(await getJson(`${ESPN}/v2/sports/football/nfl/standings?season=${season}&seasontype=2`));
    await rpc("apply_teams", { p: teams });
    known = new Set(teams.map((t: Json) => t.id));
  }

  const rounds = mode === "live" ? [before.round] : [1, 2, 3, 4];
  const boards = await Promise.all(rounds.map((r) =>
    getJson(`${ESPN}/site/v2/sports/football/nfl/scoreboard?seasontype=3&week=${ESPN_WEEK[r]}&dates=${season}`)
  ));
  const games = boards.flatMap((board, i) => toGames(board, rounds[i], known));
  await rpc("apply_games", { p: games });

  const after = await rpc("sync_state");
  // Sleeper asks for at most one player download a day, so only the daily run gets
  // them, plus the one time the playoff field changes (the night the bracket is set).
  const field = new Set<string>(after.field);
  const newTeams = after.field.some((id: string) => !before.field.includes(id));
  let players = 0;
  if (mode === "full" || (mode === "hourly" && newTeams && field.size === 14)) {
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
