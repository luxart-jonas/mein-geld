// Alle Anfragen der App. "user" ist hier schon geprüft; jede Abfrage ist auf ihn beschränkt.
import { Bank, schluesselSpeichern, zugangLaden, zugangStatus } from "./bank.ts";
import { csvLesen } from "./csv.ts";
import { type Daten, neuEinordnen, normal, regelmaessige, type Umsatz } from "./erkennung.ts";
import { GRUPPEN, KATEGORIEN } from "./marken.ts";
import { type Buchung, type Db, Fehler } from "./typen.ts";

type Umgebung = { db: Db; user: string; redirect: string; holen?: typeof fetch; heute?: string };
const heuteIn = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

async function laden(db: Db, user: string): Promise<Daten> {
  let kategorien = await db.query("select id, name, gruppe from mein_geld.kategorien where user_id = $1 order by name", [user]);
  if (!kategorien.length) {
    await db.query("insert into mein_geld.kategorien (user_id, name, gruppe) select $1::uuid, x->>0, x->>1 from jsonb_array_elements($2::text::jsonb) x on conflict do nothing",
      [user, JSON.stringify(KATEGORIEN)]);
    kategorien = await db.query("select id, name, gruppe from mein_geld.kategorien where user_id = $1 order by name", [user]);
  }
  return {
    kategorien,
    umsaetze: await db.query(`select id, datum::text as datum, cent, gegenpartei, text, gegen_iban, konto, quelle, haendler, schluessel, kategorie_id, status, grund
      from mein_geld.umsaetze where user_id = $1 order by datum desc, id desc`, [user]),
    regeln: await db.query("select schluessel, cent, kategorie_id from mein_geld.regeln where user_id = $1", [user]),
    rhythmus: await db.query("select schluessel, cent, monate from mein_geld.rhythmus where user_id = $1", [user]),
  };
}

const worte = (b: { gegenpartei: string; text: string }) => new Set(normal(b.gegenpartei + " " + b.text).split(" ").filter((w) => w.length > 2));

/** Legt neue Buchungen an. Zwei echte, völlig gleiche Käufe am selben Tag bleiben zwei Buchungen:
 *  Die wievielte gleiche Buchung des Tages es ist, gehört zur Kennung. Kommt derselbe Umsatz einmal von der
 *  Bank und einmal aus einer CSV-Datei, wird er an Datum, Betrag und gemeinsamem Wort im Text erkannt. */
async function speichern(db: Db, user: string, buchungen: Buchung[]) {
  const da = new Set((await db.query("select import_id from mein_geld.umsaetze where user_id = $1", [user])).map((r) => r.import_id));
  const alte = new Map<string, Umsatz[]>();
  for (const u of (await laden(db, user)).umsaetze) { const k = u.datum + "|" + u.cent; alte.set(k, [...(alte.get(k) || []), u]); }
  const zaehler = new Map<string, number>(), vergeben = new Set<number>(), neu: (Buchung & { import_id: string })[] = [];
  for (const b of buchungen) {
    const basis = [b.konto, b.datum, b.cent, normal(b.gegenpartei), normal(b.text)].join("|");
    const n = (zaehler.get(basis) || 0) + 1;
    zaehler.set(basis, n);
    const import_id = `${b.quelle}|${basis}|${n}`;
    if (da.has(import_id)) continue;
    const w = worte(b);
    const doppelt = (alte.get(b.datum + "|" + b.cent) || []).find((a) => a.quelle !== b.quelle && !vergeben.has(a.id) && [...worte(a)].some((x) => w.has(x)));
    if (doppelt) { vergeben.add(doppelt.id); continue; }
    neu.push({ ...b, import_id });
  }
  if (neu.length) {
    await db.query(`insert into mein_geld.umsaetze (user_id, datum, cent, gegenpartei, text, gegen_iban, konto, quelle, import_id)
      select $1::uuid, x.datum, x.cent, x.gegenpartei, x.text, x.gegen_iban, x.konto, x.quelle, x.import_id from jsonb_to_recordset($2::text::jsonb)
      as x(datum date, cent int, gegenpartei text, text text, gegen_iban text, konto text, quelle text, import_id text)`,
      [user, JSON.stringify(neu).replace(/\\u0000/g, "")]);
  }
  return { neu: neu.length, doppelt: buchungen.length - neu.length };
}

