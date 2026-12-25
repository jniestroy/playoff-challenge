import { createClient } from "npm:@supabase/supabase-js@2";
import { type Mode, runSync } from "./sync.ts";

const secretKey = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ??
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(Deno.env.get("SUPABASE_URL")!, secretKey, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.headers.get("apikey") !== secretKey) return new Response("Not allowed", { status: 401 });
  try {
    const { mode = "live" } = await req.json().catch(() => ({})) as { mode?: Mode };
    const result = await runSync(mode, {
      getJson: async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${res.status} from ${url}`);
        return res.json();
      },
      rpc: async (name, args) => {
        const { data, error } = await db.rpc(name, args);
        if (error) throw new Error(`${name}: ${error.message}`);
        return data;
      },
    });
    console.log(result);
    return Response.json(result);
  } catch (err) {
    console.error(err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
});
