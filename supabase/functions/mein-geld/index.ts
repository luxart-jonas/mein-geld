// "Mein Geld": prüft Login und Zulassung, dann bearbeitet app.ts die Anfrage.
import postgres from "npm:postgres@3.4.7";
import { angemeldet, anmeldung } from "./anmeldung.ts";
import { bearbeiten } from "./app.ts";
import { type Db, Fehler } from "./typen.ts";

const APP = "https://luxart-jonas.github.io";
const REDIRECT = APP + "/mein-geld/";
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3, idle_timeout: 20 });
// deno-lint-ignore no-explicit-any
const huelle = (s: any): Db => ({ query: (q, w = []) => s.unsafe(q, w), tx: (fn) => s.begin((t: any) => fn(huelle(t))) as any });
const db = huelle(sql);

const KOPF = { "Access-Control-Allow-Origin": APP, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, content-type",
  "Vary": "Origin", "Cache-Control": "no-store", "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" };
const antwort = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: KOPF });

const env = { db, url: Deno.env.get("SUPABASE_URL")!, anon: Deno.env.get("SUPABASE_ANON_KEY")!, admin: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")! };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: KOPF });
  try {
    const pfad = new URL(req.url).pathname.replace(/^.*?\/mein-geld\/?/, ""), kopf = req.headers.get("authorization");
    if (pfad.startsWith("login/")) {
      if (req.method !== "POST") throw new Fehler("Das gibt es nicht.", 404);
      return antwort(await anmeldung(env, pfad.slice(6), await req.json().catch(() => ({})) ?? {}, kopf));
    }
    return antwort(await bearbeiten(req, pfad, { db, user: await angemeldet(env, kopf), redirect: REDIRECT }));
  } catch (e) {
    if (e instanceof Fehler) return antwort({ fehler: e.message }, e.status);
    console.error(e instanceof Error ? e.name + ": " + e.message : "Unbekannter Fehler");
    return antwort({ fehler: "Das hat nicht geklappt. Bitte noch einmal versuchen." }, 500);
  }
});
