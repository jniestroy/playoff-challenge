// Every call to Supabase lives here.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

export const configured = !SUPABASE_URL.includes("YOUR-PROJECT-REF");
const db = configured ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;

async function run(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

export const onSignOut = (fn) =>
  db.auth.onAuthStateChange((event) => event === "SIGNED_OUT" && fn());

export async function currentUser() {
  const { session } = await run(db.auth.getSession());
  return session?.user ?? null;
}
export async function signIn(email, password) {
  return (await run(db.auth.signInWithPassword({ email, password }))).user;
}
export async function signUp(email, password, teamName) {
  const { user, session } = await run(
    db.auth.signUp({ email, password, options: { data: { team_name: teamName } } }));
  if (!session) throw new Error("Your login was made, but this site still has email confirmation turned on. Tell whoever runs it.");
  return user;
}
export const signOut = () => run(db.auth.signOut({ scope: "local" }));

export const poolState = () => run(db.rpc("pool_state"));
export const rounds = () => run(db.from("rounds").select("round,name").order("round"));
export const slots = () => run(db.from("slots").select("slot,position,conference").order("sort"));
export const standings = () => run(db.from("standings").select("*").order("total", { ascending: false }).order("team_name"));
export const lineup = (userId, round) =>
  run(db.from("pick_scores").select("*").eq("user_id", userId).eq("round", round));
export const available = (position) =>
  run(db.from("available_players").select("*").eq("position", position)
    .order("rank", { nullsFirst: false }).order("name"));
export const teamName = async (userId) =>
  (await run(db.from("users").select("team_name").eq("id", userId).single())).team_name;
export const rename = (userId, name) =>
  run(db.from("users").update({ team_name: name }).eq("id", userId));
export const setPick = (slot, playerId) => run(db.rpc("set_pick", { p_slot: slot, p_player: playerId }));
export const clearPick = (slot) => run(db.rpc("clear_pick", { p_slot: slot }));