async function einordnen(db: Db, user: string, heute: string) {
  const z = await zugangLaden(db, user);
  const geaendert = neuEinordnen(await laden(db, user), z.sitzung?.konten.map((k) => k.iban) || [], heute)
    .map(({ id, haendler, schluessel, kategorie_id, status, grund }) => ({ id, haendler, schluessel, kategorie_id, status, grund }));
  if (geaendert.length) {
    await db.query(`update mein_geld.umsaetze u set haendler = x.haendler, schluessel = x.schluessel, kategorie_id = x.kategorie_id, status = x.status, grund = x.grund
      from jsonb_to_recordset($2::text::jsonb) as x(id int, haendler text, schluessel text, kategorie_id int, status text, grund text)
      where u.id = x.id and u.user_id = $1`, [user, JSON.stringify(geaendert)]);
  }
}

function zeitraum(wert: string, heute: string): [string, string] {
  const folge = (j: number, m: number) => `${j + Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, "0")}-01`;
  const [hj, hm] = heute.split("-").map(Number);
  if (wert === "12m") return [folge(hj - 1, hm), folge(hj, hm)];
  if (/^20\d\d$/.test(wert)) return [`${wert}-01-01`, `${Number(wert) + 1}-01-01`];
  if (/^20\d\d-(0[1-9]|1[0-2])$/.test(wert)) { const [j, m] = wert.split("-").map(Number); return [wert + "-01", folge(j, m)]; }
  throw new Fehler("Diesen Zeitraum gibt es nicht.");
}

const istFrage = (u: Umsatz) => u.status === "offen" || u.status === "vorschlag";
const regelSetzen = (db: Db, user: string, schluessel: string, cent: number, kategorie: number) => db.query(
  `insert into mein_geld.regeln (user_id, schluessel, cent, kategorie_id) values ($1,$2,$3,$4)
   on conflict (user_id, schluessel, cent) do update set kategorie_id = excluded.kategorie_id`, [user, schluessel, cent, kategorie]);

/** Antwort auf eine Frage. Normalerweise wird daraus eine Regel für den Händler. Nur wenn derselbe Name
 *  für Verschiedenes steht (eine Freundin: mal Kino, mal Miete), gilt sie bloß für diese Buchungen. */
async function antworten(db: Db, user: string, d: Daten, schluessel: string, alt: number | null, neu: number) {
  const offen = d.umsaetze.filter((u) => u.schluessel === schluessel && istFrage(u));
  if (new Set(offen.map((u) => u.kategorie_id)).size > 1) await bestaetigen(db, user, offen.filter((u) => u.kategorie_id === alt).map((u) => u.id), neu);
  else await regelSetzen(db, user, schluessel, 0, neu);
}
const bestaetigen = (db: Db, user: string, ids: number[], kategorie: number) => db.query(
  `update mein_geld.umsaetze set kategorie_id = $2, status = 'bestaetigt', grund = 'Von dir bestätigt'
   where user_id = $1 and id in (select value::int from jsonb_array_elements_text($3::text::jsonb))`, [user, kategorie, JSON.stringify(ids)]);

