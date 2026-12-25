import { createClient } from "npm:@supabase/supabase-js@2";
import { type Mode, runSync } from "./sync.ts";

// Supabase gives every function these on its own. Nothing to configure.
const secretKey = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ??
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(Deno.env.get("SUPABASE_URL")!, secretKey, { auth: { persistSession: false } });

async function rpc(name: string, args?: Record<string, unknown>) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}
async function get(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res;
}
const getText = async (url: string) => (await get(url)).text();
const getJson = async (url: string) => (await get(url)).json();

Deno.serve(async (req) => {
  try {
    // Only the database's own schedule knows this token. See supabase/cron.sql.
    const token = req.headers.get("x-sync-token");
    if (!token || !(await rpc("sync_allowed", { p_token: token }))) {
      return new Response("Not allowed", { status: 401 });
    }
    const { mode = "live" } = await req.json().catch(() => ({})) as { mode?: Mode };
    const result = await runSync(mode, { getText, getJson, rpc });
    console.log(result);
    return Response.json(result);
  } catch (err) {
    console.error(err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
});
