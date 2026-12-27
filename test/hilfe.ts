import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { bearbeiten } from "../supabase/functions/mein-geld/app.ts";
export const ANNA = "00000000-0000-0000-0000-00000000000a", BEN = "00000000-0000-0000-0000-00000000000b";
const huelle = (p: any): any => ({ query: async (q: string, w: any[] = []) => (await p.query(q, w)).rows, tx: (fn: any) => p.transaction((t: any) => fn(huelle(t))) });

export async function neu(heute = "2026-06-10") {
  const pg = new PGlite();
  // Nachbau dessen, was Supabase mitbringt
  await pg.exec(`create role anon; create role authenticated; create schema auth; create table auth.users (id uuid primary key);
    insert into auth.users values ('${ANNA}'), ('${BEN}');
    create schema vault; create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text);
    create view vault.decrypted_secrets as select id, secret as decrypted_secret from vault.secrets;
    create function vault.create_secret(s text, n text) returns uuid language sql as 'insert into vault.secrets (secret, name) values (s, n) returning id';`);
  await pg.exec(readFileSync(new URL("../supabase/migrations/20261227100000_mein_geld.sql", import.meta.url), "utf8"));
  const db = huelle(pg);
  const ruf = (methode: string, pfad: string, body?: any, user = ANNA, holen?: any): Promise<any> => {
    const [p, q] = pfad.split("?");
    return bearbeiten(new Request("https://x/" + p + (q ? "?" + q : ""), { method: methode, body: body instanceof FormData ? body : body && JSON.stringify(body) }),
      p, { db, user, redirect: "https://app/", holen, heute });
  };
  const laden = (zeilen: [string, number, string, string?][], user = ANNA) => {
    const f = new FormData(), csv = "Datum;Betrag;Empfänger;Verwendungszweck\n" + zeilen.map(([d, c, n, t]) => `${d};${(c / 100).toFixed(2).replace(".", ",")};"${n}";"${t || ""}"`).join("\n");
    f.append("datei", new File([csv], "x.csv"));
    return ruf("POST", "import", f, user);
  };
  const zeilen = async (user = ANNA) => (await ruf("GET", "umsaetze?zeitraum=alle", undefined, user)).liste.sort((a: any, b: any) => a.id - b.id);
  const kat = async (n: string, user = ANNA) => (await ruf("GET", "stand", undefined, user)).kategorien.find((k: any) => k.name === n).id;
  const serien = async () => new Map((await ruf("GET", "regelmaessig")).map((s: any) => [s.haendler + " " + s.cent, s])) as Map<string, any>;
  return { pg, db, ruf, laden, zeilen, kat, serien };
}