export async function bearbeiten(req: Request, pfad: string, env: Umgebung): Promise<unknown> {
  const { user } = env, heute = env.heute || heuteIn(), url = new URL(req.url), p = url.searchParams;
  // Alles, was ändert, läuft nacheinander und ganz oder gar nicht
  const aendern = <T>(fn: (db: Db) => Promise<T>) => env.db.tx(async (db) => {
    await db.query("select pg_advisory_xact_lock(hashtextextended($1::text, 0))", [user]);
    const ergebnis = await fn(db);
    await einordnen(db, user, heute);
    return ergebnis;
  });
  const gueltig = (d: Daten, id: unknown): number => {
    if (!d.kategorien.some((k) => k.id === id)) throw new Fehler("Diese Kategorie gibt es nicht.");
    return id as number;
  };
  const text = (w: unknown) => { if (typeof w !== "string" || !w || w.length > 500) throw new Fehler("Da fehlt eine Angabe."); return w; };
  const ganz = (w: unknown) => { if (!Number.isInteger(w) || Math.abs(w as number) > 2e9) throw new Fehler("Da fehlt eine Angabe."); return w as number; };
  const daten = async () => { try { return await req.json(); } catch { throw new Fehler("Da fehlt eine Angabe."); } };
  const datei = async () => {
    let f: FormData;
    try { f = await req.formData(); } catch { throw new Fehler("Bitte eine Datei auswählen."); }
    const d = f.get("datei");
    if (!(d instanceof File)) throw new Fehler("Bitte eine Datei auswählen.");
    if (d.size > 10 * 1024 * 1024) throw new Fehler("Die Datei ist zu groß.");
    return { d, konto: String(f.get("konto") || "").trim().slice(0, 40) };
  };

  switch (`${req.method} ${pfad}`) {
    case "GET stand": {
      const d = await laden(env.db, user);
      return {
        bank: { ...zugangStatus(await zugangLaden(env.db, user)), redirect: env.redirect },
        gruppen: GRUPPEN.map(([id, name]) => ({ id, name })), kategorien: d.kategorien,
        monate: [...new Set(d.umsaetze.map((u) => u.datum.slice(0, 7)))].sort().reverse(),
        fragen: new Set(d.umsaetze.filter(istFrage).map((u) => u.schluessel + "|" + u.kategorie_id)).size, anzahl: d.umsaetze.length,
      };
    }
    case "GET uebersicht": {
      const [von, bis] = zeitraum(p.get("zeitraum") || "", heute), d = await laden(env.db, user), kats = new Map(d.kategorien.map((k) => [k.id, k]));
      const gruppe = (u: Umsatz) => kats.get(u.kategorie_id!)?.gruppe ?? (u.cent > 0 ? "einnahme" : "sonstiges");
      const zaehlt = (g: string) => g !== "einnahme" && g !== "neutral";
      const zeilen = new Map<string, { id: number | null; name: string; gruppe: string; cent: number; anzahl: number }>(), gruppen: Record<string, number> = {}, monate = new Map<string, number>();
      let einnahmen = 0;
      for (const u of d.umsaetze) {
        const g = gruppe(u), m = u.datum.slice(0, 7);
        monate.set(m, (monate.get(m) || 0) - (zaehlt(g) ? u.cent : 0));
        if (u.datum < von || u.datum >= bis) continue;
        const k = u.kategorie_id + g, z = zeilen.get(k) || { id: u.kategorie_id, name: kats.get(u.kategorie_id!)?.name ?? "Noch offen", gruppe: g, cent: 0, anzahl: 0 };
        z.cent += u.cent; z.anzahl++; zeilen.set(k, z);
        if (zaehlt(g)) gruppen[g] = (gruppen[g] || 0) - u.cent; else if (g === "einnahme") einnahmen += u.cent;
      }
      return { einnahmen, ausgaben: Object.values(gruppen).reduce((a, b) => a + b, 0), gruppen, kategorien: [...zeilen.values()].sort((a, b) => a.cent - b.cent),
        verlauf: [...monate].sort().slice(-12).map(([monat, ausgaben]) => ({ monat, ausgaben })) };
    }
    case "GET umsaetze": case "GET export": {
      const d = await laden(env.db, user), kats = new Map(d.kategorien.map((k) => [k.id, k])), z = p.get("zeitraum") || "alle";
      const [von, bis] = z === "alle" ? ["0000", "9999"] : zeitraum(z, heute), kat = p.get("kategorie"), schl = p.get("schluessel"), such = (p.get("suche") || "").toLowerCase();
      const liste = d.umsaetze.filter((u) => u.datum >= von && u.datum < bis && (!kat || (kat === "offen" ? u.kategorie_id === null : String(u.kategorie_id) === kat))
        && (!schl || u.schluessel === schl) && (!such || [u.haendler, u.text, u.gegenpartei].some((t) => t.toLowerCase().includes(such))))
        .map((u) => ({ ...u, kategorie: kats.get(u.kategorie_id!)?.name ?? null, gruppe: kats.get(u.kategorie_id!)?.gruppe ?? null }));
      if (pfad === "export") {
        // Text, den Excel als Formel ausführen würde, entschärfen
        const f = (t: string) => { t = /^[=+\-@\t]/.test(t) ? "'" + t : t; return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
        const namen = new Map(GRUPPEN), zeilen = liste.reverse().map((u) => [u.datum.split("-").reverse().join("."), (u.cent / 100).toFixed(2).replace(".", ","),
          f(u.haendler), f(u.kategorie ?? "Noch offen"), namen.get(u.gruppe ?? "") ?? "", f(u.text)].join(";"));
        return { csv: "\ufeff" + ["Datum;Betrag;Händler;Kategorie;Bereich;Verwendungszweck", ...zeilen].join("\r\n") + "\r\n" };
      }
      return { anzahl: liste.length, summe: liste.reduce((a, u) => a + u.cent, 0),
        liste: liste.slice(0, 500).map(({ id, datum, cent, haendler, gegenpartei, text, schluessel, kategorie_id, status, grund, kategorie, gruppe }) => ({ id, datum, cent, haendler, gegenpartei, text, schluessel, kategorie_id, status, grund, kategorie, gruppe })) };
    }
    case "GET fragen": {
      const m = new Map<string, { schluessel: string; haendler: string; kategorie_id: number | null; grund: string; anzahl: number; cent: number; zuletzt: string; beispiel: string }>();
      for (const u of (await laden(env.db, user)).umsaetze.filter(istFrage)) {
        const k = u.schluessel + "|" + u.kategorie_id;
        const z = m.get(k) || { schluessel: u.schluessel, haendler: u.haendler, kategorie_id: u.kategorie_id, grund: u.grund, anzahl: 0, cent: 0, zuletzt: u.datum, beispiel: u.text };
        z.anzahl++; z.cent += u.cent; m.set(k, z);
      }
      return [...m.values()].sort((a, b) => Number(a.kategorie_id !== null) - Number(b.kategorie_id !== null) || Math.abs(b.cent) - Math.abs(a.cent));
    }
    case "POST fragen": {
      const e = await daten();
      return aendern(async (db) => { const d = await laden(db, user); await antworten(db, user, d, text(e.schluessel), e.alt ?? null, gueltig(d, e.kategorie_id)); return { ok: true }; });
    }
    case "POST fragen/alle":
      return aendern(async (db) => {
        const d = await laden(db, user), offen = new Map(d.umsaetze.filter((u) => istFrage(u) && u.kategorie_id).map((u) => [u.schluessel + "|" + u.kategorie_id, u]));
        for (const u of offen.values()) await antworten(db, user, d, u.schluessel, u.kategorie_id, u.kategorie_id!);
        return { anzahl: offen.size };
      });
    case "POST umsatz": {
      const e = await daten();
      return aendern(async (db) => {
        const d = await laden(db, user), kat = gueltig(d, e.kategorie_id), u = d.umsaetze.find((x) => x.id === e.id);
        if (!u) throw new Fehler("Diese Buchung gibt es nicht mehr.");
        if (e.alle) {
          await regelSetzen(db, user, u.schluessel, 0, kat);
          await db.query("update mein_geld.umsaetze set status = 'offen' where user_id = $1 and schluessel = $2", [user, u.schluessel]);
        } else {
          await bestaetigen(db, user, [u.id], kat);
          // Dreimal gleich entschieden, nie anders: dann ist es gelernt
          const andere = d.umsaetze.filter((x) => x.schluessel === u.schluessel && x.status === "bestaetigt" && x.id !== u.id);
          if (andere.length >= 2 && andere.every((x) => x.kategorie_id === kat) && !d.regeln.some((r) => r.schluessel === u.schluessel && !r.cent)) await regelSetzen(db, user, u.schluessel, 0, kat);
        }
        return { ok: true };
      });
    }
    case "GET regelmaessig": return regelmaessige(await laden(env.db, user), heute).map(({ ids: _, ...s }) => s);
    case "POST regelmaessig": {
      const e = await daten(), schl = text(e.schluessel), cent = ganz(e.cent_regel ?? 0);
      return aendern(async (db) => {
        if (e.monate !== undefined && e.monate !== null) {
          if (![0, 1, 3, 6, 12].includes(e.monate)) throw new Fehler("Diesen Rhythmus gibt es nicht.");
          await db.query("insert into mein_geld.rhythmus values ($1,$2,$3,$4) on conflict (user_id, schluessel, cent) do update set monate = excluded.monate", [user, schl, cent, e.monate]);
        }
        if (e.kategorie_id) await regelSetzen(db, user, schl, cent, gueltig(await laden(db, user), e.kategorie_id));
        return { ok: true };
      });
    }
    case "GET regeln": {
      const d = await laden(env.db, user);
      return d.regeln.map((r) => ({ schluessel: r.schluessel, cent: r.cent, kategorie: d.kategorien.find((k) => k.id === r.kategorie_id)?.name,
        haendler: d.umsaetze.find((u) => u.schluessel === r.schluessel)?.haendler ?? r.schluessel })).sort((a, b) => a.haendler.localeCompare(b.haendler, "de"));
    }
    case "POST regeln/loeschen": {
      const e = await daten();
      return aendern(async (db) => { await db.query("delete from mein_geld.regeln where user_id = $1 and schluessel = $2 and cent = $3", [user, text(e.schluessel), ganz(e.cent)]); return { ok: true }; });
    }
    case "POST kategorie": {
      const e = await daten(), name = String(e.name || "").trim().slice(0, 60);
      if (!name || !GRUPPEN.some(([g]) => g === e.gruppe)) throw new Fehler("Bitte einen Namen und einen Bereich angeben.");
      return aendern(async (db) => {
        const d = await laden(db, user);
        if (e.id) await db.query("update mein_geld.kategorien set gruppe = $3 where user_id = $1 and id = $2", [user, gueltig(d, e.id), e.gruppe]);
        else if (d.kategorien.some((k) => k.name.toLowerCase() === name.toLowerCase())) throw new Fehler("Eine Kategorie mit diesem Namen gibt es schon.");
        else await db.query("insert into mein_geld.kategorien (user_id, name, gruppe) values ($1,$2,$3)", [user, name, e.gruppe]);
        return { ok: true };
      });
    }
    case "POST import": {
      const { d, konto } = await datei(), { buchungen, unlesbar } = csvLesen(new Uint8Array(await d.arrayBuffer()), konto || "CSV");
      const r = await aendern((db) => speichern(db, user, buchungen));
      return { ...r, unlesbar, nur_plus: buchungen.every((b) => b.cent >= 0) };
    }
    case "POST bank/schluessel": {
      const { d } = await datei(), pem = await d.text();
      await env.db.tx((db) => schluesselSpeichern(db, user, d.name, pem));
      return { ok: true };
    }
    case "GET bank/banken": return new Bank(await zugangLaden(env.db, user, true), env.holen).banken();
    case "POST bank/verbinden": {
      const e = await daten();
      return { link: await new Bank(await zugangLaden(env.db, user, true), env.holen).verbinden(env.db, user, text(e.bank), env.redirect) };
    }
    case "POST bank/abschliessen": {
      const e = await daten(), z = await zugangLaden(env.db, user, true);
      await new Bank(z, env.holen).abschliessen(env.db, user, z, String(e.code || ""), String(e.state || ""));
      return { ok: true };
    }
    case "POST bank/abrufen": {
      const z = await zugangLaden(env.db, user, true), letzte = new Map<string, string>();
      for (const u of (await laden(env.db, user)).umsaetze) if (u.quelle === "bank" && !letzte.has(u.konto)) letzte.set(u.konto, u.datum);
      const buchungen = await new Bank(z, env.holen).abrufen(z, letzte); // außerhalb der Sperre, das kann dauern
      return aendern(async (db) => {
        await db.query("update mein_geld.bankzugang set sitzung = sitzung || jsonb_build_object('abruf', now()) where user_id = $1 and sitzung is not null", [user]);
        return speichern(db, user, buchungen);
      });
    }
    case "POST konto/loeschen":
      // Alles auf einmal, auch der Bankschlüssel. Das Login selbst bleibt.
      return env.db.tx(async (db) => {
        if ((await daten()).sicher !== "LÖSCHEN") throw new Fehler("Bitte zur Bestätigung LÖSCHEN eintippen.");
        for (const t of ["bankzugang", "rhythmus", "regeln", "umsaetze", "kategorien"]) await db.query(`delete from mein_geld.${t} where user_id = $1`, [user]);
        return { ok: true };
      });
  }
  throw new Fehler("Das gibt es nicht.", 404);
}
