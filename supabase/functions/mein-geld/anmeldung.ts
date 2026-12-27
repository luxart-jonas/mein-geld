// Anmeldung. Läuft über diese Funktion, damit der Schlüssel des Supabase-Projekts nicht in der App stehen muss.
import { createHash } from "node:crypto";
import { type Db, Fehler } from "./typen.ts";

export type AuthUmgebung = { db: Db; url: string; anon: string; admin: string; holen?: typeof fetch };
export const codeHash = (code: string) => createHash("sha256").update("mein-geld:" + code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");

// deno-lint-ignore no-explicit-any
async function auth(env: AuthUmgebung, methode: string, pfad: string, body?: unknown, token?: string): Promise<{ ok: boolean; status: number; d: any }> {
  const admin = pfad.startsWith("admin/"), key = admin ? env.admin : env.anon;
  const r = await (env.holen || fetch)(env.url + "/auth/v1/" + pfad, { method: methode, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: key, Authorization: "Bearer " + (token || key), "Content-Type": "application/json" } });
  return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) };
}
// deno-lint-ignore no-explicit-any
const sitzung = (d: any) => ({ access_token: d.access_token, refresh_token: d.refresh_token, expires_in: d.expires_in });
const zugelassen = async (db: Db, id: unknown) => typeof id === "string" && (await db.query("select 1 from mein_geld.zugelassen where user_id = $1", [id])).length > 0;
const passwortPruefen = (p: unknown): string => {
  if (typeof p !== "string" || p.length < 12) throw new Fehler("Bitte mindestens 12 Zeichen. Ein Satz aus mehreren Wörtern ist leicht zu merken.");
  if (new TextEncoder().encode(p).length > 72) throw new Fehler("Das Passwort ist zu lang (höchstens 72 Zeichen).");
  return p;
};

/** Prüft das Login einer Anfrage und gibt die Nutzer-ID zurück. */
export async function angemeldet(env: AuthUmgebung, kopf: string | null): Promise<string> {
  const token = /^Bearer (\S+)$/.exec(kopf || "")?.[1];
  const r = token ? await auth(env, "GET", "user", undefined, token) : null;
  if (r && r.status >= 500) throw new Fehler("Die Anmeldung ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.", 503);
  if (!r?.ok) throw new Fehler("Bitte neu anmelden.", 401);
  if (!(await zugelassen(env.db, r.d.id))) throw new Fehler("Dieses Login ist für „Mein Geld“ nicht freigeschaltet.", 403);
  return r.d.id;
}

// deno-lint-ignore no-explicit-any
export async function anmeldung(env: AuthUmgebung, aktion: string, e: any, kopf: string | null): Promise<unknown> {
  const zuViele = (s: number) => { if (s === 429) throw new Fehler("Zu viele Versuche. Bitte in ein paar Minuten noch einmal probieren.", 429); if (s >= 500) throw new Fehler("Die Anmeldung ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.", 503); };
  if (aktion === "anmelden") {
    const r = await auth(env, "POST", "token?grant_type=password", { email: String(e.email || ""), password: String(e.password || "") });
    zuViele(r.status);
    if (!r.ok || !(await zugelassen(env.db, r.d.user?.id))) throw new Fehler("E-Mail oder Passwort stimmt nicht.");
    return sitzung(r.d);
  }
  if (aktion === "verlaengern") {
    const r = await auth(env, "POST", "token?grant_type=refresh_token", { refresh_token: String(e.refresh_token || "") });
    zuViele(r.status);
    if (!r.ok) throw new Fehler("Bitte neu anmelden.", 401);
    return sitzung(r.d);
  }
  if (aktion === "einrichten") {
    const password = passwortPruefen(e.password), email = String(e.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Fehler("Bitte eine gültige E-Mail-Adresse eingeben.");
    await env.db.tx(async (db) => {
      const [code] = await db.query("delete from mein_geld.einladungen where code_hash = $1 and gueltig_bis > now() returning user_id", [codeHash(String(e.code || ""))]);
      if (!code) throw new Fehler("Der Code stimmt nicht oder wurde schon benutzt.");
      // Klappt das Folgende nicht, wird alles zurückgenommen und der Code bleibt gültig
      const r = code.user_id ? await auth(env, "PUT", "admin/users/" + code.user_id, { password })
        : await auth(env, "POST", "admin/users", { email, password, email_confirm: true });
      zuViele(r.status);
      if (!r.ok) throw new Fehler(r.d.error_code === "email_exists" ? "Mit dieser E-Mail-Adresse gibt es schon ein Konto." : r.d.error_code === "weak_password" ? "Das Passwort ist zu schwach." : "Das Konto konnte nicht angelegt werden.");
      if (!code.user_id) await db.query("insert into mein_geld.zugelassen (user_id) values ($1)", [r.d.id]);
    });
    return { ok: true };
  }
  await angemeldet(env, kopf);
  const token = kopf!.slice(7);
  if (aktion === "abmelden") { await auth(env, "POST", "logout?scope=local", {}, token); return { ok: true }; }
  if (aktion === "passwort") {
    const r = await auth(env, "PUT", "user", { password: passwortPruefen(e.password) }, token);
    zuViele(r.status);
    if (!r.ok) throw new Fehler(r.d.error_code === "same_password" ? "Das ist schon dein Passwort." : r.d.error_code === "weak_password" ? "Das Passwort ist zu schwach." : "Das hat nicht geklappt. Melde dich ab und neu an und versuche es noch einmal.");
    return { ok: true };
  }
  throw new Fehler("Das gibt es nicht.", 404);
}
